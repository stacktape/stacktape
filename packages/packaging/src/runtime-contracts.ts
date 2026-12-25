import type { PackageAnalysisCache } from './es/installed-packages';
import type {
  JsBundleLambdaPackagingProps,
  JsBundleSharedProps,
  SupportedDotnetVersion,
  SupportedJavaVersion,
  SupportedPythonVersion,
  SupportedRubyVersion
} from '@stacktape/config/deployment-artifacts';

export type SupportedEsPackageManager = 'yarn' | 'npm' | 'pnpm' | 'deno' | 'bun';

/** The bundling options of `js-bundle` packaging, without the file selection the buildpack input carries itself. */
export type JsBundleOptions = Pick<
  JsBundleSharedProps,
  | 'tsConfigPath'
  | 'emitTsDecoratorMetadata'
  | 'dependenciesToExcludeFromBundle'
  | 'dependenciesToExcludeFromDeploymentPackage'
  | 'outputModuleFormat'
  | 'nodeVersion'
  | 'disableSourceMaps'
  | 'outputSourceMapsTo'
  | 'minify'
  | 'minifyIdentifiers'
  | 'bundleAwsSdk'
> &
  Pick<JsBundleLambdaPackagingProps, 'keepSourceMapsInPackage'>;

const JS_BUNDLE_OPTION_KEYS = [
  'tsConfigPath',
  'emitTsDecoratorMetadata',
  'dependenciesToExcludeFromBundle',
  'dependenciesToExcludeFromDeploymentPackage',
  'outputModuleFormat',
  'nodeVersion',
  'disableSourceMaps',
  'outputSourceMapsTo',
  'minify',
  'minifyIdentifiers',
  'bundleAwsSdk',
  'keepSourceMapsInPackage'
] as const satisfies readonly (keyof JsBundleOptions)[];

/** The bundling options present in an input, for hashing them as one artifact identity input. */
export const pickJsBundleOptions = (input: JsBundleOptions): JsBundleOptions =>
  Object.fromEntries(
    JS_BUNDLE_OPTION_KEYS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])
  ) as JsBundleOptions;

export type DockerBuildOutputArchitecture = 'linux/amd64' | 'linux/arm64';

export type PackagingEventType =
  | 'BUILD_CODE'
  | 'BUILD_HOSTING_BUCKET'
  | 'BUILD_IMAGE'
  | 'BUILD_NEXTJS_PROJECT'
  | 'BUILD_SSR_WEB_PROJECT'
  | 'BUNDLING_NEXTJS_FUNCTIONS'
  | 'BUNDLING_SSR_WEB_FUNCTIONS'
  | 'CALCULATE_CHECKSUM'
  | 'CALCULATE_SIZE'
  | 'CREATE_DOCKERFILE'
  | 'INSTALL_DEPENDENCIES'
  | 'PACKAGE_WORKLOAD'
  | 'RESOLVE_DEPENDENCIES'
  | 'ZIP_PACKAGE';

/** What a finished packaging step made or found. The CLI's `ActivityOutcome` has the same shape. */
export type PackagingOutcome =
  | {
      kind: 'artifact';
      artifact: 'lambda-zip' | 'container-image' | 'static-files' | 'layer';
      bytes?: number | undefined;
      zippedBytes?: number | undefined;
      digest?: string | undefined;
    }
  | { kind: 'unchanged' }
  | { kind: 'count'; unit: string; value: number };

export type PackagingActivitySpec = {
  kind: PackagingEventType;
  title: string;
  /** The name the CLI's old event fields carry; a child of a group inherits the group's. */
  instance?: string | undefined;
  label?: string | undefined;
  /** The configuration resource, and the part of it, the work is for. A child of a group inherits the group's. */
  subject?: { resource: string; part?: string | undefined } | undefined;
  /** Groups the work of one artifact; its children are that work. */
  group?: boolean | undefined;
};

/**
 * The CLI's activity handle (`Activity` in its operation manager), as packaging uses it. A step is a child of the
 * activity it belongs to; `run` ends it as success when the work returns and as error when it throws.
 */
