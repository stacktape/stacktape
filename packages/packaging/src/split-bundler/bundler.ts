/**
 * Bundles multiple Lambda entrypoints together with code splitting enabled,
 * automatically creating shared chunks for code used by multiple functions.
 *
 * Uses Bun's metafile feature for efficient chunk dependency analysis
 * instead of reading and parsing chunk files manually.
 */
import type { BunPlugin } from 'bun';
import type {
  BuildMetafile,
  BuildSplitBundleOptions,
  ChunkUsageAnalysis,
  LambdaSplitOutput,
  LayerAssignmentResult,
  PackagedChunk,
  SplitBundleResult
} from './types';
import type { ResolvedPackageDependency } from '../runtime-contracts';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, posix, win32 } from 'node:path';
import type { TextEdit } from '../es/source-map-edits';
import { assertOnlyLayerChunkImportsAbsolute, getChunkImportEdits, getChunkPrefixFor } from './chunk-rewriter';
import { copy, emptyDir, ensureDir, outputJSON, remove } from 'fs-extra';
import { IGNORED_MODULES } from '../es/config';
import { createPackageAnalysisCache, getProductionDependencies } from '../es/installed-packages';
import {
  createOwnCodeAnchorPlugin,
  createOwnCodeAnchorSource,
  getOwnCodeAnchorEntry,
  getPackageBytes,
  hasMixedChunk,
  isInstalledPackagePath,
  isOwnCodeAnchorOutput,
  isOwnSourcePath
} from './own-code-anchor';
import type { PackageAnalysisCache } from '../es/installed-packages';
import { findProjectRoot } from '../es/project-root';
import { formatBuildError, formatBuildLogs } from './error-format';
import {
  createModuleResolver,
  ESM_SOURCE_MAP_BANNER,
  getDefaultExportEdit,
  getTsconfigAliases,
  isRequireImportKind,
  packageEntryConditions,
  resolveWithRequireCondition
} from '../es/bundler-helpers';
import {
  createBunFfiShimPlugin,
  createNativeNodeModulesPlugin,
  createPrismaLambdaClientPlugin
} from '../es/bun-plugins';
import {
  classifyBeforeResolution,
  classifyResolvedModule,
  getClassifiedSpecifier,
  getModuleName,
  isNodeBuiltinImport
} from '../es/import-classification';
import { isBundledAwsSdkSafe, mayBundleAwsSdk } from '../es/aws-sdk-copies';
import { getBunMinifyConfig } from '../es/minify';
import { editJavaScript, getSourceMappingUrlEdit, writeJavaScript } from '../es/source-map-edits';
import type { EmittedJavaScript } from '../es/artifact-identity';
import { normalizeSplitBuildIdentity, projectRelativeSource, resolveBunOutputPath } from '../es/artifact-identity';
import { resolvePrisma } from '../bundlers/es/utils';
import { rewriteLambdaAssetReferences } from '../artifact/lambda-assets';

const transformToUnixPath = (path: string): string => path.replace(/\\/g, '/');

/** How much more package code than without it the own-code anchor may keep before the build goes without it. */
const MAX_ANCHOR_PACKAGE_GROWTH = 0.01;

/**
 * Bundle multiple Lambda entrypoints together using Bun's code splitting.
 *
 * Output structure:
 * - sharedOutdir/
 *   - [relative-path]/index.js (entry points)
 *   - chunks/chunk-[hash].js (shared code)
 *
 * Each Lambda package includes its entry file + all chunks it imports.
 *
 * Uses Bun's metafile for efficient dependency analysis - no need to read/parse chunks.
 */
export const buildSplitBundle = async ({
  entrypoints,
  sharedOutdir,
  cwd,
  tsConfigPath,
  minify = true,
  minifyIdentifiers = false,
  sourceMaps = 'external',
  sourceMapBannerType = 'pre-compiled',
  chunkNaming = 'input-set',
  excludeDependencies = [],
  dependenciesToExcludeFromBundle = [],
  bundleAwsSdk,
  isLambda = true,
  nodeTarget,
  architecture = 'x64',
  assignLayers,
  installDependencies,
  createPackagingError,
  packageAnalysisCache = createPackageAnalysisCache()
}: BuildSplitBundleOptions): Promise<SplitBundleResult> => {
  const startedAt = performance.now();

  // Install dependencies first
  await installDependencies();
  const installedAt = performance.now();

  // Setup tsconfig aliases and path resolution
  const aliases = tsConfigPath ? await getTsconfigAliases(tsConfigPath) : {};

  // Find monorepo root for resolving workspace package paths in resolver plugin.
  const monorepoRoot = await findProjectRoot(cwd);

  const shouldIgnoreAllDeps = dependenciesToExcludeFromBundle.includes('*');

  // Build all entrypoints together with code splitting (with metafile enabled)
  const { buildResult, outdir, files, metafile, tracker, bunBuildStartedAt, bunBuildFinishedAt } =
    await executeBunBuild({
      entrypoints,
      sharedOutdir,
      cwd,
      monorepoRoot,
      ...(tsConfigPath ? { tsConfigPath } : {}),
      minify,
      minifyIdentifiers,
      sourceMaps,
      sourceMapBannerType,
      chunkNaming,
      excludeDependencies,
      dependenciesToExcludeFromBundle,
      bundleAwsSdk,
      isLambda,
      nodeTarget,
      shouldIgnoreAllDeps,
      aliases,
      packageAnalysisCache,
      createPackagingError
    });

  // Separate entry files from chunk files
  const { chunkFiles, assetFiles } = categorizeOutputFiles(buildResult.outputs);

  // Build mapping from metafile relative paths to absolute paths on disk
  const metafileToAbsolutePath = buildMetafilePathMapping(buildResult.outputs, outdir);

  // What each function needs comes from the metafile alone; nothing is written yet.
  const { functions, chunkUsageMap } = await analyzeFunctions({
    entrypoints,
    projectRoot: monorepoRoot || cwd,
    packageAnalysisCache,
    metafile,
    tracker,
    assetsFor: createAssetAttribution(assetFiles, files),
    metafileToAbsolutePath,
    createPackagingError
  });
  const chunkAnalysis = buildChunkAnalysisFromMetafile(metafile, chunkUsageMap, metafileToAbsolutePath, files);
  const layerAssignment: LayerAssignmentResult = assignLayers?.({
    chunkAnalysis,
    needsDependencyLayer: functions.some(({ externalDependencies }) => externalDependencies.length > 0)
  }) ?? { layeredChunks: [], unLayeredChunks: [], layers: [], totalBytesSaved: 0 };
  const { chunks, lambdaOutputs } = await writeFunctionPackages({
    functions,
    files,
    layeredChunkNames: new Set(layerAssignment.layeredChunks.map(({ chunkName }) => chunkName)),
    cwd,
    architecture,
    createPackagingError
  });
  const finishedAt = performance.now();

  return {
    lambdaOutputs,
    sharedChunkCount: chunkFiles.length,
    timings: {
      installMs: installedAt - startedAt,
      setupMs: bunBuildStartedAt - installedAt,
      bunBuildMs: bunBuildFinishedAt - bunBuildStartedAt,
      postprocessMs: finishedAt - bunBuildFinishedAt,
      totalMs: finishedAt - startedAt
    },
    chunkAnalysis,
    layerAssignment,
    chunks
  };
};

