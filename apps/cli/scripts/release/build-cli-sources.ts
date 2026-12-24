import { isWindowsPlatform, type SupportedPlatform } from '@utils/platform';
import { type BunPlugin, Glob } from 'bun';
import { randomUUID } from 'node:crypto';
import { arch, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import {
  COMPLETIONS_SCRIPTS_PATH,
  CONFIG_SCHEMA_PATH,
  DIST_FOLDER_PATH,
  INIT_WIZARD_BUNDLE_SOURCE_PATH,
  LAMBDA_TRACING_RUNTIME_FILE_NAME,
  LAMBDA_TRACING_RUNTIME_SOURCE_PATH,
  LLM_DOCS_FOLDER_PATH,
  SCRIPTS_ASSETS_PATH,
  SOURCE_MAP_INSTALL_FILE_NAME,
  BRIDGE_FILES_FOLDER_NAME,
  BRIDGE_FILES_SOURCE_PATH
} from 'src/config/project-paths';
import { buildEsCode } from '@stacktape/packaging/bundlers/es';
import { getPlatform } from '@utils/bin-executable';
import { downloadFile } from '@utils/download-file';
import { errorTrackingChunkIdOf } from '@utils/error-tracking-chunks';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { createCliPackagingError } from '@domain-services/packaging-manager/errors';
import { localBuildTsConfigPath } from '@utils/misc';
import { createStacktapeOpenTuiBuildPlugin } from '@scripts/support/opentui-loader';
import { createCloudFormationSpecBuildPlugin } from '@scripts/support/cloudformation-spec-loader';
import { createSingleCopyPlugin } from '@scripts/support/single-copy-plugin';
import { archiveItem, extractTgzArchive } from '@utils/zip';
import {
  chmod,
  copy,
  ensureDir,
  mkdirSync,
  mkdtemp,
  outputFile,
  pathExists,
  readdir,
  readFile,
  readJsonSync,
  realpath,
  remove,
  writeFileSync,
  writeJson
} from 'fs-extra';
import {
  createBashCompletionScript,
  createPowershellCompletionScript,
  createZshCompletionScript
} from '../generate-completions';

// import { generateAllStarterProjects } from './generate-starter-project';

export const ALL_SUPPORTED_PLATFORMS: SupportedPlatform[] = [
  'win',
  'win-arm',
  'linux',
  'macos',
  'macos-arm',
  'alpine',
  'linux-arm'
];

export const buildEsbuildRegister = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Copying esbuild-register...');
  const esbuildRegisterDistFolderPath = join(distFolderPath, 'esbuild', 'esbuild-register.js');
  await buildEsCode({
    createPackagingError: createCliPackagingError,
    rawCode: 'require("esbuild-register/dist/node").register();',
    distPath: esbuildRegisterDistFolderPath,
    externals: [],
    sourceMaps: 'disabled',
    sourceMapBannerType: 'disabled',
    tsConfigPath: localBuildTsConfigPath,
    minify: true,
    nodeTarget: '18',
    cwd: process.cwd()
  });
  logSuccess('esbuild-register copied successfully.');
};

const BINARY_FOLDER_NAMES: { [_platform in SupportedPlatform]: string } = {
  win: 'windows',
  'win-arm': 'windows-arm',
  macos: 'macos',
  linux: 'linux',
  'macos-arm': 'macos-arm',
  alpine: 'alpine',
  'linux-arm': 'linux-arm'
};

const ESBUILD_BINARY_PACKAGE_NAMES: { [_platform in SupportedPlatform]: string } = {
  win: '@esbuild/win32-x64',
  'win-arm': '@esbuild/win32-arm64',
  macos: '@esbuild/darwin-x64',
  linux: '@esbuild/linux-x64',
  'macos-arm': '@esbuild/darwin-arm64',
  alpine: '@esbuild/linux-x64',
  'linux-arm': '@esbuild/linux-arm64'
};
const ESBUILD_BINARY_FILE_LOCATIONS: { [_platform in SupportedPlatform]: string[] } = {
  win: ['esbuild.exe'],
  'win-arm': ['esbuild.exe'],
  macos: ['bin', 'esbuild'],
  linux: ['bin', 'esbuild'],
  'macos-arm': ['bin', 'esbuild'],
  alpine: ['bin', 'esbuild'],
  'linux-arm': ['bin', 'esbuild']
};

