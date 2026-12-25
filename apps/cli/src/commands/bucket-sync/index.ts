import type { StacktapeCliArgs } from 'src/config/cli/types';
import type { StackContext } from '@domain-services/stack-context';
import type { SupportedAWSRegion as AWSRegion } from '@stacktape/config/aws-regions';
import type { AwsCloudFront } from 'src/aws/cloudfront';
import type { AwsS3, S3SyncInfo } from 'src/aws/s3';
import { requireAwsField } from 'src/aws/response';
import { isAbsolute, join } from 'node:path';
import { applicationManager } from '@application-services/application-manager';
import { operationProgress } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deployedResourceNotFoundError } from '@domain-services/deployed-stack-overview-manager/errors';
import { isDirAccessible } from '@utils/fs-utils';
import { CliError } from '@utils/errors';
import { getCloudformationChildResources } from '@utils/stack-info-map';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { isTransferAccelerationEnabledInRegion } from 'src/aws/buckets';
import { initializeStackServicesForWorkingWithDeployedStack, loadUserCredentials } from '../_utils/initialization';

type BucketSyncTarget =
  | { kind: 'bucket-id'; initialization: 'credentials-only'; bucketName: string }
  | { kind: 'stack-resource'; initialization: 'deployed-stack'; resourceName: string };

type BucketSyncInput =
  | Readonly<
      Extract<BucketSyncTarget, { kind: 'bucket-id' }> & {
        args: Readonly<StacktapeCliArgs>;
        region: AWSRegion;
      }
    >
  | Readonly<
      Extract<BucketSyncTarget, { kind: 'stack-resource' }> & {
        args: Readonly<StacktapeCliArgs>;
        stackContext: StackContext;
      }
    >;

type BucketSyncExecutionServices = {
  cloudFront: Pick<AwsCloudFront, 'findDistributionsForBucket' | 'invalidateCache'>;
  progress: Pick<typeof operationProgress, 'run'>;
  s3: Pick<AwsS3, 'syncDirectory'>;
};

type BucketSyncCommandDependencies = {
  getExecutionServices: () => BucketSyncExecutionServices;
  initializeCredentials: typeof loadUserCredentials;
  initializeDeployedStack: typeof initializeStackServicesForWorkingWithDeployedStack;
};

const getDefaultExecutionServices = (): BucketSyncExecutionServices => ({
  cloudFront: awsSdkManager.cloudFront,
  progress: operationProgress,
  s3: awsSdkManager.s3
});

export const resolveBucketSyncTarget = ({
  bucketId,
  resourceName
}: Pick<StacktapeCliArgs, 'bucketId' | 'resourceName'>): BucketSyncTarget => {
  if (bucketId) {
    return { kind: 'bucket-id', initialization: 'credentials-only', bucketName: bucketId };
  }
  // `validateBucketSyncInput` rejects a run with neither.
  if (!resourceName) {
    throw new Error('Bucket sync needs a bucket ID or a resource name.');
  }
  return { kind: 'stack-resource', initialization: 'deployed-stack', resourceName };
};

export const getDirectBucketSyncUploadConfiguration = ({
  args,
  directoryPath,
  region
}: {
  args: Pick<StacktapeCliArgs, 'headersPreset'>;
  directoryPath: string;
  region: AWSRegion;
}) => ({
  directoryPath,
  headersPreset: args.headersPreset,
  excludeFilesPatterns: undefined,
  fileOptions: undefined,
  disableS3TransferAcceleration: !isTransferAccelerationEnabledInRegion({ region })
});