/** Dependency tracking state during bundling (source files now from metafile) */
type DependencyTracker = {
  /** `canonicalizeEntrypointPath`, resolving each path once per build. */
  canonicalize: (path: string) => string;
  resolvedModulesByImporter: Map<string, Set<string>>;
  dependenciesByImporter: Map<string, ResolvedPackageDependency[]>;
  /** What the build leaves out of the bundle, by the import (`getImportKey`) and by the specifier as written. */
  externalImports: Map<string, { path: string; external: true }>;
  externalSpecifiers: Set<string>;
};

const getImportKey = ({ path, importer, kind }: Pick<Bun.OnResolveArgs, 'path' | 'importer' | 'kind'>) =>
  [path, importer, kind].join('\0');

const createDependencyTracker = (): DependencyTracker => {
  const canonicalPaths = new Map<string, string>();
  return {
    canonicalize: (path) => {
      let canonical = canonicalPaths.get(path);
      if (canonical === undefined) {
        canonical = canonicalizeEntrypointPath(path);
        canonicalPaths.set(path, canonical);
      }
      return canonical;
    },
    resolvedModulesByImporter: new Map(),
    dependenciesByImporter: new Map(),
    externalImports: new Map(),
    externalSpecifiers: new Set()
  };
};

const trackResolvedModule = (tracker: DependencyTracker, importer: string, moduleName: string) => {
  const importerKey = tracker.canonicalize(importer);
  const resolvedModules = tracker.resolvedModulesByImporter.get(importerKey) ?? new Set<string>();
  resolvedModules.add(moduleName);
  tracker.resolvedModulesByImporter.set(importerKey, resolvedModules);
};

const trackDependencies = (tracker: DependencyTracker, importer: string, dependencies: ResolvedPackageDependency[]) => {
  if (dependencies.length === 0) return;
  const importerKey = tracker.canonicalize(importer);
  const trackedDependencies = tracker.dependenciesByImporter.get(importerKey) ?? [];
  trackedDependencies.push(...dependencies);
  tracker.dependenciesByImporter.set(importerKey, trackedDependencies);
};

type AnalyzePluginOptions = {
  cwd: string;
  monorepoRoot: string | null;
  excludeDependencies: string[];
  dependenciesToExcludeFromBundle: string[];
  /** Whether the build bundles the AWS SDK, or leaves it to a Lambda runtime that has it. */
  bundleAwsSdk: boolean;
  isLambda: boolean | undefined;
  nodeTarget: number | string | undefined;
  shouldIgnoreAllDeps: boolean;
  aliases: Record<string, string>;
  tracker: DependencyTracker;
  packageAnalysisCache: PackageAnalysisCache;
};

