import type { Activity } from '@application-services/operation-manager';
import type { HelperLambdaPackaging, PackageWorkloadOutput } from '@domain-services/packaging-manager/types';
import type { StpAstroWeb } from '@domain-services/config-manager/resolved-types/astro-web';
import type { StpNextjsWeb } from '@domain-services/config-manager/resolved-types/nextjs-web';
import type { StpNuxtWeb } from '@domain-services/config-manager/resolved-types/nuxt-web';
import type { StpRemixWeb } from '@domain-services/config-manager/resolved-types/remix-web';
import type { StpSolidStartWeb } from '@domain-services/config-manager/resolved-types/solidstart-web';
import type { StpSvelteKitWeb } from '@domain-services/config-manager/resolved-types/sveltekit-web';
import type { StpTanStackWeb } from '@domain-services/config-manager/resolved-types/tanstack-web';
import type { NativeBinaryLayerResult } from '@stacktape/packaging/es/native-dependencies';
import type {
  BuildDockerImage,
  DockerBuildOutputArchitecture,
  ImageCache,
  PackagingActivity,
  PackagingOutput
} from '@stacktape/packaging/runtime-contracts';
import { packagingMessages } from '@stacktape/packaging/runtime-contracts';
import type { LambdaEntrypoint } from '@stacktape/packaging/split-bundler/types';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import AdmZip from 'adm-zip';
import {
  archiveFiles,
  createSharedLayerCompatibilityCheck
} from '@domain-services/deployment-artifact-manager/shared-layer-compatibility';
import { dirname, isAbsolute, join, resolve, relative } from 'node:path';
import ci from 'ci-info';
import { operationProgress, runDeclared, runDeclaredTogether } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { pendingOperations } from '@application-services/command-lifecycle/pending-operations';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import {
  getTagValue,
  parseSharedLayersTag,
  layerNameOfArn
} from '@domain-services/deployment-artifact-manager/shared-layers';
import { tagNames } from '@stacktape/naming/tag-names';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { settleAllBeforeThrowing } from '@utils/misc';
import { ec2Manager } from '@domain-services/ec2-manager';
import { fsPaths } from 'src/config/runtime-paths';
import { LAMBDA_TRACING_RUNTIME_DIST_PATH, SOURCE_MAP_INSTALL_DIST_PATH } from 'src/config/project-paths';
import { buildLayerS3Key, getEcrCacheImageTag } from '@domain-services/deployment-artifact-manager/artifact-names';
import { getJobName, getLocalImageName } from '@stacktape/naming/workload-names';
import { buildNativeBinaryLayer, planLambdaDependencies } from '@stacktape/packaging/es/native-dependencies';
import { createPackageAnalysisCache } from '@stacktape/packaging/es/installed-packages';
import type { PackageAnalysisCache } from '@stacktape/packaging/es/installed-packages';
import { buildSplitBundle } from '@stacktape/packaging/split-bundler/bundler';
import { getLambdaRuntimeFromNodeTarget } from '@stacktape/packaging/bundlers/es/utils';
import { STACKTAPE_BUILDPACK_IMPLEMENTATION_VERSION } from '@stacktape/packaging/bundlers/constants';
import { assignChunksToLayers, DEFAULT_LAYER_CONFIG } from '@stacktape/packaging/split-bundler/layer-assignment';
import { createLayerArtifacts } from '@stacktape/packaging/split-bundler/layer-builder';
import { buildUsingCustomArtifact } from '@stacktape/packaging/artifact/custom-artifact';
import { buildUsingDockerfile } from '@stacktape/packaging/image/dockerfile';
import { buildUsingRailpack } from '@stacktape/packaging/image/railpack';
import { buildHostingBucket } from '@stacktape/packaging/web/hosting-bucket-build';
import { createNextjsWebArtifacts } from '@stacktape/packaging/web/nextjs-web';
import { createSsrWebArtifacts } from '@stacktape/packaging/web/ssr-web-shared';
import {
  getSsrWebDefaultCommand,
  SSR_WEB_FRAMEWORK_CONFIGS,
  type SsrWebResourceType
} from '@domain-services/calculated-stack-overview-manager/resource-resolvers/_utils/ssr-web-shared';

import { RELEASE_IMAGE_CONTAINER_NAME } from '@stacktape/naming/workload-names';
import { codeSwapIntegration } from '../code-swap/integration';
import { buildJsBundleImage } from '@stacktape/packaging/buildpacks/js-bundle-image';
import { buildJsBundleLambda } from '@stacktape/packaging/buildpacks/js-bundle-lambda';
import { buildGoLambda } from '@stacktape/packaging/buildpacks/go-lambda-buildpack';
import { buildJavaLambda } from '@stacktape/packaging/buildpacks/java-lambda-buildpack';
import { buildRubyLambda } from '@stacktape/packaging/buildpacks/rb-lambda-buildpack';
import { buildDotnetLambda } from '@stacktape/packaging/buildpacks/dotnet-lambda-buildpack';
import { buildPythonLambda } from '@stacktape/packaging/buildpacks/py-lambda-buildpack';
import { buildRustLambda } from '@stacktape/packaging/buildpacks/rust-lambda-buildpack';
import {
  buildDockerImage,
  checkDockerImageExists,
  ensureStacktapeBuilder,
  defaultBuilderReadsCurrentDockerfiles,
  needsStacktapeBuilder,
  execDocker,
  getDockerImageDetails,
  getDockerBuildxSupportedPlatforms,
  getLocalImageDigestReference,
  installDockerPlatforms,
  isDockerImagePresent,
  isDockerRunning,
  pullDockerImage
} from '@utils/docker';
import { keepBaseImagePulled } from '@utils/base-images';
import { getImageRuntimeTools } from './image-runtime-tools';
import { dependencyInstaller } from '@domain-services/packaging-manager/dependency-installer';
import { createCliPackagingError } from '@domain-services/packaging-manager/errors';
import { CliError } from '@utils/errors';
import { exec } from '@utils/exec';
import { getFileExtension } from '@utils/fs-utils';
import { runRailpackPrepare } from '@domain-services/packaging-manager/railpack-command';
import { RAILPACK_FRONTEND_IMAGE } from 'src/config/railpack';
import { archiveItem } from './timed-archive';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { markTiming, startTiming, timeAsync } from '@utils/timings';
import { rename } from 'fs-extra';
import objectHash from 'object-hash';
import { resolveEnvironmentDirectives } from 'src/commands/dev/utils';
import type { BatchJobResources } from '@stacktape/config/batch-jobs';
import type {
  BatchJobContainerPackaging,
  BuildpackCwImagePackagingProps,
  BuildpackLambdaPackagingProps,
  ContainerWorkloadContainerPackaging,
  JsBundleCwImagePackagingProps,
  JsBundleLambdaPackagingProps,
  LambdaPackaging
} from '@stacktape/config/deployment-artifacts';
import type { ContainerWorkloadResourcesConfig } from '@stacktape/config/multi-container-workloads';
import type { LambdaRuntime } from '@stacktape/config/primitives';
import type { EnvironmentVar } from '@stacktape/config/shared';
import { resolveNodeVersion } from '@stacktape/packaging/bundlers/node-version';
import { getFileSizeBytes, getFolderSizeBytes } from '@stacktape/packaging/fs/files';
import { getSplitFunctionDigest } from '@stacktape/packaging/split-bundler/function-digest';
import { takeSourceMapsOutOfPackage } from '@stacktape/packaging/es/packaged-source-map';
import {
  formatBytesAsMb,
  getLambdaCombinedUnzippedSizeBytes,
  LAMBDA_MAX_COMBINED_UNZIPPED_SIZE_BYTES,
  LAMBDA_MAX_LAYERS
} from '@stacktape/packaging/artifact/lambda-limits';
import { loadFromJavascript, loadFromTypescript } from '@utils/file-loaders';
import { IDENTIFIER_FOR_MISSING_OUTPUT, isJsEntryFileExtension } from '@config';
import { getStableBuildpackDigestProps } from './artifact-digest-inputs';
import type { PackagingTarget } from './types';

import { selectSplitBundlingGroup } from './split-bundling-policy';
import { groupCompatibleNativeDependencies } from './native-layer-groups';
import {
  getDotnetBuildVersionForRuntime,
  getJavaBuildVersionForRuntime,
  getPythonBuildVersionForRuntime,
  getRubyBuildVersionForRuntime,
  isManagedRuntimeLanguage
} from './runtime-build-version';
import { getLambdaRuntime } from '@domain-services/config-manager/utils/lambdas';

const formatLambdaSize = ({ sizeMB, sizeKB }: { sizeMB: number; sizeKB: number }) => {
  if (Number.isNaN(sizeMB) || Number.isNaN(sizeKB)) {
    return '0 KB';
  }
  if (sizeMB >= 0.1) {
    return `${sizeMB} MB`;
  }
  return `${sizeKB} KB`;
};

const loadPackagingModuleExport = async <T>({
  filePath,
  exportName
}: {
  filePath: string;
  exportName: string;
}): Promise<T> => {
  const load =
    filePath.endsWith('.js') || filePath.endsWith('.cjs') || filePath.endsWith('.mjs')
      ? loadFromJavascript
      : loadFromTypescript;
  return load({ filePath, exportName }) as Promise<T>;
};

const getCacheRef = (jobName: string) => {
  const repositoryUrl = deploymentArtifactManager.repositoryUrl;
  if (!repositoryUrl) return undefined;
  return `${repositoryUrl}:${getEcrCacheImageTag(jobName)}`;
};

/** The platform Docker builds on natively: Docker Desktop and Linux engines run on the host's architecture. */
const HOST_DOCKER_PLATFORM = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';

/** Errors of a variable that reads a resource of this stack before that resource has the value deployed. */
const NOT_DEPLOYED_YET_CODES = new Set(['DIRECTIVE_RESOURCE_NOT_DEPLOYED', 'DIRECTIVE_RESOURCE_PARAM_UNRESOLVED']);

/**
 * The environment a web build runs with. Each variable resolves on its own. A variable that reads a value of this
 * stack that is not deployed yet is left out of the build with a warning: the build cannot have it. That happens on
 * the first deployment, or when this deployment adds the value, such as the URL of a first custom domain. Any other
 * error stops the build, named with its variable: building without a value the configuration asks for, such as a
 * secret that cannot be read or a parameter name the resource does not have, produces a broken site.
 */
export const resolveWebBuildEnvironment = async ({
  resourceName,
  environment
}: {
  resourceName: string;
  environment: EnvironmentVar[] | undefined;
}): Promise<EnvironmentVar[]> => {
  const leaveOut = (variable: EnvironmentVar, reason: string) => {
    tuiManager.warn(`Building \`${resourceName}\` without environment variable \`${variable.name}\`: ${reason}`);
    return undefined;
  };
  const resolved = await Promise.all(
    (environment ?? []).map(async (variable) => {
      let resolvedVariable: EnvironmentVar;
      try {
        resolvedVariable = (await resolveEnvironmentDirectives(variable)) as EnvironmentVar;
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        if (NOT_DEPLOYED_YET_CODES.has(error.code)) {
          return leaveOut(
            variable,
            globalStateManager.command === 'package' ? '`package` does not read the deployed stack.' : error.message
          );
        }
        throw new CliError({
          category: error.category,
          code: error.code,
          message: `Cannot resolve environment variable \`${variable.name}\` for the build of \`${resourceName}\`. ${error.message}`,
          hints: error.hints,
          cause: error
        });
      }
      // A `$CfResourceParam` of a deployed resource whose output this deployment adds.
      if (String(resolvedVariable.value).includes(IDENTIFIER_FOR_MISSING_OUTPUT)) {
        return leaveOut(variable, 'the value it reads is added by this deployment.');
      }
      return resolvedVariable;
    })
  );
  return resolved.filter((variable) => variable !== undefined);
};

