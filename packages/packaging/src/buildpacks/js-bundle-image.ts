import { containerImageOutcome, packagingMessages } from '../runtime-contracts';
import type {
  BuildDockerImage,
  CheckDockerImageExists,
  DockerImageInspectionActions,
  EsBuildActions,
  ImageBuildActions,
  ImageCache,
  JsBundleOptions,
  PackagingActivity,
  StpBuildpackInput
} from '../runtime-contracts';
import { pickJsBundleOptions } from '../runtime-contracts';
import type { LanguageSpecificBundleOutput, PackagingOutput, ResolvedPackageDependency } from '../runtime-contracts';

import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, normalize, sep } from 'node:path';
import {
  buildEsDevDockerfile,
  buildEsDockerfile,
  type EsImageFiles,
  type EsImageRuntimeTools
} from '../docker/dockerfiles';
import { getFolder } from '../fs/files';
import objectHash from 'object-hash';
import { createEsBundle } from '../bundlers/es';
import { DEFAULT_CONTAINER_NODE_VERSION } from '../bundlers/constants';
import type { JsBundleImageRuntime } from '@stacktape/config/deployment-artifacts';
import { getFolderSize } from '../fs/files';
import { addRuntimeDependencies, type InstalledPackage, readPackageManifest } from '../es/installed-packages';
import { buildGeneratedDockerImage } from '../artifact/generated-image-build';