export type PackagingActivity = {
  readonly instance: string | undefined;
  readonly subject: { resource: string; part?: string | undefined } | undefined;
  readonly ended: boolean;
  child(spec: PackagingActivitySpec): PackagingActivity;
  run<T>(spec: PackagingActivitySpec, work: (activity: PackagingActivity) => Promise<T> | T): Promise<T>;
  update(change: { title?: string | undefined; note?: string | undefined }): void;
  succeed(end?: { message?: string | undefined; outcome?: PackagingOutcome | undefined }): void;
  skip(end?: { message?: string | undefined; outcome?: PackagingOutcome | undefined }): void;
  fail(error?: unknown, end?: { message?: string | undefined }): void;
};

export type PackagingErrorDetails = {
  type: 'BUILD_CODE' | 'PACKAGING' | 'RAILPACK';
  message: string;
  hint?: string | undefined;
  stack?: string | undefined;
  cause?: unknown;
};

export type CreatePackagingError = (details: PackagingErrorDetails) => Error;

export type ProcessResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type ExecuteProcess = (
  command: string,
  args: string[],
  options: {
    cwd?: string | undefined;
    disableStderr?: boolean | undefined;
    disableStdout?: boolean | undefined;
    env?: Record<string, unknown> | undefined;
    inheritEnvVarsExcept?: string[] | undefined;
    onOutputLine?: (line: string, stream: 'stdout' | 'stderr') => void | undefined;
  }
  // The builders only wait for the command, which rejects when it fails. They read output through `onOutputLine`.
) => Promise<unknown>;

export type RunDocker = (
  commands: string[],
  options?: {
    cwd?: string | undefined;
    env?: Record<string, string> | undefined;
    redactedValues?: string[] | undefined;
    skipHandleError?: boolean | undefined;
    stdinInput?: string | undefined;
  }
) => Promise<ProcessResult>;

/**
 * A build cache kept in the image itself, for a builder that starts without its own. It reuses only the layers of the
 * image's last stage, so it suits an image whose other stages do not have to run while those layers are unchanged. It
 * costs almost nothing: the registry cache of every step needs its own upload and, on Docker's classic image store, a
 * separate builder.
 */
export type ImageCache = {
  /** The job's last image in the registry, whose layers the build reuses. */
  previousImage: string | undefined;
};

export type BuildDockerImage = (input: {
  buildContextPath: string;
  dockerfilePath?: string | undefined;
  imageTag: string;
  buildArgs?: Record<string, string> | undefined;
  dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture | undefined;
  /** The registry cache of every build step, for a builder that starts without its own: imported from and exported to. */
  cacheFromRef?: string | undefined;
  cacheToRef?: string | undefined;
  /**
   * Used instead of the registry cache where it is enough; see `ImageCache`. A build that contains a customer's own
   * Dockerfile commands names both, and the CLI picks the one whose builder is sure to read them.
   */
  imageCache?: ImageCache | undefined;
  /**
   * BuildKit secrets by id. The CLI mounts each one from its own environment (`--secret id=NAME,env=NAME`), so a
   * value never appears on the Docker command line and is never written into an image layer.
   */
  secrets?: Record<string, string> | undefined;
  /**
   * The public images a Dockerfile Stacktape generated starts from, which the CLI may keep in the local image store.
   * Unset for a customer's own Dockerfile.
   */
  baseImages?: string[] | undefined;
  /**
   * Images the build runs on the builder's own platform rather than the target's, such as a BuildKit frontend. The CLI
   * keeps them in the local image store like `baseImages`.
   */
  builderImages?: string[] | undefined;
}) => Promise<{
  size: number;
  id: string;
  created: number;
  dockerOutput: string | undefined;
  duration: number;
}>;

export type GetDockerImageDetails = (tag: string) => Promise<{
  size: number;
  id: string;
  created: number;
}>;

export type CheckDockerImageExists = (tag: string) => Promise<boolean>;

export type ArchiveItem = (input: {
  format: 'zip' | 'tgz';
  absoluteSourcePath: string;
  absoluteDestDirPath?: string | undefined;
  fileNameBase?: string | undefined;
  executablePatterns?: string[] | undefined;
  compressionLevel?: number | undefined;
  store?: boolean | undefined;
  /** Write a directory ZIP with the CLI's parallel writer at the deployment level, as Lambda artifacts are written. */
  parallelZip?: boolean | undefined;
}) => Promise<string>;