// File patterns that should have executable permissions in archives
export const EXECUTABLE_FILE_PATTERNS = [
  'stacktape',
  'stacktape.exe',
  'helper-lambdas/stacktape-supervisor',
  // The Session Manager plugin that only the Windows archives ship.
  '*/smp.exe',
  '*/exec',
  '*/exec.exe'
];

export const generateLambdaTracingRuntime = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Generating the Lambda tracing runtime...');
  await buildEsCode({
    createPackagingError: createCliPackagingError,
    sourcePath: LAMBDA_TRACING_RUNTIME_SOURCE_PATH,
    distPath: join(distFolderPath, LAMBDA_TRACING_RUNTIME_FILE_NAME),
    outputModuleFormat: 'esm',
    externals: [],
    sourceMaps: 'disabled',
    sourceMapBannerType: 'disabled',
    tsConfigPath: localBuildTsConfigPath,
    minify: true,
    nodeTarget: '18.18',
    cwd: process.cwd()
  });
  logSuccess('Lambda tracing runtime generated successfully.');
};

export const generateSourceMapInstall = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Generating source map install file...');
  await buildEsCode({
    createPackagingError: createCliPackagingError,
    rawCode: 'require("source-map-support").install({ environment: "node", handleUncaughtExceptions: false });',
    distPath: join(distFolderPath, SOURCE_MAP_INSTALL_FILE_NAME),
    externals: ['path'],
    excludeDependencies: ['path'],
    sourceMaps: 'disabled',
    sourceMapBannerType: 'disabled',
    tsConfigPath: localBuildTsConfigPath,
    nodeTarget: '18.18',
    cwd: process.cwd()
  });

  logSuccess('Source map install file generated successfully.');
};

// Every target embeds one native library. The Linux targets name their libc because OpenTUI picks the library with
// `OPENTUI_LIBC`, which the build sets to a constant (`getReleaseBundleOptions`), so the other libc's library is left out.
export const OPENTUI_PLATFORM_IDENTIFIERS: { [_platform in SupportedPlatform]: string[] } = {
  win: ['win32-x64'],
  'win-arm': ['win32-arm64'],
  macos: ['darwin-x64'],
  'macos-arm': ['darwin-arm64'],
  linux: ['linux-x64'],
  alpine: ['linux-x64-musl'],
  'linux-arm': ['linux-arm64']
};

export const BUN_COMPILE_TARGETS: { [_platform in SupportedPlatform]: Bun.Build.CompileTarget } = {
  win: 'bun-windows-x64',
  'win-arm': 'bun-windows-arm64',
  macos: 'bun-darwin-x64',
  'macos-arm': 'bun-darwin-arm64',
  linux: 'bun-linux-x64',
  'linux-arm': 'bun-linux-arm64',
  alpine: 'bun-linux-x64-baseline-musl'
};

/**
 * The bundler resolves @opentui/core's native package from node_modules/@opentui. When cross-compiling, the
 * target platform's package is not installed at all (installers skip packages filtered by os/cpu), so it is
 * downloaded from npm. Building for the current platform reuses what is already installed.
 */