const doesTargetStackExist = () => {
  return Boolean(stackManager.existingStackDetails && stackManager.existingStackResources.length);
};

/**
 * The caches in ECR are for builders that start without the layers of the previous build: CI runners. An image starts
 * from its previous version where that is enough (`ImageCache`), and otherwise from a cache of every build step, which
 * adds a cache import and export to every build and, on Docker's classic image store, a separate builder. A developer
 * machine keeps Docker's own build cache between deployments, so it builds with that and pushes only the layers ECR
 * does not have yet.
 */
const shouldUseRemoteDockerCache = () => {
  return (
    ci.isCI &&
    globalStateManager.command !== 'dev' &&
    !globalStateManager.args.disableDockerRemoteCache &&
    doesTargetStackExist()
  );
};

type UserCodeLambda = (typeof configManager.allUserCodeLambdas)[number];

/** How many layers the configuration attaches to a function. */
const getConfiguredLayerCount = (name: string): number => {
  const resource = configManager.allUserCodeLambdas.find((lambda) => lambda.name === name);
  // Edge functions carry no layers, but the union type admits them.
  return (resource as { layers?: unknown[] } | undefined)?.layers?.length ?? 0;
};

type PackageAllWorkloadsOptions = {
  commandCanUseCache: boolean;
  /** If provided, only package workloads whose names are in this list */
  onlyWorkloads?: string[];
  /** Workloads not to package: a dev stack keeps the deployed code of functions its session leaves out. */
  excludeWorkloads?: string[];
  /** Images not to build, because the deployment keeps using the ones it has. */
  excludeImageJobs?: string[];
};

export class PackagingManager {
  #packagedJobs: PackageWorkloadOutput[] = [];
  /** The files each job's build reads, recorded before the build runs, so they are known when it fails. */
  #attemptedSourceFiles = new Map<string, string[]>();
  // Packaging and transition preparation inspect the same deployed generation before any function mutation.
  #deployedFunctions = new Map<string, ReturnType<typeof awsSdkManager.lambda.getFunctionDeployment>>();
  #deployedFunctionZips = new Map<string, Promise<AdmZip>>();
  #deployedLayerZips = new Map<string, Promise<AdmZip>>();

  getDeployedFunction = (lambdaResourceName: string) => {
    if (!this.#deployedFunctions.has(lambdaResourceName))
      this.#deployedFunctions.set(
        lambdaResourceName,
        awsSdkManager.lambda.getFunctionDeployment({ lambdaResourceName })
      );
    return this.#deployedFunctions.get(lambdaResourceName)!;
  };

  getDeployedFunctionZip = (lambdaResourceName: string): Promise<AdmZip> => {
    if (!this.#deployedFunctionZips.has(lambdaResourceName))
      this.#deployedFunctionZips.set(
        lambdaResourceName,
        (async () => {
          const current = await this.getDeployedFunction(lambdaResourceName);
          return new AdmZip(await awsSdkManager.lambda.downloadArtifact({ location: current.Code?.Location }));
        })()
      );
    return this.#deployedFunctionZips.get(lambdaResourceName)!;
  };