export const commandBucketSync = async (dependencies: Partial<BucketSyncCommandDependencies> = {}) => {
  const initializeCredentials = dependencies.initializeCredentials ?? loadUserCredentials;
  const initializeDeployedStack =
    dependencies.initializeDeployedStack ?? initializeStackServicesForWorkingWithDeployedStack;
  const args = Object.freeze({ ...globalStateManager.args }) as Readonly<StacktapeCliArgs>;
  validateBucketSyncInput(args, globalStateManager.stage);
  const target = resolveBucketSyncTarget(args);

  let input: BucketSyncInput;
  if (target.initialization === 'deployed-stack') {
    const { stackContext } = await initializeDeployedStack({
      commandModifiesStack: false,
      commandRequiresConfig: true
    });
    input = Object.freeze({ ...target, args, stackContext });
  } else {
    const { region } = await initializeCredentials();
    input = Object.freeze({ ...target, args, region });
  }
  const { cloudFront, progress, s3 } = dependencies.getExecutionServices?.() ?? getDefaultExecutionServices();

  const bucketName = getBucketName(input);
  const absoluteSourcePath = getDirectoryPath(input);
  const prettyDirPath = tuiManager.prettyFilePath(absoluteSourcePath);
  const uploadConfiguration =
    input.kind === 'bucket-id'
      ? getDirectBucketSyncUploadConfiguration({
          args: input.args,
          directoryPath: absoluteSourcePath,
          region: input.region
        })
      : {
          directoryPath: absoluteSourcePath,
          headersPreset: getHeadersPreset(input),
          excludeFilesPatterns: getSkipFilesConfig(input),
          fileOptions: getFilterFilesConfig(input),
          disableS3TransferAcceleration: getIsS3TransferAccelerationDisabled(input)
        };

  await progress.run(
    {
      kind: 'SYNC_BUCKET',
      title: `Syncing ${prettyDirPath} to ${bucketName}`,
      ...(input.kind === 'stack-resource' && { subject: { resource: input.resourceName } })
    },
    async (sync) => {
      let lastProgressPercent: S3SyncInfo['progressPercent'] | null = null;
      const stats = await s3.syncDirectory({
        bucketName,
        uploadConfiguration,
        onProgress: ({ progressPercent }) => {
          if (progressPercent !== lastProgressPercent && !Number.isNaN(Number(progressPercent))) {
            sync.update({
              note: `${progressPercent}%`,
              progress: { done: Number(progressPercent), total: 100, unit: 'percent' }
            });
            lastProgressPercent = progressPercent;
          }
        },
        deleteRemoved: true,
        beforeDelete: applicationManager.stopIfInterrupted
      });
      sync.succeed({
        message: `Files deleted from bucket: ${stats.deleteAmount}. Total files in destination bucket: ${stats.filesFound}.`,
        outcome: { kind: 'count', unit: 'files', value: stats.filesFound }
      });
    }
  );

  if (args.invalidateCdnCache) {
    const connectedCloudfrontDistributions = await cloudFront.findDistributionsForBucket({ bucketName });
    if (connectedCloudfrontDistributions.length) {
      await progress.run({ kind: 'INVALIDATE_CACHE', title: 'Invalidating CDN caches' }, async (invalidation) => {
        await Promise.all(
          connectedCloudfrontDistributions.map((distribution) =>
            cloudFront.invalidateCache({
              distributionId: requireAwsField(distribution.Id, 'Id'),
              invalidatePaths: ['/*']
            })
          )
        );
        invalidation.succeed({
          message: 'Invalidation has started but it might take few seconds until all edge locations are invalidated.'
        });
      });
    }
  }

  if (input.kind === 'stack-resource') {
    deployedStackOverviewManager.printResourceInfo([input.resourceName]);
  }
  return null;
};

const bucketSyncInputHints = [
  'To sync a configured bucket, provide both `--stage` and `--resource-name`. Stacktape resolves the bucket from the deployed stack and the source directory from your configuration.',
  'To sync directly to a bucket, provide both `--bucket-id` and `--source-path`. `--bucket-id` accepts an AWS physical ID or bucket name. For a Stacktape-managed bucket, find its ID with `stacktape status`.'
];

export const validateBucketSyncInput = (args: Readonly<StacktapeCliArgs>, savedStage?: string) => {
  const { resourceName, bucketId, sourcePath } = args;
  // A saved default stage completes `--resource-name`; it never conflicts with `--bucket-id`.
  const stage = args.stage || (resourceName ? savedStage : undefined);
  const combinesWrongOptions = (stage || resourceName) && bucketId;
  const missesAllOptions = !stage && !resourceName && !bucketId;
  const missesOptionsForSyncFromConfig = (stage && !resourceName) || (resourceName && !stage);
  const missesOptionsForSyncUsingBucketId = (bucketId && !sourcePath) || (sourcePath && !bucketId);
  if (combinesWrongOptions || missesOptionsForSyncFromConfig || missesOptionsForSyncUsingBucketId || missesAllOptions) {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_BUCKET_SYNC_INPUT_INVALID',
      message: 'Invalid bucket sync options.',
      hints: bucketSyncInputHints
    });
  }
};