const ensureOpenTuiPlatformPackage = async (platformId: string) => {
  const scopedName = `core-${platformId}`;
  const corePackageDir = join(process.cwd(), 'node_modules', '@opentui', 'core');
  const packageDir = join(process.cwd(), 'node_modules', '@opentui', scopedName);

  if (await pathExists(join(packageDir, 'package.json'))) return;

  // Building for the current platform needs no download: its package is installed, just not at the path above,
  // because pnpm keeps a package's dependencies next to the package itself rather than at the project root.
  const installedPath = join(await realpath(corePackageDir), '..', scopedName);
  if (await pathExists(join(installedPath, 'package.json'))) {
    // pnpm represents this dependency as a relative symlink inside its virtual store. Copying the symlink to the
    // workspace root preserves a target that is only valid at the old depth, so copy the resolved package contents.
    await remove(packageDir);
    await copy(await realpath(installedPath), packageDir, { dereference: true });
    return;
  }

  const coreVersion = readJsonSync(join(corePackageDir, 'package.json')).version;
  const tarballUrl = `https://registry.npmjs.org/@opentui/${scopedName}/-/${scopedName}-${coreVersion}.tgz`;

  logInfo(`Downloading @opentui/${scopedName}@${coreVersion} for cross-compilation...`);

  const response = await fetch(tarballUrl);
  if (!response.ok) throw new Error(`Failed to download ${tarballUrl}: ${response.status}`);

  const tgzBuffer = Buffer.from(await response.arrayBuffer());

  // Extract using tar.t to read entries, then write files manually
  // (tar.x has issues writing small files on some platforms)
  const { Readable } = await import('node:stream');
  const { createGunzip } = await import('node:zlib');
  const tar = await import('tar');

  await remove(packageDir);
  await ensureDir(packageDir);

  await new Promise<void>((resolve, reject) => {
    const parser = new tar.Parser();
    parser.on('entry', (entry: { path: string; on: (event: string, cb: (chunk?: Buffer) => void) => void }) => {
      // Strip leading "package/" prefix from npm tarball paths
      const relativePath = entry.path.replace(/^package\//, '');
      if (!relativePath) {
        entry.on('data', () => {});
        return;
      }
      const chunks: Buffer[] = [];
      entry.on('data', (chunk: Buffer) => chunks.push(chunk));
      entry.on('end', () => {
        const destPath = join(packageDir, relativePath);
        mkdirSync(join(destPath, '..'), { recursive: true });
        writeFileSync(destPath, Buffer.concat(chunks));
      });
    });
    parser.on('end', resolve);
    parser.on('error', reject);
    Readable.from(tgzBuffer).pipe(createGunzip()).pipe(parser);
  });

  logSuccess(`Installed @opentui/${scopedName}@${coreVersion}.`);
};

const ensureOpenTuiPlatformPackages = async (platform: SupportedPlatform) => {
  await Promise.all(OPENTUI_PLATFORM_IDENTIFIERS[platform].map(ensureOpenTuiPlatformPackage));
};

const ELF_LOADED_SEGMENT = 1;

/**
 * Drops everything the dynamic loader does not read from a 64-bit little-endian ELF library: the debug information, the
 * full symbol table and the section headers that describe them. The loader finds code, data and exported symbols
 * through the program headers, so the file can end where the last loaded segment ends. Works for every architecture,
 * unlike the build host's own `strip`.
 */
export const keepLoadedElfSegments = (library: Buffer) => {
  if (library.toString('latin1', 0, 6) !== '\x7fELF\x02\x01') {
    throw new Error('Expected a 64-bit little-endian ELF library.');
  }
  const programHeadersOffset = Number(library.readBigUInt64LE(0x20));
  const programHeaderSize = library.readUInt16LE(0x36);
  const programHeaderCount = library.readUInt16LE(0x38);
  let end = programHeadersOffset + programHeaderSize * programHeaderCount;
  for (let index = 0; index < programHeaderCount; index += 1) {
    const header = programHeadersOffset + programHeaderSize * index;
    if (library.readUInt32LE(header) === ELF_LOADED_SEGMENT) {
      end = Math.max(end, Number(library.readBigUInt64LE(header + 0x08) + library.readBigUInt64LE(header + 0x20)));
    }
  }
  const loaded = Buffer.from(library.subarray(0, end));
  // The section header table is gone, so its offset, entry count and name index become zero.
  loaded.fill(0, 0x28, 0x30);
  loaded.writeUInt16LE(0, 0x3c);
  loaded.writeUInt16LE(0, 0x3e);
  return loaded;
};

/**
 * OpenTUI's Linux libraries are 26 MB each, three quarters of it debug information. The executables embed copies
 * without it. The files in node_modules are not modified, and the lockfile-pinned packages keep the debug information
 * for native crash diagnosis. The macOS and Windows libraries carry none.
 */
const createOpenTuiDebugStripPlugin = (): BunPlugin => ({
  name: 'stacktape-opentui-strip-debug',
  setup(build) {
    build.onLoad({ filter: /[\\/]@opentui[\\/]core-linux-[^\\/]+[\\/]libopentui\.so$/ }, async ({ path }) => ({
      contents: keepLoadedElfSegments(await readFile(path)),
      loader: 'file'
    }));
  }
});

/**
 * Leaves out OpenTUI's syntax highlighting: its Tree-sitter grammars and highlighting queries, the Tree-sitter runtime
 * and its worker, 3.7 MB together. OpenTUI loads them only for its `<code>`, `<markdown>` and `<diff>` elements, which
 * the CLI does not use. Its modules still import the files at startup, so each becomes an empty one.
 */
const createOpenTuiParserRemovalPlugin = (): BunPlugin => ({
  name: 'stacktape-opentui-parser-removal',
  setup(build) {
    build.onLoad(
      {
        filter:
          /[\\/](?:@opentui[\\/]core[\\/](?:assets[\\/].+\.(?:wasm|scm)|parser\.worker\.js)|web-tree-sitter[\\/]tree-sitter\.wasm)$/
      },
      () => ({ contents: '', loader: 'file' })
    );
  }
});

/**
 * Bundler settings of the executable released for `platform`, apart from its compile target and output file.
 * `analyze:bundle` builds with the same settings so the graph it attributes is the one the release ships.
 */
export const getReleaseBundleOptions = ({
  debug,
  platform,
  version,
  errorTrackingChunkId
}: {
  debug?: boolean;
  platform: SupportedPlatform;
  version?: string;
  /** Identifies the executable's source maps in PostHog (`writeErrorTrackingSourceMaps`). */
  errorTrackingChunkId?: string;
}) => ({
  entrypoints: [join(process.cwd(), 'src', 'entrypoints', 'compiled-cli.ts')],
  // Every dynamic `import()` becomes a file of its own inside the executable, which reads and decodes only the files a
  // command loads. As one file, 51 MB of JavaScript with its bytecode was prepared before the first line ran: 47 ms and
  // 50 MB of memory for every command.
  format: 'esm' as const,
  splitting: true,
  // A compiled executable can emit a separate `compiled-cli.js.map`. It is useful while debugging, but shipping it
  // added more than 70 MB to every installed release.
  sourcemap: debug ? ('external' as const) : ('none' as const),
  // Production executables do not ship their >70 MB source map. Minify syntax and whitespace while retaining
  // identifiers so PostHog exception grouping and stack traces still contain useful function/class names.
  minify: debug ? false : { whitespace: true, syntax: true, identifiers: false },
  plugins: [
    createStacktapeOpenTuiBuildPlugin(),
    createCloudFormationSpecBuildPlugin(),
    createSingleCopyPlugin(),
    createOpenTuiParserRemovalPlugin(),
    createOpenTuiDebugStripPlugin()
  ],
  tsconfig: localBuildTsConfigPath,
  define: {
    STACKTAPE_VERSION: JSON.stringify(version || 'dev'),
    STACKTAPE_ERROR_TRACKING_CHUNK_ID: JSON.stringify(errorTrackingChunkId || ''),
    'process.env.OPENTUI_LIBC': JSON.stringify(platform === 'alpine' ? 'musl' : 'glibc')
  }
});

/**
 * The part of Bun left out of the executable: the opt-in HTTP/3 client, 0.3 MB of each archive. Customers'
 * configurations and hook scripts run inside the executable (`script-file-runner.ts`) and a call into a removed part
 * throws, so everything else a script could call stays, such as `bun:test` (0.7 MB), whose `expect` a check after a
 * deployment may use, `node:sqlite` and `node:inspector`.
 */
const UNUSED_BUN_FEATURES: Bun.Build.TrimFeature[] = ['http3'];

/**
 * Release targets whose executable carries Bun bytecode, at nesting depth 1. Bun generates it on the build host, and
 * a target that cannot use it silently parses the source instead, so a target joins only after its cross-built
 * archive ran on its own host (`qualify-bytecode.ts`): identical behavior, and `--version` and `--help` in a quarter
 * to a third of the time. Linux x64 was qualified on its host (Wave 1D), Alpine x64 in an `alpine:3.22` container and
 * Windows x64 natively through WSL interop (Wave 1H). macOS x64 (`macos-15-intel`), macOS arm64 (`macos-15`) and
 * Linux arm64 (`ubuntu-24.04-arm`) were qualified by the release workflow's `bytecode_qualification` run 36174122384
 * on 2026-09-25: 22/22 checks each and `--version` in 0.23-0.25 of the time. Linux arm64's depth-1 archive measured
 * 89.6 MiB against its 90 MiB gate; strip its arm64 OpenTUI libraries if that gate trips. Windows arm64
 * (`windows-11-arm`) was qualified by `bytecode_qualification` run 38414606180 on 2026-10-13: 20/20 checks, `--version`
 * in 0.24 of the time and a 71.5 MiB depth-1 archive.
 */
const BYTECODE_PLATFORMS: SupportedPlatform[] = [
  'linux',
  'alpine',
  'win',
  'win-arm',
  'macos',
  'macos-arm',
  'linux-arm'
];

/** The code of every file in an executable: Bun stores each as text that starts with `// @bun` and ends with a NUL. */
const readEmbeddedCode = async (executablePath: string) => {
  const executable = await readFile(executablePath);
  const files: string[] = [];
  let start = executable.indexOf('// @bun');
  while (start !== -1) {
    const end = executable.indexOf(0, start);
    files.push(executable.toString('utf8', start, end));
    start = executable.indexOf('// @bun', end);
  }
  return files;
};

/**
 * Writes the executable's code files and source maps for upload to PostHog error tracking, which then shows CLI
 * exceptions with TypeScript files and lines. The maps are never shipped (see `sourcemap` above), and Bun embeds them in
 * any executable built with them, so a second build of the same code produces them. That build may only append its
 * `debugId` comment to each file. The code of every map is therefore looked up in the released executable, and the
 * release fails when it is not there, because the map would describe other code.
 *
 * Both builds define the same `errorTrackingChunkId`. Each file's own ID is derived from it (`errorTrackingChunkIdOf`),
 * here and by the CLI at runtime (`utils/telemetry.ts`), and replaces Bun's debug ID in the written pair, which
 * `posthog-cli sourcemap upload` uses as the chunk ID.
 */
const writeErrorTrackingSourceMaps = async ({
  options,
  compileTarget,
  releasedExecutablePath,
  chunkId,
  directory
}: {
  options: ReturnType<typeof getReleaseBundleOptions>;
  compileTarget: Bun.Build.CompileTarget;
  releasedExecutablePath: string;
  chunkId: string;
  directory: string;
}) => {
  const workDirectory = await mkdtemp(join(tmpdir(), 'stacktape-error-tracking-map-'));
  try {
    const mappedExecutablePath = join(workDirectory, basename(releasedExecutablePath));
    const result = await Bun.build({
      ...options,
      sourcemap: 'external',
      compile: {
        target: compileTarget,
        outfile: mappedExecutablePath,
        autoloadTsconfig: true,
        autoloadPackageJson: true
      },
      throw: false
    });
    const sourceMaps = result.outputs.filter(({ kind }) => kind === 'sourcemap');
    if (!result.success || !sourceMaps.length) {
      throw new Error(`Failed to build the error-tracking source maps:\n${result.logs.map(String).join('\n')}`);
    }
    const releasedCode = new Set(await readEmbeddedCode(releasedExecutablePath));
    const mappedCode = new Map(
      (await readEmbeddedCode(mappedExecutablePath)).map((file) => {
        const [code, debugId] = file.split(/\n\/\/# debugId=([0-9A-F]+)\n$/);
        return [debugId, code];
      })
    );
    await ensureDir(directory);
    await Promise.all(
      sourceMaps.map(async (sourceMap) => {
        const mapFileName = basename(sourceMap.path);
        const fileName = mapFileName.replace(/\.map$/, '');
        const map = JSON.parse(await sourceMap.text());
        const code = mappedCode.get(map.debugId);
        if (!code || !releasedCode.has(code)) {
          throw new Error(`The error-tracking source map ${mapFileName} describes code the release does not contain.`);
        }
        map.debugId = errorTrackingChunkIdOf({ buildId: chunkId, fileName });
        await Promise.all([
          outputFile(
            join(directory, fileName),
            `${code}\n//# debugId=${map.debugId}\n//# sourceMappingURL=${mapFileName}\n`
          ),
          outputFile(join(directory, mapFileName), JSON.stringify(map))
        ]);
      })
    );
    logSuccess(`${sourceMaps.length} error-tracking source maps written to ${directory}.`);
  } finally {
    await remove(workDirectory);
  }
};

export const buildBinaryFile = async ({
  distFolderPath,
  debug,
  platform,
  version,
  bytecodeDepth = !debug && BYTECODE_PLATFORMS.includes(platform) ? 1 : 'off',
  errorTrackingSourceMapDirectory
}: {
  distFolderPath: string;
  debug?: boolean;
  platform: SupportedPlatform;
  version?: string;
  /** Overrides the platform's release bytecode, for `qualify-bytecode.ts` only. */
  bytecodeDepth?: number | 'off';
  /** Where to write the executable's code and source maps for PostHog (`writeErrorTrackingSourceMaps`). */
  errorTrackingSourceMapDirectory?: string;
}) => {
  const binFolderName = BINARY_FOLDER_NAMES[platform];
  const outputFolderPath = join(distFolderPath, binFolderName);

  logInfo(`Building binary for platform ${platform} using Bun... ${debug ? '[DEBUG mode]' : ''}`);

  // Ensure output directory exists
  await ensureDir(outputFolderPath);

  // Ensure the target platform's @opentui/core native package is available for cross-compilation
  await ensureOpenTuiPlatformPackages(platform);

  const compileTarget = BUN_COMPILE_TARGETS[platform];

  const outputFileName = isWindowsPlatform(platform) ? 'stacktape.exe' : 'stacktape';
  const outputPath = join(outputFolderPath, outputFileName);

  const errorTrackingChunkId = errorTrackingSourceMapDirectory && !debug ? randomUUID() : undefined;
  const options = {
    ...getReleaseBundleOptions({ debug, platform, version, errorTrackingChunkId }),
    // Only the executable build: `getReleaseBundleOptions` also serves bundle analysis, which compiles nothing.
    ...(bytecodeDepth !== 'off' && { bytecode: true, bytecodeDepth })
  };
  const result = await Bun.build({
    ...options,
    compile: {
      target: compileTarget,
      outfile: outputPath,
      // Also leaves Bun's own command line out of the executable. Without it every archive exceeds its size limit
      // (`verify-candidate-assets.ts`), because the Bun 1.5 runtime is about 50 MiB larger than 1.4's.
      trim: { remove: UNUSED_BUN_FEATURES },
      autoloadTsconfig: true,
      autoloadPackageJson: true
    },
    throw: false
  });

  if (!result.success) {
    const errors = result.logs.map((log) => log.message || Bun.inspect(log)).join('\n');
    throw new Error(`Failed to build binary for platform ${platform}:\n${errors}`);
  }

  if (errorTrackingChunkId) {
    await writeErrorTrackingSourceMaps({
      options,
      compileTarget,
      releasedExecutablePath: outputPath,
      chunkId: errorTrackingChunkId,
      directory: errorTrackingSourceMapDirectory!
    });
  }

  if (!isWindowsPlatform(platform)) {
    await chmod(outputPath, 0o755);
  }
  logSuccess(`Binary for platform ${platform} generated successfully.`);

  return outputFolderPath;
};

/**
 * railpack and the Session Manager plugin are downloaded on first use (`src/utils/external-tools.ts`). The one
 * exception is the plugin on Windows, where AWS publishes only an installer: those archives keep shipping it. AWS
 * builds it for x64 only, so Windows ARM64 runs the same executable under the system's x64 emulation.
 */
export const copySessionsManagerPluginBinary = async ({
  distFolderPath,
  platform
}: {
  distFolderPath: string;
  platform: SupportedPlatform;
}) => {
  if (!isWindowsPlatform(platform)) return;
  const sourcePath = join(SCRIPTS_ASSETS_PATH, 'session-manager-plugin', 'smp-win.exe');
  const distPath = join(distFolderPath, BINARY_FOLDER_NAMES[platform], 'session-manager-plugin', 'smp.exe');
  return await copy(sourcePath, distPath);
};

export const copyEsbuildBinary = async ({
  distFolderPath,
  platform
}: {
  distFolderPath: string;
  platform: SupportedPlatform;
}) => {
  const { dependencies } = readJsonSync(join(process.cwd(), 'package.json'));
  const version = dependencies.esbuild.replace('^', '').replace('~', '');
  const esbuildPackageName = ESBUILD_BINARY_PACKAGE_NAMES[platform];
  const esbuildSubPackageName = esbuildPackageName.replace('@esbuild/', '');
  const downloadUrl = `https://registry.yarnpkg.com/${esbuildPackageName}/-/${esbuildSubPackageName}-${version}.tgz`;
  const downloadDir = join(distFolderPath, 'downloaded');
  await downloadFile({ url: downloadUrl, downloadTo: downloadDir });
  const downloadedFilePath = join(downloadDir, `${esbuildSubPackageName}-${version}.tgz`);
  const extractedPath = await extractTgzArchive({
    sourcePath: downloadedFilePath,
    distDirPath: downloadDir
  });
  const esbuildBinFileLocations = ESBUILD_BINARY_FILE_LOCATIONS[platform];
  const binaryDist = join(distFolderPath, BINARY_FOLDER_NAMES[platform]);
  const esbuildExecutableSourcePath = join(extractedPath, ...esbuildBinFileLocations);
  const esbuildExecutableDistPath = join(
    binaryDist,
    'esbuild',
    esbuildBinFileLocations[esbuildBinFileLocations.length - 1].replace('esbuild', 'exec')
  );
  if (!isWindowsPlatform(platform)) {
    await chmod(esbuildExecutableSourcePath, '755');
  }
  await copy(esbuildExecutableSourcePath, esbuildExecutableDistPath);
  if (!isWindowsPlatform(platform)) {
    await chmod(esbuildExecutableDistPath, '755');
  }
  await Promise.all([remove(extractedPath), remove(downloadedFilePath)]);
};

export const generateAutocompletionsScripts = async ({
  distFolderPath
  // platform
}: {
  distFolderPath: string;
  // platform: SupportedPlatform;
}) => {
  const completionScriptPath = await readdir(COMPLETIONS_SCRIPTS_PATH);
  await ensureDir(join(distFolderPath, 'completions'));

  await Promise.all(
    completionScriptPath.map(async (entry) => {
      const scriptContent = await readFile(join(COMPLETIONS_SCRIPTS_PATH, entry), {
        encoding: 'utf8'
      });

      switch (entry) {
        case 'zsh.sh':
          await createZshCompletionScript({
            scriptTemplate: scriptContent,
            path: join(distFolderPath, 'completions', entry)
          });
          break;
        case 'bash.sh':
          await createBashCompletionScript({
            scriptTemplate: scriptContent,
            path: join(distFolderPath, 'completions', entry)
          });
          break;
        case 'powershell.ps1':
          await createPowershellCompletionScript({
            scriptTemplate: scriptContent,
            path: join(distFolderPath, 'completions', entry)
          });
          break;
        default:
          logInfo(`Skipping '${entry}' - unknown completion script`);
          return;
      }
      logSuccess(`Completion script '${entry}' prepared successfully.`);
    })
  );
};

export const copyConfigSchema = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Copying config schema...');
  await copy(CONFIG_SCHEMA_PATH, join(distFolderPath, basename(CONFIG_SCHEMA_PATH)));
  logSuccess('Config schema copied successfully.');
};

export const copyBridgeFiles = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Copying bridge files...');
  await copy(BRIDGE_FILES_SOURCE_PATH, join(distFolderPath, BRIDGE_FILES_FOLDER_NAME));
  logSuccess('Bridge files copied successfully.');
};