export const buildJsBundleImage = async ({
  buildDockerImage,
  checkDockerImageExists,
  getDockerImageDetails,
  activity,
  name,
  localImageName = name,
  additionalDigestInput,
  minify,
  nodeTarget,
  requiresGlibcBinaries,
  dockerBuildOutputArchitecture,
  cacheFromRef,
  cacheToRef,
  imageCache,
  devMode,
  runtime = 'node',
  runtimeTools,
  imageExtension,
  ...otherProps
}: StpBuildpackInput &
  JsBundleOptions &
  ImageBuildActions &
  DockerImageInspectionActions &
  EsBuildActions & {
    imageExtension?: {
      digestInput: unknown;
      existingDigests: string[];
      transform: (input: {
        packagingDigest: string;
        dockerfileContents: string;
        buildContextPath: string;
        runtime: string;
        nodeVersion: number;
        nodeTarget: string;
        minify: boolean;
        dockerBuildOutputArchitecture: string;
        languageSpecificBundleOutput: LanguageSpecificBundleOutput;
        nodeBaseDigest?: string;
      }) => Promise<string>;
    };
    /** The local image tag a production build produces; the job name `name` when not given. Dev builds use a shared base image. */
    localImageName?: string | undefined;
    requiresGlibcBinaries?: boolean | undefined;
    nodeTarget: string;
    minify: boolean;
    cacheFromRef?: string | undefined;
    cacheToRef?: string | undefined;
    imageCache?: ImageCache | undefined;
    devMode?: boolean | undefined;
    /** The image's JavaScript runtime. */
    runtime?: JsBundleImageRuntime | undefined;
    /** What the production image installs beside the runtime; see `EsImageRuntimeTools`. Dev images keep all of it. */
    runtimeTools: EsImageRuntimeTools;
  }): Promise<PackagingOutput> => {
  const nodeVersion = otherProps.nodeVersion || DEFAULT_CONTAINER_NODE_VERSION;

  const bundlingOutput = await createEsBundle({
    ...otherProps,
    ...(imageExtension && { existingDigests: imageExtension.existingDigests }),
    ...(otherProps.disableSourceMaps && { sourceMaps: 'disabled' }),
    bundleTarget: runtime === 'bun' ? 'bun' : 'node',
    externals: [],
    packageExternalDependencies: false,
    // Bun and Deno run on Debian images; Node runs on Alpine unless the configuration asks for glibc.
    requiresGlibcBinaries: requiresGlibcBinaries || runtime !== 'node',
    dockerBuildOutputArchitecture,
    name,
    activity,
    additionalDigestInput: objectHash({
      ...(imageExtension && { imageExtension: imageExtension.digestInput }),
      bundleOptions: pickJsBundleOptions(otherProps),
      runtime,
      runtimeTools,
      additionalDigestInput
    }),
    minify: devMode ? false : minify,
    nodeTarget,
    skipDigestCalculation: devMode
  });

  const {
    outcome,
    distIndexFilePath,
    digest,
    sourceFiles,
    distFolderPath,
    explicitlyIncludedFiles = [],
    ...otherOutputProps
  } = bundlingOutput;
  const languageSpecificBundleOutput = normalizeLanguageSpecificBundleOutput(
    bundlingOutput.languageSpecificBundleOutput
  );

  if (outcome === 'skipped') {
    return { ...bundlingOutput, size: null, jobName: name };
  }

  const bundlePath = getFolder(distIndexFilePath);

  // Dev mode: use cached base image with volume mounting
  if (devMode) {
    const { imageName, devBaseImageBuilt } = await buildDevBaseImage({
      buildContextPath: bundlePath,
      languageSpecificBundleOutput,
      requiresGlibcBinaries,
      nodeVersion,
      runtime,
      activity,
      buildDockerImage,
      checkDockerImageExists
    });

    // Get image size for display
    let imageSize: string | null = null;
    try {
      const imageDetails = await getDockerImageDetails(imageName);
      imageSize = `${imageDetails.size} MB`;
    } catch {
      // Ignore errors getting image size
    }

    // Get mounted code size for display
    let mountedCodeSize: string | null = null;
    try {
      if (distFolderPath) {
        const size = await getFolderSize(distFolderPath, 'MB', 2);
        mountedCodeSize = `${size} MB`;
      }
    } catch {
      // Ignore errors getting folder size
    }

    // Set final message for dev mode (include image size if available)
    const baseMessage = devBaseImageBuilt ? 'Built new base dev image' : 'Using cached base dev image';
    const codeMessage = mountedCodeSize ? ` + mounted bundled code (${mountedCodeSize})` : '';
    const devFinalMessage = imageSize ? `${baseMessage} (${imageSize})${codeMessage}` : `${baseMessage}${codeMessage}`;
    activity.child({ kind: 'BUILD_IMAGE', title: 'Preparing dev image' }).succeed({ message: devFinalMessage });

    return {
      outcome: 'bundled',
      imageName,
      size: null,
      digest: 'dev-mode',
      sourceFiles,
      distFolderPath,
      details: { devBaseImageBuilt, imageSize },
      jobName: name
    };
  }

  // Production mode: full Docker build with code baked in
  const createDockerfileStep = activity.child({
    kind: 'CREATE_DOCKERFILE',
    title: 'Creating Dockerfile'
  });
  const { buildContextPath, files } = await arrangeImageFiles({
    bundlePath,
    runtime,
    packageManager: languageSpecificBundleOutput.es?.externalDependencies?.length
      ? (languageSpecificBundleOutput.es.packageManager ?? 'npm')
      : undefined,
    explicitlyIncludedFiles,
    keepWhole: Boolean(imageExtension)
  });
  let dockerfileContents = createEsDockerFile({
    languageSpecificBundleOutput,
    requiresGlibcBinaries,
    customDockerBuildCommands: otherProps.customDockerBuildCommands,
    nodeVersion,
    runtime,
    runtimeTools: {
      ...runtimeTools,
      openssl: await usesPrisma({
        bundledModules: bundlingOutput.resolvedModules ?? [],
        installedPackages: languageSpecificBundleOutput.es?.externalDependencies ?? [],
        productionDependencies: new Set(languageSpecificBundleOutput.es?.productionDependencies)
      })
    },
    files
  });
  let nodeBaseDigest: string | undefined;
  if (
    imageExtension &&
    !cacheFromRef &&
    !cacheToRef &&
    (languageSpecificBundleOutput.es?.externalDependencies?.length ?? 0) > 0 &&
    files.installedManifest
  ) {
    // This generated install reads only its manifest. Its actual image ID covers the runtime and installed bytes,
    // including changed transitive packages, without the application's changing source layer.
    const base = await buildGeneratedDockerImage({
      dockerfileContents: dockerfileContents.replace('COPY . /app/\n', ''),
      buildDockerImage,
      imageTag: `${localImageName}-code-swap-base`,
      buildContextPath,
      dockerBuildOutputArchitecture,
      cacheFromRef,
      cacheToRef
    });
    nodeBaseDigest = base.id;
    dockerfileContents = `FROM ${localImageName}-code-swap-base\nCOPY . /app/\nWORKDIR /app\nENV NODE_ENV=production\nCMD ["node", "index.js"]\n`;
  }
  if (imageExtension)
    dockerfileContents = await imageExtension.transform({
      packagingDigest: digest,
      dockerfileContents,
      buildContextPath,
      runtime,
      nodeVersion,
      nodeTarget,
      minify,
      dockerBuildOutputArchitecture: dockerBuildOutputArchitecture ?? 'linux/amd64',
      languageSpecificBundleOutput,
      ...(nodeBaseDigest && { nodeBaseDigest })
    });
  createDockerfileStep.succeed();

  const buildImageStep = activity.child({ kind: 'BUILD_IMAGE', title: 'Building docker image' });
  const { size, id, dockerOutput, duration, created } = await buildGeneratedDockerImage({
    dockerfileContents,
    buildDockerImage,
    imageTag: localImageName,
    buildContextPath,
    dockerBuildOutputArchitecture,
    // The installed dependencies are one layer of the image, so its own cache is enough. An image that runs no command
    // has nothing to reuse.
    ...(imageCache && { imageCache: /^RUN /m.test(dockerfileContents) ? imageCache : { previousImage: undefined } }),
    ...(otherProps.customDockerBuildCommands?.length && { cacheFromRef, cacheToRef })
  }).finally(async () => {
    if (buildContextPath !== bundlePath) await rm(buildContextPath, { recursive: true, force: true });
  });

  buildImageStep.succeed({
    message: packagingMessages.containerImage(size),
    outcome: containerImageOutcome(size, digest)
  });

  return {
    outcome,
    imageName: localImageName,
    imageId: id,
    size,
    digest,
    sourceFiles,
    details: { ...otherOutputProps, dockerOutput, duration, imageCreated: created },
    jobName: name
  };
};