/** Execute Bun.build with all plugins and configuration, returns build result and metafile */
const executeBunBuild = async ({
  entrypoints,
  sharedOutdir,
  cwd,
  monorepoRoot,
  tsConfigPath,
  minify,
  minifyIdentifiers,
  sourceMaps,
  sourceMapBannerType,
  excludeDependencies,
  dependenciesToExcludeFromBundle,
  bundleAwsSdk,
  isLambda,
  nodeTarget,
  shouldIgnoreAllDeps,
  aliases,
  packageAnalysisCache,
  createPackagingError,
  chunkNaming
}: Omit<AnalyzePluginOptions, 'tracker' | 'bundleAwsSdk'> & {
  bundleAwsSdk: boolean | undefined;
  entrypoints: BuildSplitBundleOptions['entrypoints'];
  sharedOutdir: string;
  tsConfigPath?: string | undefined;
  minify: boolean;
  minifyIdentifiers: boolean;
  sourceMaps: 'inline' | 'external' | 'disabled';
  sourceMapBannerType: 'node_modules' | 'pre-compiled' | 'disabled';
  chunkNaming: 'input-set' | 'content';
  createPackagingError: BuildSplitBundleOptions['createPackagingError'];
}): Promise<{
  /** The folder Bun wrote the kept build to. */
  outdir: string;
  /** The emitted files after identity normalization: their final paths and kinds. */
  buildResult: { outputs: { path: string; kind: string }[] };
  /** The JavaScript among them by final path. The shared output directory keeps what Bun wrote. */
  files: Map<string, EmittedJavaScript>;
  metafile: BuildMetafile;
  tracker: DependencyTracker;
  /** `performance.now()` around the `Bun.build` call, so the caller can time it apart from setup and rewriting. */
  bunBuildStartedAt: number;
  bunBuildFinishedAt: number;
}> => {
  const banner = getSourceMapBanner(sourceMapBannerType);
  // Use monorepo root for module resolution if available, otherwise cwd
  const buildRoot = monorepoRoot || cwd;
  const entryPaths = entrypoints.map((ep) => ep.entryfilePath);
  const anchorEntry = getOwnCodeAnchorEntry(buildRoot);
  const createAnalysis = (bundlesAwsSdk: boolean) => {
    const tracker = createDependencyTracker();
    const analyzeImport = createImportAnalyzer({
      cwd,
      monorepoRoot,
      excludeDependencies,
      dependenciesToExcludeFromBundle,
      bundleAwsSdk: bundlesAwsSdk,
      isLambda,
      nodeTarget,
      shouldIgnoreAllDeps,
      aliases,
      tracker,
      packageAnalysisCache
    });
    return { tracker, analyzeImport };
  };
  const runBunBuild = async ({
    outdir,
    analyzePlugin,
    anchorSource
  }: {
    outdir: string;
    analyzePlugin: BunPlugin;
    anchorSource?: string | undefined;
  }) => {
    await emptyDir(outdir);
    const result = await Bun.build({
      entrypoints: anchorSource ? [...entryPaths, anchorEntry] : entryPaths,
      outdir,
      target: 'node',
      format: 'esm',
      splitting: true,
      minify: getBunMinifyConfig({ minify, minifyIdentifiers }),
      sourcemap: sourceMaps === 'disabled' ? 'none' : sourceMaps === 'external' ? 'linked' : 'inline',
      external: ['fsevents'],
      define: {
        // Avoid baking the packaging process's development mode into every deployed Lambda.
        'process.env.NODE_ENV': 'process.env.NODE_ENV',
        __dirname: '__stp_dirname',
        __filename: '__stp_filename'
      },
      plugins: [
        createBunFfiShimPlugin(),
        analyzePlugin,
        createNativeNodeModulesPlugin(),
        createPrismaLambdaClientPlugin(),
        createWindowsPathNormalizationPlugin({ cwd, monorepoRoot }),
        ...(anchorSource ? [createOwnCodeAnchorPlugin({ entry: anchorEntry, source: anchorSource })] : [])
      ],
      root: buildRoot,
      ...(sourceMapBannerType === 'pre-compiled' && banner ? { banner } : {}),
      ...(tsConfigPath ? { tsconfig: tsConfigPath } : {}),
      naming: {
        entry: '[dir]/[name].js',
        chunk: 'chunks/chunk-[hash].js'
      },
      // Enable metafile for efficient chunk dependency analysis
      metafile: true,
      throw: false
    });

    return { result, metafile: result.success ? (result.metafile as BuildMetafile) : undefined, outdir };
  };

  const isSdkSafe = (metafile: BuildMetafile) => isBundledAwsSdkSafe({ metafile, projectRoot: buildRoot });
  let isSdkBundledByDefault = mayBundleAwsSdk({
    bundleAwsSdk,
    isLambda,
    nodeTarget,
    packagesOutsideBundle: [...excludeDependencies, ...dependenciesToExcludeFromBundle]
  });
  let analysis = createAnalysis(isSdkBundledByDefault || bundleAwsSdk === true);
  let build: Awaited<ReturnType<typeof runBunBuild>>;
  const bunBuildStartedAt = performance.now();
  try {
    // Keep the first build unless separating application code from installed packages needs another pass.
    build = await runBunBuild({ outdir: sharedOutdir, analyzePlugin: createAnalyzePlugin(analysis.analyzeImport) });
    if (isSdkBundledByDefault && !(build.metafile && (await isSdkSafe(build.metafile)))) {
      // The functions share chunks, so they also share the choice. An SDK that is installed only in part can fail the
      // first build; the runtime's copy still works then.
      isSdkBundledByDefault = false;
      analysis = createAnalysis(false);
      build = await runBunBuild({ outdir: sharedOutdir, analyzePlugin: createAnalyzePlugin(analysis.analyzeImport) });
    }
    const { tracker, analyzeImport } = analysis;
    const plan = entrypoints.length > 1 ? build.metafile : undefined;
    if (plan) {
      const anchor = await createOwnCodeAnchorSource({
        metafile: plan,
        resolveInput: (path) => resolveBunOutputPath(process.cwd(), path)
      }).catch(() => undefined);
      if (anchor) {
        // Its own folder leaves the first pass's files in place for when the anchor is rejected.
        const outdir = `${sharedOutdir}-anchored`;
        // The same modules again, so the first pass already decided about their imports.
        let anchored = await runBunBuild({ outdir, analyzePlugin: createReplayPlugin(tracker), anchorSource: anchor });
        if (
          anchored.metafile &&
          (await leavesOutUnseenImport({ metafile: anchored.metafile, seen: plan.inputs, analyzeImport }))
        ) {
          anchored = await runBunBuild({
            outdir,
            analyzePlugin: createAnalyzePlugin(analyzeImport),
            anchorSource: anchor
          });
        }
        const candidate = anchored.metafile;
        // Reject unsafe execution order or additional package code that tree shaking would have removed.
        if (
          candidate &&
          !hasMixedChunk(candidate) &&
          getPackageBytes(candidate) <= getPackageBytes(plan) * (1 + MAX_ANCHOR_PACKAGE_GROWTH) + 16 * 1024 &&
          // It can contain modules the first build skipped.
          (!isSdkBundledByDefault || (await isSdkSafe(candidate)))
        ) {
          build = anchored;
        }
      }
    }
  } catch (error) {
    const errorDetails = formatBuildError(error, { cwd });
    throw createPackagingError({
      message: `Split bundle failed: ${errorDetails}`,
      hint: 'Check that all entrypoint files exist and are valid TypeScript/JavaScript.',
      cause: error
    });
  }
  const bunBuildFinishedAt = performance.now();
  const { result, metafile: emittedMetafile, outdir } = build;

  if (!emittedMetafile) {
    const errors = formatBuildLogs(result.logs, { cwd });
    throw createPackagingError({
      message: `Split bundle build failed: ${errors}`
    });
  }

  // The anchor's own output is not part of any function.
  await Promise.all(result.outputs.filter(({ path }) => isOwnCodeAnchorOutput(path)).map(({ path }) => remove(path)));
  const builtOutputs = result.outputs.filter(({ path }) => !isOwnCodeAnchorOutput(path));
  const builtMetafile: BuildMetafile = {
    inputs: emittedMetafile.inputs,
    outputs: Object.fromEntries(
      Object.entries(emittedMetafile.outputs).filter(
        ([path, output]) =>
          !isOwnCodeAnchorOutput(path) && !(output.entryPoint && isOwnCodeAnchorOutput(output.entryPoint))
      )
    )
  };

  // Point asset references at `/var/task`, shifting each output's source map with the edits before normalization.
  const assetFiles = builtOutputs.filter((output) => output.kind === 'asset').map(({ path }) => path);
  const javascriptFiles = builtOutputs.filter(({ path }) => path.endsWith('.js')).map(({ path }) => path);
  await rewriteLambdaAssetReferences(javascriptFiles, assetFiles);

  // Chunk names, debug IDs and map sources must not depend on the build directory (`es/artifact-identity`). Renamed
  // chunks are carried into the outputs and the metafile every later step reads.
  const inputIdentity = (input: string) => {
    // Entrypoint lookup folds Windows case; artifact identities preserve the project's file names.
    const absolute = resolveBunOutputPath(process.cwd(), input);
    return projectRelativeSource(existsSync(absolute) ? realpathSync(absolute) : absolute, monorepoRoot || cwd);
  };
  const { files, renames } = await normalizeSplitBuildIdentity({
    javascriptFiles,
    projectRoot: monorepoRoot || cwd,
    chunkNaming,
    chunkKeys: new Map(
      Object.entries(builtMetafile.outputs)
        .filter(([path]) => /^chunk-[a-z0-9]{8}\.js$/.test(basename(path)))
        .map(([path, output]) => [
          basename(path, '.js'),
          JSON.stringify({
            inputs: Object.keys(output.inputs).map(inputIdentity).toSorted(),
            // Dynamic-import wrappers can have no inputs. Keep their entry point separate from the input set:
            // flattening it would collide with the actual module chunk that contains just that source file.
            ...(output.entryPoint ? { entryPoint: inputIdentity(output.entryPoint) } : {})
          })
        ])
    )
  });
  const renamed = (text: string) => text.replace(/chunk-[a-z0-9]{8}/g, (name) => renames.get(name) ?? name);
  const outputs = builtOutputs.map(({ path, kind }) => ({ path: renamed(path), kind }));
  const metafile = JSON.parse(renamed(JSON.stringify(builtMetafile))) as BuildMetafile;

  return {
    buildResult: { outputs },
    outdir,
    files,
    tracker: analysis.tracker,
    metafile,
    bunBuildStartedAt,
    bunBuildFinishedAt
  };
};