export const copyHelperLambdas = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Copying helper lambdas...');
  const sourcePath = join(DIST_FOLDER_PATH, 'helper-lambdas');
  const destPath = join(distFolderPath, 'helper-lambdas');
  await copy(sourcePath, destPath);
  logSuccess('Helper lambdas copied successfully.');
};

// Every platform's release build waits for this step. Quality 9 compresses the corpus in about 0.3 s; the maximum,
// quality 11, saves another 72 KB but takes about 9.5 s.
const MCP_DOCS_BROTLI_QUALITY = 9;

export const copyMcpDocs = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Compressing MCP documentation corpus...');
  // MCP builds its in-memory search index from this corpus. The generated lexical index, rendered pages and
  // single-file exports are publication artifacts for other consumers and only duplicate the same content here.
  // Brotli shrinks the installed corpus from about 9.9 MB to 0.9 MB; MCP decodes it in memory.
  const corpus = await readFile(join(LLM_DOCS_FOLDER_PATH, 'chunks', 'chunks.jsonl'));
  const compressed = brotliCompressSync(corpus, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: MCP_DOCS_BROTLI_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: corpus.length
    }
  });
  await outputFile(join(distFolderPath, 'llm-docs', 'chunks', 'chunks.jsonl.br'), compressed);
  logSuccess('MCP documentation corpus compressed successfully.');
};