const isPrismaModule = (name: string) => name === 'prisma' || name.startsWith('prisma/') || name.startsWith('@prisma/');

/**
 * Whether the image loads Prisma, whose client may need the `openssl` command; see `EsImageRuntimeTools`. Prisma can
 * come from the bundle's imports or from any package the image installs, directly or through that package's own
 * dependencies, such as an internal database package that ships a generated client. The installed packages are followed
 * as they are installed on this machine, with the optional peers a production install of the project gives them. When
 * that tree cannot be read, or a required dependency is not installed here, it is not known what the image installs,
 * and it gets `openssl`.
 */
const usesPrisma = async ({
  bundledModules,
  installedPackages,
  productionDependencies
}: {
  bundledModules: string[];
  installedPackages: ResolvedPackageDependency[];
  productionDependencies: ReadonlySet<string>;
}) => {
  if (bundledModules.some(isPrismaModule) || installedPackages.some(({ name }) => isPrismaModule(name))) return true;
  const packages = new Map<string, InstalledPackage>();
  try {
    await addRuntimeDependencies({
      packages,
      start: installedPackages.map(({ path }) => path),
      productionDependencies
    });
    const verdicts = await Promise.all(
      [...packages.values()].map(async (installedPackage) => {
        const required = Object.keys((await readPackageManifest(installedPackage.root)).dependencies ?? {});
        return (
          [installedPackage.name, ...installedPackage.dependencies.keys(), ...required].some(isPrismaModule) ||
          required.some((name) => !installedPackage.dependencies.has(name))
        );
      })
    );
    return verdicts.includes(true);
  } catch {
    return true;
  }
};