  getDeployedLayerZip = (arn: string): Promise<AdmZip> => {
    if (!this.#deployedLayerZips.has(arn))
      this.#deployedLayerZips.set(
        arn,
        (async () => {
          const version = await awsSdkManager.lambda.getLayerVersion({ arn });
          return new AdmZip(await awsSdkManager.lambda.downloadArtifact({ location: version.Content?.Location }));
        })()
      );
    return this.#deployedLayerZips.get(arn)!;
  };
  #layerArtifacts: Array<{
    layerNumber: number;
    layerPath: string;
    chunks: string[];
    sizeBytes: number;
    /** Content-based hash for caching */
    contentHash: string;
    /** S3 key computed during packaging, used for both template and upload */
    s3Key: string;
    /** The chunks' source maps, kept outside the layer for the deployment bucket. */
    sourceMapsPath?: string | undefined;
  }> = [];

  /** Native/external dependency layers (bcrypt, sharp, explicit externals, etc.) - separate from chunk layers. */
  #nativeBinaryLayers: Array<NativeBinaryLayerResult & { layerNumber: number; s3Key: string }> = [];

  /** Maps lambda name -> set of layer numbers it uses (for chunk layers) */
  #lambdaLayerMap: Map<string, Set<number>> = new Map();

  /** Maps each Lambda to its compatible native dependency layer. */
  #nativeBinaryLayerByLambda: Map<string, number> = new Map();

  /**
   * Docker setup for this process, started by the first job that needs each part. Jobs that ask while a part is being
   * prepared wait for the same attempt. A failed attempt is forgotten, so a later build (a `dev` rebuild, say) tries
   * again.
   */
  #dockerPreparations = new Map<string, Promise<unknown>>();

  #prepareDockerOnce = <Value>(part: string, prepare: () => Promise<Value>): Promise<Value> => {
    const started = this.#dockerPreparations.get(part) as Promise<Value> | undefined;
    if (started !== undefined) {
      return started;
    }
    const preparation = prepare().catch((error: unknown) => {
      this.#dockerPreparations.delete(part);
      throw error;
    });
    this.#dockerPreparations.set(part, preparation);
    return preparation;
  };

  /** Installs emulation for `platform` only when the current builder does not support it yet. */
  #prepareDockerPlatform = (platform: string) =>
    this.#prepareDockerOnce(`platform ${platform}`, () =>
      timeAsync(
        'docker:build-platforms',
        async () => {
          const supportedPlatforms = await this.#prepareDockerOnce(
            'supported platforms',
            getDockerBuildxSupportedPlatforms
          );
          const isMissing = !supportedPlatforms.includes(platform);
          markTiming('docker:missing-build-platforms', { platform, count: isMissing ? 1 : 0 });
          if (isMissing) {
            await installDockerPlatforms([platform]);
          }
        },
        { platform }
      )
    );

  /** Prepares the platform a Docker command names with `--platform`, when it names one. */
  #prepareRequestedDockerPlatform = async (args: string[]) => {
    const platformIndex = args.indexOf('--platform');
    const platform = platformIndex === -1 ? undefined : args[platformIndex + 1];
    if (platform) {
      await this.#prepareDockerPlatform(platform);
    }
  };

  /** Keeps a base image of a generated Dockerfile in the local image store; see `keepBaseImagePulled`. */
  #prepareBaseImage = ({ reference, platform }: { reference: string; platform: string | undefined }) =>
    this.#prepareDockerOnce(`base image ${platform ?? 'native'} ${reference}`, () =>
      timeAsync(
        'docker:base-image',
        async () =>
          markTiming('docker:base-image-outcome', {
            outcome: await keepBaseImagePulled({
              reference,
              platform,
              pull: pullDockerImage,
              isPresent: isDockerImagePresent
            })
          }),
        { platform: platform ?? 'native' }
      )
    );

  #prepareRemoteDockerCache = () =>
    this.#prepareDockerOnce('remote cache', () =>
      timeAsync('docker:remote-cache', async () => {
        // Registry cache pulls and exports authenticate at build time. Builds would otherwise coast on the credential
        // a previous deploy persisted, and ECR tokens expire after 12 hours: the first redeploy after an idle
        // half-day would fail every cache export with 403. The upload reuses this login.
        await Promise.all([
          needsStacktapeBuilder({ registryCache: true }).then((needed) =>
            needed ? ensureStacktapeBuilder() : undefined
          ),
          deploymentArtifactManager.loginToEcr()
        ]);
      })
    );

  /**
   * The Docker and Railpack runners jobs receive. Each prepares what its own command needs just before running it:
   * the platform the command names, and the registry cache builder and login when an image build uses the cache. A
   * job that never runs such a command prepares nothing. The Railpack planner needs no Docker preparation; where it
   * runs in a container, that container is the host's own platform.
   */
  #dockerRunners = {
    buildDockerImage: async ({
      baseImages,
      builderImages,
      cacheFromRef,
      cacheToRef,
      imageCache,
      ...buildOptions
    }: Parameters<BuildDockerImage>[0]) => {
      // The image's own cache works on Docker's default builder, which may be too old for a customer's Dockerfile
      // commands; a build that contains them names the registry cache too. Docker is asked here, not earlier: an
      // unchanged image needs no Docker.
      const usesImageCache =
        imageCache !== undefined && (!(cacheFromRef || cacheToRef) || (await defaultBuilderReadsCurrentDockerfiles()));
      const options = {
        ...buildOptions,
        ...(usesImageCache
          ? { imageCache, cacheFromRef: undefined, cacheToRef: undefined }
          : { imageCache: undefined, cacheFromRef, cacheToRef })
      };
      const usesRemoteCache = Boolean(options.cacheFromRef || options.cacheToRef);
      // Stacktape's builder runs in its own container and never reads the local image store. A build that starts from a
      // cache in the registry may need only some of its base images, so it pulls them itself.
      const readsLocalStore =
        !usesRemoteCache && !options.imageCache && !(await needsStacktapeBuilder({ builderImages }));
      await Promise.all(
        [
          options.dockerBuildOutputArchitecture
            ? this.#prepareDockerPlatform(options.dockerBuildOutputArchitecture)
            : Promise.resolve(),
          usesRemoteCache ? this.#prepareRemoteDockerCache() : Promise.resolve(),
          options.imageCache?.previousImage ? deploymentArtifactManager.loginToEcr() : Promise.resolve(),
          readsLocalStore
            ? (baseImages ?? []).map((reference) =>
                this.#prepareBaseImage({ reference, platform: options.dockerBuildOutputArchitecture })
              )
            : [],
          // A frontend runs on the builder's platform whatever the build targets.
          readsLocalStore
            ? (builderImages ?? []).map((reference) =>
                this.#prepareBaseImage({ reference, platform: HOST_DOCKER_PLATFORM })
              )
            : []
        ].flat()
      );
      return buildDockerImage({ ...options, ...(builderImages ? { builderImages } : {}) });
    },
    runDocker: async (...[commands, options]: Parameters<typeof execDocker>) => {
      await this.#prepareRequestedDockerPlatform(commands);
      return execDocker(commands, options);
    },
    runRailpackPrepare,
    pinLocalBaseImage: async ({ reference, platform }: { reference: string; platform: string | undefined }) => {
      await this.#prepareBaseImage({ reference, platform });
      return (await getLocalImageDigestReference(reference)) ?? reference;
    }
  };

  init = async () => {};

  clearPackagedJobs() {
    this.#packagedJobs = [];
    this.#deployedFunctions.clear();
    this.#deployedFunctionZips.clear();
    this.#deployedLayerZips.clear();
    this.#layerArtifacts = [];
    this.#nativeBinaryLayers = [];
    this.#lambdaLayerMap.clear();
    this.#nativeBinaryLayerByLambda.clear();
  }

  /**
   * The files the last build of the job reads, when its build reported them; also after a failed build. Taking them
   * removes them. `clearPackagedJobs` leaves them, because `dev` starts functions in parallel and each clears the jobs.
   */
  takeAttemptedSourceFiles(jobName: string) {
    const sourceFiles = this.#attemptedSourceFiles.get(jobName);
    this.#attemptedSourceFiles.delete(jobName);
    return sourceFiles;
  }

  getPackagingOutputForJob(jobName: string) {
    return this.#packagedJobs.find((job) => job.jobName === jobName) || null;
  }

  /**
   * Records what a command returns and reports for a packaged workload: its identity, size and artifact. A packaging
   * result also carries every source file it traced and internal details; a Next.js or SSR build lists thousands of
   * them, and returning those made the `package` command's agent output too large to be delivered at all.
   */
  #recordPackagedJob = (result: PackagingOutput) => {
    this.#packagedJobs.push({
      jobName: result.jobName,
      digest: result.digest,
      skipped: result.outcome === 'skipped',
      size: result.size,
      ...(result.artifactPath === undefined ? {} : { artifactPath: result.artifactPath }),
      ...(result.imageId === undefined ? {} : { imageId: result.imageId }),
      ...(result.resolvedModules === undefined ? {} : { resolvedModules: result.resolvedModules })
    });
  };

  /**
   * Check if a lambda uses shared layers.
   */
  shouldLambdaUseSharedLayer(lambdaName: string): boolean {
    return (this.#lambdaLayerMap.get(lambdaName)?.size ?? 0) > 0 || this.#nativeBinaryLayerByLambda.has(lambdaName);
  }

  /**
   * Get layer artifacts for a specific layer number.
   */
  getLayerArtifact(layerNumber: number) {
    // Layer 0 is native binary layer
    const nativeLayer = this.#nativeBinaryLayers.find((layer) => layer.layerNumber === layerNumber);
    if (nativeLayer) {
      return {
        layerNumber: nativeLayer.layerNumber,
        layerPath: nativeLayer.layerPath,
        chunks: [], // Native layer doesn't have chunks
        sizeBytes: nativeLayer.sizeBytes,
        contentHash: nativeLayer.contentHash,
        s3Key: nativeLayer.s3Key
      };
    }
    return this.#layerArtifacts.find((l) => l.layerNumber === layerNumber) || null;
  }

  /**
   * Get all layer artifacts (chunk layers + native binary layer).
   */
  getLayerArtifacts() {
    const allLayers = [...this.#layerArtifacts];

    for (const nativeLayer of this.#nativeBinaryLayers) {
      allLayers.unshift({
        layerNumber: nativeLayer.layerNumber,
        layerPath: nativeLayer.layerPath,
        chunks: [],
        sizeBytes: nativeLayer.sizeBytes,
        contentHash: nativeLayer.contentHash,
        s3Key: nativeLayer.s3Key
      });
    }

    return allLayers;
  }

  /**
   * Which Node Lambdas are built together, and which keep the ordinary per-Lambda path.
   *
   * Building them together is what lets code several of them share be packaged once, as a layer
   * they all use, instead of copied into every artifact.
   *
   * The ordinary Lambda buildpack remains the fallback for what the split path cannot serve. Docker
   * is not asked here: it is needed only for a native dependency whose installed files do not run on
   * Lambda, and the split build then requires it before any artifact is written.
   */
  #partitionNodeLambdas<
    Candidate extends {
      packaging: LambdaPackaging;
      architecture?: 'x86_64' | 'arm64' | undefined;
      runtime?: LambdaRuntime | undefined;
    }
  >(nodeLambdas: Candidate[]): { split: Candidate[]; perFunction: Candidate[] } {
    // A dev stack builds every function on its own. Its session deploys each function it runs from such a build, so
    // shared layers would only tie the code of a function the session leaves out to the build of the others.
    if (globalStateManager.args.disableLayerOptimization || configManager.deploymentContext.command === 'dev') {
      return { split: [], perFunction: nodeLambdas };
    }
    return selectSplitBundlingGroup(nodeLambdas);
  }

  /**
   * Get layer numbers that a lambda should use.
   * Returns array of layer numbers (0 for native binaries, 1-5 for chunks) used by this lambda.
   */
  getLayerNumbersForLambda(lambdaName: string): number[] {
    const layerNumbers: number[] = [];

    // Add native binary layer (layer 0) if this lambda uses native deps
    const nativeLayerNumber = this.#nativeBinaryLayerByLambda.get(lambdaName);
    if (
      nativeLayerNumber !== undefined &&
      this.#nativeBinaryLayers.some((layer) => layer.layerNumber === nativeLayerNumber)
    ) {
      layerNumbers.push(nativeLayerNumber);
    }

    // Add chunk layers (1-5)
    const chunkLayerNumbers = this.#lambdaLayerMap.get(lambdaName);
    if (chunkLayerNumbers) {
      layerNumbers.push(...Array.from(chunkLayerNumbers));
    }

    return layerNumbers.sort((left, right) => left - right);
  }

  /**
   * Check if a lambda uses the native binary layer.
   */
  lambdaUsesNativeBinaryLayer(lambdaName: string): boolean {
    return this.#nativeBinaryLayerByLambda.has(lambdaName);
  }

  /**
   * Get native binary layer artifact if one was created.
   */
  getNativeBinaryLayer() {
    return this.#nativeBinaryLayers[0] ?? null;
  }

  /**
   * Legacy method - returns empty array as layer ARNs are resolved at deploy time.
   */
  getLayerArnsForFunction(_functionName: string): string[] {
    return [];
  }

  /**
   * Get pending shared layer(s) that need to be published.
   * Returns the first layer artifact if there are any, null otherwise.
   */
  getPendingSharedLayer(): { layerPath: string; layerNumber: number } | null {
    const first = this.getLayerArtifacts()[0];
    if (!first) return null;
    return { layerPath: first.layerPath, layerNumber: first.layerNumber };
  }

  /**
   * Get shared layer info after publishing.
   * For now returns null as layers are created via CloudFormation.
   */
  getSharedLayerInfo(): null {
    // Layer ARNs are resolved at deploy time via CloudFormation
    return null;
  }

  /**
   * Zip shared layers for upload, each beside its directory as `<layerPath>.zip`. A deployment passes exactly the chunk
   * and native-dependency layers its bucket does not hold yet.
   */
  publishSharedLayer = async (layers: { layerPath: string }[]): Promise<void> => {
    await Promise.all(
      layers.map(({ layerPath }) =>
        archiveItem({
          absoluteSourcePath: layerPath,
          format: 'zip',
          parallelZip: true
        })
      )
    );
  };

  /**
   * Package all Node.js lambdas using Bun's code splitting.
   * This bundles all lambdas together in a single pass, creating shared chunks automatically.
   */
  #packageNodeLambdasWithSplitBundling = async ({
    nodeLambdas,
    commandCanUseCache,
    packageAnalysisCache,
    parent,
    groups,
    chunkNaming = 'input-set'
  }: {
    /** The packaging activity: the shared layer's build is its child. */
    parent: Activity;
    /** Each function's group activity, by function name. */
    groups: Map<string, Activity>;
    nodeLambdas: Array<{
      name: string;
      type: string;
      packaging: LambdaPackaging;
      architecture?: 'x86_64' | 'arm64';
      runtime?: LambdaRuntime;
    }>;
    commandCanUseCache: boolean;
    packageAnalysisCache: PackageAnalysisCache;
    chunkNaming?: 'input-set' | 'content';
  }): Promise<void> => {
    if (nodeLambdas.length === 0) return;
    this.#layerArtifacts = [];
    this.#nativeBinaryLayers = [];
    this.#lambdaLayerMap.clear();
    this.#nativeBinaryLayerByLambda.clear();

    // Prepare entrypoints for split bundling
    const entrypoints: LambdaEntrypoint[] = nodeLambdas.map(({ name, type, packaging }) => {
      const jobName = getJobName({ workloadName: name, workloadType: type });
      return {
        name,
        entryfilePath: join(globalStateManager.workingDir, (packaging.properties as any).entryfilePath),
        jobName,
        distFolderPath: fsPaths.absoluteLambdaArtifactFolderPath({
          jobName,
          invocationId: globalStateManager.invocationId
        })
      };
    });

    /*
     * Every Lambda in the group shares one compatibility key, so the build inputs the single
     * `Bun.build` call needs are the same for all of them and the first one's are the group's.
     * `selectSplitBundlingGroup` admits only the Stacktape buildpack, so the narrow always holds.
     */
    const firstLambda = nodeLambdas[0];
    if (firstLambda.packaging.type !== 'js-bundle') {
      throw createCliPackagingError({
        type: 'PACKAGING',
        message: `Function ${firstLambda.name} cannot be built together with other functions: its packaging is ${firstLambda.packaging.type}.`
      });
    }
    const sharedPackagingProperties = firstLambda.packaging.properties;
    const languageSpecificConfig = sharedPackagingProperties;
    const nodeVersion = resolveNodeVersion({
      nodeVersion: languageSpecificConfig.nodeVersion,
      runtime: firstLambda.runtime,
      target: 'lambda'
    });

    const sharedLayerStep = parent.child({
      kind: 'BUILD_CODE',
      title: 'Building shared lambda dependencies',
      instance: 'shared-layer',
      label: 'shared layer'
    });
    // Each function shows its build from the start.
    const lambdaSteps = new Map<string, Activity>();
    for (const { name } of nodeLambdas) {
      lambdaSteps.set(name, groups.get(name)!.child({ kind: 'BUILD_CODE', title: 'Identifying shared resources' }));
    }

    const configuredTsConfigPath = languageSpecificConfig?.tsConfigPath;
    const explicitTsConfigPath = configuredTsConfigPath
      ? isAbsolute(configuredTsConfigPath)
        ? configuredTsConfigPath
        : join(globalStateManager.workingDir, configuredTsConfigPath)
      : undefined;
    if (explicitTsConfigPath && !existsSync(explicitTsConfigPath)) {
      throw createCliPackagingError({
        type: 'PACKAGING',
        message: `Configured TypeScript configuration file does not exist: ${configuredTsConfigPath}.`
      });
    }
    const defaultTsConfigPath = join(globalStateManager.workingDir, 'tsconfig.json');
    const tsConfigPath = explicitTsConfigPath ?? (existsSync(defaultTsConfigPath) ? defaultTsConfigPath : undefined);

    /*
     * AWS attaches at most 5 layers to a function, and shared chunks are not the only claimants: the
     * user's own layers and this build's native-dependency layer are counted too. Taking the default
     * three chunk layers regardless means a function with two layers of its own and a native dependency
     * asks for six, and synthesis rejects the whole deployment after packaging has already run — telling
     * the user to remove layers Stacktape chose for them. Packing into fewer layers instead leaves more
     * code in each package, which is the lesser cost.
     */
    const mostUserLayersOnOneLambda = Math.max(0, ...nodeLambdas.map(({ name }) => getConfiguredLayerCount(name)));

    const endSplitBuild = startTiming('split:build', { functions: entrypoints.length });
    // Every function in a split build has the same architecture.
    const architecture = nodeLambdas[0]?.architecture === 'arm64' ? 'arm64' : 'x64';
    const splitResult = await buildSplitBundle({
      chunkNaming,
      entrypoints,
      sharedOutdir: fsPaths.absoluteSplitBundleOutdir({ invocationId: globalStateManager.invocationId }),
      cwd: globalStateManager.workingDir,
      ...(tsConfigPath ? { tsConfigPath } : {}),
      minify: languageSpecificConfig?.minify ?? true,
      minifyIdentifiers: languageSpecificConfig?.minifyIdentifiers ?? false,
      // A layer of the user's can bring SDK code or patch the runtime's.
      bundleAwsSdk: languageSpecificConfig?.bundleAwsSdk ?? (mostUserLayersOnOneLambda > 0 ? false : undefined),
      sourceMaps: languageSpecificConfig?.disableSourceMaps ? 'disabled' : 'external',
      sourceMapBannerType: 'pre-compiled',
      excludeDependencies: sharedPackagingProperties.excludeDependencies || [],
      dependenciesToExcludeFromBundle: languageSpecificConfig?.dependenciesToExcludeFromBundle || [],
      isLambda: true,
      nodeTarget: nodeVersion,
      architecture,
      packageAnalysisCache,
      ...(!globalStateManager.args.disableLayerOptimization && {
        assignLayers: ({ chunkAnalysis, needsDependencyLayer }) => {
          const chunkLayerBudget = Math.max(
            1,
            Math.min(
              DEFAULT_LAYER_CONFIG.maxLayers,
              LAMBDA_MAX_LAYERS - mostUserLayersOnOneLambda - (needsDependencyLayer ? 1 : 0)
            )
          );
          const endAssignLayers = startTiming('split:assign-layers');
          const assignment = assignChunksToLayers(chunkAnalysis, {
            ...DEFAULT_LAYER_CONFIG,
            maxLayers: chunkLayerBudget
          });
          endAssignLayers({ layeredChunks: assignment.layeredChunks.length });
          return assignment;
        }
      }),
      installDependencies: async () => {
        // Each entry file resolves against its own package; the installer joins repeated roots.
        for (const rootProjectDirPath of new Set(entrypoints.map(({ entryfilePath }) => dirname(entryfilePath)))) {
          await dependencyInstaller.install({
            rootProjectDirPath,
            activity: sharedLayerStep
          });
        }
      },
      createPackagingError: ({ message, hint, cause }) =>
        createCliPackagingError({ type: 'PACKAGING', message, hint, cause })
    });
    const { layerAssignment } = splitResult;
    endSplitBuild({ ...splitResult.timings, sharedChunks: splitResult.sharedChunkCount });

    // Packages the bundle leaves out (native ones, and any the configuration excludes from it) go to a dependency
    // layer: uploaded once, used by every function that needs it.
    const lambdasWithExternalDependencies = Array.from(splitResult.lambdaOutputs.entries()).filter(
      ([, output]) => output.externalDependencies.length > 0
    );
    const buildNativeLayers = async () => {
      if (!lambdasWithExternalDependencies.length) return [];
      const dependencyGroups = groupCompatibleNativeDependencies(
        lambdasWithExternalDependencies.map(([lambdaName, output]) => ({
          lambdaName,
          dependencies: output.externalDependencies
        }))
      );
      const plans = await Promise.all(
        dependencyGroups.map(({ dependencies, lambdaNames }) =>
          planLambdaDependencies({
            dependencies,
            productionDependencies: new Set(
              lambdaNames.flatMap((lambdaName) => splitResult.lambdaOutputs.get(lambdaName)!.productionDependencies)
            ),
            architecture,
            excludedNames: sharedPackagingProperties.excludeDependencies,
            // The group shares this setting; without it the functions run without `--enable-source-maps`.
            withoutSourceMaps: !languageSpecificConfig.keepSourceMapsInPackage,
            cache: packageAnalysisCache
          })
        )
      );
      const packagesToInstall = plans.flatMap(({ packagesToInstallForLambda }, groupIndex) =>
        packagesToInstallForLambda.map(
          ({ name }) => `${name} (used by ${dependencyGroups[groupIndex]!.lambdaNames.join(', ')})`
        )
      );
      if (packagesToInstall.length > 0 && !(await isDockerRunning())) {
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `Docker is not running or not installed, and these native dependencies must be installed for Lambda in Docker: ${packagesToInstall.join('; ')}. Their installed files were built for another platform or compiled on this machine.`,
          hint: 'Start Docker, or install it from https://www.docker.com/products/docker-desktop/, and retry. On Linux x64 or arm64 with glibc, a fresh install of the dependencies usually needs no Docker.'
        });
      }

      const endNativeLayers = startTiming('split:native-layers', { groups: dependencyGroups.length });
      const nativeLayers = await settleAllBeforeThrowing(
        dependencyGroups.map(async ({ dependencies, lambdaNames }, groupIndex) => {
          // Preserve layer 0 for the ordinary single-group case. Additional version-isolated layers use a disjoint
          // range so their logical IDs cannot collide with shared chunk layers 1-5.
          const layerNumber = groupIndex === 0 ? 0 : 99 + groupIndex;
          const nativeLayer = await buildNativeBinaryLayer({
            dependencies,
            plan: plans[groupIndex]!,
            installationRootPath: join(
              fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId }),
              '_bin-install'
            ),
            layerBasePath: `${fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId })}/layers`,
            lambdaRuntimeVersion: getLambdaRuntimeFromNodeTarget(String(nodeVersion)),
            usedByLambdas: lambdaNames,
            layerName: groupIndex === 0 ? 'layer-native' : `layer-native-${layerNumber}`,
            runDocker: this.#dockerRunners.runDocker
          });
          return {
            ...nativeLayer,
            layerNumber,
            s3Key: buildLayerS3Key(layerNumber, nativeLayer.contentHash, '')
          };
        })
      );
      endNativeLayers();
      return nativeLayers;
    };

    const buildChunkLayers = async () => {
      if (!layerAssignment.layeredChunks.length) return [];
      const layerResult = await timeAsync('split:create-layer-artifacts', () =>
        createLayerArtifacts({
          split: splitResult,
          layerBasePath: `${fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId })}/layers`,
          keepSourceMapsInPackage: languageSpecificConfig.keepSourceMapsInPackage
        })
      );

      // Compute S3 keys for each layer (needed for both template and upload)
      // Use contentHash for caching instead of version (ensures re-upload only when content changes)
      return layerResult.layerArtifacts.map((layer) => ({
        ...layer,
        s3Key: buildLayerS3Key(layer.layerNumber, layer.contentHash, '')
      }));
    };

    // Native layers and shared chunks write to separate directories. Finish both before cleanup or zipping.
    const [nativeLayers, layerArtifactsWithS3Keys] = await settleAllBeforeThrowing([
      buildNativeLayers(),
      buildChunkLayers()
    ]);
    this.#nativeBinaryLayers = nativeLayers;
    for (const layer of nativeLayers) {
      for (const lambdaName of layer.usedByLambdas) {
        this.#nativeBinaryLayerByLambda.set(lambdaName, layer.layerNumber);
      }
    }
    this.#layerArtifacts = layerArtifactsWithS3Keys;

    // Build lambda -> layer map: which lambdas use which layers
    for (const layeredChunk of layerAssignment.layeredChunks) {
      // Find the original chunk analysis to get usedByLambdas
      const chunkAnalysis = splitResult.chunkAnalysis.find((c) => c.chunkName === layeredChunk.chunkName);
      if (chunkAnalysis) {
        for (const lambdaName of chunkAnalysis.usedByLambdas) {
          if (!this.#lambdaLayerMap.has(lambdaName)) {
            this.#lambdaLayerMap.set(lambdaName, new Set());
          }
          this.#lambdaLayerMap.get(lambdaName)!.add(layeredChunk.layerNumber);
        }
      }
    }

    // Finish the shared layer build with clear summary
    let finalMessage: string;
    if (globalStateManager.args.disableLayerOptimization) {
      finalMessage = `Shared layers disabled (--no-layer-optimization)`;
    } else if (layerArtifactsWithS3Keys.length > 0) {
      const totalLayerBytes = layerArtifactsWithS3Keys.reduce((sum, l) => sum + l.sizeBytes, 0);
      const totalLayerSizeMB = (totalLayerBytes / (1024 * 1024)).toFixed(1);
      const layeredChunkCount = layerAssignment.layeredChunks.length;
      const totalSavingsMB = Math.round(layerAssignment.totalBytesSaved / (1024 * 1024));
      const layerCount = layerArtifactsWithS3Keys.length;
      // Dependencies shared by several functions are packaged once as a Lambda
      // layer instead of being copied into every function bundle.
      finalMessage = `${layeredChunkCount} shared modules${layerCount > 1 ? ` in ${layerCount} layers` : ''} · ${totalLayerSizeMB} MB (saves ~${totalSavingsMB} MB)`;
    } else {
      // No layers created - either no shared code or chunks didn't meet threshold
      finalMessage = `Analyzed ${splitResult.sharedChunkCount} shared modules (none qualified for a shared layer)`;
    }
    sharedLayerStep.succeed({
      message: finalMessage,
      ...(layerArtifactsWithS3Keys.length > 0 && {
        outcome: {
          kind: 'artifact',
          artifact: 'layer',
          bytes: layerArtifactsWithS3Keys.reduce((sum, layer) => sum + layer.sizeBytes, 0)
        }
      })
    });

    // Keep each function's build running until zipping starts, so its row does not flicker.
    for (const [name, step] of lambdaSteps) {
      const layerNumbers = this.#lambdaLayerMap.get(name);
      const usesSharedLayer = layerNumbers && layerNumbers.size > 0;
      step.update({ note: usesSharedLayer ? 'Bundled (uses shared layer)' : 'Bundled' });
    }

    // Now zip each lambda and add to packaged jobs
    const zipPromises = nodeLambdas.map(async ({ name, type }) => {
      const jobName = getJobName({ workloadName: name, workloadType: type });
      const lambdaOutput = splitResult.lambdaOutputs.get(name);
      const lambdaStep = lambdaSteps.get(name)!;

      if (!lambdaOutput) {
        throw new Error(`Split bundle output not found for lambda: ${name}`);
      }

      const distFolderPath = fsPaths.absoluteLambdaArtifactFolderPath({
        jobName,
        invocationId: globalStateManager.invocationId
      });

      // Calculate digest for caching - hash the bundled output file + layer info
      const shouldUseCache = this.#canUseCache(commandCanUseCache);
      const existingDigests = shouldUseCache ? deploymentArtifactManager.getExistingDigestsForJob(jobName) : [];

      const layerNumbers = this.#lambdaLayerMap.get(name);
      const nativeLayerNumber = this.#nativeBinaryLayerByLambda.get(name);
      const nativeLayer =
        nativeLayerNumber === undefined
          ? undefined
          : this.#nativeBinaryLayers.find((layer) => layer.layerNumber === nativeLayerNumber);
      const usesNativeLayer = nativeLayerNumber !== undefined;
      if (usesNativeLayer && !nativeLayer) {
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `A native dependency layer was assigned to function ${name}, but its artifact is missing.`
        });
      }
      // The function's maps leave the package for the deployment bucket unless the configuration keeps them in.
      const sourceMaps = languageSpecificConfig.keepSourceMapsInPackage
        ? undefined
        : await takeSourceMapsOutOfPackage({
            packagePath: distFolderPath,
            runtimeRoot: '/var/task',
            directories: ['', 'chunks']
          });
      // Every final package file (local chunks included), its source maps, the layers its imports point into, and the
      // archive layout it is zipped with.
      const endDigest = startTiming('split:function-digest', { job: jobName });
      const digest = await getSplitFunctionDigest({
        distFolderPath,
        sourceMapsSha256: sourceMaps?.sha256
      });
      endDigest();

      const functionSizeBytes = await getFolderSizeBytes(distFolderPath);
      const attachedLayers = Array.from(layerNumbers ?? []).map((layerNumber) => {
        const layer = this.#layerArtifacts.find((artifact) => artifact.layerNumber === layerNumber);
        if (!layer) {
          throw createCliPackagingError({
            type: 'PACKAGING',
            message: `Shared layer ${layerNumber} was assigned to function ${name}, but its artifact is missing.`
          });
        }
        return { label: `shared layer ${layerNumber}`, sizeBytes: layer.sizeBytes };
      });
      if (nativeLayer) {
        attachedLayers.push({ label: 'native dependency layer', sizeBytes: nativeLayer.sizeBytes });
      }
      // Lambda counts the unzipped function and every attached layer together; the ZIP size does not matter for code
      // deployed from S3. Layers the user attaches are outside this build, so they are left out, and the message says so.
      const combinedUnzippedSizeBytes = getLambdaCombinedUnzippedSizeBytes({
        functionSizeBytes,
        layerSizeBytes: attachedLayers.map(({ sizeBytes }) => sizeBytes)
      });
      if (combinedUnzippedSizeBytes > LAMBDA_MAX_COMBINED_UNZIPPED_SIZE_BYTES) {
        const layerSizes = attachedLayers.map(({ label, sizeBytes }) => `${label}: ${formatBytesAsMb(sizeBytes)}MB`);
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `Function ${name} is ${formatBytesAsMb(functionSizeBytes)}MB unzipped and its Stacktape layers add ${formatBytesAsMb(combinedUnzippedSizeBytes - functionSizeBytes)}MB (${layerSizes.join(', ')}), ${formatBytesAsMb(combinedUnzippedSizeBytes)}MB in total. AWS Lambda allows 250MB for a function and all its layers together. Layers attached outside Stacktape are not counted here.`,
          hint: 'Exclude unnecessary files or dependencies, or disable shared-layer optimization for this deployment.'
        });
      }

      // Check if we can skip (artifact already exists with same digest)
      if (existingDigests.includes(digest)) {
        lambdaStep.succeed({ message: packagingMessages.unchanged, outcome: { kind: 'unchanged' } });
        this.#packagedJobs.push({
          jobName,
          digest,
          skipped: true,
          size: null,
          resolvedModules: lambdaOutput.resolvedModules
        });
        return;
      }

      lambdaStep.update({ note: 'Zipping package' });

      const unzippedSizeMB = Number((functionSizeBytes / 1024 / 1024).toFixed(2));
      const unzippedSizeKB = Number((functionSizeBytes / 1024).toFixed(1));

      await archiveItem({
        absoluteSourcePath: distFolderPath,
        format: 'zip',
        parallelZip: true
      });

      const originalZipPath = `${distFolderPath}.zip`;
      const zippedSizeBytes = await getFileSizeBytes(originalZipPath);
      const zippedSizeMB = Number((zippedSizeBytes / 1024 / 1024).toFixed(2));
      const zippedSizeKB = Number((zippedSizeBytes / 1024).toFixed(1));

      const adjustedZipPath = `${distFolderPath}-${digest}.zip`;
      await rename(originalZipPath, adjustedZipPath);

      // Zip message: "Lambda bundle · 1.2 MB (420 KB zipped) · uses 1 shared layer"
      // Reuse layerNumbers from digest calculation above
      const layerCount = layerNumbers ? layerNumbers.size : 0;
      const layerSuffix = layerCount > 0 ? ` · uses ${layerCount} shared layer${layerCount > 1 ? 's' : ''}` : '';
      const unzippedLabel = formatLambdaSize({ sizeMB: unzippedSizeMB, sizeKB: unzippedSizeKB });
      const zippedLabel = formatLambdaSize({ sizeMB: zippedSizeMB, sizeKB: zippedSizeKB });
      lambdaStep.succeed({
        message: `${packagingMessages.lambdaBundle({ size: unzippedLabel, zippedSize: zippedLabel })}${layerSuffix}`,
        outcome: {
          kind: 'artifact',
          artifact: 'lambda-zip',
          bytes: functionSizeBytes,
          zippedBytes: zippedSizeBytes,
          digest
        }
      });

      this.#packagedJobs.push({
        jobName,
        digest,
        skipped: false,
        size: unzippedSizeMB,
        artifactPath: adjustedZipPath,
        resolvedModules: lambdaOutput.resolvedModules,
        ...(sourceMaps && { sourceMapsPath: sourceMaps.path })
      });
    });

    const zipResults = await Promise.allSettled(zipPromises);
    if (zipResults.some(({ status }) => status === 'rejected')) {
      // A function that fails at its own step fails alone: the functions that finished keep their success.
      for (const [index, { name }] of nodeLambdas.entries()) {
        const result = zipResults[index]!;
        const step = lambdaSteps.get(name)!;
        const group = groups.get(name)!;
        if (result.status === 'rejected') {
          if (!step.ended) step.fail(result.reason);
          if (!group.ended) group.fail(result.reason);
        } else if (!group.ended) group.succeed();
      }
    }
    await settleAllBeforeThrowing(zipPromises);
    if (chunkNaming === 'input-set' && (await this.#stableChunksNeedContentNames(nodeLambdas))) {
      // Only incompatible module interfaces need content names so both generations can coexist in a bridge.
      const jobs = new Set(nodeLambdas.map(({ name, type }) => getJobName({ workloadName: name, workloadType: type })));
      this.#packagedJobs = this.#packagedJobs.filter(({ jobName }) => !jobs.has(jobName));
      await this.#packageNodeLambdasWithSplitBundling({
        nodeLambdas,
        commandCanUseCache,
        packageAnalysisCache,
        parent,
        groups,
        chunkNaming: 'content'
      });
    }
  };

  #stableChunksNeedContentNames = async (nodeLambdas: { name: string; type: string }[]): Promise<boolean> => {
    if (stackManager.stackActionType !== 'update' || !this.#layerArtifacts.length) return false;
    const endCompatibility = startTiming('split:check-layer-compatibility');
    const compatible = createSharedLayerCompatibilityCheck();
    const nextFiles = new Map<string, Buffer>();
    for (const layer of this.#layerArtifacts)
      for (const chunk of layer.chunks)
        nextFiles.set(`nodejs/chunks/${chunk}`, await readFile(join(layer.layerPath, 'nodejs', 'chunks', chunk)));
    const chunkLayerNames = new Set(
      this.#layerArtifacts.map(({ layerNumber }) =>
        awsResourceNames.sharedChunkLayer({
          stackName: globalStateManager.targetStack.stackName,
          layerNumber
        })
      )
    );
    const check = async ({ name, type }: { name: string; type: string }): Promise<boolean> => {
      const resource = configManager.allUserCodeLambdas.find((lambda) => lambda.name === name);
      if (!resource || !('cfLogicalName' in resource)) return false;
      const deployed = stackManager.existingStackResources.find(
        ({ LogicalResourceId }) => LogicalResourceId === resource.cfLogicalName
      );
      const artifactDigest = getTagValue(deployed?.tags, tagNames.artifactDigest());
      const output = this.getPackagingOutputForJob(getJobName({ workloadName: name, workloadType: type }));
      // Older builds used content names and cannot conflict with input-set names. The first deployment adopts them.
      if (!artifactDigest || artifactDigest === output?.digest) return false;
      const identities = parseSharedLayersTag(getTagValue(deployed?.tags, tagNames.sharedLayers()));
      const changedLayer = [...(this.#lambdaLayerMap.get(name) ?? [])].some(
        (number) => identities?.get(number) !== this.getLayerArtifact(number)?.contentHash
      );
      if (!changedLayer) return false;
      const current = await this.getDeployedFunction(resource.resourceName);
      const oldFiles = new Map<string, Buffer>();
      let conflict = false;
      for (const { Arn: arn } of current.Configuration?.Layers ?? []) {
        if (!arn || !chunkLayerNames.has(layerNameOfArn(arn)!)) continue;
        for (const entry of (await this.getDeployedLayerZip(arn)).getEntries()) {
          if (entry.isDirectory) continue;
          const data = entry.getData();
          oldFiles.set(`/opt/${entry.entryName}`, data);
          const next = nextFiles.get(entry.entryName);
          if (next && !next.equals(data)) conflict = true;
        }
      }
      if (conflict) {
        const oldFunction = await this.getDeployedFunctionZip(resource.resourceName);
        const nextPath = fsPaths.absoluteLambdaArtifactFolderPath({
          jobName: getJobName({ workloadName: name, workloadType: type }),
          invocationId: globalStateManager.invocationId
        });
        const functionFiles = new Map<string, Buffer>();
        const collect = async (dir: string) => {
          for (const entry of await readdir(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) await collect(path);
            else functionFiles.set(`/var/task/${relative(nextPath, path).replaceAll('\\', '/')}`, await readFile(path));
          }
        };
        await collect(nextPath);
        if (
          !compatible({
            oldFunction: archiveFiles(oldFunction, '/var/task'),
            nextFunction: functionFiles,
            oldLayers: oldFiles,
            nextLayers: new Map([...nextFiles].map(([path, data]) => [`/opt/${path}`, data]))
          }).layerFirst
        )
          return true;
      }
      return false;
    };
    let cursor = 0;
    let incompatible = false;
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(4, nodeLambdas.length) }, async () => {
        while (!incompatible && cursor < nodeLambdas.length)
          if (await check(nodeLambdas[cursor++]!)) incompatible = true;
      })
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    endCompatibility({ incompatible });
    return incompatible;
  };

  /** Packages every workload; see `planAllWorkloads`. */
  packageAllWorkloads = (options: PackageAllWorkloadsOptions): Promise<PackageWorkloadOutput[]> =>
    this.planAllWorkloads(
      operationProgress.declare({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' }),
      options
    ).run({ excludeImageJobs: options.excludeImageJobs });

  /**
   * Declares the packaging of every workload, each a group activity of `packageArtifactsActivity` whose steps are its
   * children, and returns how to run it. A deploy declares it before anything is built; `run` begins it.
   */
  planAllWorkloads = (
    packageArtifactsActivity: Activity,
    { commandCanUseCache, onlyWorkloads, excludeWorkloads = [] }: Omit<PackageAllWorkloadsOptions, 'excludeImageJobs'>
  ): {
    /** `excludeImageJobs`: images not to build after all; their packaging ends as skipped, unchanged. */
    run: (options?: Pick<PackageAllWorkloadsOptions, 'excludeImageJobs'>) => Promise<PackageWorkloadOutput[]>;
  } => {
    let excludeImageJobs: string[] = [];
    const declareWorkload = (instance: string, resource: string) =>
      packageArtifactsActivity.declare({
        kind: 'PACKAGE_WORKLOAD',
        title: resource,
        instance,
        label: resource,
        subject: { resource },
        group: true
      });

    // What the project's packages contain, worked out once for all functions of this build and again for the next one.
    const packageAnalysisCache = createPackageAnalysisCache();

    // Helper to check if a workload should be packaged based on onlyWorkloads filter
    const shouldPackageWorkload = (workloadName: string): boolean => {
      if (excludeWorkloads.includes(workloadName)) return false;
      if (!onlyWorkloads || onlyWorkloads.length === 0) return true;
      return onlyWorkloads.includes(workloadName);
    };

    // Identify Node.js Lambda functions (excluding edge functions which need separate handling)
    const tracedLambdaNames = new Set(configManager.instrumentedLambdaFunctions.map(({ name }) => name));
    const nodeLambdas = configManager.allUserCodeLambdas
      .filter(({ name, packaging, type }) => {
        if (!shouldPackageWorkload(name)) return false;
        const ext = getFileExtension((packaging?.properties as { entryfilePath?: string })?.entryfilePath || '');
        // Exclude edge functions from split bundling - they don't support ESM with top-level await
        return isJsEntryFileExtension(ext) && type !== 'edge-lambda-function';
      })
      // Tracing is applied by the per-Lambda buildpack, which wraps the handler at the bundle entry.
      .map((lambda) => Object.assign({}, lambda, { tracingEnabled: tracedLambdaNames.has(lambda.name) }));

    // Edge Lambda functions - need to be packaged separately with CJS
    const edgeLambdas = configManager.allUserCodeLambdas.filter(({ name, packaging, type }) => {
      if (!shouldPackageWorkload(name)) return false;
      const ext = getFileExtension((packaging?.properties as { entryfilePath?: string })?.entryfilePath || '');
      return isJsEntryFileExtension(ext) && type === 'edge-lambda-function';
    });

    // Non-Node.js lambdas
    const nonNodeLambdas = configManager.allUserCodeLambdas.filter(({ name, packaging }) => {
      if (!shouldPackageWorkload(name)) return false;
      const ext = getFileExtension((packaging?.properties as { entryfilePath?: string })?.entryfilePath || '');
      return !isJsEntryFileExtension(ext);
    });

    const lambdaGroups = new Map(
      [...nodeLambdas, ...edgeLambdas, ...nonNodeLambdas].map(({ name, type }) => [
        name,
        declareWorkload(getJobName({ workloadName: name, workloadType: type }), name)
      ])
    );

    // Dev mode runs services and frontends locally and builds them itself; it builds only the images AWS pulls.
    const skipContainersAndHosting = configManager.deploymentContext.command === 'dev';
    // `dev` builds those images before it decides whether the dev stack needs an update (`packageDevStackImages`).
    const isNotPackagedYet = (jobName: string) => !skipContainersAndHosting || !this.getPackagingOutputForJob(jobName);

    // Hosting bucket builds (skip in dev mode, filter by onlyWorkloads)
    const hostingBucketBuildJobs = skipContainersAndHosting
      ? []
      : configManager.hostingBuckets
          .filter(({ name, build }) => build && shouldPackageWorkload(name))
          .map(({ name, build }) => {
            const group = declareWorkload(name, name);
            return () =>
              runDeclared(group, async (activity) => {
                // A frontend in its own directory (`frontend/`, with its own lockfile) has dependencies the root
                // install never touched; the build command expects them to be there.
                const buildDirectory = build!.workingDirectory
                  ? resolve(globalStateManager.workingDir, build!.workingDirectory)
                  : globalStateManager.workingDir;
                if (buildDirectory !== resolve(globalStateManager.workingDir)) {
                  await dependencyInstaller.install({ rootProjectDirPath: buildDirectory, activity });
                }
                return buildHostingBucket({
                  name,
                  cwd: globalStateManager.workingDir,
                  build: build!,
                  createPackagingError: createCliPackagingError,
                  executeProcess: exec,
                  activity
                });
              });
          });

    // Container packaging jobs (in dev mode only the deployed ones, filter by onlyWorkloads)
    const containerPackagingJobs = configManager.containersToPackage
      .filter(({ workloadName, jobName }) => shouldPackageWorkload(workloadName) && isNotPackagedYet(jobName))
      .map((container) => {
        const { jobName, packaging, workloadName, resources } = container;
        const group = declareWorkload(jobName, workloadName);
        return async () => {
          if (excludeImageJobs.includes(jobName)) {
            group.skip({ message: 'Image kept from the last deployment', outcome: { kind: 'unchanged' } });
            return;
          }
          // Asking Docker which platforms it builds for takes about 0.1 s and does not depend on the build, so it
          // runs while the code is bundled. A failure here is reported, if it matters, by the build that needs it.
          this.#prepareDockerOnce('supported platforms', getDockerBuildxSupportedPlatforms).catch(() => {});
          return this.packageWorkload({
            activity: group,
            commandCanUseCache,
            packageAnalysisCache,
            jobName,
            packaging,
            workloadName,
            target: 'container',
            dockerBuildOutputArchitecture: this.getTargetCpuArchitectureForContainer(resources),
            imageRuntimeTools: getImageRuntimeTools({
              healthCheckCommand:
                'internalHealthCheck' in container ? container.internalHealthCheck?.healthCheckCommand : undefined
            })
          });
        };
      });

    const agentCoreRuntimePackagingJobs = configManager.agentCoreRuntimesRequiringPackaging
      .filter(({ name, jobName }) => shouldPackageWorkload(name) && isNotPackagedYet(jobName))
      .map(({ name, jobName, packaging }) => {
        const group = declareWorkload(jobName, name);
        return () =>
          this.packageWorkload({
            activity: group,
            commandCanUseCache,
            packageAnalysisCache,
            jobName,
            packaging,
            workloadName: name,
            workloadType: 'agentcore-runtime',
            target: 'container',
            dockerBuildOutputArchitecture: 'linux/arm64',
            imageRuntimeTools: getImageRuntimeTools({ workloadType: 'agentcore-runtime' })
          });
      });

    // NextJS packaging jobs (skip in dev mode, filter by onlyWorkloads)
    const nextjsPackagingJobs = skipContainersAndHosting
      ? []
      : configManager.nextjsWebs
          .filter((resource) => shouldPackageWorkload(resource.name))
          .map((resource) => {
            const group = declareWorkload(resource.name, resource.name);
            return () =>
              runDeclared(group, (activity) =>
                this.packageNextjsWeb({ nextjsWebResource: resource, commandCanUseCache, activity })
              );
          });

    // SSR Web packaging jobs (Astro, Nuxt, SvelteKit, SolidStart, TanStack, Remix) - skip in dev mode, filter by onlyWorkloads
    const ssrWebPackagingJobs = skipContainersAndHosting
      ? []
      : [
          ...configManager.astroWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'astro-web', commandCanUseCache)),
          ...configManager.nuxtWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'nuxt-web', commandCanUseCache)),
          ...configManager.sveltekitWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'sveltekit-web', commandCanUseCache)),
          ...configManager.solidstartWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'solidstart-web', commandCanUseCache)),
          ...configManager.tanstackWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'tanstack-web', commandCanUseCache)),
          ...configManager.remixWebs
            .filter((resource) => shouldPackageWorkload(resource.name))
            .map((resource) => this.#ssrWebJob(declareWorkload, resource, 'remix-web', commandCanUseCache))
        ];

    // Prepare other packaging jobs (containers, non-Node lambdas, nextjs, ssr-web)
    const otherPackagingJobs = [
      ...nonNodeLambdas.map(({ name, type, packaging, architecture, runtime }) => {
        return () =>
          this.packageWorkload({
            activity: lambdaGroups.get(name)!,
            commandCanUseCache,
            packageAnalysisCache,
            jobName: getJobName({ workloadName: name, workloadType: type }),
            workloadName: name,
            workloadType: type,
            packaging,
            runtime,
            target: 'lambda',
            dockerBuildOutputArchitecture: architecture === 'arm64' ? 'linux/arm64' : 'linux/amd64'
          });
      }),
      ...containerPackagingJobs,
      ...agentCoreRuntimePackagingJobs,
      ...nextjsPackagingJobs,
      ...ssrWebPackagingJobs,
      ...hostingBucketBuildJobs
    ];

    return {
      // Tracked like a public method's result (`cancelablePublicMethods`): a failed command rejects it, so the deploy
      // that awaits it stops while the builds settle.
      run: (options) =>
        pendingOperations.track(
          runDeclared(packageArtifactsActivity, () => {
            excludeImageJobs = options?.excludeImageJobs ?? [];
            return this.#runPackagingJobs({
              packageArtifactsActivity,
              commandCanUseCache,
              packageAnalysisCache,
              lambdaGroups,
              nodeLambdas,
              edgeLambdas,
              otherPackagingJobs
            });
          })
        )
    };
  };

  #runPackagingJobs = async ({
    packageArtifactsActivity,
    commandCanUseCache,
    packageAnalysisCache,
    lambdaGroups,
    nodeLambdas,
    edgeLambdas,
    otherPackagingJobs
  }: {
    packageArtifactsActivity: Activity;
    commandCanUseCache: boolean;
    packageAnalysisCache: PackageAnalysisCache;
    lambdaGroups: Map<string, Activity>;
    nodeLambdas: (UserCodeLambda & { tracingEnabled: boolean })[];
    edgeLambdas: UserCodeLambda[];
    otherPackagingJobs: (() => Promise<unknown>)[];
  }): Promise<PackageWorkloadOutput[]> => {
    // Run all packaging in parallel:
    // - Node.js lambdas use split bundling (single Bun.build call)
    // - Other workloads (containers, non-Node lambdas, nextjs) run in parallel
    const packagingPromises: Promise<void>[] = [];

    // Node.js lambdas: the largest compatible set shares one split build, the rest are packaged on
    // their own. One function the split path cannot serve no longer costs the others their layer.
    const { split: splitBundledLambdas, perFunction: individuallyBundledLambdas } =
      this.#partitionNodeLambdas(nodeLambdas);
    markTiming('packaging:paths', {
      split: splitBundledLambdas.length,
      perFunction: individuallyBundledLambdas.length,
      edge: edgeLambdas.length,
      other: otherPackagingJobs.length
    });

    if (splitBundledLambdas.length > 0) {
      const groups = new Map(splitBundledLambdas.map(({ name }) => [name, lambdaGroups.get(name)!]));
      packagingPromises.push(
        runDeclaredTogether([...groups.values()], () =>
          this.#packageNodeLambdasWithSplitBundling({
            nodeLambdas: splitBundledLambdas,
            commandCanUseCache,
            packageAnalysisCache,
            parent: packageArtifactsActivity,
            groups
          })
        )
      );
    }
    if (individuallyBundledLambdas.length > 0) {
      packagingPromises.push(
        Promise.all(
          individuallyBundledLambdas.map(({ name, type, packaging, architecture, runtime }) =>
            this.packageWorkload({
              activity: lambdaGroups.get(name)!,
              commandCanUseCache,
              packageAnalysisCache,
              jobName: getJobName({ workloadName: name, workloadType: type }),
              workloadName: name,
              workloadType: type,
              target: 'lambda',
              packaging,
              runtime,
              dockerBuildOutputArchitecture: architecture === 'arm64' ? 'linux/arm64' : 'linux/amd64'
            })
          )
        ).then(() => {})
      );
    }

    // Edge Lambda functions - packaged separately with CJS (don't support ESM with top-level await)
    if (edgeLambdas.length > 0) {
      packagingPromises.push(
        Promise.all(
          edgeLambdas.map(({ name, type, packaging, architecture, runtime }) =>
            this.packageWorkload({
              activity: lambdaGroups.get(name)!,
              commandCanUseCache,
              packageAnalysisCache,
              jobName: getJobName({ workloadName: name, workloadType: type }),
              workloadName: name,
              workloadType: type,
              target: 'lambda',
              packaging,
              runtime,
              dockerBuildOutputArchitecture: architecture === 'arm64' ? 'linux/arm64' : 'linux/amd64'
            })
          )
        ).then(() => {})
      );
    }

    // Other workloads
    if (otherPackagingJobs.length > 0) {
      packagingPromises.push(Promise.all(otherPackagingJobs.map((job) => job())).then(() => {}));
    }

    await settleAllBeforeThrowing(packagingPromises);

    const packagedJobCount = this.#packagedJobs.length;
    const reusedCount = this.#packagedJobs.filter((job) => job.skipped).length;
    const summaryParts = [`Packaged ${packagedJobCount} workload${packagedJobCount === 1 ? '' : 's'}`];
    if (reusedCount > 0) {
      summaryParts.push(`${packagedJobCount - reusedCount} built`, `${reusedCount} unchanged`);
    }
    packageArtifactsActivity.succeed(packagedJobCount > 0 ? { message: summaryParts.join(' · ') } : undefined);

    return this.#packagedJobs;
  };

  #canUseCache = (commandCanUseCache: boolean) => commandCanUseCache && !globalStateManager.args.noCache;

  packageNextjsWeb = async ({
    nextjsWebResource,
    commandCanUseCache,
    activity
  }: {
    nextjsWebResource: StpNextjsWeb;
    commandCanUseCache: boolean;
    /** The resource's group activity. */
    activity: Activity;
  }) => {
    const environment = await resolveWebBuildEnvironment({
      resourceName: nextjsWebResource.name,
      environment: nextjsWebResource.environment
    });
    const packagingOutputs = await createNextjsWebArtifacts({
      environmentVars: environment,
      resource: nextjsWebResource,
      cwd: globalStateManager.workingDir,
      distFolderPath: fsPaths.absoluteNextjsBuiltProjectFolderPath({
        invocationId: globalStateManager.invocationId,
        stpResourceName: nextjsWebResource.name
      }),
      existingDigests: {
        imageFunction: this.#canUseCache(commandCanUseCache)
          ? deploymentArtifactManager.getExistingDigestsForJob(
              getJobName({
                workloadName: nextjsWebResource._nestedResources.imageFunction.name,
                workloadType: 'function'
              })
            )
          : [],
        revalidationFunction: this.#canUseCache(commandCanUseCache)
          ? deploymentArtifactManager.getExistingDigestsForJob(
              getJobName({
                workloadName: nextjsWebResource._nestedResources.revalidationFunction.name,
                workloadType: 'function'
              })
            )
          : [],
        revalidationInsertFunction: this.#canUseCache(commandCanUseCache)
          ? deploymentArtifactManager.getExistingDigestsForJob(
              getJobName({
                workloadName: nextjsWebResource._nestedResources.revalidationInsertFunction.name,
                workloadType: 'function'
              })
            )
          : [],
        serverFunction:
          nextjsWebResource._nestedResources.serverFunction && this.#canUseCache(commandCanUseCache)
            ? deploymentArtifactManager.getExistingDigestsForJob(
                getJobName({
                  workloadName: nextjsWebResource._nestedResources.serverFunction.name,
                  workloadType: 'function'
                })
              )
            : [],
        serverEdgeFunction:
          nextjsWebResource._nestedResources.serverEdgeFunction && this.#canUseCache(commandCanUseCache)
            ? deploymentArtifactManager.getExistingDigestsForJob(
                getJobName({
                  workloadName: nextjsWebResource._nestedResources.serverEdgeFunction.name,
                  workloadType: 'edge-lambda-function'
                })
              )
            : [],
        warmerFunction:
          nextjsWebResource._nestedResources.warmerFunction && this.#canUseCache(commandCanUseCache)
            ? deploymentArtifactManager.getExistingDigestsForJob(
                getJobName({
                  workloadName: nextjsWebResource._nestedResources.warmerFunction.name,
                  workloadType: 'function'
                })
              )
            : []
      },
      activity,
      archiveItem,
      createPackagingError: createCliPackagingError,
      executeProcess: exec,
      loadModuleExport: loadPackagingModuleExport,
      runDocker: this.#dockerRunners.runDocker,
      nativeDependencyInstallationRootPath: join(
        fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId }),
        '_bin-install'
      ),
      warn: (message) => tuiManager.warn(message)
    });
    // The list leaves out the functions the web does not have.
    packagingOutputs.forEach((result) => result && this.#recordPackagedJob(result));
  };

  #ssrWebJob = (
    declareWorkload: (instance: string, resource: string) => Activity,
    resource: StpAstroWeb | StpNuxtWeb | StpSvelteKitWeb | StpSolidStartWeb | StpTanStackWeb | StpRemixWeb,
    resourceType: SsrWebResourceType,
    commandCanUseCache: boolean
  ) => {
    const group = declareWorkload(resource.name, resource.name);
    return () =>
      runDeclared(group, (activity) => this.packageSsrWeb({ resource, resourceType, commandCanUseCache, activity }));
  };

  packageSsrWeb = async ({
    resource,
    resourceType,
    commandCanUseCache,
    activity
  }: {
    resource: StpAstroWeb | StpNuxtWeb | StpSvelteKitWeb | StpSolidStartWeb | StpTanStackWeb | StpRemixWeb;
    resourceType: SsrWebResourceType;
    commandCanUseCache: boolean;
    /** The resource's group activity. */
    activity: Activity;
  }) => {
    const frameworkConfig = SSR_WEB_FRAMEWORK_CONFIGS[resourceType];
    const environment = await resolveWebBuildEnvironment({
      resourceName: resource.name,
      environment: resource.environment
    });

    const appDirectory = resource.appDirectory || '.';
    const workingDir = join(globalStateManager.workingDir, appDirectory);
    const packagingOutputs = await createSsrWebArtifacts({
      resourceName: resource.name,
      resourceType,
      serverFunctionName: resource._nestedResources.serverFunction.name,
      distFolderPath: fsPaths.absoluteSsrWebBuiltProjectFolderPath({
        invocationId: globalStateManager.invocationId,
        stpResourceName: resource.name,
        resourceType
      }),
      cwd: globalStateManager.workingDir,
      activity,
      buildConfig: {
        buildCommand:
          resource.buildCommand ||
          getSsrWebDefaultCommand({ resourceType, appDirectoryPath: workingDir, kind: 'build' }),
        buildOnlyPackages: frameworkConfig.buildOnlyPackages,
        serverStaticFiles: frameworkConfig.serverStaticFiles,
        prerenderedOutputPath: frameworkConfig.prerenderedOutputPath,
        workingDir,
        serverOutputPath: frameworkConfig.serverOutputPath,
        staticOutputPath: frameworkConfig.staticOutputPath,
        handlerFileName: frameworkConfig.handlerPath,
        adapterConfigurationHint: frameworkConfig.adapterConfigurationHint,
        preserveServerOutputDirectory: frameworkConfig.preserveServerOutputDirectory,
        requiredAdapterPackages: frameworkConfig.requiredAdapterPackages,
        nativeRuntimePackages: frameworkConfig.nativeRuntimePackages,
        traceBasePath: globalStateManager.workingDir,
        staticAssetPrefix: frameworkConfig.staticAssetPrefix,
        wrapperType: frameworkConfig.wrapperType,
        buildEnv:
          frameworkConfig.presetEnvVar && frameworkConfig.presetValue
            ? { [frameworkConfig.presetEnvVar]: frameworkConfig.presetValue }
            : undefined
      },
      environmentVars: environment,
      existingDigests: this.#canUseCache(commandCanUseCache)
        ? deploymentArtifactManager.getExistingDigestsForJob(
            getJobName({
              workloadName: resource._nestedResources.serverFunction.name,
              workloadType: 'function'
            })
          )
        : [],
      archiveItem,
      createPackagingError: createCliPackagingError,
      executeProcess: exec,
      runDocker: this.#dockerRunners.runDocker,
      nativeDependencyInstallationRootPath: join(
        fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId }),
        '_bin-install'
      ),
      dockerBuildOutputArchitecture: 'linux/amd64',
      lambdaRuntimeVersion: resolveNodeVersion({
        runtime: resource._nestedResources.serverFunction.runtime,
        target: 'lambda'
      })
    });

    packagingOutputs.forEach((result) => this.#recordPackagedJob(result));
  };

  packageWorkload = async ({
    commandCanUseCache,
    workloadName,
    jobName,
    packaging,
    runtime,
    target,
    dockerBuildOutputArchitecture = 'linux/amd64',
    devMode,
    activity,
    workloadType,
    imageRuntimeTools = { tini: true, curl: true },
    packageAnalysisCache,
    reusableDigests
  }: {
    workloadName: string;
    jobName: string;
    packaging:
      | ContainerWorkloadContainerPackaging
      | BatchJobContainerPackaging
      | LambdaPackaging
      | HelperLambdaPackaging;
    commandCanUseCache: boolean;
    /** What the packaging produces. `buildpack` and `js-bundle` mean different builds for a function and a service. */
    target: PackagingTarget;
    runtime?: LambdaRuntime;
    dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture;
    devMode?: boolean;
    /** The workload's group activity (in dev mode, the spinner that shows the build). It ends when the build does. */
    activity: PackagingActivity;
    /** Workload type - used to determine packaging behavior (e.g., edge functions don't support ESM) */
    workloadType?: string;
    /** What a `js-bundle` image installs beside its runtime: tini where nothing else starts an init process. */
    imageRuntimeTools?: { tini: boolean; curl: boolean };
    /** The build's cache when the workload is packaged with others (`createPackageAnalysisCache`). */
    packageAnalysisCache?: PackageAnalysisCache;
    /**
     * Digests whose artifact the caller already has, used instead of the stored artifacts: a build with one of them
     * stops after computing its digest and returns `skipped`.
     */
    reusableDigests?: string[];
  }): Promise<PackagingOutput | undefined> =>
    runDeclared(activity, (workloadActivity) =>
      this.#packageWorkload({
        commandCanUseCache,
        workloadName,
        jobName,
        packaging,
        runtime,
        target,
        dockerBuildOutputArchitecture,
        devMode,
        activity: workloadActivity,
        workloadType,
        imageRuntimeTools,
        packageAnalysisCache,
        reusableDigests
      })
    );

  #packageWorkload = async ({
    commandCanUseCache,
    workloadName,
    jobName,
    packaging,
    runtime,
    target,
    dockerBuildOutputArchitecture,
    devMode,
    activity,
    workloadType,
    imageRuntimeTools,
    packageAnalysisCache,
    reusableDigests
  }: Omit<Parameters<PackagingManager['packageWorkload']>[0], 'dockerBuildOutputArchitecture' | 'imageRuntimeTools'> & {
    dockerBuildOutputArchitecture: DockerBuildOutputArchitecture;
    imageRuntimeTools: { tini: boolean; curl: boolean };
  }): Promise<PackagingOutput | undefined> => {
    const shouldUseCache = this.#canUseCache(commandCanUseCache);
    const existingDigests =
      reusableDigests ?? (shouldUseCache ? deploymentArtifactManager.getExistingDigestsForJob(jobName) : []);
    const packagingType = packaging.type;
    const usesRemoteCache = shouldUseRemoteDockerCache();
    const cacheRef = usesRemoteCache ? getCacheRef(jobName) : undefined;
    const imageCache: ImageCache | undefined = usesRemoteCache
      ? { previousImage: deploymentArtifactManager.getLatestImageUrlForJob(jobName) }
      : undefined;

    const sharedProps = {
      name: jobName,
      existingDigests,
      cwd: globalStateManager.workingDir,
      activity,
      invocationId: globalStateManager.invocationId,
      dockerBuildOutputArchitecture,
      cacheFromRef: cacheRef,
      cacheToRef: cacheRef,
      imageCache,
      archiveItem,
      buildDockerImage: this.#dockerRunners.buildDockerImage,
      checkDockerImageExists,
      createPackagingError: createCliPackagingError,
      getDockerImageDetails,
      installDependencies: dependencyInstaller.install,
      nativeDependencyInstallationRootPath: join(
        fsPaths.absoluteBuildFolderPath({ invocationId: globalStateManager.invocationId }),
        '_bin-install'
      ),
      runDocker: this.#dockerRunners.runDocker,
      pinLocalBaseImage: this.#dockerRunners.pinLocalBaseImage,
      warn: (message: string) => tuiManager.warn(`${workloadName}: ${message}`),
      reportSourceFiles: (sourceFiles: { path: string }[]) =>
        this.#attemptedSourceFiles.set(
          jobName,
          sourceFiles.map(({ path }) => path)
        ),
      sourceMapInstallPath: SOURCE_MAP_INSTALL_DIST_PATH
    };

    // Container builds tag their image per stack; see `getLocalImageName`.
    const localImageName = getLocalImageName({
      projectName: globalStateManager.targetStack?.projectName ?? 'local',
      stage: globalStateManager.targetStack?.stage ?? 'local',
      jobName
    });
    if (packagingType === 'dockerfile') {
      const result = await buildUsingDockerfile({
        ...sharedProps,
        ...packaging.properties,
        localImageName
      });
      this.#recordPackagedJob(result);
      return result;
    }
    if (packagingType === 'custom-artifact') {
      const distFolderPath = fsPaths.absoluteLambdaArtifactFolderPath({
        jobName,
        invocationId: globalStateManager.invocationId
      });
      const result = await buildUsingCustomArtifact({ ...sharedProps, ...packaging.properties, distFolderPath });
      this.#recordPackagedJob(result);
      return result;
    }
    if (packagingType === 'buildpack' && target === 'container') {
      const result = await buildUsingRailpack({
        ...sharedProps,
        ...(packaging.properties as BuildpackCwImagePackagingProps),
        localImageName,
        railpackFrontendImage: RAILPACK_FRONTEND_IMAGE,
        // A release image has nothing to swap, and code swap would otherwise take it for the service's own image.
        imageExtension:
          devMode || jobName.endsWith(`-${RELEASE_IMAGE_CONTAINER_NAME}`)
            ? undefined
            : await codeSwapIntegration.pythonExtension(workloadName),
        runRailpackPrepare: this.#dockerRunners.runRailpackPrepare
      });
      this.#recordPackagedJob(result);
      return result;
    }
    if (packagingType !== 'js-bundle' && packagingType !== 'buildpack') {
      return undefined;
    }

    const configuredEntryfilePath = (packaging.properties as { entryfilePath: string }).entryfilePath;
    const extension = getFileExtension(configuredEntryfilePath);
    const entryfilePath = join(globalStateManager.workingDir, configuredEntryfilePath);
    const distFolderPath =
      target === 'lambda'
        ? fsPaths.absoluteLambdaArtifactFolderPath({ jobName, invocationId: globalStateManager.invocationId })
        : fsPaths.absoluteContainerArtifactFolderPath({ jobName, invocationId: globalStateManager.invocationId });
    const getAdditionalDigestInput = (props: Record<string, unknown>) =>
      objectHash({
        buildpackImplementationVersion: STACKTAPE_BUILDPACK_IMPLEMENTATION_VERSION,
        props: getStableBuildpackDigestProps({ props, configured: { entryfilePath: configuredEntryfilePath } })
      });
    const record = (result: PackagingOutput) => {
      this.#recordPackagedJob(result);
      return result;
    };

    if (packagingType === 'js-bundle') {
      if (!isJsEntryFileExtension(extension)) {
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `js-bundle packaging of ${workloadName} needs a JavaScript or TypeScript entry file, not \`.${extension}\`.`,
          hint: 'Use buildpack packaging for other languages.'
        });
      }
      const properties = packaging.properties as JsBundleLambdaPackagingProps & JsBundleCwImagePackagingProps;
      const nodeVersion = resolveNodeVersion({ nodeVersion: properties.nodeVersion, runtime, target });
      // Lambda@Edge doesn't support ESM with top-level await, so force CJS for edge functions
      const isEdgeFunction = workloadType === 'edge-lambda-function';
      const useEsm = !isEdgeFunction && (properties.outputModuleFormat === 'esm' || nodeVersion >= 24);
      // Traced functions get Stacktape's OTel runtime bundled in and their handler wrapped at
      // the bundle entry — module format stays whatever the function would use anyway. The
      // AWS-managed layer is not used for Node: its hooks cannot see bundled code at all and it
      // cannot wrap ESM handlers (verified live).
      const tracingRuntimeFilePath =
        target === 'lambda' &&
        configManager.instrumentedLambdaFunctions.some(({ name: tracedName }) => tracedName === workloadName)
          ? LAMBDA_TRACING_RUNTIME_DIST_PATH
          : undefined;
      const bundleProps = {
        ...properties,
        minify: properties.minify ?? true,
        nodeTarget: String(nodeVersion),
        entryfilePath,
        ...(tracingRuntimeFilePath && { tracingRuntimeFilePath }),
        ...(useEsm && { outputModuleFormat: 'esm' as const }),
        // A layer of the user's can bring SDK code or patch the runtime's.
        ...(target === 'lambda' &&
          properties.bundleAwsSdk === undefined &&
          getConfiguredLayerCount(workloadName) > 0 && { bundleAwsSdk: false })
      };
      const additionalDigestInput = getAdditionalDigestInput(bundleProps);
      if (target === 'lambda') {
        const result = await buildJsBundleLambda({
          ...sharedProps,
          ...bundleProps,
          packageAnalysisCache,
          sizeLimit: 250,
          debug: globalStateManager.isDebugMode,
          distFolderPath,
          additionalDigestInput
        });
        this.#packagedJobs.push({
          ...result,
          skipped: result.outcome === 'skipped',
          resolvedModules: result.resolvedModules
        });
        return result;
      }
      return record(
        await buildJsBundleImage({
          ...sharedProps,
          ...bundleProps,
          localImageName,
          packageAnalysisCache,
          requiresGlibcBinaries: properties.requiresGlibcBinaries,
          debug: globalStateManager.isDebugMode,
          distFolderPath,
          additionalDigestInput,
          devMode,
          imageExtension: devMode ? undefined : await codeSwapIntegration.imageExtension(workloadName),
          runtimeTools: imageRuntimeTools
        })
      );
    }

    // The Lambda buildpack: the entry file's language, built in Docker on the runtime's build image. Python, Java, Ruby
    // and .NET build for the runtime the template deploys, the configured one or the language's default, so native
    // dependencies and the installed package paths match the runtime that loads them. The runtime is part of the digest,
    // so an artifact built for another version is never reused.
    const properties = packaging.properties as BuildpackLambdaPackagingProps;
    const buildRuntime = isManagedRuntimeLanguage(extension)
      ? getLambdaRuntime({ name: workloadName, packaging: packaging as LambdaPackaging, runtime })
      : runtime;
    const lambdaBuild = {
      ...sharedProps,
      ...properties,
      entryfilePath,
      sizeLimit: 250,
      distFolderPath,
      additionalDigestInput: getAdditionalDigestInput({ ...properties, entryfilePath, runtime: buildRuntime })
    };
    /** A managed runtime must belong to the entry file's language. */
    const managedVersion = <Version>(language: string, version: Version | undefined): Version => {
      if (version === undefined) {
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `Lambda runtime ${buildRuntime} is not a ${language} runtime, but ${workloadName} has a ${language} entry file.`,
          hint: `Choose a ${language} runtime or a matching entry file.`
        });
      }
      return version;
    };
    const assertProvidedRuntime = (language: string) => {
      if (runtime !== undefined && runtime !== 'provided.al2' && runtime !== 'provided.al2023') {
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `Lambda runtime ${runtime} is not compatible with the ${language} buildpack for ${workloadName}.`,
          hint: `Use provided.al2023 for ${language} Lambda functions.`
        });
      }
    };
    switch (extension) {
      case 'py':
        return record(
          await buildPythonLambda({
            ...lambdaBuild,
            pythonVersion: managedVersion('Python', getPythonBuildVersionForRuntime(buildRuntime))
          })
        );
      case 'java':
        return record(
          await buildJavaLambda({
            ...lambdaBuild,
            javaVersion: managedVersion('Java', getJavaBuildVersionForRuntime(buildRuntime))
          })
        );
      case 'rb':
        return record(
          await buildRubyLambda({
            ...lambdaBuild,
            rubyVersion: managedVersion('Ruby', getRubyBuildVersionForRuntime(buildRuntime))
          })
        );
      case 'cs':
        return record(
          await buildDotnetLambda({
            ...lambdaBuild,
            dotnetVersion: managedVersion('.NET', getDotnetBuildVersionForRuntime(buildRuntime))
          })
        );
      case 'go':
        assertProvidedRuntime('Go');
        return record(await buildGoLambda(lambdaBuild));
      case 'rs':
        assertProvidedRuntime('Rust');
        return record(await buildRustLambda(lambdaBuild));
      default:
        throw createCliPackagingError({
          type: 'PACKAGING',
          message: `buildpack packaging of ${workloadName} does not support \`.${extension}\` entry files.`,
          hint: isJsEntryFileExtension(extension)
            ? 'Use js-bundle packaging for JavaScript and TypeScript.'
            : 'Supported: .py, .java, .go, .rb, .cs and .rs. Use custom-artifact packaging for other languages.'
        });
    }
  };

  getTargetCpuArchitectureForContainer = (resources: BatchJobResources | ContainerWorkloadResourcesConfig) => {
    const { instanceTypes } = resources as ContainerWorkloadResourcesConfig;
    if (instanceTypes?.length) {
      const [firstInstanceType] = instanceTypes;
      return ec2Manager.ec2InstanceTypes
        .find(({ InstanceType }) => InstanceType === firstInstanceType)
        ?.ProcessorInfo?.SupportedArchitectures?.includes('arm64')
        ? 'linux/arm64'
        : 'linux/amd64';
    }
    return (resources as ContainerWorkloadResourcesConfig)?.architecture
      ? (resources as ContainerWorkloadResourcesConfig)?.architecture === 'arm64'
        ? 'linux/arm64'
        : 'linux/amd64'
      : 'linux/amd64';
  };
}

export const packagingManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new PackagingManager());