/**
 * The `init` wizard's built interface, placed where the CLI looks for it.
 *
 * `findWizardBundle` checks beside the binary first, so this directory name is a contract with it.
 * Without this the wizard is missing from every installed CLI while working perfectly in a
 * development checkout — the kind of difference that only shows up after a release.
 */
export const copyInitWizardBundle = async ({ distFolderPath }: { distFolderPath: string }) => {
  logInfo('Copying init wizard interface...');
  const sourcePath = INIT_WIZARD_BUNDLE_SOURCE_PATH;
  if (!(await pathExists(join(sourcePath, 'index.html')))) {
    throw createCliPackagingError({
      type: 'PACKAGING',
      message: 'The init wizard interface has not been built.',
      hint: 'Run `turbo run build --filter=@stacktape/init-ui` before building a release.'
    });
  }
  const destinationPath = join(distFolderPath, 'init-ui');
  await copy(sourcePath, destinationPath);
  // The wizard's server decompresses them (`readInterfaceFile`). `index.html` stays a plain file: `findWizardBundle`
  // looks for it.
  for (const file of new Glob('**/*.{js,css,ts,ttf}').scanSync(destinationPath)) {
    const filePath = join(destinationPath, file);
    // The default is Brotli's maximum quality, about 2 s for the whole interface.
    await outputFile(`${filePath}.br`, brotliCompressSync(await readFile(filePath)));
    await remove(filePath);
  }
  logSuccess('Init wizard interface copied successfully.');
};

