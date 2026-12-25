import { createDetachedActivity } from '@application-services/operation-manager/progress';
import { basename, join } from 'node:path';
import { HELPER_LAMBDA_NAMES, type HelperLambdaName } from '@config';
import { buildSupervisor } from './build-supervisor';
import {
  DIST_FOLDER_PATH,
  CLI_BUILD_DIST_FOLDER_PATH,
  DEV_ARTIFACTS_FOLDER_PATH,
  HELPER_LAMBDAS_FOLDER_NAME,
  HELPER_LAMBDAS_SOURCE_FOLDER_PATH,
  SOURCE_MAP_INSTALL_DIST_PATH
} from 'src/config/project-paths';
import { buildJsBundleLambda } from '@stacktape/packaging/buildpacks/js-bundle-lambda';
import { withoutDependencyMappings } from '@stacktape/packaging/es/source-map-edits';
import { dependencyInstaller } from '@domain-services/packaging-manager/dependency-installer';
import { createCliPackagingError } from '@domain-services/packaging-manager/errors';
import { execDocker } from '@utils/docker';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { localBuildTsConfigPath } from '@utils/misc';
import { writeHelperLambdaManifest } from '@utils/helper-lambdas';
import { archiveItem } from '@utils/zip';
import fsExtra, { remove } from 'fs-extra';
import { generateLambdaTracingRuntime, generateSourceMapInstall } from './release/build-cli-sources';

type HelperLambdaBuild = {
  filePath: string;
  bundleSizeLimit: number;
  /**
   * Bundles the AWS SDK instead of using the copy in the Lambda runtime. The stage check and the internal workflows
   * call Lambda's durable-execution API, and a workflow's durable SDK records every step through
   * `@aws-sdk/client-lambda`. The runtime's copy can be older than the pinned version these were built and tested with.
   */
  bundleAwsSdk?: boolean;
  /**
   * ES modules instead of CommonJS. The durable execution SDK reads `import.meta`, which is a syntax error in a
   * CommonJS file: a workflow bundled as CommonJS fails before its first line runs.
   */
  outputModuleFormat?: 'esm';
};

const helperLambdas: Record<HelperLambdaName, HelperLambdaBuild> = {
  stacktapeServiceLambda: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'stacktapeServiceLambda/index.ts'),
    bundleSizeLimit: 35
  },
  batchJobTriggerLambda: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'batchJobTriggerLambda/index.ts'),
    bundleSizeLimit: 3.35
  },
  cdnOriginRequestLambda: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'cdnOriginRequestLambda/index.ts'),
    bundleSizeLimit: 3.35
  },
  cdnOriginResponseLambda: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'cdnOriginResponseLambda/index.ts'),
    bundleSizeLimit: 3.35
  },
  uptimeProber: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'uptimeProber/index.ts'),
    bundleSizeLimit: 3.35
  },
  stp_stageCheck: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'stageCheck/index.ts'),
    // The power and spend checks with their AWS clients (CloudWatch, Lambda, ECS, SQS, RDS).
    bundleSizeLimit: 6,
    bundleAwsSdk: true,
    outputModuleFormat: 'esm'
  },
  stp_example: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'exampleInternalWorkflow/index.ts'),
    bundleSizeLimit: 3.35,
    bundleAwsSdk: true,
    outputModuleFormat: 'esm'
  },
  stp_stageWaker: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'stageWaker/index.ts'),
    bundleSizeLimit: 3.35,
    // Starts a run under a durable execution name, which the Lambda runtime's own SDK may not know yet.
    bundleAwsSdk: true,
    outputModuleFormat: 'esm'
  },
  stp_stagePower: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'stagePower/index.ts'),
    // Seven AWS clients in one bundle: 3.4 MB unzipped today.
    bundleSizeLimit: 6,
    bundleAwsSdk: true,
    outputModuleFormat: 'esm'
  },
  stp_spendStop: {
    filePath: join(HELPER_LAMBDAS_SOURCE_FOLDER_PATH, 'spendStop/index.ts'),
    bundleSizeLimit: 3.35,
    bundleAwsSdk: true,
    outputModuleFormat: 'esm'
  }
};