// Deduplicates concurrent builds of the same dev base image tag.
// When multiple workloads share the same hash, only one docker build runs.
const devBaseImageBuildLocks = new Map<string, Promise<{ imageName: string; devBaseImageBuilt: boolean }>>();

const buildDevBaseImage = async ({
  buildContextPath,
  languageSpecificBundleOutput,
  requiresGlibcBinaries,
  nodeVersion,
  runtime,
  activity,
  buildDockerImage,
  checkDockerImageExists
}: {
  buildContextPath: string;
  languageSpecificBundleOutput: LanguageSpecificBundleOutput;
  requiresGlibcBinaries: boolean | undefined;
  nodeVersion: number;
  runtime: JsBundleImageRuntime;
  activity: PackagingActivity;
  buildDockerImage: BuildDockerImage;
  checkDockerImageExists: CheckDockerImageExists;
}): Promise<{ imageName: string; devBaseImageBuilt: boolean }> => {
  const dependencies = languageSpecificBundleOutput.es?.externalDependencies || [];
  const packageManager = languageSpecificBundleOutput.es?.packageManager ?? 'npm';

  // Create hash for dev base image caching based on deps + config. `layout` names the generated
  // Dockerfile's filesystem contract (2 = dependencies at /, below the /app bind mount); bump it
  // whenever that contract changes so cached base images from the old layout are not reused.
  const devImageHash = objectHash({
    dependencies: dependencies.map((d) => ({ name: d.name, version: d.version })),
    packageManager,
    requiresGlibcBinaries,
    nodeVersion,
    runtime,
    layout: 2
  }).slice(0, 12);

  const devBaseImageTag = `stp-dev-base:${devImageHash}`;

  // Check if dev base image already exists locally
  const imageExists = await checkDockerImageExists(devBaseImageTag);

  if (imageExists) {
    return { imageName: devBaseImageTag, devBaseImageBuilt: false };
  }

  // If another workload is already building this exact image, wait for it
  const existingBuild = devBaseImageBuildLocks.get(devBaseImageTag);
  if (existingBuild) {
    return existingBuild;
  }

  const buildPromise = (async () => {
    const buildImageStep = activity.child({
      kind: 'BUILD_IMAGE',
      title: 'Building dev base image'
    });

    const dockerfileContents = buildEsDevDockerfile({
      dependencies,
      packageManager,
      requiresGlibcBinaries,
      nodeVersion,
      runtime
    });

    await buildGeneratedDockerImage({
      dockerfileContents,
      buildDockerImage,
      imageTag: devBaseImageTag,
      buildContextPath
    });

    buildImageStep.succeed({ message: 'Dev base image built.' });

    return { imageName: devBaseImageTag, devBaseImageBuilt: true };
  })();

  devBaseImageBuildLocks.set(devBaseImageTag, buildPromise);

  try {
    return await buildPromise;
  } finally {
    devBaseImageBuildLocks.delete(devBaseImageTag);
  }
};

/**
 * What each package manager reads in the directory it installs into, besides the dependencies it is told to install and
 * the inputs in `COPIED_INSTALL_INPUTS`: lockfiles, configuration and hooks. The lifecycle policy replaces a bundled
 * `pnpm-workspace.yaml` before the install, but copying the bundle after the install would put it back over the policy.
 * Bun migrates npm, Yarn and pnpm lockfiles. Yarn is version 1.
 */