export const createReleaseDataFile = async ({
  distFolderPath,
  version
}: {
  distFolderPath: string;
  version?: string;
}) => {
  logInfo('Creating release data file...');
  await writeJson(join(distFolderPath, 'release-data.json'), { version: version || 'dev' });
  logSuccess('Release data file created successfully.');
};

export const getPlatformsToBuildFor = ({
  presetPlatforms
}: {
  presetPlatforms: (SupportedPlatform | 'current-arch' | 'all' | 'current')[];
}): SupportedPlatform[] => {
  const platforms = presetPlatforms;
  if (platforms[0] === 'current-arch') {
    const currentCpuArchitecture = arch();
    if (currentCpuArchitecture === 'x64') {
      return ALL_SUPPORTED_PLATFORMS.filter((platform) => !platform.includes('arm'));
    }
    return ALL_SUPPORTED_PLATFORMS.filter((platform) => platform.includes('arm'));
  }
  if (platforms[0] === 'all') {
    return ALL_SUPPORTED_PLATFORMS;
  }
  if (platforms[0] === 'current') {
    return [getPlatform()];
  }
  return Array.isArray(platforms) ? (platforms as SupportedPlatform[]) : [platforms as SupportedPlatform];
};

export const archiveCliBinaries = async ({
  distFolderPath,
  platforms
}: {
  distFolderPath: string;
  platforms: SupportedPlatform[];
}) => {
  logInfo(`Archiving binaries for ${platforms.length} platform(s)...`);

  for (const platform of platforms) {
    const binFolderName = BINARY_FOLDER_NAMES[platform];
    const platformDistFolderPath = join(distFolderPath, binFolderName);

    if (await pathExists(platformDistFolderPath)) {
      await archiveItem({
        absoluteSourcePath: platformDistFolderPath,
        format: isWindowsPlatform(platform) ? 'zip' : 'tgz',
        executablePatterns: EXECUTABLE_FILE_PATTERNS
      });
      logSuccess(`Archived binary for platform: ${platform}`);
    } else {
      logInfo(`Platform directory not found, skipping: ${platform}`);
    }
  }

  logSuccess('All binaries archived successfully');
};
