import { keepDatabaseProtectionForCommand } from '@domain-services/template-manager/database-protection';
import { keepFargateCapacityProvidersForRollback } from '@domain-services/template-manager/fargate-capacity';
import { codeSwapIntegration } from '@domain-services/code-swap/integration';
import {
  cleanUpUnderStackLock,
  confirmHeldStackLockIfStale,
  type StackLockGuard,
  type StackLockOperation
} from '@domain-services/stack-operation-lock';
import { applicationManager } from '@application-services/application-manager';
import { STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import { STAGE_DELETE_RECONCILED_S3_KEY } from '@domain-services/stacktape-features/stage-records';
import { DATABASE_RESIZE_RECORD_S3_KEY } from '@domain-services/database-resize/types';
import {
  STAGE_SETTINGS_S3_KEY_PREFIX,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY
} from '@helper-lambdas/stage-runtime/contracts';
import AdmZip from 'adm-zip';
import {
  addReplacedChunks,
  findLayersWithoutRoom,
  planCarriedLayers,
  type SharedLayerUser,
  unzippedBytes
} from './carried-layer-chunks';
import { CLOUD_MAP_DRAIN_IMAGES, cloudMapDrainImageTag } from './cloud-map-drain-image';
import { needsCloudMapDrain } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads/cloud-map-drain';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StackActionType, StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import type { DeploymentBucketObjectType } from '@domain-services/deployment-artifact-manager/types';
import type { Activity } from '@application-services/operation-manager';
import type { HelperLambdaPackaging } from '@domain-services/packaging-manager/types';
import type { ImageIdentifier } from '@aws-sdk/client-ecr';
import type { _Object, ObjectIdentifier } from '@aws-sdk/client-s3';
import {
  createDetachedActivity,
  operationProgress,
  runDeclared,
  subjectOfNameChain
} from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import {
  CF_TEMPLATE_FILE_NAME_WITHOUT_EXT,
  DEFAULT_KEEP_PREVIOUS_DEPLOYMENT_ARTIFACTS_COUNT,
  DEFAULT_MAXIMUM_PARALLEL_ARTIFACT_UPLOADS,
  DEFAULT_MAXIMUM_PARALLEL_BUCKET_SYNCS,
  STP_TEMPLATE_FILE_NAME_WITHOUT_EXT
} from '@config';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import type { PackagingManager } from '@domain-services/packaging-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { fsPaths } from 'src/config/runtime-paths';
import {
  buildLambdaS3Key,
  getBaseS3EndpointForRegion,
  getCfTemplateS3Key,
  getCloudformationTemplateUrl,
  getEcrCacheImageTag,
  getEcrImageTag,
  getEcrImageUrl,
  getEcrRepositoryUrl,
  getStpTemplateS3Key,
  PRICE_BASELINE_UNKNOWN_METADATA_KEY
} from '@domain-services/deployment-artifact-manager/artifact-names';
import { dockerLogin, pushDockerImage, tagDockerImage } from '@utils/docker';
import { getLocalS3Endpoint } from '@utils/local-aws-endpoint';
import { processConcurrently, wait, withTimeout } from '@utils/misc';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { parseYaml, stringifyToYaml } from '@utils/yaml';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { requireAwsField } from 'src/aws/response';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { ExpectedError } from '@utils/errors';
import { getNumericVersion } from '@utils/versioning';
import { tagNames } from '@stacktape/naming/tag-names';
import { readFile } from 'node:fs/promises';
import {
  getDeploymentBucketObjectType,
  parseBucketObjectS3Key,
  parseImageTag,
  shouldRedeployStoredFunctionCode
} from './utils';
import {
  artifactsNamedByTemplate,
  keepImagesInUse,
  keepLayersOfRetainedReleases,
  selectObsoleteArtifacts,
  type StoredArtifact
} from './retention';
import {
  buildRepublishedLayerS3Key,
  getDeployedSharedLayers,
  getDeployedArtifactDigest,
  getSharedLayersOfFunctionInTemplate,
  getTagValue,
  needsLayerRepublish,
  sharedLayerIdentity,
  sharedLayerNumberOf,
  type SharedLayerContent
} from './shared-layers';
import type { KeptFunctionCode } from './kept-function-code';
import type { KeptImage } from './kept-image';
import { templateManager } from '@domain-services/template-manager';
import { keepOriginalUriInSharedCachePolicy } from '@domain-services/template-manager/shared-cache-policy';
import { keepServiceLambdaCodeForRollback } from '@domain-services/template-manager/service-lambda-created-resources';
import { getStacktapeServiceLambdaPermissionsBoundaryStatements } from '@domain-services/config-manager/utils/lambdas';
import { applyPermissionsBoundaryToRollback } from 'src/aws/permissions-boundary';
import {
  DEPLOYMENT_BUCKET_CORS_RULES,
  getDeploymentBucketPolicy
} from '@domain-services/calculated-stack-overview-manager/resource-resolvers/background-resources/deployment-bucket/utils';
import { DEPLOYMENT_REPOSITORY_LIFECYCLE_POLICY_TEXT } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/background-resources/deployment-image-repository/utils';
import { getSourceMapManifest, selectObsoleteSourceMapKeys, sourceMapKeyForArtifact } from './source-maps';
import { SOURCE_MAP_KEY_PREFIX } from '@stacktape/console-api/source-maps';
import { ALARM_DELIVERY_MARKER_PREFIX } from 'src/config/constants';

const ALARM_DELIVERY_MARKER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
import type { DirectoryUpload } from '@stacktape/config/buckets';
import type { LambdaPackaging } from '@stacktape/config/deployment-artifacts';

type ArtifactPackagingSource = Pick<
  PackagingManager,
  | 'getPackagingOutputForJob'
  | 'getPendingSharedLayer'
  | 'getLayerArtifacts'
  | 'getLayerArtifact'
  | 'getLayerNumbersForLambda'
  | 'publishSharedLayer'
>;

/** `digest`, `s3Key` and `alreadyUploaded` are null for a function that was not packaged, as in dev mode. */
type LambdaS3UploadInfo = {
  artifactName: string;
  /** Absent when nothing is uploaded: the object is reused or copied, or the function was not packaged. */
  artifactPath: string | null | undefined;
  digest: string | null;
  s3Key: string | null;
  alreadyUploaded: boolean | null;
  /** Set when the stored object is copied under a new key instead of uploading a build. */
  copyFromS3Key?: string;
};

/** A function whose code this deployment uploads from its build, or copies from an object stored before. */
type LambdaUpload = { artifactName: string; s3Key: string } & (
  | { copyFromS3Key: string; artifactPath: null }
  | { copyFromS3Key: undefined; artifactPath: string }
);

const LEGACY_HOTSWAP_VERSION = 'v000000';
/** Stored with each successful fast release, which CloudFormation's deployment version output does not record. */
const FAST_RELEASE_MARKER_NAME = 'fast-release';

/** Estimates an unzipped size. Generous: JavaScript and native binaries unzip to three to four times their size. */
const UNZIPPED_SIZE_FACTOR = 6;

const ECR_LOGIN_REUSE_MS = 60 * 60 * 1000;
/**
 * After acceleration is enabled on a new bucket, its accelerated address keeps redirecting uploads to the regional one,
 * which sends every file twice. It stopped within 6 seconds in measurements.
 */
const NEW_BUCKET_ACCELERATION_DELAY_MS = 30_000;

/**
 * How long the cleanup of a failed first deploy waits for uploads that are on their way. Leaves time to delete the
 * bucket before `applicationManager.cleanUpAfterCommandMs` is over.
 */
const RUNNING_WRITES_WAIT_MS = 20_000;
/** The configuration copy a rollback makes for the next price comparison waits at most this long. */
const ROLLBACK_CONFIG_COPY_TIMEOUT_MS = 4000;

/**
 * What a stack delete leaves in the bucket until CloudFormation has accepted it: the lock, and what a later command
 * needs to bring the stage back if the delete stops before that. The state record says what the features changed;
 * the settings records say which resources those are, and a command stops without them.
 */
const KEPT_UNTIL_DELETE_REQUESTED = [
  STACK_LOCK_S3_KEY,
  STAGE_DELETE_RECONCILED_S3_KEY,
  STAGE_STATE_S3_KEY,
  STAGE_STATE_BACKUP_S3_KEY,
  DATABASE_RESIZE_RECORD_S3_KEY
];
const keptUntilDeleteRequested = (key: string) =>
  KEPT_UNTIL_DELETE_REQUESTED.includes(key) || key.startsWith(STAGE_SETTINGS_S3_KEY_PREFIX);

/** Code-swap objects and untagged images have no deployment version, so lookups by version leave them out. */
const hasVersion = <T extends { version: string | null | undefined }>(item: T): item is T & { version: string } =>
  typeof item.version === 'string';

/** Also while CloudFormation still deletes it: from then on the stack needs neither its bucket nor its images. */
const isStackGone = (stack: StackDetails | null) =>
  !stack || stack.StackStatus === 'DELETE_IN_PROGRESS' || stack.StackStatus === 'DELETE_COMPLETE';

/** The delete that deleted the stack notices within a few seconds that it is gone, and then needs a few more. */
const EARLIER_DELETE_CLEANUP_CHECKS = 6;
const EARLIER_DELETE_CLEANUP_CHECK_INTERVAL_MS = 3000;

class DeploymentArtifactManager {
  #packagingSource: ArtifactPackagingSource | undefined;

  setPackagingSource = (packagingSource: ArtifactPackagingSource) => {
    this.#packagingSource = packagingSource;
  };

  private get packagingSource() {
    if (!this.#packagingSource)
      throw new Error('Deployment artifact manager was used before its packaging source was configured.');
    return this.#packagingSource;
  }

  successfullyUploadedImages: { tag: string; name: string }[] = [];
  successfullyCreatedObjects: { s3Key: string; name: string }[] = [];
  maximumParallelArtifactUploads: number;
  previousObjects: {
    name: string;
    /** Null for the objects of code swaps, which have no deployment version. */
    version: string | null;
    digest: string | null;
    s3Key: string;
    type: DeploymentBucketObjectType;
    sizeBytes?: number;
  }[] = [];

  /** An untagged image has no name, version, digest or tag. */
  previousImages: {
    name: string | undefined;
    version: string | undefined;
    digest: string | undefined;
    tag: string | undefined;
    dockerDigest: string;
  }[] = [];
  deploymentBucketName: string;
  repositoryName: string;
  repositoryUrl: string;
  previouslyUploadedS3KeysUsedInDeployment: string[] = [];
  previouslyUploadedImageTagsUsedInDeployment: string[] = [];
  uploadedLayerS3Keys: Map<number, string> = new Map(); // layerNumber -> s3Key
  /** Source-map bundles in the deployment bucket, including those this run uploaded (`sourceMapKeyForArtifact`). */
  #storedSourceMapKeys = new Set<string>();
  /** Alarm-delivery markers past every retry window. See `ALARM_DELIVERY_MARKER_PREFIX`. */
  #expiredAlarmDeliveryMarkerKeys: string[] = [];

  getLambdasToUpload() {
    return [...configManager.allLambdasToUpload, ...configManager.uptimeProberUploadArtifacts].flatMap(
      (lambda): LambdaUpload[] => {
        const s3UploadInfo = this.getLambdaS3UploadInfo({
          artifactName: lambda.artifactName,
          packaging: lambda.packaging
        });
        /*
         * A reused artifact uploads nothing, but the template points at its stored object, so retention must keep it.
         * A user function reused this way has no `artifactPath`, so this is checked first: a function reverted to an
         * earlier build reuses an object older than the kept versions under its name.
         */
        if (s3UploadInfo.alreadyUploaded) {
          if (s3UploadInfo.s3Key) this.previouslyUploadedS3KeysUsedInDeployment.push(s3UploadInfo.s3Key);
          return [];
        }
        const { artifactName, artifactPath, s3Key, copyFromS3Key } = s3UploadInfo;
        // Skip if no artifact path (lambda wasn't packaged, e.g., in dev mode for some resources)
        if (!artifactPath && !copyFromS3Key) {
          return [];
        }
        // A packaged function always has the key its build or copy goes to.
        if (!s3Key) throw new Error(`Function ${artifactName} has no S3 key to upload its code to.`);
        if (copyFromS3Key) return [{ artifactName, s3Key, copyFromS3Key, artifactPath: null }];
        if (!artifactPath) return [];
        return [{ artifactName, s3Key, copyFromS3Key: undefined, artifactPath }];
      }
    );
  }

  getImagesToUpload() {
    return [...configManager.allContainersRequiringPackaging, ...configManager.agentCoreRuntimesRequiringPackaging]
      .map((container) => {
        const imageUploadInfo = this.getImageUploadInfoForJob({ jobName: container.jobName });
        // In dev mode, containers are not packaged so imageUploadInfo will be null
        if (!imageUploadInfo) {
          return null;
        }
        if (imageUploadInfo.alreadyDeployed) {
          this.previouslyUploadedImageTagsUsedInDeployment.push(imageUploadInfo.tag);
          return null;
        }
        return imageUploadInfo;
      })
      .filter((imageUploadInfo) => imageUploadInfo !== null);
  }

  init = async ({
    globallyUniqueStackHash,
    accountId,
    packagingSource,
    stackActionType,
    parent
  }: {
    globallyUniqueStackHash: string;
    accountId: string;
    packagingSource: ArtifactPackagingSource;
    stackActionType?: StackActionType;
    /** The activity this one belongs to, such as loading the stack's metadata. */
    parent?: Activity;
  }) => {
    this.setPackagingSource(packagingSource);
    this.deploymentBucketName = awsResourceNames.deploymentBucket(globallyUniqueStackHash);
    this.repositoryName = awsResourceNames.deploymentEcrRepo(globallyUniqueStackHash);
    this.repositoryUrl = getEcrRepositoryUrl(accountId, globalStateManager.region, this.repositoryName);
    // Skip artifact lookup for create (nothing to look up) and dev (running locally)
    if (stackActionType && stackActionType !== 'create' && stackActionType !== 'dev') {
      await operationProgress.run(
        {
          kind: 'FETCH_PREVIOUS_ARTIFACTS',
          title: 'Fetching previous deployment artifacts',
          ...(parent && { instance: 'previous-artifacts' })
        },
        () =>
          Promise.all([
            this.loadPreviousBucketObjects(this.deploymentBucketName, stackActionType),
            this.loadPreviousImages(this.repositoryName, stackActionType)
          ]),
        parent
      );
      stackManager.setLatestRecordedRelease(this.latestRecordedRelease);
    }
  };

  /**
   * Whether the deployment bucket and image repository are resources of the stack. Stacks created before
   * `createArtifactStore` existed keep them in the template, so no deploy replaces or removes them. A new stack gets
   * them from the CLI before the stack exists, and `delete` removes them after the stack. In a new dev stack that
   * CloudFormation creates with a role of its own, the role creates them: whoever starts it may not be allowed to.
   */
  #artifactStoreCreation: Promise<{ bucketFailed: boolean; repositoryCreated: boolean }> | undefined;
  /** The writes to the bucket and repository that have been sent, for the cleanup of a command that ends meanwhile. */
  #runningWrites = new Set<Promise<unknown>>();
  /** From when uploads use the bucket's accelerated address. */
  #acceleratedUploadsFromMs = 0;

  get artifactStoreIsStackResource() {
    const { existingStackResources } = stackManager;
    if (existingStackResources.length) {
      return existingStackResources.some(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.deploymentBucket()
      );
    }
    return globalStateManager.command === 'dev' && !!configManager.deploymentConfig?.cloudformationRoleArn;
  }

  /**
   * Creates the deployment bucket and image repository of a stack that does not exist yet, with the settings the
   * CloudFormation resources of older stacks have. This takes about 3 seconds; CloudFormation needs about 20 seconds for
   * the bucket. The calls are idempotent, so a deploy that failed before creating the stack can run again.
   *
   * Artifacts can be uploaded once `usable` resolves, after about 1 second. `complete` applies the bucket's policy and
   * settings, and the stack must not be created before it resolves. Call it only once this command holds the stack's
   * lock and found that no stack appeared: another first deploy uses the same bucket, and may have put its own policy on
   * it by then, also when this command created the bucket. Only Transfer Acceleration is switched on right away: every
   * deploy wants it on, and it takes a while to work.
   */
  createArtifactStore = (): { usable: Promise<unknown>; complete: () => Promise<void> } => {
    const createResourcesForArtifactsActivity = operationProgress.start({
      kind: 'CREATE_RESOURCES_FOR_ARTIFACTS',
      title: 'Creating the deployment bucket and image repository'
    });
    const region = globalStateManager.region;
    const bucketName = this.deploymentBucketName;
    const tags = stackManager.getTags();
    const bucketCreation = awsSdkManager.s3.createBucket({ bucketName, region });
    const repositoryCreation = this.#createRepository();
    const usable = Promise.all([bucketCreation, repositoryCreation]).then(
      () => createResourcesForArtifactsActivity.succeed(),
      (error) => {
        createResourcesForArtifactsActivity.fail(error);
        throw error;
      }
    );
    this.#acceleratedUploadsFromMs = Number.POSITIVE_INFINITY;
    const accelerationEnabled = bucketCreation.then(async () => {
      if (configManager.isS3TransferAccelerationAvailableInDeploymentRegion) {
        await awsSdkManager.s3.enableTransferAcceleration({ bucketName });
      }
      this.#acceleratedUploadsFromMs = Date.now() + NEW_BUCKET_ACCELERATION_DELAY_MS;
    });
    // Also when one of them fails: the cleanup would otherwise miss what the other one creates a moment later.
    this.#artifactStoreCreation = Promise.allSettled([bucketCreation, repositoryCreation, accelerationEnabled]).then(
      ([bucket, repository]) => ({
        bucketFailed: bucket.status === 'rejected',
        repositoryCreated: repository.status === 'fulfilled'
      })
    );
    return {
      usable,
      complete: async () => {
        // S3 can refuse two changes of a new bucket's settings at once.
        await Promise.all([usable, accelerationEnabled]);
        await this.startWrite(() =>
          awsSdkManager.s3.configureNewBucket({
            bucketName,
            policy: getDeploymentBucketPolicy({ bucketName, region }),
            beforeRequest: this.#confirmMayWrite,
            corsRules: DEPLOYMENT_BUCKET_CORS_RULES,
            tags
          })
        );
      }
    };
  };

  /** For each request of a write that has begun: throws once the stack's lock is lost or the command is interrupted. */
  #confirmMayWrite = async () => {
    await confirmHeldStackLockIfStale();
    if (applicationManager.isInterrupted) throw new Error('The command was interrupted.');
  };

  /**
   * Runs `write`, which writes to the bucket or repository, unless the command is interrupted. Every deploy of a stage
   * writes the same names, so a process that was frozen for longer than its lock lasts stops here instead.
   */
  startWrite = async <Result>(write: () => Promise<Result>): Promise<Result> => {
    await confirmHeldStackLockIfStale();
    await applicationManager.stopIfInterrupted();
    const running = write();
    this.#runningWrites.add(running);
    try {
      return await running;
    } finally {
      this.#runningWrites.delete(running);
    }
  };

  /** Does nothing when the repository exists. */
  #createRepository = () =>
    awsSdkManager.ecr.createRepository({
      repositoryName: this.repositoryName,
      scanOnPush: true,
      lifecyclePolicyText: DEPLOYMENT_REPOSITORY_LIFECYCLE_POLICY_TEXT,
      tags: stackManager.getTags()
    });

  /**
   * Deletes the deployment bucket and image repository with their contents. Their names come from the stage, so a first
   * deploy that starts meanwhile uses the same ones. So objects are deleted only right after the stack's lock was
   * confirmed. They stay when another operation has the lock or `isUnused` answers no, and the next deploy of the stage
   * uses them. Returns false when somebody else had already deleted the bucket, which leaves the repository.
   *
   * This process can freeze at any moment for longer than the lock lasts, so every request that deletes by name is sent
   * only right after the proof that this command still owns what has that name.
   */
  #deleteArtifactStoreIfUnused = async ({
    operation,
    isUnused
  }: {
    operation: StackLockOperation;
    isUnused: () => Promise<boolean>;
  }) => {
    const bucketName = this.deploymentBucketName;
    if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return false;
    try {
      const outcome = await cleanUpUnderStackLock({
        bucketName,
        operation,
        cleanUp: async (lock) => {
          if (!(await isUnused())) return;
          // A later pass deletes what was written while the previous one ran.
          for (let pass = 0; pass < 3; pass++) {
            const versions = (await awsSdkManager.s3.listObjectVersions(bucketName)).flatMap(({ Key, VersionId }) =>
              Key && Key !== STACK_LOCK_S3_KEY ? [{ Key, VersionId }] : []
            );
            if (!versions.length) break;
            // After the list: what a deploy that took the lock over uploads is not in it.
            await lock.confirm();
            await awsSdkManager.s3.emptyBucket(bucketName, versions, {
              // A failed first deploy gets here in its cleanup, which goes on after Ctrl+C.
              beforeRequest: operation === 'delete' ? this.#beforeEmptyingRequest(lock) : lock.confirmIfStale
            });
          }
          // While the lock is held: without it, another deploy may already push images.
          await lock.confirmIfStale();
          await awsSdkManager.ecr.deleteRepository(this.repositoryName);
          await lock.remove();
          // S3 deletes only an empty bucket, so the lock goes last. A deploy that takes the lock in the moment before the
          // bucket is deleted makes S3 refuse.
          if (!(await awsSdkManager.s3.deleteEmptyBucket({ bucketName }))) {
            tuiManager.warn(
              `The deployment bucket ${bucketName} stays, because something was written to it meanwhile.`
            );
          }
        }
      });
      if (outcome === 'locked' && operation === 'delete') {
        tuiManager.warn(
          `Another operation holds the lock of this stage, so this delete left the deployment bucket ${bucketName} and the image repository ${this.repositoryName} to it.`
        );
      }
      if (outcome === 'lost') {
        tuiManager.warn(
          `Another operation may have taken over this stage while its deployment bucket was being deleted, so this command stopped there. The bucket ${bucketName} and the image repository ${this.repositoryName} stay.`
        );
      }
    } catch (error) {
      if (await awsSdkManager.s3.bucketExists({ bucketName }).catch(() => true)) throw error;
      return false;
    }
    return true;
  };

  /**
   * After a stack delete: deletes the bucket and repository, unless a deploy is creating the stage again. With
   * `bucketExisted: false`, the delete found no bucket when it started, so one that exists by now is another deploy's.
   */
  deleteArtifactStore = async ({ bucketExisted = true }: { bucketExisted?: boolean } = {}) => {
    const { stackName } = globalStateManager.targetStack;
    const deletedStackId = stackManager.existingStackDetails?.StackId;
    const isUnused = async () => {
      const stack = await awsSdkManager.cloudFormation.getDetails(stackName);
      // The delete can return while AWS still removes resources that cost nothing, and one of them can fail.
      if (stack?.StackStatus === 'DELETE_FAILED' && stack.StackId === deletedStackId) {
        const failed = (await awsSdkManager.cloudFormation.getResources(stackName)).filter(
          ({ ResourceStatus }) => ResourceStatus === 'DELETE_FAILED'
        );
        throw new ExpectedError(
          'STACK',
          [
            `AWS could not delete every resource of stack ${stackName}:`,
            ...failed.map(
              ({ LogicalResourceId, ResourceStatusReason }) =>
                `- ${LogicalResourceId}: ${ResourceStatusReason ?? 'deletion failed'}`
            )
          ].join('\n'),
          'Run the delete again after fixing the cause. It retries what is left.'
        );
      }
      return isStackGone(stack);
    };
    if (bucketExisted && (await this.#deleteArtifactStoreIfUnused({ operation: 'delete', isUnused }))) return;
    // Without the bucket nothing says whether a new deploy of the stage already uses the repository.
    if (await isUnused()) {
      tuiManager.warn(
        `The deployment bucket of this stage was already gone. Its image repository ${this.repositoryName} may remain: delete it in Amazon ECR if you don't deploy this stage again.`
      );
    }
  };

  /**
   * For a delete that did not delete the stack itself, once the stack is gone: names the bucket and repository that
   * still exist. It deletes neither, because a new deploy of the stage uses them while it builds, before it takes the
   * stack's lock. The delete that deleted the stack may still be running and gets a moment to delete them.
   */
  describeArtifactStoreLeft = async (): Promise<string[] | undefined> => {
    const { stackName } = globalStateManager.targetStack;
    const describe = (name: string, exists: Promise<boolean>) =>
      exists.then(
        (found) => (found ? { name, checked: true } : undefined),
        // Such as when the credentials do not allow the check.
        () => ({ name: `${name} (could not be checked)`, checked: false })
      );
    for (let checksLeft = EARLIER_DELETE_CLEANUP_CHECKS; ; checksLeft--) {
      const found = await Promise.all([
        describe(
          `the deployment bucket ${this.deploymentBucketName}`,
          awsSdkManager.s3.bucketExists({ bucketName: this.deploymentBucketName })
        ),
        describe(`the image repository ${this.repositoryName}`, awsSdkManager.ecr.repositoryExists(this.repositoryName))
      ]);
      const left = found.filter((resource) => resource !== undefined);
      if (!left.length) return undefined;
      // A new stack uses them.
      if (await awsSdkManager.cloudFormation.getDetails(stackName)) return undefined;
      if (checksLeft > 1 && left.some(({ checked }) => checked)) {
        await wait(EARLIER_DELETE_CLEANUP_CHECK_INTERVAL_MS);
        continue;
      }
      return [
        `The stack is gone, but this may still be in your AWS account: ${left.map(({ name }) => name).join(' and ')}. An interrupted delete leaves them, and a deploy of this stage that is running now uses them.`,
        'If you deploy this stage again, the deploy uses them and a later delete removes them. If you do not, delete them in the AWS console, but only while no deploy of this stage is running and its stack does not exist.'
      ];
    }
  };

  /**
   * After a first deploy failed: deletes the bucket and repository `createArtifactStore` made, unless a stack or another
   * first deploy uses them. A stack whose creation rolls back is being deleted and no longer needs them. The CLI reports
   * some failures, such as a container that cannot start, while the creation still runs; with `endCreation`, the stack
   * this command created is deleted, as CloudFormation's automatic rollback would once the creation fails. A stack whose
   * creation failed without rollback keeps them for the next deploy, which updates it.
   */
  deleteArtifactStoreOfFailedFirstDeploy = async (
    stackName: string,
    { endCreation, interrupted = false }: { endCreation: boolean; interrupted?: boolean }
  ) => {
    // Ctrl+C can come between the request and its answer, when no stack may show yet.
    if (interrupted && stackManager.stackCreationRequested) return;
    // A failed command cancels the caller's wait for the creation, not the AWS calls. A build that fails first would
    // otherwise find no bucket yet and leave the one created a moment later.
    const creation = await this.#artifactStoreCreation;
    // What lands after the cleanup listed the bucket would stay in it, or make AWS refuse to delete it.
    await withTimeout(Promise.allSettled(this.#runningWrites), RUNNING_WRITES_WAIT_MS, 'Still writing.').catch(
      () => {}
    );
    const deleted = await this.#deleteArtifactStoreIfUnused({
      operation: 'deploy',
      isUnused: async () => {
        const stack = await awsSdkManager.cloudFormation.getDetails(stackName);
        if (!stack || isStackGone(stack)) return true;
        const ownCreationRuns =
          stack.StackStatus === 'CREATE_IN_PROGRESS' &&
          !!stack.StackId &&
          stack.StackId === stackManager.createdStackId;
        if (!endCreation || !ownCreationRuns || !stack.StackId) return false;
        await awsSdkManager.cloudFormation.delete(stack.StackId, {
          roleArn: configManager.deploymentConfig?.cloudformationRoleArn
        });
        return true;
      }
    }).catch((error) => {
      // Without its bucket, AWS can also refuse to say whether the bucket exists.
      if (creation?.bucketFailed) return false;
      throw error;
    });
    // Without the bucket nothing says whether another first deploy already uses the repository.
    if (!deleted && creation?.repositoryCreated) {
      tuiManager.warn(
        `This stage has no deployment bucket, but its image repository ${this.repositoryName} may remain: delete it in Amazon ECR if you don't deploy this stage again.`
      );
    }
  };

  get baseS3Endpoint() {
    return getBaseS3EndpointForRegion(globalStateManager.region);
  }

  get cloudformationTemplateUrl() {
    return this.getCloudformationTemplateUrlForVersion(stackManager.nextVersion);
  }

  /**
   * Where CloudFormation fetches a version's template: the bucket's AWS URL, or the path-style URL of a local
   * emulator when one is configured. Deploy, diff and rollback must agree, or a rollback against an emulator would
   * hand CloudFormation a real AWS address.
   */
  getCloudformationTemplateUrlForVersion = (version: string) => {
    const localEndpoint = getLocalS3Endpoint();
    if (localEndpoint) {
      return `${localEndpoint}/${this.deploymentBucketName}/${getCfTemplateS3Key(version)}`;
    }
    return getCloudformationTemplateUrl(this.deploymentBucketName, globalStateManager.region, version);
  };

  get maxArtifactVersionsToKeep() {
    const keepArtifactsCountFromConfig = configManager.deploymentConfig.previousVersionsToKeep;
    return (
      1 +
      (keepArtifactsCountFromConfig !== undefined
        ? keepArtifactsCountFromConfig
        : DEFAULT_KEEP_PREVIOUS_DEPLOYMENT_ARTIFACTS_COUNT)
    );
  }

  get availablePreviousVersions() {
    return this.previousObjects
      .filter((obj) => obj.name === CF_TEMPLATE_FILE_NAME_WITHOUT_EXT)
      .filter(hasVersion)
      .map((obj) => obj.version);
  }

  /**
   * The newest fast release. A full deployment or rollback records its release in the stack's deployment version
   * output instead; a template stored by a failed attempt is never a release.
   */
  get latestRecordedRelease(): string | null {
    return (
      this.previousObjects
        .filter(({ name }) => name === FAST_RELEASE_MARKER_NAME)
        .filter(hasVersion)
        .map(({ version }) => version)
        .toSorted((a, b) => getNumericVersion(b) - getNumericVersion(a))
        .at(0) ?? null
    );
  }

  /**
   * Stops an operation that read the stack before another operation changed it. Its plan and release number date from
   * then, so continuing would overwrite the newer release. Run it after taking the stack lock, which keeps the stack as
   * it is from then on.
   */
  ensureNoReleaseSinceStart = async ({
    operation,
    createsStack = false
  }: {
    operation: 'deploy' | 'rollback' | 'dev start';
    /** The operation found no stack when it started and plans to create it. */
    createsStack?: boolean;
  }) => {
    const { stackName } = globalStateManager.targetStack;
    if (createsStack) {
      if (await awsSdkManager.cloudFormation.getDetails(stackName)) {
        throw new ExpectedError(
          'STACK',
          `Another operation created stack ${stackName} while this ${operation} was preparing, so it stopped without changing anything.`,
          `Run the ${operation} again, so it starts from the current release.`
        );
      }
      return;
    }
    const [currentStack, markers] = await Promise.all([
      awsSdkManager.cloudFormation.getDetails(stackName),
      awsSdkManager.s3.listObjects(this.deploymentBucketName, undefined, { prefix: `${FAST_RELEASE_MARKER_NAME}/` })
    ]);
    if (!currentStack || currentStack.StackStatus?.startsWith('DELETE_')) {
      throw new ExpectedError(
        'STACK',
        `Stack ${stackName} is being deleted, so this ${operation} stopped without changing anything.`,
        `Wait for the delete to finish and run the ${operation} again.`
      );
    }
    const versionOutput = outputNames.deploymentVersion();
    const deployedVersion = currentStack.stackOutput[versionOutput] || null;
    const latestFastRelease =
      markers
        .map(({ Key }) => parseBucketObjectS3Key(requireAwsField(Key, 'Key')))
        .flatMap((parsed) => (parsed?.name === FAST_RELEASE_MARKER_NAME ? [parsed.version] : []))
        .toSorted((a, b) => getNumericVersion(b) - getNumericVersion(a))
        .at(0) ?? null;
    if (
      currentStack.StackId !== stackManager.existingStackDetails?.StackId ||
      deployedVersion !== (stackManager.lastDeploymentStackOutput[versionOutput] || null) ||
      latestFastRelease !== this.latestRecordedRelease
    ) {
      throw new ExpectedError(
        'STACK',
        `Another operation changed stack ${stackName} while this ${operation} was preparing, so it stopped without changing anything.`,
        `Run the ${operation} again, so it starts from the current release.`
      );
    }
  };

  getImageUrlForJob = ({ tag }: { tag: string }) => {
    return getEcrImageUrl(this.repositoryUrl, tag);
  };

  getLambdaS3UploadInfo = ({
    artifactName,
    packaging
  }: {
    artifactName: string;
    packaging: HelperLambdaPackaging | LambdaPackaging;
  }): LambdaS3UploadInfo => {
    if (packaging.type === 'helper-lambda') {
      return this.#getHelperLambdaS3UploadInfo({ artifactName, packaging });
    }
    return this.#getUserLambdaS3UploadInfo({ name: artifactName });
  };

  getImageUploadInfoForJob = ({ jobName }: { jobName: string }) => {
    const packagingOutput = this.packagingSource.getPackagingOutputForJob(jobName);
    const kept = packagingOutput ? undefined : this.#keptImages.get(jobName);
    // The template names the image it already names, so retention keeps it and CloudFormation leaves the job alone.
    if (kept) {
      return {
        tag: kept.tag,
        jobName,
        alreadyDeployed: true,
        imageTagWithUrl: this.getImageUrlForJob({ tag: kept.tag }),
        copyFromTag: undefined
      };
    }
    if (!packagingOutput) {
      return null;
    }
    const { skipped, digest } = packagingOutput;
    /*
     * A skipped workload reuses the image its digest already has in ECR — but that image can be gone: a
     * registry lifecycle policy, an untagged entry, a repository someone cleaned out. Reading `.tag`
     * straight off the lookup turned that into an unexplained TypeError partway through a deploy. The
     * Lambda equivalent below has always used optional chaining; this now says what happened instead.
     */
    const storedTag = skipped
      ? this.previousImages
          .filter(({ name }) => name === jobName)
          .filter(hasVersion)
          .sort(({ version: v1 }, { version: v2 }) => v2.localeCompare(v1))
          .find((img) => img.digest === digest && img.name === jobName)?.tag
      : undefined;
    // As for functions: a service running another image gets this build's image under a new tag, so it is updated.
    const copyFromTag = storedTag && this.#imageRunsOtherCode({ jobName, digest }) ? storedTag : undefined;

    if (skipped && !storedTag) {
      throw new ExpectedError(
        'STACK',
        `The container image for ${jobName} was reported unchanged, but no matching image is left in the deployment repository.`,
        'Deploy again with --no-cache to rebuild and push it.'
      );
    }
    const tag =
      skipped && !copyFromTag && storedTag ? storedTag : getEcrImageTag(jobName, stackManager.nextVersion, digest);

    const imageTagWithUrl = this.getImageUrlForJob({ tag });

    return { tag, jobName, alreadyDeployed: skipped && !copyFromTag, imageTagWithUrl, copyFromTag };
  };

  /** Functions a dev stack update leaves on their deployed code instead of building them (`decideSkippedFunctionCode`). */
  #keptFunctionCode = new Map<string, KeptFunctionCode>();

  setKeptFunctionCode = (kept: ReadonlyMap<string, KeptFunctionCode>) => {
    this.#keptFunctionCode = new Map(kept);
  };

  getKeptFunctionCode = (name: string): KeptFunctionCode | undefined => this.#keptFunctionCode.get(name);

  /** Images a dev stack update leaves on what the dev stack runs instead of building them (`decideSkippedImages`). */
  #keptImages = new Map<string, KeptImage>();

  setKeptImages = (kept: ReadonlyMap<string, KeptImage>) => {
    this.#keptImages = new Map(kept);
  };

  getKeptImage = (jobName: string): KeptImage | undefined => this.#keptImages.get(jobName);

  #getUserLambdaS3UploadInfo = ({ name }: { name: string }) => {
    const packagingOutput = this.packagingSource.getPackagingOutputForJob(name);
    const kept = packagingOutput ? undefined : this.#keptFunctionCode.get(name);
    // The template names the object it already names, so retention keeps it and CloudFormation leaves the code alone.
    if (kept) {
      return { artifactName: name, artifactPath: null, digest: kept.digest, s3Key: kept.s3Key, alreadyUploaded: true };
    }
    if (!packagingOutput) {
      return { artifactName: name, artifactPath: null, digest: null, s3Key: null, alreadyUploaded: null };
    }
    const { artifactPath, digest, skipped } = packagingOutput;
    const storedS3Key = skipped
      ? this.previousObjects
          .filter(({ name: artifactName }) => name === artifactName)
          .filter(hasVersion)
          .sort(({ version: v1 }, { version: v2 }) => v2.localeCompare(v1))
          .find(({ digest: existingArtifactDigest }) => existingArtifactDigest === digest)?.s3Key
      : undefined;
    const releaseS3Key = buildLambdaS3Key(name, stackManager.nextVersion, digest);
    // Reusing a stored object the template already references would change nothing, so it is copied instead when the
    // function runs other code (see `shouldRedeployStoredFunctionCode`). A deployment that stopped after its uploads
    // left the object under this release's key already: it is used from there, as S3 refuses to copy it to itself.
    if (
      storedS3Key &&
      storedS3Key !== releaseS3Key &&
      shouldRedeployStoredFunctionCode({
        devStack: globalStateManager.command === 'dev',
        inDevSession: !configManager.devSkippedFunctionNames.has(name),
        runsOtherCode: () => this.#functionRunsOtherCode({ artifactName: name, digest })
      })
    ) {
      return {
        artifactName: name,
        artifactPath: null,
        digest,
        s3Key: releaseS3Key,
        alreadyUploaded: false,
        copyFromS3Key: storedS3Key
      };
    }
    // Packaging reports a function unchanged only when an object with its digest is stored (`getExistingDigestsForJob`).
    if (skipped && !storedS3Key) {
      throw new ExpectedError(
        'STACK',
        `The code of function ${name} was reported unchanged, but no matching object is left in the deployment bucket.`,
        'Deploy again with --no-cache to rebuild and upload it.'
      );
    }
    return {
      artifactName: name,
      artifactPath,
      digest,
      s3Key: skipped && storedS3Key ? storedS3Key : releaseS3Key,
      alreadyUploaded: skipped
    };
  };

  #functionRunsOtherCode = ({ artifactName, digest }: { artifactName: string; digest: string }) => {
    const lambda = configManager.allLambdasToUpload.find((candidate) => candidate.artifactName === artifactName);
    const cfLogicalName = lambda && 'cfLogicalName' in lambda ? lambda.cfLogicalName : undefined;
    if (!cfLogicalName) return false;
    const tags = stackManager.existingStackResources.find(
      ({ LogicalResourceId }) => LogicalResourceId === cfLogicalName
    )?.tags;
    const layers = getDeployedSharedLayers({
      tags,
      deployedTemplate: templateManager.oldTemplate,
      functionLogicalName: cfLogicalName
    });
    const runningDigest = getDeployedArtifactDigest(
      getTagValue(tags, tagNames.artifactDigest()),
      getTagValue(tags, tagNames.codeDigest()),
      [...layers].map(([layerNumber, identity]) => ({ layerNumber, identity }))
    );
    return runningDigest !== undefined && runningDigest !== digest;
  };

  /** The shared layer content each deployed function runs, or `undefined` for a function this release creates. */
  #deployedSharedLayers = (functionLogicalName: string) => {
    const deployedResource = stackManager.existingStackResources.find(
      ({ LogicalResourceId }) => LogicalResourceId === functionLogicalName
    );
    if (!deployedResource) return undefined;
    return getDeployedSharedLayers({
      tags: deployedResource.tags,
      deployedTemplate: templateManager.oldTemplate,
      functionLogicalName
    });
  };

  #cfnSharedLayerS3Key = (layerNumber: number) => {
    const s3Key = (
      templateManager.oldTemplate.Resources?.[cfLogicalNames.sharedChunkLayer(layerNumber)]?.Properties as
        | { Content?: { S3Key?: unknown } }
        | undefined
    )?.Content?.S3Key;
    return typeof s3Key === 'string' ? s3Key : undefined;
  };

  #estimateUnzippedBytes = (s3Key: unknown) =>
    (this.previousObjects.find((object) => object.s3Key === s3Key)?.sizeBytes ?? 0) * UNZIPPED_SIZE_FACTOR;

  #functionCodeS3Key = (template: CloudFormationTemplate, functionLogicalName: string) =>
    (template.Resources?.[functionLogicalName]?.Properties as { Code?: { S3Key?: unknown } } | undefined)?.Code?.S3Key;

  /** The deployed functions this deployment updates, with the shared layers they run before and after it. */
  #sharedLayerUsersOfDeployment = (): SharedLayerUser[] =>
    configManager.allLambdasToUpload.flatMap((lambda) => {
      if (!('cfLogicalName' in lambda)) return [];
      const deployed = this.#deployedSharedLayers(lambda.cfLogicalName);
      if (!deployed) return [];
      const next = this.packagingSource.getLayerNumbersForLambda(lambda.name).flatMap((layerNumber) => {
        const layer = this.packagingSource.getLayerArtifact(layerNumber);
        return layer ? [[layerNumber, sharedLayerIdentity(layer.s3Key)] as const] : [];
      });
      return [
        {
          functionLogicalName: lambda.cfLogicalName,
          deployed,
          next: new Map(next),
          functionBytes: Math.max(
            this.#estimateUnzippedBytes(this.#functionCodeS3Key(templateManager.oldTemplate, lambda.cfLogicalName)),
            (this.packagingSource.getPackagingOutputForJob(lambda.artifactName)?.size ?? 0) * 1024 * 1024
          )
        }
      ];
    });

  /** The deployed functions the rollback `template` restores, with the shared layers they run before and after it. */
  #sharedLayerUsersOfRollback = (template: CloudFormationTemplate): SharedLayerUser[] =>
    Object.entries(template.Resources).flatMap(([functionLogicalName, { Type }]) => {
      const deployed = Type === 'AWS::Lambda::Function' ? this.#deployedSharedLayers(functionLogicalName) : undefined;
      if (!deployed) return [];
      return [
        {
          functionLogicalName,
          deployed,
          next: getSharedLayersOfFunctionInTemplate(template, functionLogicalName),
          functionBytes: Math.max(
            ...[templateManager.oldTemplate, template].map((source) =>
              this.#estimateUnzippedBytes(this.#functionCodeS3Key(source, functionLogicalName))
            )
          )
        }
      ];
    });

  /**
   * Whether the release needs a copy of the layer under its own key: to also hold the chunks of the layer it replaces
   * (`planCarriedLayers`), or to make CloudFormation publish it again (`needsLayerRepublish`).
   */
  #needsOwnLayerCopy = ({
    layerNumber,
    identity,
    users
  }: {
    layerNumber: number;
    identity: string;
    users: SharedLayerUser[];
  }) => {
    const cfnS3Key = this.#cfnSharedLayerS3Key(layerNumber);
    return (
      planCarriedLayers(users).has(layerNumber) ||
      needsLayerRepublish({
        identity,
        cfnIdentity: cfnS3Key && sharedLayerIdentity(cfnS3Key),
        deployedIdentities: users
          .filter(({ next }) => next.has(layerNumber))
          .map(({ deployed }) => deployed.get(layerNumber))
      })
    );
  };

  /** Layer objects this deployment copies under a release key; see `#needsOwnLayerCopy`. */
  #republishedLayers = new Map<number, { sourceKey: string; targetKey: string }>();

  /**
   * The S3 key the template gives a shared layer: a copy under this release (`#needsOwnLayerCopy`), made with the
   * other uploads; the key CloudFormation already has when the content is the same, so it leaves the layer alone; or
   * the layer's own object.
   */
  getSharedLayerS3Key = ({ layerNumber, s3Key }: { layerNumber: number; s3Key: string }) => {
    const identity = sharedLayerIdentity(s3Key);
    if (!this.#needsOwnLayerCopy({ layerNumber, identity, users: this.#sharedLayerUsersOfDeployment() })) {
      this.#republishedLayers.delete(layerNumber);
      const cfnS3Key = this.#cfnSharedLayerS3Key(layerNumber);
      return cfnS3Key && sharedLayerIdentity(cfnS3Key) === identity ? cfnS3Key : s3Key;
    }
    const targetKey = buildRepublishedLayerS3Key(s3Key, stackManager.nextVersion);
    this.#republishedLayers.set(layerNumber, { sourceKey: s3Key, targetKey });
    return targetKey;
  };

  /** The stored object of deployed layer content: the layer's own object, or a copy a release made of it. */
  #findStoredLayer = ({ layerNumber, identity }: SharedLayerContent) =>
    this.previousObjects
      .filter(({ name, version }) => name === `shared-layer-${layerNumber}` && version === identity)
      .toSorted((left, right) => Number(Boolean(left.digest)) - Number(Boolean(right.digest)))[0]?.s3Key;

  /** The unzipped size of the layers the template gives a function besides the shared ones; infinite when unknown. */
  #userLayerBytes = async (template: CloudFormationTemplate, functionLogicalName: string) => {
    const properties = template.Resources[functionLogicalName]?.Properties as { Layers?: unknown[] } | undefined;
    const sizes = await Promise.all(
      (properties?.Layers ?? []).map(async (layer) => {
        const target = (layer as { 'Fn::GetAtt'?: unknown[] } | undefined)?.['Fn::GetAtt']?.[0];
        if (typeof target === 'string' && sharedLayerNumberOf(target) !== undefined) return 0;
        if (typeof layer !== 'string') return Infinity;
        const version = await awsSdkManager.lambda.getLayerVersion({ arn: layer }).catch(() => undefined);
        return (version?.Content?.CodeSize ?? Infinity) * UNZIPPED_SIZE_FACTOR;
      })
    );
    return sizes.reduce((total, size) => total + size, 0);
  };

  /**
   * Stores the release's own copies of shared layers. `users` are the functions CloudFormation is about to update to
   * `template`: the copies then also hold the chunks those functions run now. Without them, the copies are exact.
   */
  #writeReleaseLayers = async ({
    template,
    layers,
    releaseLayerKeys,
    users
  }: {
    template: CloudFormationTemplate;
    layers: Map<number, { sourceKey: string; targetKey: string }>;
    /** The stored object of every shared layer of the release. */
    releaseLayerKeys: Map<number, string>;
    users: SharedLayerUser[];
  }) => {
    const bucketName = this.deploymentBucketName;
    const readZip = async (s3Key: string) =>
      new AdmZip(Buffer.from(await awsSdkManager.s3.getObjectBytes({ bucketName, s3Key })));
    const merged = new Map<number, AdmZip>();
    const replacedKeys = [...planCarriedLayers(users)].flatMap(([layerNumber, carried]) => {
      const keys = carried.flatMap((content) => this.#findStoredLayer(content) ?? []);
      return layers.has(layerNumber) && keys.length ? [[layerNumber, keys] as const] : [];
    });
    if (replacedKeys.length) {
      const releaseZips = new Map(
        await Promise.all([...releaseLayerKeys].map(async ([number, key]) => [number, await readZip(key)] as const))
      );
      for (const [layerNumber, keys] of replacedKeys) {
        const otherLayers = [...releaseZips].filter(([number]) => number !== layerNumber).map(([, zip]) => zip);
        const replaced = await Promise.all(keys.map(readZip));
        merged.set(layerNumber, addReplacedChunks({ layer: releaseZips.get(layerNumber)!, replaced, otherLayers }));
      }
    }
    const layerBytes = new Map(
      [...new Set(users.flatMap(({ next }) => [...next]).map(([layerNumber]) => layerNumber))].map((layerNumber) => {
        const zip = merged.get(layerNumber);
        const stored = layers.get(layerNumber)?.sourceKey ?? this.#cfnSharedLayerS3Key(layerNumber);
        return [
          layerNumber,
          zip
            ? unzippedBytes(zip)
            : (this.packagingSource.getLayerArtifact(layerNumber)?.sizeBytes ?? this.#estimateUnzippedBytes(stored))
        ] as const;
      })
    );
    const sizedUsers = merged.size
      ? await Promise.all(
          users.map(async (user) => ({
            ...user,
            functionBytes: user.functionBytes + (await this.#userLayerBytes(template, user.functionLogicalName))
          }))
        )
      : users;
    const withoutRoom = findLayersWithoutRoom({ users: sizedUsers, layerBytes, carryingLayers: merged.keys() });
    if (withoutRoom.size) {
      tuiManager.info(
        'Functions that share code may fail for a few seconds while CloudFormation updates them: keeping their previous shared code available would exceed Lambda’s size limit.'
      );
    }
    await Promise.all(
      [...layers].map(async ([layerNumber, { sourceKey, targetKey }]) => {
        const zip = withoutRoom.has(layerNumber) ? undefined : merged.get(layerNumber);
        await this.#confirmMayWrite();
        if (zip) {
          await awsSdkManager.s3.putObject({
            bucketName,
            s3Key: targetKey,
            body: zip.toBuffer(),
            contentType: 'application/zip'
          });
        } else {
          await awsSdkManager.s3.copyObject({ bucketName, sourceKey, targetKey });
        }
        this.successfullyCreatedObjects.push({ s3Key: targetKey, name: `shared-layer-${layerNumber}` });
      })
    );
  };

  #imageRunsOtherCode = ({ jobName, digest }: { jobName: string; digest: string }) =>
    stackManager.existingStackResources.some(({ ecsServiceTaskDefinition }) =>
      ecsServiceTaskDefinition?.containerDefinitions?.some(({ image }) => {
        if (!image?.startsWith(`${this.repositoryUrl}:`)) return false;
        const running = parseImageTag(image.slice(this.repositoryUrl.length + 1));
        return (
          running.jobName === jobName &&
          running.digest !== digest &&
          !codeSwapIntegration.imageMatchesRunningCode(
            jobName,
            digest,
            requireAwsField(ecsServiceTaskDefinition.taskDefinitionArn, 'taskDefinitionArn')
          )
        );
      })
    );

  #getHelperLambdaS3UploadInfo = ({
    artifactName,
    packaging
  }: {
    artifactName: string;
    packaging: HelperLambdaPackaging;
  }) => {
    let alreadyUploaded = true;
    let s3Key = this.previousObjects
      .filter(({ name }) => name === artifactName)
      .filter(hasVersion)
      .sort(({ version: v1 }, { version: v2 }) => v2.localeCompare(v1))
      .find(({ digest: existingArtifactDigest }) => existingArtifactDigest === packaging.properties.digest)?.s3Key;
    if (!s3Key) {
      alreadyUploaded = false;
      s3Key = buildLambdaS3Key(artifactName, stackManager.nextVersion, packaging.properties.digest);
    }
    return {
      artifactName,
      artifactPath: packaging.properties.artifactPath,
      digest: packaging.properties.digest,
      s3Key,
      alreadyUploaded
    };
  };

  syncDirectoryIntoBucket = async ({
    uploadConfiguration,
    bucketName,
    deleteRemoved,
    activity
  }: {
    uploadConfiguration: DirectoryUpload;
    bucketName: string;
    deleteRemoved?: boolean;
    /** The bucket's upload, declared by `syncBuckets`. */
    activity: Activity;
  }) =>
    runDeclared(activity, async (upload) => {
      await awsSdkManager.s3.syncDirectory({
        uploadConfiguration,
        bucketName,
        deleteRemoved,
        onProgress: ({ progressPercent }) =>
          upload.update({
            note: `${progressPercent}%`,
            progress: { done: Number(progressPercent), total: 100, unit: 'percent' }
          })
      });
      upload.succeed({ message: 'Content uploaded' });
    });

  /**
   * Runs when CloudFormation rolled the stack back. `lock` is the stack's lock, when the command holds it. A deploy that
   * took it over uses the same version, and can reuse the files this one uploaded.
   */
  deleteArtifactsRollbackedDeploy = async ({ lock }: { lock?: StackLockGuard } = {}) => {
    // we are deleting all artifacts of specific version:
    // 1. all objects/images/templates which were uploaded during this attempt
    // 2. all previous objects/images which are in the same version as the stack version for current (failed) attempt
    //    - there could have been multiple failed updates which created new artifacts with same version (but different digest)
    const deleteObsoleteArtifactsActivity = operationProgress.start({
      kind: 'DELETE_OBSOLETE_ARTIFACTS',
      title: 'Deleting obsolete artifacts'
    });
    const beforeBatch = lock?.confirmIfStale;
    try {
      await Promise.all([
        this.deleteImagesFromEcrRepo(
          [
            ...this.successfullyUploadedImages.map((image) => image.tag),
            ...this.previousImages
              .filter(({ version }) => version === stackManager.nextVersion)
              .flatMap(({ tag }) => (tag ? [tag] : []))
          ],
          this.previousImages.filter(({ tag }) => !tag).map(({ dockerDigest }) => dockerDigest),
          { beforeBatch }
        ),
        this.deleteObjectsFromDeploymentBucket(
          [
            ...this.successfullyCreatedObjects.map((obj) => obj.s3Key),
            ...this.previousObjects
              .filter(({ version }) => version === stackManager.nextVersion)
              .map(({ s3Key }) => s3Key)
          ],
          { beforeBatch }
        )
      ]);
    } catch (error) {
      if (!lock || lock.isHeld()) throw error;
      deleteObsoleteArtifactsActivity.warn({ message: 'Obsolete artifacts kept' });
      tuiManager.warn(
        'Another operation may have taken over this stack, so the files and container images of this failed deploy were not cleaned up.'
      );
      return;
    }
    deleteObsoleteArtifactsActivity.succeed({ message: 'Obsolete artifacts deleted' });
  };

  /**
   * Runs after a deployment fixed a stack that an earlier failed deployment left in a failed state. The failed attempts
   * can leave artifacts with the version this deployment used. Those not in use are deleted. This deployment can have
   * uploaded the same key or tag again, for example with `--no-cache`, so its uploads are in use too.
   */
  deleteArtifactsFixedDeploy = async ({ deployedTemplate }: { deployedTemplate: CloudFormationTemplate }) => {
    const deleteObsoleteArtifactsActivity = operationProgress.start({
      kind: 'DELETE_OBSOLETE_ARTIFACTS',
      title: 'Deleting obsolete artifacts'
    });
    const inUse = this.#artifactsInUse(deployedTemplate);
    const obsoleteImages = await this.#withoutImagesInUse(
      this.previousImages.filter(({ version, tag }) => !tag || version === stackManager.nextVersion),
      inUse
    );
    await Promise.all([
      this.deleteImagesFromEcrRepo(
        obsoleteImages.flatMap(({ tag }) => (tag ? [tag] : [])),
        await this.#digestsStillUntagged(obsoleteImages)
      ),
      // When previous objects are loaded, user Lambdas and custom-resource Lambdas both have the type "user-lambda".
      this.deleteObjectsFromDeploymentBucket(
        this.previousObjects
          .filter(
            ({ version, s3Key, type }) =>
              version === stackManager.nextVersion && type === 'user-lambda' && !inUse.s3Keys.has(s3Key)
          )
          .map(({ s3Key }) => s3Key)
      )
    ]);
    deleteObsoleteArtifactsActivity.succeed({ message: 'Obsolete artifacts deleted' });
  };

  /**
   * Artifacts that cleanup never deletes: those the deployed template names, and those this deployment uploaded or
   * reused. See `artifactsNamedByTemplate` for which template is deployed.
   */
  #artifactsInUse = (deployedTemplate: CloudFormationTemplate) => {
    const named = artifactsNamedByTemplate({ template: deployedTemplate, repositoryUrl: this.repositoryUrl });
    const storedS3Keys = new Set(this.previousObjects.map(({ s3Key }) => s3Key));
    const imageTags = [
      ...this.successfullyUploadedImages.map(({ tag }) => tag),
      ...this.previouslyUploadedImageTagsUsedInDeployment
    ];
    return {
      s3Keys: new Set([
        ...named.s3Keys.filter((s3Key) => storedS3Keys.has(s3Key)),
        ...this.successfullyCreatedObjects.map(({ s3Key }) => s3Key),
        ...this.previouslyUploadedS3KeysUsedInDeployment
      ]),
      images: [...named.images, ...imageTags.map((tag) => getEcrImageUrl(this.repositoryUrl, tag))]
    };
  };

  getObsoleteItems = <T extends StoredArtifact>(
    previousItems: T[],
    inUse: { s3Keys: Set<string> } = this.#artifactsInUse(templateManager.oldTemplate)
  ): T[] =>
    selectObsoleteArtifacts({
      // Helpers survive release retention so running tasks and rollbacks can still pull them.
      // Code-swap artifacts are collected after history finalization, with live-task and rollback references.
      artifacts: previousItems.filter(
        ({ tag, s3Key }) => !tag?.startsWith('stp-cloudmap-drain-') && !s3Key?.startsWith('code-swap/')
      ),
      usage: {
        uploadedObjects: this.successfullyCreatedObjects,
        uploadedImages: this.successfullyUploadedImages,
        reusedS3Keys: [...inUse.s3Keys],
        // Images in use are kept by tag and by digest afterwards, in #withoutImagesInUse.
        reusedImageTags: this.previouslyUploadedImageTagsUsedInDeployment,
        versionsToKeepPerName: this.maxArtifactVersionsToKeep,
        // The jobs whose build can export a registry cache (`getCacheRef` in the packaging manager). A JavaScript image
        // starts from its previous version instead, unless it runs the customer's Docker commands on an older engine.
        registryCacheTags: [
          ...configManager.allContainersRequiringPackaging,
          ...configManager.agentCoreRuntimesRequiringPackaging
        ]
          .filter(
            ({ packaging }) =>
              packaging.type !== 'js-bundle' || Boolean(packaging.properties.customDockerBuildCommands?.length)
          )
          .map(({ jobName }) => getEcrCacheImageTag(jobName))
      }
    });

  /**
   * See `keepImagesInUse`. Running services count as well: after a code swap, a service keeps its older task revision,
   * whose image can fall out of the retention window.
   */
  #withoutImagesInUse = async <T extends { tag: string | undefined; dockerDigest: string }>(
    obsolete: T[],
    inUse: { images: string[] }
  ) =>
    obsolete.length
      ? keepImagesInUse({
          obsolete,
          imagesInUse: [...inUse.images, ...(await codeSwapIntegration.liveImages())],
          repositoryUrl: this.repositoryUrl,
          storedImages: this.previousImages
        })
      : obsolete;

  /**
   * The digests of the untagged obsolete images that are still untagged. The inventory is read before uploads, and an
   * upload can tag one of those manifests, for example when a retry pushes the image a failed deployment left untagged.
   * Deleting by digest would delete that manifest with its new tag, so the repository is listed again first.
   */
  #digestsStillUntagged = async (obsoleteImages: { tag: string | undefined; dockerDigest: string }[]) => {
    const untagged = obsoleteImages.filter(({ tag }) => !tag).map(({ dockerDigest }) => dockerDigest);
    if (!untagged.length) return untagged;
    const tagged = new Set(
      (await awsSdkManager.ecr.listImages(this.repositoryName))
        .filter(({ imageTag }) => imageTag)
        .map(({ imageDigest }) => imageDigest)
    );
    return untagged.filter((digest) => !tagged.has(digest));
  };

  /** See `keepLayersOfRetainedReleases`. The retained templates are read only when a layer is about to go. */
  #withoutLayersOfRetainedReleases = async <T extends { s3Key: string; name: string }>(obsolete: T[]) => {
    const obsoleteLayers = obsolete.filter(({ name }) => name.startsWith('shared-layer-'));
    if (!obsoleteLayers.length) return obsolete;
    const deletedKeys = new Set(obsolete.map(({ s3Key }) => s3Key));
    const retainedVersions = this.previousObjects
      .filter(({ name, s3Key }) => name === CF_TEMPLATE_FILE_NAME_WITHOUT_EXT && !deletedKeys.has(s3Key))
      .filter(hasVersion)
      .map(({ version }) => version);
    try {
      const retainedTemplates = await Promise.all(retainedVersions.map((version) => this.getTemplate({ version })));
      return keepLayersOfRetainedReleases({
        obsolete,
        retainedTemplates,
        deploymentBucketName: this.deploymentBucketName
      });
    } catch (error) {
      // Without the releases' templates there is no telling which layers they need, so none is deleted this time.
      tuiManager.debug(`Kept every shared layer: a retained release's template could not be read (${error}).`);
      return obsolete.filter((artifact) => !obsoleteLayers.includes(artifact));
    }
  };

  /**
   * Deletes the artifacts of releases that are no longer kept. `deployedTemplate` is the template CloudFormation runs:
   * the one a full deployment just deployed, or the one loaded before a fast deployment, which leaves it unchanged.
   */
  deleteAllObsoleteArtifacts = async ({
    deployedTemplate = templateManager.oldTemplate
  }: { deployedTemplate?: CloudFormationTemplate } = {}) => {
    const inUse = this.#artifactsInUse(deployedTemplate);
    const obsoleteImages = await this.#withoutImagesInUse(this.getObsoleteItems(this.previousImages, inUse), inUse);
    const obsoleteObjects = await this.#withoutLayersOfRetainedReleases(
      this.getObsoleteItems(this.previousObjects, inUse)
    );
    const deletedKeys = new Set(obsoleteObjects.map(({ s3Key }) => s3Key));
    const obsoleteSourceMapKeys = selectObsoleteSourceMapKeys({
      storedKeys: this.#storedSourceMapKeys,
      remainingArtifactKeys: [...this.previousObjects, ...this.successfullyCreatedObjects]
        .map(({ s3Key }) => s3Key)
        .filter((s3Key) => !deletedKeys.has(s3Key))
    });
    const expiredMarkerKeys = this.#expiredAlarmDeliveryMarkerKeys;
    this.#expiredAlarmDeliveryMarkerKeys = [];
    if (expiredMarkerKeys.length) {
      // Bookkeeping, not an artifact: a failed delete leaves them for the next deploy.
      await this.deleteObjectsFromDeploymentBucket(expiredMarkerKeys).catch((error) =>
        tuiManager.debug(`Expired alarm delivery markers were not deleted: ${error}`)
      );
    }
    if (obsoleteImages.length || obsoleteObjects.length || obsoleteSourceMapKeys.length) {
      const deleteObsoleteArtifactsActivity = operationProgress.start({
        kind: 'DELETE_OBSOLETE_ARTIFACTS',
        title: 'Deleting obsolete artifacts'
      });
      await Promise.all([
        this.deleteImagesFromEcrRepo(
          obsoleteImages.flatMap(({ tag }) => (tag ? [tag] : [])),
          // for deleting untagged images
          await this.#digestsStillUntagged(obsoleteImages)
        ),
        this.deleteObjectsFromDeploymentBucket([...obsoleteObjects.map((obj) => obj.s3Key), ...obsoleteSourceMapKeys])
      ]);
      obsoleteSourceMapKeys.forEach((key) => this.#storedSourceMapKeys.delete(key));
      deleteObsoleteArtifactsActivity.succeed({ message: 'Obsolete artifacts deleted' });
    }
  };

  uploadCloudFormationTemplate = async ({ recordsRelease = false } = {}) => {
    const uploadProps = {
      artifactName: CF_TEMPLATE_FILE_NAME_WITHOUT_EXT,
      artifactPath: fsPaths.absoluteCfTemplateFilePath({
        invocationId: globalStateManager.invocationId
      }),
      s3Key: getCfTemplateS3Key(stackManager.nextVersion)
    };
    await this.uploadToDeploymentBucket({
      ...uploadProps,
      contentType: 'text/yaml',
      recordsRelease
    });
    return uploadProps;
  };

  /**
   * Uploads this invocation's template for a preview such as `diff` and returns its URL and a function that deletes it.
   * The key is outside the release history, so a preview never looks like a release. `body` replaces the template file
   * this invocation wrote.
   */
  uploadPreviewTemplate = async ({ body }: { body?: string } = {}) => {
    const s3Key = `previews/${globalStateManager.invocationId}/${CF_TEMPLATE_FILE_NAME_WITHOUT_EXT}.yml`;
    await awsSdkManager.s3.putObject({
      bucketName: this.deploymentBucketName,
      s3Key,
      body:
        body ??
        (await readFile(fsPaths.absoluteCfTemplateFilePath({ invocationId: globalStateManager.invocationId }), 'utf8')),
      contentType: 'text/yaml'
    });
    const localEndpoint = getLocalS3Endpoint();
    return {
      templateUrl: localEndpoint
        ? `${localEndpoint}/${this.deploymentBucketName}/${s3Key}`
        : `https://${this.deploymentBucketName}.${this.baseS3Endpoint}/${s3Key}`,
      deleteTemplate: () => this.deleteObjectsFromDeploymentBucket([s3Key])
    };
  };

  uploadStacktapeTemplate = async ({ recordsRelease = false } = {}) => {
    const uploadProps = {
      artifactName: STP_TEMPLATE_FILE_NAME_WITHOUT_EXT,
      artifactPath: fsPaths.absoluteStpTemplateFilePath({
        invocationId: globalStateManager.invocationId
      }),
      s3Key: getStpTemplateS3Key(stackManager.nextVersion)
    };
    await this.uploadToDeploymentBucket({
      ...uploadProps,
      contentType: 'text/yaml',
      recordsRelease
    });
    return uploadProps;
  };

  /**
   * Marks a successful fast deployment as a release and stores its templates, so `rollback` can restore it. Fails if
   * another deployment created the same release meanwhile.
   */
  recordFastRelease = async () => {
    const version = stackManager.nextVersion;
    const markerKey = `${FAST_RELEASE_MARKER_NAME}/${version}.json`;
    // The marker is written first and only if missing, so a deployment that lost the race overwrites nothing.
    try {
      await awsSdkManager.s3.putObject({
        bucketName: this.deploymentBucketName,
        s3Key: markerKey,
        body: JSON.stringify({
          version,
          invocationId: globalStateManager.invocationId,
          codeSwap: codeSwapIntegration.releaseIdentity()
        }),
        contentType: 'application/json',
        onlyIfMissing: true
      });
    } catch (err) {
      if (`${err}`.includes('PreconditionFailed')) {
        throw new ExpectedError(
          'STACK',
          `Another deployment of this stack created release ${version} at the same time.`,
          'Deploy again to make sure every function and service runs the code you expect.'
        );
      }
      throw err;
    }
    // Both uploads settle before the marker can be removed, so a failed attempt never writes after another deployment
    // claimed the release.
    const uploads = await Promise.allSettled([
      this.uploadCloudFormationTemplate({ recordsRelease: true }),
      this.uploadStacktapeTemplate({ recordsRelease: true })
    ]);
    const failedUpload = uploads.find((upload): upload is PromiseRejectedResult => upload.status === 'rejected');
    if (failedUpload) {
      await this.deleteObjectsFromDeploymentBucket([markerKey]).catch(() => {});
      throw failedUpload.reason;
    }
    this.successfullyCreatedObjects.push({ s3Key: markerKey, name: FAST_RELEASE_MARKER_NAME });
  };

  /** A fast deployment uploads its templates only after it succeeded, in `recordFastRelease`. */
  /**
   * Declares the upload of every artifact the configuration packages: a function's package, keyed by its artifact
   * name, and an image, keyed by its job. Stacktape's own functions are left out, to keep the output about the user's
   * code. An upload that turns out unnecessary (the artifact is already stored, or copied) ends as skipped, unchanged.
   */
  declareUploads = (parent: Activity): Map<string, Activity> => {
    const helperLambdaNames = new Set(configManager.helperLambdas.map((lambda) => lambda.artifactName));
    const uploads = new Map<string, Activity>();
    for (const lambda of [...configManager.allLambdasToUpload, ...configManager.uptimeProberUploadArtifacts]) {
      if (helperLambdaNames.has(lambda.artifactName)) continue;
      const subject = subjectOfNameChain('nameChain' in lambda ? lambda.nameChain : undefined);
      uploads.set(
        lambda.artifactName,
        parent.declare({
          kind: 'UPLOAD_PACKAGE',
          title: 'Uploading artifact',
          instance: lambda.artifactName,
          label: lambda.artifactName.replace(/-default$/, ''),
          ...(subject && { subject })
        })
      );
    }
    for (const container of [
      ...configManager.allContainersRequiringPackaging,
      ...configManager.agentCoreRuntimesRequiringPackaging
    ]) {
      uploads.set(
        container.jobName,
        parent.declare({
          kind: 'UPLOAD_IMAGE',
          title: 'Uploading image',
          instance: container.jobName,
          label: container.jobName.replace(/-default$/, ''),
          subject: { resource: 'workloadName' in container ? container.workloadName : container.name }
        })
      );
    }
    return uploads;
  };

  /**
   * Uploads every artifact. `activity` and `uploads` are the upload activity and its uploads when a deploy declared them
   * ahead (`declareUploads`); otherwise they are declared here, before any upload starts.
   */
  uploadAllArtifacts = ({
    activity = operationProgress.declare({
      kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS',
      title: 'Uploading deployment artifacts'
    }),
    uploads = this.declareUploads(activity),
    ...options
  }: {
    includeTemplates: boolean;
    /** Gets the upload activity too, which work started by an uploaded layer belongs to. */
    onSharedLayerUploaded?: (layerNumber: number, uploads: Activity) => void;
    activity?: Activity;
    uploads?: Map<string, Activity>;
  }) => runDeclared(activity, (begun) => this.#uploadAllArtifacts(begun, uploads, options));

  #uploadAllArtifacts = async (
    uploadDeploymentArtifactsActivity: Activity,
    uploads: Map<string, Activity>,
    {
      includeTemplates,
      onSharedLayerUploaded
    }: {
      includeTemplates: boolean;
      onSharedLayerUploaded?: (layerNumber: number, uploads: Activity) => void;
    }
  ) => {
    const jobs: (() => Promise<unknown>)[] = [];
    // The cleanup of another first deploy or of a stack delete may have deleted the repository after this first deploy
    // created it or found it. This deploy has the stack's lock by now, so from here on it stays. Only images wait for it.
    await applicationManager.stopIfInterrupted();
    const repositoryReady = this.#artifactStoreCreation ? this.startWrite(() => this.#createRepository()) : undefined;
    if (repositoryReady) {
      repositoryReady.catch(() => {});
      jobs.push(() => repositoryReady);
    }
    const waitForRepository = async () => {
      await repositoryReady;
      await this.#confirmMayWrite();
    };

    if (configManager.allContainerWorkloads.some(needsCloudMapDrain)) {
      jobs.push(async () => {
        await waitForRepository();
        for (const digest of Object.values(CLOUD_MAP_DRAIN_IMAGES)) {
          await awsSdkManager.ecr.copyPublicImage({
            repositoryName: this.repositoryName,
            sourceRepository: 'docker/library/busybox',
            digest,
            tag: cloudMapDrainImageTag(digest)
          });
        }
      });
    }

    if (includeTemplates) {
      jobs.push(() => this.uploadCloudFormationTemplate());
      jobs.push(() => this.uploadStacktapeTemplate());
    }

    this.getLambdasToUpload().forEach((lambdaUpload) => {
      const { artifactName, s3Key, copyFromS3Key } = lambdaUpload;
      // A copied artifact keeps its digest, so its maps are already stored.
      const sourceMapsPath =
        !copyFromS3Key && this.packagingSource.getPackagingOutputForJob(artifactName)?.sourceMapsPath;
      if (sourceMapsPath) jobs.push(() => this.#uploadSourceMaps({ artifactS3Key: s3Key, sourceMapsPath }));
      // A copy is not reported: its declared upload ends as skipped. Stacktape's own functions have none.
      const upload = copyFromS3Key ? undefined : uploads.get(artifactName);
      jobs.push(async () => {
        if (lambdaUpload.copyFromS3Key === undefined) {
          return this.uploadLambda({ artifactName, artifactPath: lambdaUpload.artifactPath, s3Key, activity: upload });
        }
        await awsSdkManager.s3.copyObject({
          bucketName: this.deploymentBucketName,
          sourceKey: lambdaUpload.copyFromS3Key,
          targetKey: s3Key
        });
        this.successfullyCreatedObjects.push({ s3Key, name: artifactName });
      });
    });
    const imagesToUpload = this.getImagesToUpload();
    if (imagesToUpload.length > 0) {
      // Validation and synthesis build images locally but never push them. Fetching an ECR token during
      // initialization made those read-only commands contact AWS and modify the user's Docker credential store.
      await this.loginToEcr();
    }
    imagesToUpload.forEach(({ jobName, tag, imageTagWithUrl, copyFromTag }) => {
      jobs.push(async () => {
        await waitForRepository();
        if (!copyFromTag) {
          return this.uploadImage({ tag, jobName, imageTagWithUrl, activity: uploads.get(jobName) });
        }
        await awsSdkManager.ecr.tagImage({
          repositoryName: this.repositoryName,
          sourceTag: copyFromTag,
          targetTag: tag
        });
        this.successfullyUploadedImages.push({ tag, name: jobName });
      });
    });

    // Publish shared Lambda layer if one was built
    if (this.packagingSource.getPendingSharedLayer()) {
      // Make layer objects available first, so version publication can overlap the remaining uploads.
      const upload = uploadDeploymentArtifactsActivity.declare({
        kind: 'UPLOAD_SHARED_LAYER',
        title: 'Uploading shared layers',
        instance: 'shared-layer',
        label: 'shared layer'
      });
      jobs.unshift(() =>
        this.uploadSharedLayer({
          onLayerUploaded: (layerNumber) => onSharedLayerUploaded?.(layerNumber, uploadDeploymentArtifactsActivity),
          throughCloudFormation: includeTemplates,
          activity: upload
        })
      );
    }

    if (jobs.length) {
      // A bucket created moments ago can still answer "NoSuchBucket" for up to a minute. An existing stack's bucket was
      // listed during initialization, and an upload that does not find it waits for it anyway.
      if (stackManager.stackActionType !== 'update') {
        await awsSdkManager.s3.waitForBucketExists({ bucketName: this.deploymentBucketName, maxTime: 60 });
      }

      await processConcurrently(
        jobs.map((job) => () => this.startWrite(job)),
        DEFAULT_MAXIMUM_PARALLEL_ARTIFACT_UPLOADS
      );
      await applicationManager.stopIfInterrupted();
    }
    for (const upload of uploads.values()) if (!upload.ended) upload.skip({ outcome: { kind: 'unchanged' } });
    if (jobs.length) {
      uploadDeploymentArtifactsActivity.succeed({ message: 'Deployment artifacts uploaded' });
    } else {
      uploadDeploymentArtifactsActivity.succeed({ message: 'Nothing to upload (all artifacts unchanged)' });
    }
  };

  /** Declares the content upload of every bucket the configuration syncs a directory into, keyed by the bucket. */
  declareBucketSyncs = (parent: Activity): Map<string, Activity> =>
    new Map(
      configManager.allBucketsToSync.map(({ bucketName, stpConfigBucketName, nameChain }) => {
        const name = stpConfigBucketName || bucketName;
        // A web resource's bucket is a part of the web resource.
        const subject = subjectOfNameChain(nameChain);
        return [
          name,
          parent.declare({
            kind: 'UPLOAD_BUCKET_CONTENT',
            title: 'Uploading content',
            instance: name,
            label: name,
            ...(subject && { subject })
          })
        ];
      })
    );

  /** Syncs every bucket's directory. `activity` and `uploads` are given when a deploy declared them ahead. */
  syncBuckets = ({
    activity = operationProgress.declare({ kind: 'SYNC_BUCKET', title: 'Syncing directories into buckets' }),
    uploads = this.declareBucketSyncs(activity)
  }: { activity?: Activity; uploads?: Map<string, Activity> } = {}) =>
    runDeclared(activity, (begun) => this.#syncBuckets(begun, uploads));

  #syncBuckets = async (syncBucketActivity: Activity, uploads: Map<string, Activity>) => {
    const jobs: (() => Promise<unknown>)[] = [];
    configManager.allBucketsToSync.forEach(
      ({ bucketName, uploadConfiguration, stpConfigBucketName, deleteRemoved }) => {
        jobs.push(() =>
          this.syncDirectoryIntoBucket({
            uploadConfiguration: {
              ...uploadConfiguration,
              disableS3TransferAcceleration:
                uploadConfiguration.disableS3TransferAcceleration ||
                !configManager.isS3TransferAccelerationAvailableInDeploymentRegion
            },
            bucketName,
            deleteRemoved,
            activity: uploads.get(stpConfigBucketName || bucketName) ?? createDetachedActivity()
          })
        );
      }
    );
    await processConcurrently(jobs, DEFAULT_MAXIMUM_PARALLEL_BUCKET_SYNCS);
    const syncedCount = configManager.allBucketsToSync.length;
    syncBucketActivity.succeed({
      message: `${syncedCount} director${syncedCount === 1 ? 'y' : 'ies'} synced into bucket${syncedCount === 1 ? '' : 's'}`,
      outcome: { kind: 'count', unit: 'directories', value: syncedCount }
    });
  };

  #beforeEmptyingRequest = (lock?: Pick<StackLockGuard, 'confirmIfStale'>) => async () => {
    await lock?.confirmIfStale();
    await applicationManager.stopIfInterrupted();
  };

  /** Empties the stack's buckets and its image repository before a stack delete. `lock` is the stack's lock. */
  deleteAllArtifacts = async ({ lock }: { lock?: StackLockGuard } = {}) => {
    const deleteArtifactsActivity = operationProgress.start({
      kind: 'DELETE_ARTIFACTS',
      title: 'Deleting all deployment artifacts'
    });
    const nonEmptyBuckets = Object.entries(await this.getBucketsContent()).filter(
      ([_bucketName, objects]) => objects.length
    );
    const notEmptied = new Set(nonEmptyBuckets.map(([bucketName]) => bucketName));
    const beforeRequest = this.#beforeEmptyingRequest(lock);
    try {
      await Promise.all([
        this.deleteAllImages({ lock }),
        // Without a lock the deployment bucket did not exist. One that exists by now belongs to a newer deploy.
        lock && this.deleteAllObjects({ keepStackLock: true, lock }),
        ...nonEmptyBuckets.map(async ([bucketName, objects]) => {
          await awsSdkManager.s3.emptyBucket(bucketName, objects as ObjectIdentifier[], { beforeRequest });
          // after first delete, we need to list all versions (including delete markers) and delete them
          const versionedObjects = await awsSdkManager.s3.listObjectVersions(bucketName);
          await awsSdkManager.s3.emptyBucket(bucketName, versionedObjects as ObjectIdentifier[], { beforeRequest });
          notEmptied.delete(bucketName);
        })
      ]);
    } catch (error) {
      deleteArtifactsActivity.fail(error);
      if (!lock || lock.isHeld()) throw error;
      throw new ExpectedError(
        'STACK',
        [
          'Another operation may have taken over this stack while this delete was emptying its buckets, so the delete stopped. This delete did not delete the stack.',
          ...(notEmptied.size
            ? [
                `Some objects may already be deleted from these buckets, and the rest stay: ${[...notEmptied].join(', ')}.`
              ]
            : []),
          `Deployment files and container images of earlier releases may be deleted as well.`
        ].join('\n'),
        'Check the result of the other operation. Run the delete again if you still want to delete the stack.'
      );
    }
    deleteArtifactsActivity.succeed();
  };

  /**
   * Empties the whole deployment bucket. CloudFormation cannot delete a bucket that still holds anything, and not
   * everything stored there is an artifact (bucket-sync manifests, the cleanup-failure record), so no key is kept.
   * Listing versions also covers an unversioned bucket, whose objects list with the version "null".
   *
   * `keepStackLock` is for a stack delete, which removes the lock with a second call once CloudFormation accepted it.
   * The stage's records (what its features changed and on which resources, and the mark of a delete) stay as long as
   * the lock: a delete that is killed before CloudFormation has it must leave a stage that can still be brought back,
   * and is run again. So does the record of database resizes: a delete that CloudFormation refuses must still know
   * the previous instances a resize kept.
   *
   * `lock` is the stack's lock, while the delete holds it. It always stays: whoever holds it removes it.
   */
  deleteAllObjects = async ({
    keepStackLock = false,
    lock
  }: { keepStackLock?: boolean; lock?: StackLockGuard } = {}) => {
    let versions: ObjectIdentifier[];
    try {
      versions = ((await awsSdkManager.s3.listObjectVersions(this.deploymentBucketName)) as ObjectIdentifier[]).filter(
        ({ Key }) => !(keepStackLock && keptUntilDeleteRequested(Key ?? '')) && !(lock && Key === STACK_LOCK_S3_KEY)
      );
    } catch (err) {
      if (`${err}`.includes('NoSuchBucket')) return this.previousObjects;
      throw err;
    }
    try {
      // Every key must be gone before the bucket can be deleted. S3 reports a key it could not delete inside a
      // successful answer, and without looking there the failure would only show up as "the bucket is not empty".
      await awsSdkManager.s3.emptyBucket(this.deploymentBucketName, versions, {
        checkEachKey: true,
        beforeRequest: this.#beforeEmptyingRequest(lock)
      });
    } catch (err) {
      if (lock && !lock.isHeld()) throw err;
      throw new ExpectedError(
        'AWS',
        `Failed to empty the deployment bucket ${this.deploymentBucketName}. Error message:\n${err}`
      );
    }
    return this.previousObjects;
  };

  deleteAllImages = async ({ lock }: { lock?: StackLockGuard } = {}) => {
    await awsSdkManager.ecr.deleteImages(
      this.repositoryName,
      [],
      this.previousImages.map((image) => image.dockerDigest),
      { beforeBatch: lock?.confirmIfStale }
    );
    return this.previousImages;
  };

  getTemplate = async ({ version }: { version: string }): Promise<CloudFormationTemplate> => {
    const templateVersion = version || stackManager.lastVersion;
    if (!templateVersion) throw new Error('No template version was given, and the stack has no deployed version.');
    const template = await awsSdkManager.s3.getObjectText({
      bucketName: this.deploymentBucketName,
      s3Key: getCfTemplateS3Key(templateVersion)
    });

    return parseYaml(template);
  };

  loadPreviousBucketObjects = async (deploymentBucketName: string, stackActionType: StackActionType) => {
    let objects: _Object[];
    try {
      objects = await awsSdkManager.s3.listObjects(deploymentBucketName);
    } catch (err) {
      if (stackActionType === 'delete' && err.toString().includes('NoSuchBucket')) {
        tuiManager.debug(`Deployment bucket ${deploymentBucketName} not found; skipping artifact load.`);
        return;
      }
      throw err;
    }
    objects.forEach((object) => {
      const s3Key = requireAwsField(object.Key, 'Key');
      if (s3Key.startsWith('code-swap/')) {
        this.previousObjects.push({ s3Key, name: 'code-swap', version: null, digest: null, type: 'user-lambda' });
        return;
      }
      if (s3Key.startsWith(SOURCE_MAP_KEY_PREFIX)) {
        this.#storedSourceMapKeys.add(s3Key);
        return;
      }
      if (s3Key.startsWith(ALARM_DELIVERY_MARKER_PREFIX)) {
        // Lambda stops retrying an event after six hours; a day-old marker protects nothing.
        if (object.LastModified && Date.now() - object.LastModified.getTime() > ALARM_DELIVERY_MARKER_MAX_AGE_MS) {
          this.#expiredAlarmDeliveryMarkerKeys.push(s3Key);
        }
        return;
      }
      const parsed = parseBucketObjectS3Key(s3Key);
      if (!parsed) {
        tuiManager.debug(`Ignoring ${s3Key} in deployment bucket ${deploymentBucketName}: not a Stacktape artifact.`);
        return;
      }
      const { digest, name, version } = parsed;
      this.previousObjects.push({
        digest,
        s3Key,
        version,
        name,
        type: getDeploymentBucketObjectType(name),
        sizeBytes: object.Size
      });
    });
  };

  loadPreviousImages = async (repositoryName: string, stackActionType: StackActionType) => {
    let imagesInRepo: ImageIdentifier[] = [];
    try {
      imagesInRepo = await awsSdkManager.ecr.listImages(repositoryName);
    } catch (err) {
      if (stackActionType === 'delete' && err.toString().includes('RepositoryNotFoundException')) {
        tuiManager.debug(`ECR repo ${repositoryName} not found; skipping image load.`);
        return;
      }
      throw err;
    }
    imagesInRepo.forEach((img) => {
      let jobName: string | undefined;
      let version: string | undefined;
      let digest: string | undefined;
      if (img.imageTag) {
        ({ jobName, version, digest } = parseImageTag(img.imageTag));
      }
      this.previousImages.push({
        name: jobName,
        version,
        digest,
        tag: img.imageTag,
        dockerDigest: requireAwsField(img.imageDigest, 'imageDigest')
      });
    });
  };

  /**
   * Logs Docker in to the stack's registry. A deployment asks for it while its images are built and again before it
   * pushes them; both get the same login. ECR tokens last 12 hours, so a login older than an hour is not reused, and a
   * failed one is tried again by the next caller.
   */
  loginToEcr = (): Promise<void> => {
    const recent = this.#ecrLogin && Date.now() - this.#ecrLogin.startedAt < ECR_LOGIN_REUSE_MS;
    if (!recent) {
      const login = (async () => {
        const { proxyEndpoint, ...credentials } = await awsSdkManager.ecr.getAuthorization();
        await dockerLogin({ ...credentials, proxyEndpoint: requireAwsField(proxyEndpoint, 'proxyEndpoint') });
      })();
      const attempt = { startedAt: Date.now(), login };
      login.catch(() => {
        if (this.#ecrLogin === attempt) this.#ecrLogin = undefined;
      });
      this.#ecrLogin = attempt;
    }
    return this.#ecrLogin!.login;
  };

  #ecrLogin: { startedAt: number; login: Promise<void> } | undefined;

  deleteImagesFromEcrRepo = (
    imageTags: string[],
    imageDigests: string[],
    options: { beforeBatch?: () => Promise<void> } = {}
  ) => {
    if (imageDigests.length || imageTags.length) {
      return awsSdkManager.ecr.deleteImages(this.repositoryName, imageTags, imageDigests, options);
    }
  };

  uploadToDeploymentBucket = async ({
    artifactPath,
    s3Key,
    contentType,
    contentEncoding,
    artifactName,
    metadata,
    recordsRelease = false
  }: {
    artifactPath: string;
    s3Key: string;
    artifactName: string;
    contentType: string;
    contentEncoding?: 'gzip';
    metadata?: { [key: string]: string };
    /** Records code that already runs, so the upload also finishes after Ctrl+C. */
    recordsRelease?: boolean;
  }) => {
    const upload = async (useS3Acceleration?: boolean) => {
      await awsSdkManager.s3.uploadFile({
        s3Key,
        filePath: artifactPath,
        bucketName: this.deploymentBucketName,
        contentType,
        contentEncoding,
        useS3Acceleration:
          useS3Acceleration ??
          (configManager.deploymentConfig.disableS3TransferAcceleration !== true &&
            Date.now() >= this.#acceleratedUploadsFromMs),
        metadata,
        beforeRequest: recordsRelease ? undefined : this.#confirmMayWrite
      });
    };

    try {
      await upload();
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : String(err);
      if (errMessage.includes('NoSuchBucket')) {
        await awsSdkManager.s3.waitForBucketExists({ bucketName: this.deploymentBucketName, maxTime: 60 });
        await upload();
      } else if (errMessage.includes('PermanentRedirect')) {
        await upload(false);
      } else {
        throw err;
      }
    }
    this.successfullyCreatedObjects.push({ s3Key, name: artifactName });
    return { s3Key };
  };

  deleteObjectsFromDeploymentBucket = async (
    objectKeys: string[],
    options: { beforeBatch?: () => Promise<void> } = {}
  ) => {
    if (objectKeys.length) {
      try {
        return await awsSdkManager.s3.deleteObjects(
          this.deploymentBucketName,
          objectKeys.map((objKey) => ({ Key: objKey })),
          options
        );
      } catch (err) {
        throw new ExpectedError(
          'AWS',
          `Failed to batch delete objects ${objectKeys.join(', ')} from bucket ${
            this.deploymentBucketName
          }. Error message:\n${err}`
        );
      }
    }
  };

  uploadLambda = async ({
    artifactName,
    artifactPath,
    s3Key,
    metadata,
    activity
  }: {
    artifactName: string;
    s3Key: string;
    artifactPath: string;
    metadata?: { [key: string]: string };
    /** The upload's activity, declared beforehand; none for an upload that is not reported. */
    activity?: Activity;
  }) => {
    const upload = () =>
      this.uploadToDeploymentBucket({ artifactName, artifactPath, contentType: 'application/zip', s3Key, metadata });
    if (!activity) await upload();
    else {
      await runDeclared(activity, async (uploadActivity) => {
        await upload();
        uploadActivity.succeed({ message: 'Artifact uploaded' });
      });
    }
    return { artifactS3Key: s3Key };
  };

  uploadImage = async ({
    tag,
    jobName,
    imageTagWithUrl,
    activity = createDetachedActivity()
  }: {
    tag: string;
    jobName: string;
    imageTagWithUrl: string;
    /** The upload's activity, declared beforehand; none for an upload that is not reported. */
    activity?: Activity | undefined;
  }) =>
    runDeclared(activity, async (upload) => {
      // The image this deployment built, by its ID: the local tag (the job name) may meanwhile name another build's image.
      const imageId = this.packagingSource.getPackagingOutputForJob(jobName)?.imageId;
      if (!imageId) {
        throw new ExpectedError(
          'PACKAGING',
          `The build of container image ${jobName} did not report the image it built.`
        );
      }
      await tagDockerImage(imageId, imageTagWithUrl);
      await pushDockerImage(imageTagWithUrl);
      this.successfullyUploadedImages.push({ tag, name: jobName });
      upload.succeed({ message: 'Container image uploaded' });
      return { jobName, imageTagWithUrl };
    });

  uploadSharedLayer = async ({
    onLayerUploaded,
    throughCloudFormation = false,
    activity
  }: {
    onLayerUploaded?: (layerNumber: number) => void;
    throughCloudFormation?: boolean;
    /** The upload's activity, declared beforehand. It ends as skipped when every layer is stored already. */
    activity: Activity;
  }) => {
    // Skip if no pending layers
    const pendingLayer = this.packagingSource.getPendingSharedLayer();
    if (!pendingLayer) {
      activity.skip();
      return;
    }

    const layerArtifacts = this.packagingSource.getLayerArtifacts();
    if (layerArtifacts.length === 0) {
      activity.skip();
      return;
    }
    // A fast deployment keeps the old chunks available itself; its release only needs the object its template names.
    const writeReleaseLayers = () =>
      this.#writeReleaseLayers({
        template: templateManager.getTemplate(),
        layers: this.#republishedLayers,
        releaseLayerKeys: new Map(
          layerArtifacts.flatMap(({ layerNumber, s3Key, chunks }) => (chunks.length ? [[layerNumber, s3Key]] : []))
        ),
        users: throughCloudFormation ? this.#sharedLayerUsersOfDeployment() : []
      });

    // Check which layers already exist in S3 (content-hash based caching)
    const existingS3Keys = new Set(this.previousObjects.map((obj) => obj.s3Key));
    const layersToUpload = layerArtifacts.filter((layer) => !existingS3Keys.has(layer.s3Key));
    const cachedLayers = layerArtifacts.filter((layer) => existingS3Keys.has(layer.s3Key));

    /*
     * Mark cached layers as uploaded (they already exist in S3).
     *
     * Reusing a layer still means this deployment's template points at it, so retention has to be told.
     * Only freshly uploaded layers land in `successfullyCreatedObjects`, and a layer key's version
     * segment is its content hash, so the "keep the newest N" window orders them lexicographically by
     * hash rather than by age. A project with more than that many historical variants of one layer could
     * therefore have the layer it is deploying right now deleted in the same run.
     */
    for (const layer of cachedLayers) {
      this.uploadedLayerS3Keys.set(layer.layerNumber, layer.s3Key);
      this.previouslyUploadedS3KeysUsedInDeployment.push(layer.s3Key);
      onLayerUploaded?.(layer.layerNumber);
    }

    // If all layers are cached, skip upload entirely
    if (layersToUpload.length === 0) {
      activity.skip({ outcome: { kind: 'unchanged' } });
      await writeReleaseLayers();
      return;
    }

    activity.begin();
    activity.update({
      title: `Uploading ${layersToUpload.length} shared layer${layersToUpload.length === 1 ? '' : 's'}${cachedLayers.length > 0 ? ` (${cachedLayers.length} cached)` : ''}`
    });

    try {
      const uploads = await Promise.allSettled(
        layersToUpload.map(async (layer) => {
          // A small layer can start uploading while a larger one is still being compressed.
          await this.packagingSource.publishSharedLayer([layer]);
          const zipPath = `${layer.layerPath}.zip`;
          const s3Key = layer.s3Key;
          const results = await Promise.allSettled([
            (async () => {
              await awsSdkManager.s3.uploadFile({
                s3Key,
                filePath: zipPath,
                bucketName: this.deploymentBucketName,
                beforeRequest: this.#confirmMayWrite
              });
              this.uploadedLayerS3Keys.set(layer.layerNumber, s3Key);
              // The release needs this S3 object anyway. Let Lambda read it there instead of sending the same
              // archive again as a base64 inline payload, which dominates publication time for realistic layers.
              onLayerUploaded?.(layer.layerNumber);
              this.successfullyCreatedObjects.push({ s3Key, name: `shared-layer-${layer.layerNumber}` });
            })(),
            ...(layer.sourceMapsPath
              ? [this.#uploadSourceMaps({ artifactS3Key: s3Key, sourceMapsPath: layer.sourceMapsPath })]
              : [])
          ]);
          const failed = results.find((result) => result.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
        })
      );
      const failed = uploads.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;

      await writeReleaseLayers();
      activity.succeed({
        message: `${layersToUpload.length} layer(s) uploaded${cachedLayers.length > 0 ? `, ${cachedLayers.length} cached` : ''}`
      });
    } catch (error) {
      activity.fail(error, { message: `Layer upload failed: ${(error as Error).message}` });
      throw error;
    }
  };

  /**
   * Stores the source maps of the artifact at `artifactS3Key` (`sourceMapKeyForArtifact`), unless they are stored
   * already. The bundle is gzip-compressed JSON (`takeSourceMapsOutOfPackage`), stored as written. A failed deployment
   * deletes it with its other uploads.
   */
  #uploadSourceMaps = async ({ artifactS3Key, sourceMapsPath }: { artifactS3Key: string; sourceMapsPath: string }) => {
    const s3Key = sourceMapKeyForArtifact(artifactS3Key);
    if (!s3Key || this.#storedSourceMapKeys.has(s3Key)) return;
    await this.uploadToDeploymentBucket({
      artifactName: 'source-maps',
      artifactPath: sourceMapsPath,
      contentType: 'application/json',
      contentEncoding: 'gzip',
      s3Key
    });
    this.#storedSourceMapKeys.add(s3Key);
  };

  /** Which stored source maps describe each function of `template`; see `getSourceMapManifest`. */
  getSourceMapManifest = (template: CloudFormationTemplate) =>
    getSourceMapManifest({
      template,
      deploymentBucketName: this.deploymentBucketName,
      storedKeys: this.#storedSourceMapKeys
    });

  /**
   * Get S3 info for a specific layer.
   * Used by CloudFormation to reference the layer artifact.
   */
  getLayerS3Info(layerNumber: number): { bucket: string; key: string } | null {
    const s3Key = this.uploadedLayerS3Keys.get(layerNumber);
    if (!s3Key) return null;
    return { bucket: this.deploymentBucketName, key: s3Key };
  }

  /**
   * Get all uploaded layer S3 info.
   */
  getAllLayerS3Info(): Array<{ layerNumber: number; bucket: string; key: string }> {
    const result: Array<{ layerNumber: number; bucket: string; key: string }> = [];
    for (const [layerNumber, s3Key] of this.uploadedLayerS3Keys) {
      result.push({ layerNumber, bucket: this.deploymentBucketName, key: s3Key });
    }
    return result;
  }

  getBucketsContent = async () => {
    const objectsToRemove: { [bucketName: string]: _Object[] } = {};
    await Promise.all(
      stackManager.existingStackResources
        .filter(
          (stackResource) =>
            stackResource.ResourceType === 'AWS::S3::Bucket' &&
            // stackResource.ResourceStatus !== ResourceStatus.DELETE_COMPLETE &&
            // deployment bucket is handled separately
            stackResource.PhysicalResourceId !==
              awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash)
        )
        .map(async ({ LogicalResourceId, PhysicalResourceId: bucketName }) => {
          if (!bucketName) throw new Error(`The S3 bucket ${LogicalResourceId} has no bucket name yet.`);
          // we are first listing all regular objects in the bucket
          objectsToRemove[bucketName] = await awsSdkManager.s3.listObjects(bucketName);
          // even if there are no regular objects, there can be some old versions (delete markers), which would fail bucket deletion as well
          // we only check for versioned objects to ensure the bucket is truly empty. We will still need to do list versioned objects after
          // the delete of regular objects, as that can create new delete markers, etc
          if (!objectsToRemove[bucketName].length) {
            objectsToRemove[bucketName] = await awsSdkManager.s3.listObjectVersions(bucketName);
          }
          return bucketName;
        })
    );
    return objectsToRemove;
  };

  /** The newest image version of the job in the registry when this operation started. */
  getLatestImageUrlForJob = (jobName: string) => {
    const latest = this.previousImages
      .filter(({ name }) => name === jobName)
      .filter(hasVersion)
      .toSorted((a, b) => b.version.localeCompare(a.version))
      .at(0);
    return latest?.tag ? this.getImageUrlForJob({ tag: latest.tag }) : undefined;
  };

  getExistingDigestsForJob = (jobName: string) => {
    return (
      [...this.previousImages, ...this.previousObjects]
        // Older CLIs stored hot-swapped artifacts as v000000, which retention removes first. Rebuild instead of reusing them.
        .filter(({ name, version }) => name === jobName && version !== LEGACY_HOTSWAP_VERSION)
        .flatMap(({ digest }) => (digest ? [digest] : []))
    );
  };

  /**
   * Stores the template of `sourceVersion` as release `newVersion` and returns it with its URL.
   *
   * The restored code is copied under the new release first, so every code reference in the template changes and
   * CloudFormation updates each function and container service, including those a fast deployment changed without
   * CloudFormation. For the same reason, Lambda version publishers run again and move their aliases.
   */
  prepareRollbackTemplate = async (sourceVersion: string, newVersion: string) => {
    const template = await this.getTemplate({ version: sourceVersion });
    codeSwapIntegration.rollbackTemplate(template);
    if (stackManager.lastVersion && stackManager.lastVersion !== sourceVersion) {
      const deployedTemplate = await this.getTemplate({ version: stackManager.lastVersion });
      keepServiceLambdaCodeForRollback({
        rollbackTemplate: template,
        deployedTemplate,
        serviceLambdaLogicalName: cfLogicalNames.lambda('stacktapeServiceLambda', true)
      });
      keepFargateCapacityProvidersForRollback({ rollbackTemplate: template, deployedTemplate });
    }
    keepOriginalUriInSharedCachePolicy({ template, deployedTemplate: templateManager.oldTemplate });
    // An older release can be one deployed before its database was protected. Rolling back keeps the protection.
    keepDatabaseProtectionForCommand({ template, deployedTemplate: templateManager.oldTemplate });
    // An older release can also predate the limits of Stacktape's access to the account: it gets the current boundary.
    const boundaryArn = globalStateManager.permissionsBoundaryArn;
    if (boundaryArn) {
      applyPermissionsBoundaryToRollback({
        template,
        boundaryArn,
        serviceLambdaLogicalName: cfLogicalNames.lambda('stacktapeServiceLambda', true),
        serviceLambdaStatements: getStacktapeServiceLambdaPermissionsBoundaryStatements({
          permissionsBoundaryArn: boundaryArn,
          stackContext: {
            // The boundary is a policy of the target account: arn:aws:iam::<account>:policy/<name>.
            accountId: boundaryArn.split(':')[4]!,
            stackName: globalStateManager.targetStack.stackName,
            region: globalStateManager.region
          }
        }) as { Effect: string; Action: string[]; Resource: string[] }[]
      });
    }
    const copies: Promise<unknown>[] = [];
    // Read before the loop below gives the restored code and layers the keys of the new release.
    const sharedLayerUsers = this.#sharedLayerUsersOfRollback(template);
    const restoredLayers = new Map<number, { sourceKey: string; targetKey: string }>();
    const restoredLayerKeys = new Map<number, string>();
    this.#restoredFunctionTags = [];
    for (const [logicalId, resource] of Object.entries(template.Resources)) {
      const properties = (resource.Properties ?? {}) as Record<string, any>;
      // An old command must never run against a newer database. For a sync-style command, applying older project
      // config can delete fields and their content.
      if (properties.releaseCommand) properties.releaseCommand.run = 'never';
      if (resource.Type === 'AWS::Lambda::Function' && properties.Code) {
        const identityKeys = [tagNames.codeDigest(), tagNames.artifactDigest(), tagNames.sharedLayers()];
        // Tags under a condition are not a list. The template sets them, so there is nothing to repair.
        const tags = (Array.isArray(properties.Tags) ? (properties.Tags as { Key: string; Value: string }[]) : [])
          .filter(({ Key, Value }) => identityKeys.includes(Key) && typeof Value === 'string')
          .map(({ Key, Value }) => ({ key: Key, value: Value }));
        if (tags.length) this.#restoredFunctionTags.push({ logicalId, tags });
        const { Code: code } = properties;
        if (code.S3Bucket === this.deploymentBucketName && typeof code.S3Key === 'string') {
          code.S3Key = this.#copyFunctionCodeToRelease({ s3Key: code.S3Key, newVersion, copies });
        }
        if (typeof code.ImageUri === 'string') {
          code.ImageUri = this.#tagImageForRelease({ imageUri: code.ImageUri, newVersion, copies });
        }
      }
      if (resource.Type === 'AWS::Lambda::LayerVersion') {
        const { Content: content } = properties;
        if (content?.S3Bucket === this.deploymentBucketName && typeof content.S3Key === 'string') {
          const layerNumber = sharedLayerNumberOf(logicalId);
          const sourceKey = content.S3Key;
          if (layerNumber) restoredLayerKeys.set(layerNumber, sourceKey);
          if (
            layerNumber !== undefined &&
            this.#needsOwnLayerCopy({ layerNumber, identity: sharedLayerIdentity(sourceKey), users: sharedLayerUsers })
          ) {
            content.S3Key = buildRepublishedLayerS3Key(sourceKey, newVersion);
            restoredLayers.set(layerNumber, { sourceKey, targetKey: content.S3Key });
          }
        }
      }
      if (resource.Type === 'AWS::ECS::TaskDefinition') {
        for (const container of properties.ContainerDefinitions ?? []) {
          if (typeof container.Image === 'string') {
            container.Image = this.#tagImageForRelease({ imageUri: container.Image, newVersion, copies });
          }
        }
      }
      if (resource.Type === 'AWS::CloudFormation::CustomResource' && properties.publishLambdaVersion) {
        properties.restoredRelease = newVersion;
      }
    }
    if (restoredLayers.size) {
      copies.push(
        this.#writeReleaseLayers({
          template,
          layers: restoredLayers,
          releaseLayerKeys: restoredLayerKeys,
          users: sharedLayerUsers
        })
      );
    }
    await Promise.all(copies);
    if (template.Outputs?.[outputNames.deploymentVersion()]) {
      template.Outputs[outputNames.deploymentVersion()].Value = newVersion;
    }
    // Before the template is stored: when the configuration cannot be stored or an old one removed, the template says
    // so and the next deploy does not compare with a configuration that may belong to another release.
    const { trusted } = await this.recordRestoredConfig({ sourceVersion, newVersion });
    const { [PRICE_BASELINE_UNKNOWN_METADATA_KEY]: _earlier, ...metadata } = template.Metadata ?? {};
    if (!trusted) metadata[PRICE_BASELINE_UNKNOWN_METADATA_KEY] = newVersion;
    if (Object.keys(metadata).length) template.Metadata = metadata;
    else delete template.Metadata;
    await awsSdkManager.s3.putObject({
      bucketName: this.deploymentBucketName,
      s3Key: getCfTemplateS3Key(newVersion),
      body: stringifyToYaml(template),
      contentType: 'application/x-yaml'
    });
    return { templateUrl: this.getCloudformationTemplateUrlForVersion(newVersion), template };
  };

  /**
   * Stores the configuration of `sourceVersion` as that of `newVersion`: the restored release runs it, so the next
   * deploy prices against it. Only the price comparison needs it, so it is optional and time-bound, and a missing
   * source, a role without access, or a slow S3 never stops the rollback. Whenever the copy is not made, any
   * configuration an earlier failed attempt left under `newVersion` is deleted, so that release never reads as running
   * another release's configuration. `trusted` is false when neither happened. Never rejects.
   */
  recordRestoredConfig = async ({
    sourceVersion,
    newVersion,
    timeoutMs = ROLLBACK_CONFIG_COPY_TIMEOUT_MS
  }: {
    sourceVersion: string;
    newVersion: string;
    timeoutMs?: number;
  }) => {
    const bucketName = this.deploymentBucketName;
    const sourceKey = getStpTemplateS3Key(sourceVersion);
    const targetKey = getStpTemplateS3Key(newVersion);
    const bounded = (request: (abortSignal: AbortSignal) => Promise<unknown>) => {
      const abort = new AbortController();
      return withTimeout(request(abort.signal), timeoutMs, `S3 did not answer within ${timeoutMs / 1000} s`, () =>
        abort.abort()
      ).then(
        () => true,
        () => false
      );
    };
    const copied =
      this.previousObjects.some(({ s3Key }) => s3Key === sourceKey) &&
      (await bounded((abortSignal) => awsSdkManager.s3.copyObject({ bucketName, sourceKey, targetKey, abortSignal })));
    const deleted =
      !copied &&
      (await bounded((abortSignal) => awsSdkManager.s3.deleteObject({ bucketName, s3Key: targetKey, abortSignal })));
    return { copied, trusted: copied || deleted };
  };

  /**
   * Makes each function's code-digest and shared-layers tags say what `template`, now deployed, gave it. CloudFormation
   * rewrites a tag only when its value differs from the template it applied before, so a tag a fast deployment changed
   * in between keeps that value, although the function runs the template's code and layers again. Left alone, the
   * next deployment would update the function once more for nothing.
   *
   * When a function's tags could not be read, only new code in this deployment proves what it runs. Without that its
   * tags stay as they are.
   */
  repairFunctionTags = async (template: CloudFormationTemplate) => {
    const repaired = [tagNames.codeDigest(), tagNames.artifactDigest(), tagNames.sharedLayers()];
    await Promise.all(
      stackManager.existingStackResources
        .filter(({ ResourceType }) => ResourceType === 'AWS::Lambda::Function')
        .map(async ({ LogicalResourceId, PhysicalResourceId, tags, tagsUnknown }) => {
          const logicalId = requireAwsField(LogicalResourceId, 'LogicalResourceId');
          const properties = template.Resources[logicalId]?.Properties as
            | { Tags?: { Key?: string; Value?: unknown }[] }
            | undefined;
          // An override can make the tags an intrinsic function, which says nothing here.
          if (properties?.Tags && !Array.isArray(properties.Tags)) return;
          if (
            tagsUnknown &&
            this.#functionCodeS3Key(template, logicalId) ===
              this.#functionCodeS3Key(templateManager.oldTemplate, logicalId)
          ) {
            return;
          }
          const stale = (properties?.Tags ?? []).filter(
            ({ Key, Value }) =>
              Key && repaired.includes(Key) && typeof Value === 'string' && getTagValue(tags, Key) !== Value
          );
          const expectedKeys = new Set((properties?.Tags ?? []).map(({ Key }) => Key));
          const obsolete = (tagsUnknown ? [] : (tags ?? [])).flatMap(({ key }) =>
            key && repaired.includes(key) && !expectedKeys.has(key) ? [key] : []
          );
          if (!stale.length && !obsolete.length) return;
          const { FunctionArn } = await awsSdkManager.lambda.getFunction({
            lambdaResourceName: requireAwsField(PhysicalResourceId, 'PhysicalResourceId')
          });
          const lambdaArn = requireAwsField(FunctionArn, 'FunctionArn');
          await Promise.all([
            ...(stale.length
              ? [
                  awsSdkManager.lambda.tagFunction({
                    lambdaArn,
                    tags: stale.map(({ Key, Value }) => ({ key: Key!, value: Value as string }))
                  })
                ]
              : []),
            ...(obsolete.length ? [awsSdkManager.lambda.untagFunction({ lambdaArn, tagKeys: obsolete })] : [])
          ]);
        })
    );
  };

  #restoredFunctionTags: { logicalId: string; tags: { key: string; value: string }[] }[] = [];

  /**
   * Sets each restored function's code-digest and shared-layers tags after a rollback. CloudFormation leaves a tag
   * alone when the restored template has the same value it last applied, even if a fast deployment changed it since.
   */
  tagRestoredFunctions = async () => {
    await Promise.all(
      this.#restoredFunctionTags.map(async ({ logicalId, tags }) => {
        const functionName = stackManager.existingStackResources.find(
          ({ LogicalResourceId }) => LogicalResourceId === logicalId
        )?.PhysicalResourceId;
        if (!functionName) return;
        const { FunctionArn } = await awsSdkManager.lambda.getFunction({ lambdaResourceName: functionName });
        await awsSdkManager.lambda.tagFunction({
          lambdaArn: requireAwsField(FunctionArn, 'FunctionArn'),
          tags
        });
      })
    );
  };

  #copyFunctionCodeToRelease = ({
    s3Key,
    newVersion,
    copies
  }: {
    s3Key: string;
    newVersion: string;
    copies: Promise<unknown>[];
  }) => {
    const artifact = parseBucketObjectS3Key(s3Key);
    // Stacktape's own functions and shared layers never change without CloudFormation.
    if (!artifact?.digest || getDeploymentBucketObjectType(artifact.name) !== 'user-lambda') return s3Key;
    const targetKey = buildLambdaS3Key(artifact.name, newVersion, artifact.digest);
    copies.push(awsSdkManager.s3.copyObject({ bucketName: this.deploymentBucketName, sourceKey: s3Key, targetKey }));
    return targetKey;
  };

  #tagImageForRelease = ({
    imageUri,
    newVersion,
    copies
  }: {
    imageUri: string;
    newVersion: string;
    copies: Promise<unknown>[];
  }) => {
    if (!imageUri.startsWith(`${this.repositoryUrl}:`)) return imageUri;
    const sourceTag = imageUri.slice(this.repositoryUrl.length + 1);
    const { jobName, digest } = parseImageTag(sourceTag);
    const targetTag = getEcrImageTag(jobName, newVersion, digest);
    copies.push(awsSdkManager.ecr.tagImage({ repositoryName: this.repositoryName, sourceTag, targetTag }));
    return getEcrImageUrl(this.repositoryUrl, targetTag);
  };

  verifyArtifactsForVersion = async (targetVersion: string) => {
    // Verify CF template exists
    const cfTemplateKey = getCfTemplateS3Key(targetVersion);
    const cfTemplateExists = this.previousObjects.some((obj) => obj.s3Key === cfTemplateKey);
    if (!cfTemplateExists) {
      throw new ExpectedError(
        'STACK',
        `CloudFormation template for version ${targetVersion} not found at s3://${this.deploymentBucketName}/${cfTemplateKey}`,
        'The template may have been cleaned up. Check your previousVersionsToKeep setting.'
      );
    }

    /*
     * Check what the target template asks for against what is actually there.
     *
     * This used to filter the live listing for the target version and then assert each of those entries
     * was in that same listing — always true, so a rollback to a version whose artifacts had been
     * cleaned up passed verification and then failed inside CloudFormation. Layers were not looked at
     * at all, and they are the ones retention is most likely to have removed: a layer key's version
     * segment is a content hash, so the "keep the newest N" window orders them by hash, not by age.
     *
     * Reading the template is what makes this a real check: it names every artifact the rollback will
     * try to create, including ones this deployment never produced.
     */
    const template = await this.getTemplate({ version: targetVersion });
    const availableS3Keys = new Set(this.previousObjects.map((obj) => obj.s3Key));
    const availableImageUris = new Set(
      this.previousImages.flatMap(({ tag, dockerDigest }) => [
        ...(tag ? [getEcrImageUrl(this.repositoryUrl, tag)] : []),
        ...(dockerDigest ? [`${this.repositoryUrl}@${dockerDigest}`] : [])
      ])
    );

    const missingS3Keys = new Set<string>();
    const missingImages = new Set<string>();
    const restoredDrainImages = new Map<string, boolean>();
    for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
      const properties = (resource as { Properties?: Record<string, unknown> }).Properties ?? {};
      // Lambda code, layer content and anything else pointing into the deployment bucket.
      for (const source of [properties.Code, properties.Content] as { S3Bucket?: string; S3Key?: string }[]) {
        if (source?.S3Bucket === this.deploymentBucketName && source.S3Key && !availableS3Keys.has(source.S3Key)) {
          missingS3Keys.add(source.S3Key);
        }
      }
      const isMissingImage = (imageUri: unknown): imageUri is string =>
        typeof imageUri === 'string' &&
        (imageUri.startsWith(`${this.repositoryUrl}:`) || imageUri.startsWith(`${this.repositoryUrl}@`)) &&
        !availableImageUris.has(imageUri);
      const lambdaImage = (properties.Code as { ImageUri?: unknown } | undefined)?.ImageUri;
      if (isMissingImage(lambdaImage)) missingImages.add(lambdaImage);

      for (const container of (properties.ContainerDefinitions as { Name?: string; Image?: unknown }[] | undefined) ??
        []) {
        const imageUri = container.Image;
        if (!isMissingImage(imageUri)) continue;
        const drainDigest = Object.values(CLOUD_MAP_DRAIN_IMAGES).find(
          (digest) => imageUri === `${this.repositoryUrl}@${digest}`
        );
        if (drainDigest && !restoredDrainImages.has(imageUri)) {
          try {
            await awsSdkManager.ecr.copyPublicImage({
              repositoryName: this.repositoryName,
              sourceRepository: 'docker/library/busybox',
              digest: drainDigest,
              tag: cloudMapDrainImageTag(drainDigest)
            });
            restoredDrainImages.set(imageUri, true);
          } catch (error) {
            restoredDrainImages.set(imageUri, false);
            tuiManager.warn(`Could not restore pinned drain image ${imageUri}: ${error}`);
          }
        }
        if (restoredDrainImages.get(imageUri)) continue;
        const services = Object.entries(template.Resources ?? {}).flatMap(([serviceId, service]) => {
          if (service.Type !== 'AWS::ECS::Service') return [];
          const serviceProperties = service.Properties as
            | { TaskDefinition?: unknown; ServiceName?: unknown }
            | undefined;
          const taskDefinition = serviceProperties?.TaskDefinition;
          return typeof taskDefinition === 'object' &&
            taskDefinition !== null &&
            'Ref' in taskDefinition &&
            taskDefinition.Ref === logicalId
            ? [typeof serviceProperties?.ServiceName === 'string' ? serviceProperties.ServiceName : serviceId]
            : [];
        });
        // ECS can register a dormant task definition, and EC2 hosts may still have this image cached.
        tuiManager.warn(
          `Rollback service ${services.join(', ') || logicalId}, container ${container.Name ?? '(unnamed)'}: image ${imageUri} is missing from this stack's image repository. New tasks that need to pull this image will fail to start. Continuing rollback; dormant services or EC2 hosts with cached images may still succeed.`
        );
      }
    }

    if (missingS3Keys.size > 0 || missingImages.size > 0) {
      throw new ExpectedError(
        'STACK',
        `Version ${targetVersion} cannot be restored: ${[...missingS3Keys, ...missingImages].join(', ')} ${missingS3Keys.size + missingImages.size === 1 ? 'is' : 'are'} no longer in this stack's deployment bucket or image repository.`,
        'Those artifacts may have been removed by retention or deleted manually. Raise `deploymentConfig.previousVersionsToKeep` to keep more, and roll back to a version that is still complete.'
      );
    }
  };

  saveBucketSyncManifest = async (version: string) => {
    if (!configManager.allBucketsToSync.length) return;

    const manifest: Record<string, { versionId: string; key: string }[]> = {};

    for (const { bucketName } of configManager.allBucketsToSync) {
      try {
        const versionedObjects = await awsSdkManager.s3.listObjectVersions(bucketName);
        // Get only the latest (current) version of each object
        manifest[bucketName] = versionedObjects
          .filter((obj: any) => obj.IsLatest)
          .map((obj: any) => ({ versionId: obj.VersionId, key: obj.Key }));
      } catch {
        tuiManager.debug(`Could not list versioned objects in ${bucketName} for manifest`);
      }
    }

    const manifestKey = `bucket-sync-manifest/${version}.json`;
    try {
      await awsSdkManager.s3.putObject({
        bucketName: this.deploymentBucketName,
        s3Key: manifestKey,
        body: JSON.stringify(manifest),
        contentType: 'application/json'
      });
    } catch {
      tuiManager.debug('Could not save bucket sync manifest');
    }
  };

  restoreBucketSyncFromManifest = async (targetVersion: string) => {
    const manifestKey = `bucket-sync-manifest/${targetVersion}.json`;

    let manifestJson: string;
    try {
      manifestJson = await awsSdkManager.s3.getObjectText({
        bucketName: this.deploymentBucketName,
        s3Key: manifestKey
      });
    } catch {
      tuiManager.debug(`No bucket-sync manifest found for ${targetVersion}. Skipping content restore.`);
      return;
    }

    const manifest: Record<string, { versionId: string; key: string }[]> = JSON.parse(manifestJson);

    for (const [bucketName, objects] of Object.entries(manifest)) {
      if (!objects.length) continue;

      const spinner = tuiManager.createSpinner({ text: `Restoring synced content for ${bucketName}` });
      try {
        // Copy each object's old version to become the current version
        for (const { key, versionId } of objects) {
          await awsSdkManager.s3.restoreObjectVersion({
            bucketName,
            key,
            versionId
          });
        }

        // Delete objects that exist now but were not in the manifest (files added after the target version)
        const currentObjects = await awsSdkManager.s3.listObjects(bucketName);
        const manifestKeys = new Set(objects.map((o) => o.key));
        const toDelete = currentObjects.filter((obj) => !(obj.Key !== undefined && manifestKeys.has(obj.Key)));
        if (toDelete.length) {
          await awsSdkManager.s3.deleteObjects(
            bucketName,
            toDelete.map((obj) => ({ Key: obj.Key }))
          );
        }

        spinner.success({ text: `Restored synced content for ${bucketName}` });
      } catch (error) {
        spinner.error(`Failed to restore synced content for ${bucketName}`);
        throw error;
      }
    }
  };
}

export const deploymentArtifactManager = compose(
  skipInitIfInitialized,
  cancelablePublicMethods
)(new DeploymentArtifactManager());