/**
 * Where a release builds the functions. A function's digest depends on the folder it is built in, and the digest decides
 * whether a deploy must update the stack. With one folder for every platform, a laptop and CI on the same CLI version
 * deploy the same functions, so switching between them can stay a fast deployment.
 */
export const RELEASE_HELPER_LAMBDAS_BUILD_FOLDER_PATH = join(CLI_BUILD_DIST_FOLDER_PATH, '..', 'helper-lambdas-build');

export const packageHelperLambdas = async ({
  distFolderPath,
  buildFolderPath,
  bundleAwsSdk = false
}: {
  distFolderPath: string;
  buildFolderPath?: string;
  bundleAwsSdk?: boolean;
}) => {
  logInfo('Packaging helper lambdas...');
  const packagingRunId = `helper-lambdas-install-${process.pid}-${Date.now().toString(36)}`;

  await generateSourceMapInstall({ distFolderPath: DIST_FOLDER_PATH });
  await generateLambdaTracingRuntime({ distFolderPath: DIST_FOLDER_PATH });

  const lambdasDistFolderPath = join(distFolderPath, HELPER_LAMBDAS_FOLDER_NAME);
  await remove(lambdasDistFolderPath);
  await fsExtra.ensureDir(lambdasDistFolderPath);

  const artifacts = {} as Record<HelperLambdaName, string>;
  for (const name of HELPER_LAMBDA_NAMES) {
    const { filePath, bundleSizeLimit, bundleAwsSdk: alwaysBundleAwsSdk, outputModuleFormat } = helperLambdas[name];
    const { artifactPath } = await buildJsBundleLambda({
      existingDigests: [],
      sizeLimit: bundleSizeLimit,
      includeFiles: [],
      name,
      cwd: process.cwd(),
      entryfilePath: filePath,
      tsConfigPath: localBuildTsConfigPath,
      nodeTarget: '22',
      minify: true,
      // Stacktape's own functions are not covered by the Console's source-map lookup, so Node maps their stack traces.
      keepSourceMapsInPackage: true,
      externals: ['aws-sdk'],
      // Without a value, an installed SDK is bundled. These functions use the runtime copy unless they ask for their own.
      bundleAwsSdk: bundleAwsSdk || (alwaysBundleAwsSdk ?? false),
      ...(outputModuleFormat && { outputModuleFormat }),
      distFolderPath: join(buildFolderPath ?? lambdasDistFolderPath, name),
      activity: createDetachedActivity(),
      archiveItem: async (input) => {
        // The maps are for finding Stacktape's own lines. With the AWS clients' mappings they were 40 % of these ZIPs.
        const mapPath = join(input.absoluteSourcePath, 'index.js.map');
        await fsExtra.writeJson(mapPath, withoutDependencyMappings(await fsExtra.readJson(mapPath)));
        return archiveItem(input);
      },
      createPackagingError: createCliPackagingError,
      installDependencies: dependencyInstaller.install,
      nativeDependencyInstallationRootPath: join(lambdasDistFolderPath, '_bin-install'),
      runDocker: execDocker,
      sourceMapInstallPath: SOURCE_MAP_INSTALL_DIST_PATH,
      invocationId: `${packagingRunId}-${name}`
    });
    if (!artifactPath) throw new Error(`Helper Lambda ${name} produced no artifact.`);
    artifacts[name] = basename(artifactPath);
    if (buildFolderPath) {
      await fsExtra.move(artifactPath, join(lambdasDistFolderPath, artifacts[name]), { overwrite: true });
    }
    await remove(join(buildFolderPath ?? lambdasDistFolderPath, name));
  }
  if (buildFolderPath) await remove(buildFolderPath);

  await buildSupervisor(lambdasDistFolderPath);
  // Written last: the CLI deploys only the ZIPs this build lists, so a partial build fails instead of mixing builds.
  await writeHelperLambdaManifest({ helperLambdasDir: lambdasDistFolderPath, artifacts });
  logSuccess('Helper lambdas packaged successfully.');
};

if (import.meta.main) {
  packageHelperLambdas({
    distFolderPath: process.argv.includes('--dev') ? DEV_ARTIFACTS_FOLDER_PATH : CLI_BUILD_DIST_FOLDER_PATH,
    bundleAwsSdk: process.argv.includes('--bundle-aws-sdk')
  }).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