// Module resolver is created per-build in createAnalyzePlugin

type ImportAnalyzer = (
  args: Pick<Bun.OnResolveArgs, 'path' | 'importer' | 'kind'>
) => Promise<{ path: string; external: true } | undefined>;

/**
 * Decides whether an import stays out of the bundle, and tracks what the importer depends on.
 *
 * The decisions come from `es/import-classification`, which the per-Lambda bundler uses too. Only
 * the recording is local: one split build serves many Lambdas, so every answer is attributed to the
 * importer that asked.
 */
const createImportAnalyzer = ({
  cwd,
  monorepoRoot,
  excludeDependencies,
  dependenciesToExcludeFromBundle,
  bundleAwsSdk,
  isLambda,
  nodeTarget,
  shouldIgnoreAllDeps,
  aliases,
  tracker,
  packageAnalysisCache
}: AnalyzePluginOptions): ImportAnalyzer => {
  // Create module resolver with loose resolution (mimics esbuild behavior)
  const moduleResolver = createModuleResolver({ cwd, monorepoRoot });

  return async (args) => {
    const leaveOut = (specifier: string) => {
      const resolution = { path: specifier, external: true } as const;
      tracker.externalImports.set(getImportKey(args), resolution);
      tracker.externalSpecifiers.add(args.path);
      return resolution;
    };
    const specifier = await getClassifiedSpecifier(args);
    if (specifier === undefined) return undefined;

    const moduleName = getModuleName(specifier);
    trackResolvedModule(tracker, args.importer, moduleName);

    const preResolution = classifyBeforeResolution({
      aliases,
      bundleAwsSdk,
      isLambda,
      moduleName,
      nodeTarget,
      specifier
    });
    if (preResolution.outcome === 'runtime-provided') return leaveOut(specifier);
    if (preResolution.outcome !== 'continue') return undefined;

    // Find module using loose resolution (handles nested node_modules)
    const modulePath = moduleResolver.findModulePath(moduleName, args.importer);

    const verdict = await classifyResolvedModule({
      dependenciesToExcludeFromBundle,
      excludeDependencies,
      ignoredModules: IGNORED_MODULES,
      modulePath,
      moduleName,
      shouldIgnoreAllDeps,
      importer: args.importer,
      importKind: args.kind,
      cache: packageAnalysisCache
    });
    trackDependencies(tracker, args.importer, verdict.externalDependencies);
    return verdict.outcome === 'external' ? leaveOut(specifier) : undefined;
  };
};

/** Imports that can name a package: everything but relative paths. */
const ANALYZED_IMPORT = /^[^.]/;

/** Source files are tracked from the metafile's inputs, not here. */
const createAnalyzePlugin = (analyzeImport: ImportAnalyzer): BunPlugin => ({
  name: 'stp-analyze-deps',
  setup(build) {
    build.onResolve({ filter: ANALYZED_IMPORT }, analyzeImport);
  }
});

/**
 * Leaves out of a second build of the same modules what `createAnalyzePlugin` left out of the first. Only those
 * specifiers reach JavaScript; asking about every import again took longer than the build itself.
 */