export type InstallDependencies = (input: {
  rootProjectDirPath: string;
  activity: PackagingActivity;
}) => Promise<unknown>;

/**
 * Plans a directory with the pinned Railpack release (`railpack prepare`). The CLI owns how the planner runs: the
 * host binary, or a container on platforms Railpack does not support. `variables` are the planner's `--env`
 * variables; the runner hands them over through the planner's environment, never on its command line, because build
 * variable values are secrets. `config` is an inline railpack.json that replaces the directory's own.
 */
/**
 * The reference a build should use for a public base image the caller keeps in the local image store: the same image
 * pinned to its local digest, so a BuildKit frontend can use it without asking the registry what the tag points to.
 * Returns the reference unchanged when the image is not local.
 */
export type PinLocalBaseImage = (input: {
  reference: string;
  platform: DockerBuildOutputArchitecture | undefined;
}) => Promise<string>;

export type RunRailpackPrepare = (input: {
  sourceDirectoryPath: string;
  variables: Record<string, string>;
  config?: Record<string, unknown> | undefined;
}) => Promise<{ plan: unknown; info: unknown }>;

export type LoadModuleExport = <T>(input: { filePath: string; exportName: string }) => Promise<T>;

export type LanguageBuildActions = {
  createPackagingError: CreatePackagingError;
  runDocker: RunDocker;
  /** Keeps a generated Dockerfile's base image local and pins it, so a build need not ask the registry about the tag. */
  pinLocalBaseImage?: PinLocalBaseImage | undefined;
  /** Reports a problem that does not stop the build, such as a packaged file the function's code does not load. */
  warn?: ((message: string) => void) | undefined;
};

export type LambdaArtifactActions = LanguageBuildActions & {
  archiveItem: ArchiveItem;
};

export type ImageBuildActions = LanguageBuildActions & {
  buildDockerImage: BuildDockerImage;
};

export type DockerImageInspectionActions = {
  checkDockerImageExists: CheckDockerImageExists;
  getDockerImageDetails: GetDockerImageDetails;
};

export type EsBuildActions = LanguageBuildActions & {
  installDependencies: InstallDependencies;
  nativeDependencyInstallationRootPath: string;
  sourceMapInstallPath?: string | undefined;
  /** Shared by every function of one build, so the project's production install is worked out once. */
  packageAnalysisCache?: PackageAnalysisCache | undefined;
};

export type StpBuildpackInput = {
  entryfilePath: string;
  requiresGlibcBinaries?: boolean | undefined;
  customDockerBuildCommands?: string[] | undefined;
  excludeDependencies?: string[] | undefined;
  excludeFiles?: string[] | undefined;
  name: string;
  sizeLimit?: number | undefined;
  cwd: string;
  existingDigests: string[];
  additionalDigestInput?: string | undefined;
  activity: PackagingActivity;
  invocationId: string;
  includeFiles?: string[] | undefined;
  distFolderPath: string;
  externals?: string[] | undefined;
  rebuildBinaries?: boolean | undefined;
  debug?: boolean | undefined;
  dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture | undefined;
  /**
   * Set by the Lambda buildpacks, whose output becomes a ZIP. The build digest then also covers the Lambda archive
   * format, each input file's executable bit and the host's executable rule, so an artifact zipped under older rules,
   * before a chmod-only change or on a host that decides executability differently (Windows reads file headers, POSIX
   * reads execute bits) is rebuilt rather than reused. Image builds leave it unset and keep their digests.
   */
  lambdaZip?: boolean | undefined;
  /**
   * Receives the files the build reads as soon as they are known, before it runs, so a caller can watch them when the
   * build then fails.
   */
  reportSourceFiles?: ((sourceFiles: { path: string }[]) => void) | undefined;
};

/** A package the bundle leaves out and the artifact gets installed instead. */
export type ResolvedPackageDependency = {
  name: string;
  version: string;
  /** The real directory of the installed package. */
  path: string;
  /** Why it is not bundled. */
  note?: string | undefined;
  /**
   * Set when the bundle needs it only as an optional peer of a bundled package. A production install has it only when
   * the project depends on it in production, so the artifact gets it only then.
   */
  optionalPeer?: boolean | undefined;
};