const getBucketName = (input: BucketSyncInput) => {
  if (input.kind === 'bucket-id') {
    return input.bucketName;
  }
  const resource = deployedStackOverviewManager.getStpResource({ nameChain: input.resourceName });
  if (!resource) {
    throw deployedResourceNotFoundError({
      stackName: input.stackContext.stackName,
      resourceName: input.resourceName
    });
  }
  const cfLogicalName = Object.entries(getCloudformationChildResources({ resource })).find(
    ([_cfLogicalName, { cloudformationResourceType }]) => cloudformationResourceType === 'AWS::S3::Bucket'
  )?.[0];
  const bucketCfResourceInfo = stackManager.existingStackResources.find(
    (cfRes) => cfRes.LogicalResourceId === cfLogicalName
  );
  if (!bucketCfResourceInfo?.PhysicalResourceId) {
    throw new Error(`The deployed stack has no S3 bucket for \`${input.resourceName}\`.`);
  }
  return bucketCfResourceInfo.PhysicalResourceId;
};

const getDirectoryPath = (input: BucketSyncInput) => {
  const { sourcePath, resourceName } = input.args;
  let directoryPath: string;
  let workingDir: string;
  if (sourcePath) {
    directoryPath = sourcePath;
    workingDir = process.cwd();
  } else if (input.kind === 'stack-resource') {
    const directoryUpload = configManager.allBuckets.find((bucket) => bucket.name === resourceName)?.directoryUpload;
    if (!directoryUpload) {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_BUCKET_SYNC_INPUT_INVALID',
        message: `Bucket \`${resourceName}\` has no \`directoryUpload\` in the configuration, so there is no directory to sync.`,
        hints: bucketSyncInputHints
      });
    }
    directoryPath = directoryUpload.directoryPath;
    workingDir = input.stackContext.workingDir;
  } else {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_BUCKET_SYNC_INPUT_INVALID',
      message: 'Invalid bucket sync options.',
      hints: bucketSyncInputHints
    });
  }
  return resolveBucketSyncDirectoryPath({ directoryPath, workingDir });
};

export const resolveBucketSyncDirectoryPath = ({
  directoryPath,
  workingDir
}: {
  directoryPath: string;
  workingDir: string;
}) => {
  const absolutePath = isAbsolute(directoryPath) ? directoryPath : join(workingDir, directoryPath);
  if (!isDirAccessible(absolutePath)) {
    throw new CliError({
      category: 'SYNC_BUCKET',
      code: 'SYNC_BUCKET_DIRECTORY_INACCESSIBLE',
      message: `Directory \`${absolutePath}\` is not accessible or is not a directory.`
    });
  }
  return absolutePath;
};

const getHeadersPreset = ({ args }: Extract<BucketSyncInput, { kind: 'stack-resource' }>) => {
  const { headersPreset, resourceName } = args;
  if (headersPreset) {
    return headersPreset;
  }
  return resourceName
    ? configManager?.allBuckets?.find((bucket) => bucket.name === resourceName)?.directoryUpload?.headersPreset
    : undefined;
};

const getSkipFilesConfig = ({ args }: Extract<BucketSyncInput, { kind: 'stack-resource' }>) => {
  const { resourceName } = args;
  return resourceName
    ? configManager?.allBuckets?.find((bucket) => bucket.name === resourceName)?.directoryUpload?.excludeFilesPatterns
    : undefined;
};

const getFilterFilesConfig = ({ args }: Extract<BucketSyncInput, { kind: 'stack-resource' }>) => {
  const { resourceName } = args;
  return resourceName
    ? configManager?.allBuckets?.find((bucket) => bucket.name === resourceName)?.directoryUpload?.fileOptions
    : undefined;
};

const getIsS3TransferAccelerationDisabled = ({ args }: Extract<BucketSyncInput, { kind: 'stack-resource' }>) => {
  const { resourceName } = args;
  const disabledInConfig =
    resourceName &&
    configManager.allBuckets.find((bucket) => bucket.name === resourceName)?.directoryUpload
      ?.disableS3TransferAcceleration;

  const disabledInRegion = !configManager.isS3TransferAccelerationAvailableInDeploymentRegion;

  return disabledInConfig || disabledInRegion;
};