const createReplayPlugin = ({ externalImports, externalSpecifiers }: DependencyTracker): BunPlugin => ({
  name: 'stp-replay-external-imports',
  setup(build) {
    if (!externalSpecifiers.size) return;
    const specifiers = [...externalSpecifiers].map((specifier) => specifier.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
    build.onResolve({ filter: new RegExp(`^(?:${specifiers.join('|')})$`) }, (args) =>
      externalImports.get(getImportKey(args))
    );
  }
});

/**
 * Analyzes the imports of modules a first build never read, and tells whether one of them belongs outside the bundle.
 * Bun skips a module that a package without side effects only re-exports and nobody uses; the anchor can use it.
 */
const leavesOutUnseenImport = async ({
  metafile,
  seen,
  analyzeImport
}: {
  metafile: BuildMetafile;
  seen: BuildMetafile['inputs'];
  analyzeImport: ImportAnalyzer;
}) => {
  const resolutions = await Promise.all(
    Object.entries(metafile.inputs)
      .filter(([path]) => !(path in seen) && !isOwnCodeAnchorOutput(path))
      .flatMap(([path, { imports }]) =>
        imports.flatMap(({ original, kind }) =>
          original !== undefined && ANALYZED_IMPORT.test(original)
            ? [
                analyzeImport({
                  path: original,
                  importer: resolveBunOutputPath(process.cwd(), path),
                  kind: kind as Bun.ImportKind
                })
              ]
            : []
        )
      )
  );
  return resolutions.some((resolution) => resolution !== undefined);
};

/**
 * Windows-only path normalization, mirroring the es bundler's workaround. An import no other plugin
 * claims is resolved by Bun natively, and on Windows that resolution can hand the bundler a
 * backslash path that panics Bun 1.3.14 while formatting source maps. This plugin runs last, so
 * externalization decisions keep precedence; everything still bundled resolves through a
 * forward-slash real path.
 */
const createWindowsPathNormalizationPlugin = ({
  cwd,
  monorepoRoot
}: {
  cwd: string;
  monorepoRoot: string | null;
}): BunPlugin => ({
  name: 'stp-windows-path-normalization',
  setup(build) {
    if (process.platform !== 'win32') return;
    const moduleResolver = createModuleResolver({ cwd, monorepoRoot });

    /**
     * `Bun.resolveSync` answers specifiers Bun shims at runtime (node-fetch and friends) with the
     * bare specifier instead of a file path, while its bundler still resolves them to the real
     * package. This manual entry resolution is those modules' only forward-slash route.
     */
    const resolveEntryManually = (
      specifier: string,
      moduleName: string,
      importer: string | undefined,
      kind: Bun.ImportKind
    ) => {
      const moduleDirectory = moduleResolver.findModulePath(moduleName, importer);
      if (!moduleDirectory) return undefined;
      try {
        const subpath = specifier.slice(moduleName.length).replace(/^\//, '');
        if (subpath) {
          for (const extension of ['', '.js', '.mjs', '.cjs', '.ts', '.json']) {
            const candidate = join(moduleDirectory, subpath) + extension;
            if (existsSync(candidate) && statSync(candidate).isFile()) {
              return { path: realpathSync(candidate).replace(/\\/g, '/') };
            }
          }
          return undefined;
        }
        const packageJson = JSON.parse(readFileSync(join(moduleDirectory, 'package.json'), 'utf-8')) as {
          exports?: unknown;
          module?: string;
          main?: string;
        };
        const dotExport = (() => {
          const exportsField = packageJson.exports;
          if (typeof exportsField === 'string') return exportsField;
          if (!exportsField || typeof exportsField !== 'object') return undefined;
          const dot = (exportsField as Record<string, unknown>)['.'];
          if (typeof dot === 'string') return dot;
          if (!dot || typeof dot !== 'object') return undefined;
          const conditions = dot as Record<string, unknown>;
          for (const condition of packageEntryConditions(kind)) {
            const value = conditions[condition];
            if (typeof value === 'string') return value;
            if (value && typeof value === 'object') {
              const nested = (value as Record<string, unknown>).default;
              if (typeof nested === 'string') return nested;
            }
          }
          return undefined;
        })();
        // `module` names an ESM entry, so a `require()` call has to reach `main` first.
        const legacyEntries = isRequireImportKind(kind)
          ? [packageJson.main, packageJson.module]
          : [packageJson.module, packageJson.main];
        for (const entry of [dotExport, ...legacyEntries, 'index.js']) {
          if (!entry) continue;
          const candidate = join(moduleDirectory, entry);
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            return { path: realpathSync(candidate).replace(/\\/g, '/') };
          }
        }
      } catch {
        // Fall through to Bun's own diagnostics.
      }
      return undefined;
    };

    const normalize = (
      specifier: string,
      importer: string | undefined,
      resolveDir: string | undefined,
      kind: Bun.ImportKind
    ) => {
      try {
        // A `require()` call must keep CommonJS resolution: `Bun.resolveSync` would answer with the
        // package's ESM entry and turn `module.exports` into a namespace object at runtime.
        const requireResolved = isRequireImportKind(kind)
          ? resolveWithRequireCondition({ specifier, importer, resolveDir })
          : undefined;
        if (requireResolved) {
          return { path: realpathSync(requireResolved).replace(/\\/g, '/') };
        }
        const importerDirectory = resolveDir || (importer && isAbsolute(importer) ? dirname(importer) : cwd);
        const resolved = Bun.resolveSync(specifier, importerDirectory);
        if (isAbsolute(resolved)) {
          return { path: realpathSync(resolved).replace(/\\/g, '/') };
        }
      } catch {
        // Let Bun surface the unresolved import through its normal build diagnostics.
      }
      return undefined;
    };
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      // An absolute path, such as the own-code anchor's import of a package file, must name the module exactly as a
      // relative or bare import of the same file does. Bun's own resolution keeps backslashes, so the file would be
      // bundled twice under two paths.
      if (isAbsolute(args.path)) return normalize(args.path, args.importer, args.resolveDir, args.kind);
      if (args.path.startsWith('node:') || args.path === 'bun:ffi') return undefined;
      if (isNodeBuiltinImport(args.path)) return undefined;
      const moduleName = getModuleName(args.path);
      return (
        normalize(args.path, args.importer, args.resolveDir, args.kind) ??
        resolveEntryManually(args.path, moduleName, args.importer, args.kind)
      );
    });
    build.onResolve({ filter: /^\.\.?[\\/]/ }, (args) => {
      if (!args.importer) return undefined;
      return normalize(args.path, args.importer, args.resolveDir, args.kind);
    });
  }
});

/** Get the ESM compatibility banner for source maps */
const getSourceMapBanner = (bannerType: 'node_modules' | 'pre-compiled' | 'disabled'): string | undefined => {
  if (bannerType === 'disabled') return undefined;
  if (bannerType === 'pre-compiled') return ESM_SOURCE_MAP_BANNER;
  return undefined;
};