export type LanguageSpecificBundleOutput = {
  es?: {
    externalDependencies?: ResolvedPackageDependency[] | undefined;
    packageManager?: SupportedEsPackageManager | undefined;
    /** What a production install of the project gives this code (`getProductionDependencies`). */
    productionDependencies?: string[] | undefined;
  };
  py?: {
    packageManager: 'uv';
    pythonVersion: SupportedPythonVersion;
  };
  java?: {
    useMaven: boolean;
    javaVersion: SupportedJavaVersion;
  };
  ruby?: {
    rubyVersion: SupportedRubyVersion;
  };
  dotnet?: {
    dotnetVersion: SupportedDotnetVersion;
  };
};

export type CreateBundleOutput = {
  digest: string;
  outcome: 'skipped' | 'bundled';
  distIndexFilePath: string;
  distFolderPath: string;
  sourceFiles: { path: string }[];
  languageSpecificBundleOutput: LanguageSpecificBundleOutput;
};

/**
 * Shared progress-message vocabulary for packaging results. Every workload
 * whose artifact is reused verbatim reports the SAME sentence: the CLI's
 * progress presenter collapses children with identical outcomes into one counted row
 * ("21 unchanged — reused from previous deploy"), which only works when the
 * wording matches everywhere.
 */
/**
 * Runs the build of one part of a resource (a function of a web app) as its own group, with its steps inside it. An
 * unchanged artifact ends the group as skipped.
 */
export const runPartActivity = <T extends { outcome?: string | undefined }>(
  activity: PackagingActivity,
  part: string,
  build: (partActivity: PackagingActivity) => Promise<T>
): Promise<T> =>
  activity.run(
    {
      kind: 'PACKAGE_WORKLOAD',
      title: part,
      group: true,
      instance: `${activity.instance}.${part}`,
      ...(activity.subject && { subject: { resource: activity.subject.resource, part } })
    },
    async (partActivity) => {
      const output = await build(partActivity);
      if (output.outcome === 'skipped') partActivity.skip({ outcome: { kind: 'unchanged' } });
      return output;
    }
  );

/** A built container image as an outcome. `sizeMb` is the size Docker reports, in megabytes. */
export const containerImageOutcome = (sizeMb: number, digest?: string): PackagingOutcome => ({
  kind: 'artifact',
  artifact: 'container-image',
  bytes: Math.round(sizeMb * 1024 * 1024),
  ...(digest !== undefined && { digest })
});

export const packagingMessages = {
  unchanged: 'Unchanged (reused from previous deploy)',
  containerImage: (sizeMb: number | string) => `Container image · ${sizeMb} MB`,
  lambdaBundle: ({ size, zippedSize }: { size: string; zippedSize: string }) =>
    `Lambda bundle · ${size} (${zippedSize} zipped)`
} as const;

export type PackagingOutput = {
  /**
   * A number when the artifact was measured; `null` for cached/skipped results and for bundled ES image development
   * builds. Pre-zipped custom artifacts report the sum of their ZIP entries' uncompressed sizes. `undefined` remains
   * in the boundary type for compatibility with callers that may still construct a legacy output.
   */
  size: number | null | undefined;
  zippedSize?: number | undefined;
  imageName?: string | undefined;
  /**
   * The ID of the image a build produced, as Docker reported it for this build. A deployment tags and pushes this
   * image, not whatever `imageName` names by then.
   */
  imageId?: string | undefined;
  digest: string;
  outcome: 'skipped' | 'bundled';
  sourceFiles?: { path: string }[] | undefined;
  artifactPath?: string | undefined;
  distFolderPath?: string | undefined;
  details?: Record<string, unknown> | undefined;
  jobName: string;
  /** All npm modules resolved during bundling (for Lambda functions). */
  resolvedModules?: string[] | undefined;
  /**
   * A Lambda ZIP's source maps, kept outside the package (`takeSourceMapsOutOfPackage`). The deployment stores them
   * in the stack's deployment bucket for the Console. Unset when the build has no map or keeps it in the package.
   */
  sourceMapsPath?: string | undefined;
};