const INSTALL_INPUTS = {
  npm: new Set(['.npmrc', 'package-lock.json', 'npm-shrinkwrap.json']),
  pnpm: new Set([
    '.npmrc',
    '.pnpmfile.cjs',
    '.pnpmfile.mjs',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json5',
    'package.yaml'
  ]),
  yarn: new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', '.yarn', '.pnp.cjs', 'yarn.lock']),
  bun: new Set(['.npmrc', 'bunfig.toml', 'bun.lock', 'bun.lockb', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'])
};
/**
 * What an install reads that needs nothing else from the bundle: the schema `@prisma/client`'s install script generates
 * from, and the generated client Stacktape puts in `node_modules`. They change far less often than the source, so they
 * are copied before the install instead of making it run after every change of the source.
 */
const COPIED_INSTALL_INPUTS = new Set(['schema.prisma', 'prisma', 'node_modules']);
const PNPM_MANIFESTS = new Set(['package.json', 'package.json5', 'package.yaml']);
/** The environment files Bun loads for an install, which can set its registry and its install scripts' environment. */
const BUN_ENV_FILE = /^\.env(\..+)?$/;

type Installer = NonNullable<NonNullable<LanguageSpecificBundleOutput['es']>['packageManager']>;
const installsFromKnownInputs = (installer: Installer): installer is keyof typeof INSTALL_INPUTS =>
  installer in INSTALL_INPUTS;

/**
 * Whether the bundle has a manifest below its root. Before each lifecycle script, pnpm treats every manifest below the
 * project as a workspace project, and installs again when one is new.
 */
const hasNestedManifest = async (bundlePath: string) =>
  (await readdir(bundlePath, { recursive: true })).some(
    (path) => path.includes(sep) && PNPM_MANIFESTS.has(basename(path))
  );

/**
 * The entries of the bundle its install reads, so the image can install without the rest of it: the generated
 * `package.json`, which the package manager extends into the runtime manifest, and `COPIED_INSTALL_INPUTS`. `undefined`
 * when the bundle holds anything else the install reads, such as a user manifest brought in with `includeFiles`; that
 * install keeps running beside the whole bundle.
 */
const getInstallInputs = async (bundlePath: string, entries: string[], installer: Installer) => {
  if (!installsFromKnownInputs(installer)) return undefined;
  if (entries.some((entry) => INSTALL_INPUTS[installer].has(entry))) return undefined;
  if (installer === 'pnpm' && (await hasNestedManifest(bundlePath))) return undefined;
  if (installer === 'bun' && entries.some((entry) => BUN_ENV_FILE.test(entry))) return undefined;
  const inputs = entries.filter((entry) => COPIED_INSTALL_INPUTS.has(entry));
  if (!entries.includes('package.json')) return inputs;
  try {
    const manifest = JSON.parse(await readFile(join(bundlePath, 'package.json'), 'utf8'));
    return JSON.stringify(manifest) === JSON.stringify({ type: 'module' }) ? [...inputs, 'package.json'] : undefined;
  } catch {
    return undefined;
  }
};

/** What the bundler writes at the root of the bundle: the code, its source maps and the manifest that names its format. */
const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.map']);
const isBundledCode = (entry: string) => entry === 'package.json' || CODE_EXTENSIONS.has(extname(entry));

/**
 * Sorts the bundle's top-level entries into the directories an image is built from, each one layer: what the install
 * reads, the other files (Prisma's engine, included assets), and the code. A change of the source then builds, compresses
 * and uploads only the code. Before, a project with Prisma installed its dependencies again and uploaded the 17 MB engine
 * with every change.
 *
 * A package's install script can read a file the project includes, such as Puppeteer's `.puppeteerrc.cjs`, which says
 * where in the project its browser goes. Yarn's installs, the Bun runtime's and those beside a Prisma schema have those
 * files; npm's, pnpm's and Bun's for Node run without them.
 *
 * `keepWhole` leaves the bundle in one piece, for code swap, which replaces all of it. A bundle with a `.dockerignore`
 * stays in one piece too: Docker reads that file only at the root of the context, and its patterns name paths from there.
 * Sorted into directories, it excluded nothing, and files the project keeps out of its image got into it.
 */
const arrangeImageFiles = async ({
  bundlePath,
  runtime,
  packageManager,
  explicitlyIncludedFiles,
  keepWhole
}: {
  bundlePath: string;
  runtime: JsBundleImageRuntime;
  /** The project's package manager; none when everything is bundled and the image installs nothing. */
  packageManager: Installer | undefined;
  /** What `includeFiles` matched: paths below the project, or absolute ones, which land at the root of the bundle. */
  explicitlyIncludedFiles: string[];
  keepWhole: boolean;
}): Promise<{ buildContextPath: string; files: EsImageFiles }> => {
  const entries = await readdir(bundlePath);
  const knownInputs =
    packageManager === undefined
      ? []
      : await getInstallInputs(bundlePath, entries, runtime === 'node' ? packageManager : runtime);
  if (knownInputs === undefined) return { buildContextPath: bundlePath, files: { install: '.', app: [] } };
  const installsBesideIncludedFiles =
    packageManager !== undefined &&
    (packageManager === 'yarn' || runtime !== 'node' || knownInputs.some((entry) => entry !== 'package.json'));
  if (keepWhole || entries.includes('.dockerignore')) {
    if (packageManager === undefined) return { buildContextPath: bundlePath, files: { app: ['.'] } };
    // Copying the whole bundle over the install would put back the inputs the install extended.
    return installsBesideIncludedFiles
      ? { buildContextPath: bundlePath, files: { install: '.', app: [] } }
      : {
          buildContextPath: bundlePath,
          files: { install: knownInputs[0], app: ['.'], installedManifest: true }
        };
  }
  const includedEntries = new Set(
    explicitlyIncludedFiles.map((path) =>
      isAbsolute(path) ? basename(path) : normalize(path).split(sep).find(Boolean)
    )
  );
  const installInputs = entries.filter(
    (entry) => knownInputs.includes(entry) || (installsBesideIncludedFiles && includedEntries.has(entry))
  );
  // Beside the bundle, where no file the project includes can have its name.
  const buildContextPath = await mkdtemp(join(dirname(bundlePath), 'stp-image-layers-'));
  const rest = entries.filter((entry) => !installInputs.includes(entry));
  const layers = {
    install: installInputs,
    assets: rest.filter((entry) => !isBundledCode(entry)),
    code: rest.filter(isBundledCode)
  };
  await Promise.all(
    Object.entries(layers).map(async ([layer, layerEntries]) => {
      if (!layerEntries.length) return;
      await mkdir(join(buildContextPath, layer), { recursive: true });
      await Promise.all(
        layerEntries.map((entry) => rename(join(bundlePath, entry), join(buildContextPath, layer, entry)))
      );
    })
  );
  return {
    buildContextPath,
    files: {
      install: layers.install.length ? 'install/' : undefined,
      app: [...(layers.assets.length ? ['assets/'] : []), ...(layers.code.length ? ['code/'] : [])]
    }
  };
};

const createEsDockerFile = ({
  languageSpecificBundleOutput,
  requiresGlibcBinaries = false,
  customDockerBuildCommands,
  nodeVersion,
  runtime,
  runtimeTools,
  files
}: {
  languageSpecificBundleOutput: LanguageSpecificBundleOutput;
  requiresGlibcBinaries?: boolean | undefined;
  customDockerBuildCommands?: string[] | undefined;
  nodeVersion: number;
  runtime: JsBundleImageRuntime;
  runtimeTools: EsImageRuntimeTools;
  files: EsImageFiles;
}) =>
  buildEsDockerfile({
    dependencies: languageSpecificBundleOutput.es?.externalDependencies ?? [],
    packageManager: languageSpecificBundleOutput.es?.packageManager ?? 'npm',
    requiresGlibcBinaries,
    customDockerBuildCommands,
    nodeVersion,
    runtime,
    runtimeTools,
    files
  });

const normalizeLanguageSpecificBundleOutput = ({
  es
}: {
  es: {
    externalDependencies?: NonNullable<LanguageSpecificBundleOutput['es']>['externalDependencies'];
    packageManager?: NonNullable<LanguageSpecificBundleOutput['es']>['packageManager'] | null;
    productionDependencies?: NonNullable<LanguageSpecificBundleOutput['es']>['productionDependencies'];
  };
}): LanguageSpecificBundleOutput => ({
  es: {
    ...(es.externalDependencies !== undefined ? { externalDependencies: es.externalDependencies } : {}),
    ...(es.packageManager !== null && es.packageManager !== undefined ? { packageManager: es.packageManager } : {}),
    ...(es.productionDependencies !== undefined ? { productionDependencies: es.productionDependencies } : {})
  }
});