/** Build mapping from metafile relative paths to absolute paths on disk */
const buildMetafilePathMapping = (outputs: Array<{ path: string }>, sharedOutdir: string): Map<string, string> => {
  const mapping = new Map<string, string>();
  const normalizedOutdir = transformToUnixPath(sharedOutdir);

  for (const output of outputs) {
    const absolutePath = output.path;
    const normalizedAbsPath = transformToUnixPath(absolutePath);

    // Convert absolute path to the relative format used in metafile keys
    // e.g., "C:/Projects/.stp/shared/server/lambdas/auth.js" -> "./server/lambdas/auth.js"
    const relativePath = normalizedAbsPath.replace(normalizedOutdir, '').replace(/^\//, './');

    mapping.set(relativePath, absolutePath);

    // Also add without leading ./ for flexibility
    if (relativePath.startsWith('./')) {
      mapping.set(relativePath.slice(2), absolutePath);
    }
  }

  return mapping;
};

/** Bun may prefix otherwise equivalent metafile keys with one or more `./` segments. */
const resolveMetafileOutputPath = (mapping: Map<string, string>, metafilePath: string): string | undefined =>
  mapping.get(metafilePath) ?? mapping.get(posix.normalize(transformToUnixPath(metafilePath)));

/** The shared chunks and the emitted assets among the build outputs. */
const categorizeOutputFiles = (
  outputs: Array<{ path: string; kind?: string | undefined }>
): { chunkFiles: string[]; assetFiles: string[] } => {
  const chunkFiles: string[] = [];
  const assetFiles: string[] = [];

  for (const output of outputs) {
    const outputPath = output.path;
    if (output.kind === 'asset') {
      assetFiles.push(outputPath);
    } else if (outputPath.includes('chunks/') || outputPath.includes('chunks\\')) {
      chunkFiles.push(outputPath);
    }
  }

  return { chunkFiles, assetFiles };
};

/** Find all chunks required by an output (direct + transitive) using metafile */
export const findAllChunksFromMetafile = (outputPath: string, metafile: BuildMetafile): Set<string> => {
  const allChunks = new Set<string>();
  const toProcess = [outputPath];
  const processed = new Set<string>();

  for (let current = toProcess.pop(); current !== undefined; current = toProcess.pop()) {
    if (processed.has(current)) continue;
    processed.add(current);

    const outputMeta = metafile.outputs[current];
    if (!outputMeta) continue;

    for (const imp of outputMeta.imports) {
      // Normalize path for comparison (handle both / and \)
      const normalizedPath = transformToUnixPath(imp.path);
      if (normalizedPath.includes('chunk-') && normalizedPath.endsWith('.js')) {
        // Find the full output path that matches this import
        const fullChunkPath = Object.keys(metafile.outputs).find((outPath) => {
          const normalizedOutPath = transformToUnixPath(outPath);
          // A hash ending in "a" must not match the unrelated entrypoint a.js.
          return basename(normalizedPath) === basename(normalizedOutPath);
        });
        if (fullChunkPath && !allChunks.has(fullChunkPath)) {
          allChunks.add(fullChunkPath);
          toProcess.push(fullChunkPath);
        }
      }
    }
  }

  return allChunks;
};

/** Where metafile paths are resolved from: Bun's working directory, under that platform's path rules. */
type MetafilePathContext = { platform: NodeJS.Platform; workingDirectory: string };

const hostMetafilePathContext = (): MetafilePathContext => ({
  platform: process.platform,
  workingDirectory: process.cwd()
});

/**
 * On Windows, Bun records a file on another drive than its working directory as `..` segments up to the root followed by
 * the file's own absolute path, such as `../../C:/app/src/handler.ts`. Resolving that against the working directory
 * would put it under the working directory's drive (`D:/C:/app/…`), so the climb is dropped instead.
 */
const OTHER_DRIVE_CLIMB = /^(?:\.\.\/)+(?=[a-z]:\/)/i;

/** Bun records metafile entrypoints relative to the process working directory, even when its build root differs. */
export const canonicalizeEntrypointPath = (
  path: string,
  { platform, workingDirectory }: MetafilePathContext = hostMetafilePathContext()
): string => {
  const paths = platform === 'win32' ? win32 : posix;
  const target = platform === 'win32' ? transformToUnixPath(path).replace(OTHER_DRIVE_CLIMB, '') : path;
  const absolutePath = paths.isAbsolute(target) ? paths.resolve(target) : paths.resolve(workingDirectory, target);
  const canonicalPath = existsSync(absolutePath) ? realpathSync(absolutePath) : absolutePath;
  const normalizedPath = transformToUnixPath(canonicalPath);
  return platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath;
};

/** The emitted entry file of each source entry, keyed by `canonicalizeEntrypointPath` of the entry Bun recorded. */
export const mapEntryPointsToOutputs = (
  metafile: BuildMetafile,
  context: MetafilePathContext = hostMetafilePathContext()
): Map<string, string> => {
  const entryPointToOutput = new Map<string, string>();
  for (const [outputPath, { entryPoint }] of Object.entries(metafile.outputs)) {
    if (entryPoint) entryPointToOutput.set(canonicalizeEntrypointPath(entryPoint, context), outputPath);
  }
  return entryPointToOutput;
};

const collectOutputInputPaths = ({
  outputPath,
  chunkPaths,
  metafile
}: {
  outputPath: string;
  chunkPaths: Set<string>;
  metafile: BuildMetafile;
}): Set<string> => {
  const inputPaths = new Set<string>();
  for (const emittedPath of [outputPath, ...chunkPaths]) {
    for (const inputPath of Object.keys(metafile.outputs[emittedPath]?.inputs ?? {})) {
      inputPaths.add(inputPath);
    }
  }
  return inputPaths;
};

const getTrackedDependenciesForInputs = (
  tracker: DependencyTracker,
  inputPaths: string[]
): ResolvedPackageDependency[] => {
  const dependencies = inputPaths.flatMap((path) => tracker.dependenciesByImporter.get(path) ?? []);
  const seen = new Set<string>();
  return dependencies.filter((dependency) => {
    // An optional-peer copy must not hide the same package needed outright; the optional one may be filtered out later.
    const identity = [
      dependency.name,
      dependency.version,
      dependency.note ?? '',
      dependency.path,
      Boolean(dependency.optionalPeer)
    ].join('\0');
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
};

const getTrackedModulesForInputs = (tracker: DependencyTracker, inputPaths: string[]): string[] =>
  Array.from(new Set(inputPaths.flatMap((path) => Array.from(tracker.resolvedModulesByImporter.get(path) ?? []))));

/**
 * Chooses the emitted file assets each function needs. Every reference to an asset reads `/var/task/<asset>`, even from
 * a chunk that later moves into a layer, so a function needs the assets named in its entry or in any chunk it loads.
 * An asset that no emitted JavaScript names has no known user, so it goes to every function, as it always has.
 */
const createAssetAttribution = (assetFiles: string[], javascriptFiles: Map<string, EmittedJavaScript>) => {
  const referencedBy = new Map(assetFiles.map((asset) => [asset, new Set<string>()]));
  for (const [asset, users] of referencedBy) {
    for (const [path, { code }] of javascriptFiles) if (code.includes(basename(asset))) users.add(path);
  }
  return (closure: string[]) =>
    [...referencedBy]
      .filter(([, users]) => users.size === 0 || closure.some((file) => users.has(file)))
      .map(([asset]) => asset);
};

/** One function's part of the build, before its package is written. */
type FunctionBuild = Omit<LambdaSplitOutput, 'entryFile' | 'files'> & {
  distFolderPath: string;
  /** Its emitted entry, the chunks it loads and the assets they name, by their paths in the shared outdir. */
  entryPath: string;
  chunkPaths: string[];
  assetPaths: string[];
};

/** What each function consists of and depends on, from the metafile and the imports the build recorded. */
const analyzeFunctions = async ({
  entrypoints,
  projectRoot,
  packageAnalysisCache,
  metafile,
  tracker,
  assetsFor,
  metafileToAbsolutePath,
  createPackagingError
}: {
  entrypoints: BuildSplitBundleOptions['entrypoints'];
  /** The project the functions belong to, whose manifests say what it depends on in production. */
  projectRoot: string;
  packageAnalysisCache: PackageAnalysisCache;
  metafile: BuildMetafile;
  tracker: DependencyTracker;
  assetsFor: (closure: string[]) => string[];
  metafileToAbsolutePath: Map<string, string>;
  createPackagingError: BuildSplitBundleOptions['createPackagingError'];
}): Promise<{ functions: FunctionBuild[]; chunkUsageMap: Map<string, Set<string>> }> => {
  const chunkUsageMap = new Map<string, Set<string>>();

  const entryPointToOutput = mapEntryPointsToOutputs(metafile);

  // Process all lambdas in parallel. They keep the entrypoints' order, not the order in which functions finish.
  const functions = await Promise.all(
    entrypoints.map(async ({ name, entryfilePath, distFolderPath }): Promise<FunctionBuild> => {
      // Find output file for this entrypoint using metafile's entryPoint field
      const normalizedEntryPath = canonicalizeEntrypointPath(entryfilePath);
      const outputPath = entryPointToOutput.get(normalizedEntryPath);

      if (!outputPath) {
        throw createPackagingError({
          message: `Could not find output for lambda: ${name}.\nEntry: ${normalizedEntryPath}\nAvailable entries: ${Array.from(entryPointToOutput.keys()).join(', ')}`
        });
      }

      // Find all required chunks using metafile (no file reading needed!)
      const allRequiredChunks = findAllChunksFromMetafile(outputPath, metafile);
      const inputPaths = collectOutputInputPaths({ outputPath, chunkPaths: allRequiredChunks, metafile });

      // Track chunk usage for layer analysis
      for (const chunk of allRequiredChunks) {
        chunkUsageMap.set(chunk, (chunkUsageMap.get(chunk) ?? new Set()).add(name));
      }

      // Convert metafile relative paths to absolute paths for file operations
      const entryPath = resolveMetafileOutputPath(metafileToAbsolutePath, outputPath);
      if (!entryPath) {
        throw createPackagingError({
          message: `Could not resolve absolute path for: ${outputPath}`
        });
      }
      const chunkPaths = Array.from(allRequiredChunks, (path) =>
        resolveMetafileOutputPath(metafileToAbsolutePath, path)
      ).filter((path) => path !== undefined);

      // A shared chunk can contribute thousands of inputs to every function.
      const canonicalInputs = Array.from(inputPaths, tracker.canonicalize);
      const sourceFiles = Array.from(inputPaths)
        .filter((inputPath) => !transformToUnixPath(inputPath).includes('/node_modules/'))
        .map((path) => ({ path }));
      const trackedDependencies = getTrackedDependenciesForInputs(tracker, canonicalInputs);
      // Only packages beside the bundle depend on what a production install contains.
      const productionDependencies = trackedDependencies.length
        ? await getProductionDependencies({
            projectRoot,
            sourcePaths: sourceFiles.map(({ path }) => tracker.canonicalize(path)),
            cache: packageAnalysisCache
          })
        : new Set<string>();
      return {
        name,
        distFolderPath,
        entryPath,
        chunkPaths,
        assetPaths: assetsFor([entryPath, ...chunkPaths]),
        sourceFiles,
        externalDependencies: trackedDependencies.filter(
          (dependency) => !dependency.optionalPeer || productionDependencies.has(dependency.name)
        ),
        productionDependencies: [...productionDependencies].toSorted(),
        resolvedModules: getTrackedModulesForInputs(tracker, canonicalInputs)
      };
    })
  );

  return { functions, chunkUsageMap };
};

/** `file` with `edits` applied, as a package ships it. */
const toPackagedJavaScript = (file: EmittedJavaScript, edits: TextEdit[]): PackagedChunk => {
  const { code, sourceMap } = editJavaScript(file, edits);
  assertOnlyLayerChunkImportsAbsolute(code);
  return { code, ...(sourceMap && { sourceMap: JSON.stringify(sourceMap) }) };
};

/** The file the build emitted as `name`, which its own output names. */
const getEmitted = <File>(files: Map<string, File>, name: string) => {
  const file = files.get(name);
  if (!file) throw new Error(`The split build emitted no ${name}.`);
  return file;
};

/** Writes every function's package once: its entry, the chunks that are not in a layer, its assets and Prisma engine. */
const writeFunctionPackages = async ({
  functions,
  files,
  layeredChunkNames,
  cwd,
  architecture,
  createPackagingError
}: {
  functions: FunctionBuild[];
  files: Map<string, EmittedJavaScript>;
  layeredChunkNames: Set<string>;
  cwd: string;
  architecture: 'x64' | 'arm64';
  createPackagingError: BuildSplitBundleOptions['createPackagingError'];
}): Promise<{ chunks: Map<string, PackagedChunk>; lambdaOutputs: Map<string, LambdaSplitOutput> }> => {
  // Every consumer needs the same chunk and map, so both are prepared once per build.
  const chunks = new Map(
    [...new Set(functions.flatMap(({ chunkPaths }) => chunkPaths))].map((path) => {
      const file = getEmitted(files, path);
      return [
        basename(path),
        toPackagedJavaScript(file, getChunkImportEdits(file.code, getChunkPrefixFor(layeredChunkNames, './')))
      ];
    })
  );
  const outputs = await Promise.all(
    functions.map(
      async ({ distFolderPath, entryPath, chunkPaths, assetPaths, ...rest }): Promise<[string, LambdaSplitOutput]> => {
        const entryFile = join(distFolderPath, 'index.js');
        const chunksDirectory = join(distFolderPath, 'chunks');
        const localChunks = chunkPaths.map((path) => basename(path)).filter((name) => !layeredChunkNames.has(name));
        // Rebuilding into the same invocation path must not retain chunks or source maps from an earlier graph.
        await emptyDir(distFolderPath);
        await ensureDir(chunksDirectory);

        // The entry imports its chunks from the function's own `chunks/` or the layer mount, exports its handler as
        // default too, and names its map after its new name.
        const entry = getEmitted(files, entryPath);
        const entryEdits = [
          ...getChunkImportEdits(entry.code, getChunkPrefixFor(layeredChunkNames, './chunks/')),
          ...[getDefaultExportEdit(entry.code), getSourceMappingUrlEdit(entry, 'index.js.map')].filter(
            (edit) => edit !== null
          )
        ];
        await Promise.all([
          writeJavaScript(entryFile, toPackagedJavaScript(entry, entryEdits)),
          ...localChunks.map((name) => writeJavaScript(join(chunksDirectory, name), getEmitted(chunks, name))),
          ...assetPaths.map((path) => copy(path, join(distFolderPath, basename(path)))),
          // Create package.json for ESM
          outputJSON(join(distFolderPath, 'package.json'), { type: 'module' })
        ]);

        /*
         * Prisma's query engine is a binary no import reaches: the client loads it by path at run time, so
         * the bundler never sees it and it is not in this Lambda's package. The per-Lambda buildpack copies
         * it in after bundling; a split build has to do the same, or the function deploys and then fails its
         * first invocation with "Query engine not found".
         */
        if (rest.resolvedModules.some((module) => module.startsWith('@prisma/'))) {
          await resolvePrisma({
            distFolderPath,
            workingDir: cwd,
            workloadName: rest.name,
            // Split output is a Lambda package, and Lambda runs on Amazon Linux with glibc.
            isAlpine: false,
            isLambda: true,
            architecture,
            createPackagingError: (details) => createPackagingError(details)
          });
        }
        return [
          rest.name,
          {
            ...rest,
            entryFile,
            files: [
              entryFile,
              ...localChunks.map((name) => join(chunksDirectory, name)),
              ...assetPaths.map((path) => join(distFolderPath, basename(path)))
            ]
          }
        ];
      }
    )
  );
  return { chunks, lambdaOutputs: new Map(outputs) };
};

/** Whose code a chunk holds, by its inputs. */
const getChunkCode = (inputs: string[]): ChunkUsageAnalysis['code'] => {
  const own = inputs.some(isOwnSourcePath);
  const packages = inputs.some(isInstalledPackagePath);
  return own && packages ? 'mixed' : own ? 'own' : 'packages';
};

/** Each chunk's users, size and imports. A chunk weighs its emitted code and its map with `sourcesContent`. */
const buildChunkAnalysisFromMetafile = (
  metafile: BuildMetafile,
  chunkUsageMap: Map<string, Set<string>>,
  metafileToAbsolutePath: Map<string, string>,
  files: Map<string, EmittedJavaScript>
): ChunkUsageAnalysis[] => {
  const analysis: ChunkUsageAnalysis[] = [];

  for (const [relativeChunkPath, lambdaNames] of chunkUsageMap) {
    const chunkMeta = metafile.outputs[relativeChunkPath];
    if (!chunkMeta) continue;

    // Convert to absolute path for file operations
    const absoluteChunkPath = resolveMetafileOutputPath(metafileToAbsolutePath, relativeChunkPath) ?? relativeChunkPath;

    const chunkName = basename(relativeChunkPath);
    const sizeBytes = chunkMeta.bytes + (files.get(absoluteChunkPath)?.sourceMapBytes ?? 0);
    const usedByLambdas = Array.from(lambdaNames);
    const usageCount = usedByLambdas.length;
    const deduplicationValue = sizeBytes * (usageCount - 1);

    // Get chunk dependencies directly from metafile imports
    const dependsOn = chunkMeta.imports
      .filter((imp) => imp.path.includes('chunk-') && imp.path.endsWith('.js'))
      .map((imp) => basename(imp.path));

    analysis.push({
      chunkName,
      sizeBytes,
      usedByLambdas,
      usageCount,
      deduplicationValue,
      dependsOn,
      code: getChunkCode(Object.keys(chunkMeta.inputs))
    });
  }

  // Sort by deduplication value (highest first) - best candidates for layers
  analysis.sort((a, b) => b.deduplicationValue - a.deduplicationValue);

  return analysis;
};
