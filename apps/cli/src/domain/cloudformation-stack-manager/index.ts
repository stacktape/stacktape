import { publicCommandName } from '../../config/cli/public-names';
import { codeSwapIntegration } from '@domain-services/code-swap/integration';
import type { IamRoleStatement } from '@domain-services/cloudformation-stack-manager/types';
import type {
  AwsCallerIdentity,
  EnrichedStackResourceInfo,
  StackActionType,
  StackDetails
} from '@domain-services/cloudformation-stack-manager/types';
import type {
  Activity,
  CloudFormationProgressDetail,
  PlannedStackResource,
  StackResourceAction
} from '@application-services/operation-manager';
import type {
  Capability,
  RollbackConfiguration,
  StackEvent,
  StackResourceSummary
} from '@aws-sdk/client-cloudformation';
import type { MonitoredStackEvent } from 'src/aws/cloudformation-stacks';
import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { operationProgress, operationSession, selectStackProgress } from '@application-services/operation-manager';
import { maskChangeSetSecrets } from './mask-change-set-secrets';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { OnFailure, ResourceStatus, StackStatus } from '@aws-sdk/client-cloudformation';
import { DeploymentRolloutState } from '@aws-sdk/client-ecs';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { resolveReferenceToAlarm } from '@domain-services/config-manager/utils/alarms';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { templateManager } from '@domain-services/template-manager';
import { stpErrors } from '@errors';
import {
  STACK_IS_READY_FOR_MODIFYING_OPERATION_STATUS,
  STACK_IS_READY_FOR_ROLLBACK_OPERATION_STATUS,
  STACK_OPERATION_IN_PROGRESS_STATUS
} from 'src/aws/cloudformation';
import {
  EcsServiceDeploymentStatusPoller,
  isEcsServiceCreateOrUpdateCloudformationEvent
} from 'src/aws/ecs-deployment-monitoring';
import {
  isLambdaAliasProvisionedConcurrencyEvent,
  LambdaProvisionedConcurrencyPoller
} from 'src/aws/lambda-provisioned-concurrency-monitoring';
import { arns } from '@stacktape/naming/arns';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { consoleLinks } from '@stacktape/naming/console-links';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { tagNames } from '@stacktape/naming/tag-names';
import { cloudformationDiff, diffTemplates } from '@utils/cloudformation-diff';
import { wait, compareCodeUnits } from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import type { EarlyDelete } from './early-deletes';
import {
  describeEarlyDelete,
  functionUrlTarget,
  isDataStoreDelete,
  planEarlyDeletes,
  startEarlyDeletes
} from './early-deletes';
import type { PendingDelete } from './background-delete';
import { planBackgroundDeleteChecks } from './background-delete';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { CliError, ExpectedError } from '@utils/errors';
import { requireAwsField } from 'src/aws/response';
import { recordFailedStackResources } from '@utils/telemetry-context';
import { getAwsSynchronizedTime, startAwsClockSync } from '@utils/time';
import { getNextVersionString, getNumericVersion } from '@utils/versioning';
import isEqual from 'lodash/isEqual';
import uniqBy from 'lodash/uniqBy';
import { getEstimatedRemainingPercent, getStackDeploymentEstimate } from './duration-estimation';
import { isFailedStackStatus, resolveAutoRollback } from './auto-rollback';
import {
  chooseDeleteDeploymentMode,
  defaultDomainResourcesToRetain,
  chooseUpdateDeploymentMode
} from './deployment-mode';
import { isFirstDeployOfStack } from './first-deploy';
import { DATA_RESOURCE_TYPES, templateWithoutResources } from './replace-in-failed-stack';
import { type ConditionalReplacement, describeRollbackForReplacements, findReplacements } from './replacements';
import { PARENT_IDENTIFIER_CUSTOM_CF, PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { getCloudformationChildResources } from '@utils/stack-info-map';
import {
  cfFailedEventHandlers,
  formatPreDeploymentValidationErrors,
  getHintsAfterStackFailureOperation,
  isPreDeploymentValidationFailure
} from './utils';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

const EVENT_POLLING_INTERVAL_MS = 1000;
const SLOWER_EVENT_POLLING_AFTER_MS = 5 * 60_000;
// The start of an operation is looked for in the last 20 seconds of events. A machine whose clock runs ahead of AWS's
// (and that could not read AWS's) finds nothing there, so after this many polls the search reaches further back.
const POLLS_BEFORE_LOOKING_FURTHER_BACK = 10;
const FURTHER_BACK_MS = 15 * 60_000;
const POLLS_BEFORE_GIVING_UP_ON_THE_START = 60;
// The end of an operation can be known before the events that end and explain it are listed.
const READS_AT_THE_END = 3;
const GIVE_UP_ON_FAILING_EVENT_READS_AFTER_MS = 60_000;

/**
 * CloudFormation stops the resources it was changing once one of them fails, and reports each as failed with a reason
 * such as "Resource creation cancelled". Such a resource is not a cause of the failure.
 */
/** CloudFormation lists events newest first. Events of one instant keep the order they happened in. */
const oldestFirst = (events: MonitoredStackEvent[]) =>
  events.toReversed().sort((first, second) => first.Timestamp.getTime() - second.Timestamp.getTime());

// The whole reason, or its end after a prefix ("Express mode deployment failed with: …"). A reason that merely contains
// the word, such as an error naming a function called `order-cancelled`, is a real failure.
const isCancellation = ({ ResourceStatusReason }: Pick<StackEvent, 'ResourceStatusReason'>) =>
  /(?:^|: )Resource \w+ cancelled\.?$/.test(ResourceStatusReason?.trim() ?? '');
const BACKGROUND_DELETE_CHECK_INTERVAL_MS = 3000;
/** A resource whose delete has not finished. CloudFormation lists every resource with its logical ID and type. */
const toPendingDelete = ({
  LogicalResourceId,
  ResourceType,
  PhysicalResourceId
}: StackResourceSummary): PendingDelete => ({
  logicalId: requireAwsField(LogicalResourceId, 'LogicalResourceId'),
  resourceType: requireAwsField(ResourceType, 'ResourceType'),
  physicalId: PhysicalResourceId
});

/** Convert CloudFormation stack status to human-readable form */
const getHumanReadableStackStatus = (status?: string): string => {
  if (!status) return 'unknown';
  const statusMap: Record<string, string> = {
    CREATE_IN_PROGRESS: 'creating',
    DELETE_IN_PROGRESS: 'deleting',
    UPDATE_IN_PROGRESS: 'updating',
    ROLLBACK_IN_PROGRESS: 'rolling back',
    UPDATE_ROLLBACK_IN_PROGRESS: 'rolling back',
    UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS: 'rollback cleanup',
    UPDATE_COMPLETE_CLEANUP_IN_PROGRESS: 'deleting old resources of the last update',
    REVIEW_IN_PROGRESS: 'review',
    IMPORT_IN_PROGRESS: 'importing',
    IMPORT_ROLLBACK_IN_PROGRESS: 'import rollback'
  };
  return statusMap[status] || status.toLowerCase().replace(/_/g, ' ');
};

const formatChangeSummary = ({
  cfStackAction,
  templateDiff,
  createResourcesCount,
  deleteResourcesCount
}: {
  cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  templateDiff?: ReturnType<typeof templateManager.getOldTemplateDiff>;
  createResourcesCount?: number;
  deleteResourcesCount?: number;
}) => {
  const emptyLists = { created: [], updated: [], deleted: [] as string[] };
  if (cfStackAction === 'create') {
    return {
      text: `Creating ${createResourcesCount || 0} resources`,
      counts: { created: createResourcesCount || 0, updated: 0, deleted: 0 },
      lists: emptyLists
    };
  }
  if (cfStackAction === 'delete' || cfStackAction === 'rollback') {
    return {
      text: `Deleting ${deleteResourcesCount || 0} resources`,
      counts: { created: 0, updated: 0, deleted: deleteResourcesCount || 0 },
      lists: emptyLists
    };
  }
  if (!templateDiff) {
    return {
      text: 'Updating resources',
      counts: { created: 0, updated: 0, deleted: 0 },
      lists: emptyLists
    };
  }

  const added: string[] = [];
  const removed: string[] = [];
  const updated: string[] = [];
  templateDiff.resources?.forEachDifference((logicalId, diff) => {
    if (diff.isAddition) added.push(logicalId);
    else if (diff.isRemoval) removed.push(logicalId);
    else if (diff.isUpdate) updated.push(logicalId);
  });
  return {
    text: 'Updating resources',
    counts: { created: added.length, updated: updated.length, deleted: removed.length },
    lists: { created: added, updated, deleted: removed }
  };
};

const formatResourceList = (resources: string[], maxItems: number) => {
  if (!resources.length) return 'none';
  const visible = resources.slice(0, maxItems);
  const overflow = resources.length - visible.length;
  return `${visible.join(', ')}${overflow > 0 ? ` +${overflow}` : ''}`;
};

/** Whether two reads show the same stack with no operation between them. */
const isSameStackState = (before: StackDetails, now: StackDetails | null) =>
  before.StackId === now?.StackId &&
  before.StackStatus === now?.StackStatus &&
  before.LastUpdatedTime?.getTime() === now?.LastUpdatedTime?.getTime();

type DeleteStackOptions = {
  beforeDelete?: () => Promise<unknown>;
  beforeDeleteRequest?: () => Promise<unknown>;
  onDeleteRequested?: () => Promise<unknown>;
  finishInBackground?: boolean;
};

/** The action of a resource event: `CREATE_IN_PROGRESS` creates, `UPDATE_ROLLBACK_COMPLETE` updates. */
const resourceActionOfStatus = (status: string): StackResourceAction =>
  status.startsWith('CREATE') ? 'CREATE' : status.startsWith('DELETE') ? 'DELETE' : 'UPDATE';

/** The line a person reads about a stack operation, written from its resource records. */
const describeStackProgress = ({
  progress,
  cfStackAction,
  changeLists,
  remainingPercent
}: {
  progress: CloudFormationProgressDetail;
  cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  changeLists: { created: string[]; updated: string[]; deleted: string[] };
  remainingPercent: number | null;
}) => {
  const inProgressCount = progress.inProgressCount ?? 0;
  if (progress.status === 'cleanup') {
    const cleanupInProgress =
      inProgressCount > 0
        ? `Removing ${inProgressCount} old resource${inProgressCount === 1 ? '' : 's'}`
        : 'Finishing cleanup';
    const cleanupFinished = progress.completedCount > 0 ? ` Removed: ${progress.completedCount}.` : '';
    return `Status: Cleaning up. ${cleanupInProgress}.${cleanupFinished} Estimate: ~100%`;
  }
  const statusText =
    inProgressCount > 0
      ? cfStackAction === 'delete'
        ? 'Deleting resources'
        : cfStackAction === 'create'
          ? 'Creating resources'
          : 'Updating resources'
      : progress.completedCount > 0
        ? 'Finalizing stack operation'
        : `Starting ${cfStackAction}`;
  const parts: string[] = [`Status: ${statusText}`];
  if (progress.totalPlanned) parts.push(`Progress: ${progress.completedCount}/${progress.totalPlanned}`);
  if (progress.inProgressResources?.length) {
    parts.push(`Currently updating: ${formatResourceList(progress.inProgressResources, 3)}`);
  }
  if (progress.waitingResources?.length) parts.push(`Waiting: ${formatResourceList(progress.waitingResources, 3)}`);
  if (remainingPercent !== null) parts.push(`Estimate: ~${remainingPercent === 100 ? '<1' : 100 - remainingPercent}%`);
  const changes = (
    [
      ['Creating', changeLists.created],
      ['Updating', changeLists.updated],
      ['Deleting', changeLists.deleted]
    ] as const
  )
    .filter(([, list]) => list.length > 0)
    .map(([verb, list]) => `${verb}: ${list.length} (${formatResourceList(list, 3)})`);
  const changesPart = cfStackAction === 'update' && changes.length ? ` ${changes.join('. ')}.` : '';
  return `${parts.join('. ')}.${changesPart}`;
};

/**
 * The deletions that failed in the cleanup of the stack's last update, newest first, one per resource. `events` are the
 * stack's events since that update started.
 */
export const findFailedCleanupDeletions = (events: MonitoredStackEvent[]): MonitoredStackEvent[] => {
  const isStackEvent = (event: MonitoredStackEvent) =>
    event.ResourceType === 'AWS::CloudFormation::Stack' && event.StackName === event.LogicalResourceId;
  const cleanupStart = events
    .filter(
      (event) =>
        isStackEvent(event) && (event.ResourceStatus as string) === StackStatus.UPDATE_COMPLETE_CLEANUP_IN_PROGRESS
    )
    .reduce<MonitoredStackEvent | undefined>(
      (latest, event) => (!latest || event.Timestamp > latest.Timestamp ? event : latest),
      undefined
    );
  if (!cleanupStart) return [];
  const latestDeletionEvents = uniqBy(
    events
      .filter(
        (event) =>
          !isStackEvent(event) &&
          (event.ResourceStatus === ResourceStatus.DELETE_FAILED ||
            event.ResourceStatus === ResourceStatus.DELETE_COMPLETE) &&
          event.Timestamp >= cleanupStart.Timestamp
      )
      .toSorted((first, second) => second.Timestamp.getTime() - first.Timestamp.getTime()),
    ({ LogicalResourceId }) => LogicalResourceId
  );
  return latestDeletionEvents.filter(({ ResourceStatus: status }) => status === ResourceStatus.DELETE_FAILED);
};

/** The deployment bucket object that lists the failed cleanup deletions already reported to the user. */
export const REPORTED_CLEANUP_FAILURES_S3_KEY = 'reported-cleanup-failures.json';

/**
 * The failed cleanup deletions not reported before. Fast deploys leave no stack events, so without this record every
 * command until the next stack update would report the same failures again. The record lives in the stack's deployment
 * bucket, so it is shared by every machine and CI runner that deploys the stack. Best effort: when the record cannot be
 * read, every failure is reported.
 */
export const takeUnreportedCleanupFailures = async ({
  failures,
  deploymentBucketName
}: {
  failures: MonitoredStackEvent[];
  deploymentBucketName: string | undefined;
}): Promise<MonitoredStackEvent[]> => {
  if (!failures.length || !deploymentBucketName) return failures;
  const location = { bucketName: deploymentBucketName, s3Key: REPORTED_CLEANUP_FAILURES_S3_KEY };
  const reportedEventIds = await awsSdkManager.s3
    .getObjectText(location)
    .then((text) => {
      const parsed: unknown = JSON.parse(text);
      return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
    })
    .catch(() => new Set<string>());
  const unreported = failures.filter(({ EventId }) => !reportedEventIds.has(EventId));
  if (unreported.length) {
    // Only the last update's failures can be reported again, so they replace the earlier record.
    await awsSdkManager.s3
      .putObject({
        ...location,
        body: JSON.stringify(failures.map(({ EventId }) => EventId)),
        contentType: 'application/json'
      })
      .catch(() => {});
  }
  return unreported;
};

type StackMonitoringResult = {
  warningMessages?: string[];
  /** The update finished while CloudFormation was still deleting about this many removed or replaced resources. */
  resourcesDeletedInBackground?: number;
  /** The stack delete finished while CloudFormation was still deleting these resources, which cost nothing. */
  deletionContinuesInBackground?: PendingDelete[];
};

/** Resources CloudFormation deletes in the cleanup after an update: those removed from the template and replaced ones. */
export const countResourcesDeletedDuringCleanup = (templateDiff: TemplateDiff | undefined) => {
  if (!templateDiff) return 0;
  const { ResourceImpact } = cloudformationDiff();
  let count = 0;
  templateDiff.resources?.forEachDifference((_logicalId, diff) => {
    // A removed resource with a Retain policy is only orphaned.
    if (
      diff.changeImpact === ResourceImpact.WILL_DESTROY ||
      diff.changeImpact === ResourceImpact.WILL_REPLACE ||
      diff.changeImpact === ResourceImpact.MAY_REPLACE
    ) {
      count++;
    }
  });
  return count;
};

/**
 * An event that may explain a failure. The stack's own event carries a stack status in `ResourceStatus`: CloudFormation
 * reports the stack as one of its resources.
 */
type FailureEvent = Omit<StackEvent, 'ResourceStatus'> & {
  LogicalResourceId: string;
  ResourceStatus?: ResourceStatus | StackStatus;
};

class StackManager {
  callerIdentity: AwsCallerIdentity;
  /** Undefined when the stack does not exist yet. */
  existingStackDetails: StackDetails | undefined;
  /** The stack existed when this command started and was gone once another operation on it had finished. */
  stackDeletedWhileWaiting = false;
  existingStackResources: EnrichedStackResourceInfo[] = [];
  stackMonitoringInterval: NodeJS.Timeout;
  #stackName: string;
  /**
   * Optional physical identity for mutations of an existing stack.
   *
   * Ordinary commands retain the historical name target. The init wizard binds this to the
   * user-approved StackId so a delete/recreate with the same name cannot redirect a long build to
   * a different stack between consent and UpdateStack.
   */
  #stackMutationTarget?: string;
  #latestRecordedRelease: string | null = null;
  /**
   * The resources this invocation's update removed. The stack keeps listing them while CloudFormation still deletes
   * them, but they are no longer the stack's resources.
   */
  #resourcesRemovedByUpdate: Set<string> | undefined;
  /** The stack a delete was requested for, while it is the loaded one. */
  #deleteRequestedFor: StackDetails | undefined;
  #nextVersionAfterRefetch: string | null = null;

  /** The activity of the stack operation being monitored, for output that belongs to it, such as release commands. */
  stackOperationActivity: Activity | undefined;

  // for polling ECS Service statuses during deploy
  #ecsDeploymentStatusPoller: { [serviceCfLogicalName: string]: EcsServiceDeploymentStatusPoller } = {};

  // for polling Lambda provisioned concurrency statuses during deploy
  #lambdaProvisionedConcurrencyPoller: { [aliasCfLogicalName: string]: LambdaProvisionedConcurrencyPoller } = {};

  init = async ({
    stackName,
    commandModifiesStack,
    commandRequiresDeployedStack,
    parent,
    loadsResourceDetails = true,
    whileLoadingResourceDetails,
    takeStackLock,
    beforeWaitingForDelete
  }: {
    stackName: string;
    commandModifiesStack: boolean;
    commandRequiresDeployedStack: boolean;
    /** The activity this one belongs to, such as loading the stack's metadata. */
    parent?: Activity;
    /** False for a command that needs only the names of the resources, not their function tags or ECS services. */
    loadsResourceDetails?: boolean;
    /**
     * Work that needs the stack's details and resource list but not the resources' details, such as function tags.
     * It runs while those load.
     */
    whileLoadingResourceDetails?: () => Promise<unknown>;
    /**
     * Takes the stack's lock once the stack exists and CloudFormation is done with it, before anything else about it is
     * read. `abandon` lets go of the lock when the stack turns out to be going away.
     */
    takeStackLock?: (onWaiting: (message: string) => void) => Promise<{ abandon: () => Promise<void> }>;
    /** Runs when the stack turns out to be going away, before waiting until it is gone. */
    beforeWaitingForDelete?: () => Promise<void>;
  }) => {
    await operationProgress.run(
      { kind: 'FETCH_STACK_DATA', title: 'Fetching stack data', ...(parent && { instance: 'Stack data' }) },
      (activity) =>
        this.#loadStack({
          activity,
          stackName,
          commandModifiesStack,
          commandRequiresDeployedStack,
          loadsResourceDetails,
          whileLoadingResourceDetails,
          takeStackLock,
          beforeWaitingForDelete
        }),
      parent
    );
  };

  #loadStack = async ({
    activity,
    stackName,
    commandModifiesStack,
    commandRequiresDeployedStack,
    loadsResourceDetails,
    whileLoadingResourceDetails,
    takeStackLock,
    beforeWaitingForDelete
  }: {
    activity: Activity;
    stackName: string;
    commandModifiesStack: boolean;
    commandRequiresDeployedStack: boolean;
    loadsResourceDetails: boolean;
    whileLoadingResourceDetails?: () => Promise<unknown>;
    takeStackLock?: (onWaiting: (message: string) => void) => Promise<{ abandon: () => Promise<void> }>;
    beforeWaitingForDelete?: () => Promise<void>;
  }) => {
    this.#stackName = stackName;
    this.#stackMutationTarget = undefined;
    // Monitoring a stack operation starts from AWS's time. Measured now, it is known by the time an operation starts.
    if (commandModifiesStack) startAwsClockSync();
    this.#latestRecordedRelease = null;
    this.#nextVersionAfterRefetch = null;
    this.#resourcesRemovedByUpdate = undefined;

    const list = async () => {
      const [listed] = await Promise.allSettled([awsSdkManager.cloudFormation.getResources(stackName)]);
      return listed;
    };
    const waitUntilReady = async (details: StackDetails | null) => {
      if (details?.StackStatus === StackStatus.DELETE_IN_PROGRESS) await beforeWaitingForDelete?.();
      return this.waitForStackToBeReadyForOperation({
        stackDetails: details,
        commandModifiesStack,
        commandRequiresDeployedStack,
        activity
      });
    };
    // A command without the lock lists the resources together with the details.
    let listing = takeStackLock ? undefined : list();
    const fetchedDetails = await awsSdkManager.cloudFormation.getDetails(stackName);
    let { stackDetails } = await waitUntilReady(fetchedDetails);
    if (stackDetails !== fetchedDetails) listing = undefined;
    if (stackDetails && takeStackLock) {
      // Another operation can change, delete or replace the stack until this command has the lock. The list that loads
      // meanwhile holds only when the stack is the same before it and under the lock.
      listing = list();
      const lock = await takeStackLock((description) => activity.update({ title: description }));
      const current = await awsSdkManager.cloudFormation.getDetails(stackName);
      if (isSameStackState(stackDetails, current)) {
        stackDetails = current;
      } else {
        // A delete that held the lock leaves a stack that is going away. The command then works as on a new stack, which
        // takes the lock again when it needs it.
        if (!current || current.StackStatus?.startsWith('DELETE_')) await lock.abandon();
        ({ stackDetails } = current ? await waitUntilReady(current) : { stackDetails: current });
        listing = undefined;
      }
    }
    this.stackDeletedWhileWaiting = Boolean(fetchedDetails) && !stackDetails;
    if (globalStateManager.command === 'delete' && stackDetails && stackDetails.StackId !== fetchedDetails?.StackId) {
      throw this.#stackReplacedError();
    }
    const listed = await listing;
    const stackResources =
      listed?.status === 'fulfilled' ? listed.value : await awsSdkManager.cloudFormation.getResources(stackName);

    this.existingStackDetails = stackDetails ?? undefined;
    this.existingStackResources = this.#filterNonExistentResources(stackResources);
    const [detailedResources, , failedCleanupDeletions] = await Promise.all([
      loadsResourceDetails
        ? this.#getDetailOfSelectedResources(this.existingStackResources)
        : this.existingStackResources,
      whileLoadingResourceDetails?.(),
      commandModifiesStack && globalStateManager.command !== 'dev'
        ? this.#getUnreportedFailedCleanupDeletionsOfLastUpdate(this.existingStackDetails)
        : ([] as MonitoredStackEvent[])
    ]);
    this.existingStackResources = detailedResources;
    if (failedCleanupDeletions.length) {
      const failures = await this.#handleFailedEvents({
        potentialErrorCausingEvents: Object.fromEntries(
          failedCleanupDeletions.map((event) => [event.LogicalResourceId, event])
        )
      }).catch(() =>
        failedCleanupDeletions.map(({ LogicalResourceId, ResourceStatusReason }) => ({
          errorMessage: `${LogicalResourceId}: ${ResourceStatusReason ?? 'deletion failed'}`
        }))
      );
      const plural = failedCleanupDeletions.length > 1;
      tuiManager.warn(
        `The last update of this stack could not delete ${plural ? `${failedCleanupDeletions.length} old resources` : 'an old resource'}. ${plural ? 'They are' : 'It is'} no longer part of the stack and ${plural ? 'stay' : 'stays'} in your AWS account until deleted manually:\n${tuiManager.formatComplexStackErrors(failures, 2)}`
      );
    }
  };

  /** For a delete whose stack another operation deleted, and maybe created again, since this command read it. */
  #stackReplacedError = () =>
    new ExpectedError(
      'STACK',
      `Another operation deleted stack ${this.#stackName} while this delete was running. This delete stopped here.`,
      'If the stack exists again, another operation created it since. Run the delete again to delete that one.'
    );

  /** Stops a delete unless the stack under the name is still the one it read and the user confirmed. */
  ensureStackNotReplaced = async () => {
    const current = await awsSdkManager.cloudFormation.getDetails(this.#stackName);
    if (current?.StackId !== this.deployedStackDetails.StackId) throw this.#stackReplacedError();
  };

  bindExistingStackMutationsToId = (stackId: string): void => {
    this.#stackMutationTarget = stackId;
  };

  /**
   * Records the newest release found in the deployment bucket. Fast deployments create releases without updating
   * CloudFormation, so the stack's deployment version output can be older than the release that is running.
   */
  setLatestRecordedRelease = (version: string | null) => {
    this.#latestRecordedRelease = version;
  };

  /** The release this operation creates. It stays the same after the stack details are fetched again. */
  get nextVersion() {
    return this.#nextVersionAfterRefetch ?? codeSwapIntegration.nextVersion(getNextVersionString(this.lastVersion));
  }

  /** The details of the stack, for an operation that needs the stack to exist. */
  get deployedStackDetails(): StackDetails {
    if (!this.existingStackDetails) throw new Error(`Stack ${this.#stackName} does not exist.`);
    return this.existingStackDetails;
  }

  get lastDeploymentStackOutput(): { [name: string]: string } {
    return this.existingStackDetails?.stackOutput || {};
  }

  /** The release that runs now: the newer of CloudFormation's deployment version and the latest recorded release. */
  get lastVersion() {
    const deployedVersion = this.lastDeploymentStackOutput[outputNames.deploymentVersion()] || null;
    if (!this.#latestRecordedRelease) return deployedVersion;
    if (!deployedVersion) return this.#latestRecordedRelease;
    return getNumericVersion(this.#latestRecordedRelease) > getNumericVersion(deployedVersion)
      ? this.#latestRecordedRelease
      : deployedVersion;
  }

  /** Undefined for a command that does not change the stack. */
  get stackActionType(): StackActionType | undefined {
    const command = globalStateManager.command;
    if (command === 'delete') {
      return 'delete';
    }
    if (command === 'cf:rollback') {
      return 'rollback';
    }
    if (command === 'rollback') {
      return 'update';
    }
    if (command === 'dev') {
      return 'dev';
    }
    if (command === 'deploy') {
      // A deploy that failed without rollback is continued by updating the stack, even when nothing was created.
      return this.existingStackDetails &&
        (this.existingStackResources.length || isFailedStackStatus(this.existingStackDetails.StackStatus))
        ? 'update'
        : 'create';
    }
    if (command === 'diff') {
      return 'update';
    }
    return undefined;
  }

  /**
   * Whether this deploy is the stage's first. Unlike `stackActionType`, it is also true for a stack an earlier first
   * deploy left with only its artifact resources (see {@link isFirstDeployOfStack}).
   */
  get isFirstDeploy() {
    return isFirstDeployOfStack(this.existingStackDetails);
  }

  /** Whether a failed deploy rolls back, as configured. See {@link resolveAutoRollback}. */
  get isAutoRollbackEnabled() {
    return resolveAutoRollback({
      deploymentConfig: configManager.config?.deploymentConfig,
      cliValue: globalStateManager.args.autoRollback,
      isDevCommand: globalStateManager.command === 'dev'
    });
  }

  /**
   * Whether this operation continues a stack that an earlier deploy without automatic rollback left in CREATE_FAILED or
   * UPDATE_FAILED. CloudFormation updates such a stack only with rollback disabled. Dev mode keeps its own handling.
   */
  get continuesFailedStack() {
    return this.stackActionType !== 'dev' && isFailedStackStatus(this.existingStackDetails?.StackStatus);
  }

  /**
   * The deployed template with the connection's permissions boundary on the roles that lack it, for an account connected
   * with deploy limits whose stack has such roles (deployed before the account had the limits, through another
   * connection, or without one). Deployed with rollback off before the deploy itself: once the deployed template has the
   * boundary, a failed deploy rolls back to it. Rolling back to a template without the boundary would fail, because the
   * connection may not remove a boundary. Undefined when no such step is needed.
   */
  getTemplateBeforeBoundary = (
    // A rollback loads no project config, so it passes the connection's boundary itself.
    boundary: string | undefined = configManager.permissionsBoundaryArn
  ): { template: CloudFormationTemplate; roles: string[] } | undefined => {
    const deployed = templateManager.oldTemplate;
    const status = this.existingStackDetails?.StackStatus;
    if (!boundary || !deployed || !status || isFailedStackStatus(status) || status.endsWith('_IN_PROGRESS')) {
      return undefined;
    }
    const existing = new Set(
      this.existingStackResources
        .filter(({ PhysicalResourceId }) => PhysicalResourceId)
        .map(({ LogicalResourceId }) => LogicalResourceId)
    );
    const roles = Object.entries(deployed.Resources ?? {})
      .filter(
        ([logicalId, resource]) =>
          resource?.Type === 'AWS::IAM::Role' &&
          existing.has(logicalId) &&
          (resource.Properties as { PermissionsBoundary?: unknown } | undefined)?.PermissionsBoundary !== boundary
      )
      .map(([logicalId]) => logicalId);
    if (!roles.length) return undefined;
    const template = JSON.parse(JSON.stringify(deployed)) as CloudFormationTemplate;
    for (const logicalId of roles) {
      const resource = template.Resources[logicalId]!;
      resource.Properties = { ...(resource.Properties as object), PermissionsBoundary: boundary };
    }
    return { template, roles };
  };

  /** Existing resources this deploy's update replaces, recorded by {@link planUpdate}. */
  #replacedResources: string[] = [];

  /**
   * Existing resources this deploy's update may replace: it changes properties CloudFormation updates in place when it
   * can and replaces the resource otherwise. Recorded by {@link planUpdate}.
   */
  #conditionalReplacements: ConditionalReplacement[] = [];

  /** Every resource the update replaces or may replace. The update must be able to replace each of them. */
  get #resourcesToReplace() {
    return [...this.#replacedResources, ...this.#conditionalReplacements.map(({ logicalId }) => logicalId)].toSorted();
  }

  /**
   * Whether the update changes mappings, conditions or parameters. Resource properties that use them change without a
   * resource difference in the template, so such an update may replace resources nobody can predict from the diff.
   */
  #mayReplaceIndirectly = false;

  /** Whether an existing resource was created after the last successful release, recorded by {@link planUpdate}. */
  #isNewSinceLastRelease: (logicalId: string) => boolean = () => false;

  /**
   * Records which existing resources the update replaces or may replace. CloudFormation replaces a resource only in an
   * update that may roll back, so such an update rolls back on failure even when automatic rollback is off. A stack that
   * a failed deploy left in CREATE_FAILED or UPDATE_FAILED can only be updated without rollback: resources the failed
   * deploys created are removed first and created again (see {@link getTemplateBeforeReplacing}); resources of the last
   * successful release may serve traffic, so the stack has to be recovered first, which this reports before anything
   * changes.
   *
   * `lastReleaseTemplate` is the template of the last successful release, for a failed stack that had one.
   */
  planUpdate = (
    templateDiff: TemplateDiff,
    { lastReleaseTemplate }: { lastReleaseTemplate?: CloudFormationTemplate } = {}
  ) => {
    const neverDeployed = this.isFirstDeploy;
    this.#isNewSinceLastRelease = (logicalId) =>
      neverDeployed || (!!lastReleaseTemplate && !(logicalId in (lastReleaseTemplate.Resources ?? {})));
    const existing = new Set(
      this.existingStackResources.flatMap(({ LogicalResourceId }) => (LogicalResourceId ? [LogicalResourceId] : []))
    );
    const replacements = findReplacements(templateDiff, existing);
    const replaced = new Set(replacements.replaced);
    // A failed stack's template is the one the failed deploy attempted. A resource whose update failed went back to its
    // earlier state, so the template no longer describes it, and continuing may have to replace it. Such resources that
    // the failed deploys created are recreated too (data stores excepted, which CloudFormation then updates in place).
    if (this.continuesFailedStack) {
      for (const { LogicalResourceId, ResourceStatus: status, ResourceType } of this.existingStackResources) {
        const failed = status === 'UPDATE_FAILED' || status === 'UPDATE_ROLLBACK_COMPLETE';
        if (failed && !(ResourceType && DATA_RESOURCE_TYPES.has(ResourceType))) {
          const logicalId = requireAwsField(LogicalResourceId, 'LogicalResourceId');
          if (this.#isNewSinceLastRelease(logicalId)) replaced.add(logicalId);
        }
      }
    }
    this.#replacedResources = [...replaced].toSorted();
    this.#conditionalReplacements = replacements.conditional.filter(({ logicalId }) => !replaced.has(logicalId));
    this.#mayReplaceIndirectly = [templateDiff.mappings, templateDiff.conditions, templateDiff.parameters].some(
      (section) => Object.keys(section?.changes ?? {}).length > 0
    );
    // Fails before anything is uploaded or changed when the failed stack cannot be continued.
    this.getTemplateBeforeReplacing();
  };

  /** Whether CloudFormation rolls this operation back when it fails. */
  get rollsBackOnFailure() {
    if (this.continuesFailedStack) return false;
    if (this.isAutoRollbackEnabled) return true;
    return this.stackActionType === 'update' && (this.#resourcesToReplace.length > 0 || this.#mayReplaceIndirectly);
  }

  /** Why this update rolls back on failure although automatic rollback is off, for the deploy output. */
  get reasonForRollbackOfUpdate(): string | undefined {
    if (this.continuesFailedStack || this.isAutoRollbackEnabled || this.stackActionType !== 'update') return undefined;
    return describeRollbackForReplacements({
      replaced: this.#replacedResources,
      conditional: this.#conditionalReplacements,
      mayReplaceIndirectly: this.#mayReplaceIndirectly
    });
  }

  /**
   * The template to deploy before the full one when this deploy continues a failed stack and replaces resources: the
   * new template without those resources and everything that depends on them. Undefined when no such step is needed.
   * Throws when the stack cannot be continued that way: the step would remove a resource of the last successful release
   * (it may serve traffic) or a data store.
   */
  getTemplateBeforeReplacing = (): { template: CloudFormationTemplate; removedResources: string[] } | undefined => {
    const resourcesToReplace = this.#resourcesToReplace;
    if (!this.continuesFailedStack || !resourcesToReplace.length) return undefined;
    const replaced = resourcesToReplace.join(', ');
    const status = this.deployedStackDetails.StackStatus;
    const { template, removedResources, removedDataResources } = templateWithoutResources(
      templateManager.template,
      resourcesToReplace
    );
    const existing = new Set(this.existingStackResources.map(({ LogicalResourceId }) => LogicalResourceId));
    const released = removedResources.filter((id) => existing.has(id) && !this.#isNewSinceLastRelease(id));
    if (released.length) {
      throw new ExpectedError(
        'EXISTING_STACK',
        `The last deploy failed and left the stack in ${status}. This deploy replaces ${replaced}, which CloudFormation cannot do while it continues a failed deploy.`,
        [
          `Run ${tuiManager.prettyCommand('stack recover')} to return the stack to the last successful deploy, then deploy again.`
        ]
      );
    }
    if (removedDataResources.length) {
      throw new ExpectedError(
        'EXISTING_STACK',
        `The last deploy failed and left the stack in ${status}. This deploy replaces ${replaced}, which CloudFormation cannot do while it continues a failed deploy, and removing them first would also delete ${removedDataResources.join(', ')}.`,
        [
          this.isFirstDeploy
            ? `Run ${tuiManager.prettyCommand('delete')} to remove the failed stack, then deploy again.`
            : `Run ${tuiManager.prettyCommand('stack recover')} to return the stack to the last successful deploy, then deploy again.`
        ]
      );
    }
    // The step keeps the version of the last successful release (none for a stack never deployed), so a failure of the
    // full deploy still reports that release.
    const { [outputNames.deploymentVersion()]: versionOutput, ...outputs } = template.Outputs ?? {};
    const deployedVersion = this.lastDeploymentStackOutput[outputNames.deploymentVersion()];
    if (versionOutput && deployedVersion) {
      outputs[outputNames.deploymentVersion()] = { ...versionOutput, Value: deployedVersion };
    }
    return {
      template: { ...template, ...(Object.keys(outputs).length ? { Outputs: outputs } : { Outputs: undefined }) },
      removedResources
    };
  };

  /**
   * Why this deploy must go through CloudFormation although only code changed: a direct code update would leave the
   * failed resources and the stack status as they are.
   */
  get reasonToContinueFailedStack(): string | undefined {
    return this.continuesFailedStack
      ? `the last deploy failed and left the stack in ${this.deployedStackDetails.StackStatus}; this deploy continues from there`
      : undefined;
  }

  refetchStackDetails = async (stackName: string) => {
    // The refetched details carry the version this operation deployed; keep reporting it as this operation's release.
    this.#nextVersionAfterRefetch ??= this.nextVersion;
    const refetchStackDataActivity = operationProgress.start({
      kind: 'REFETCH_STACK_DATA',
      title: 'Fetching stack data'
    });
    const [existingStackDetails, existingStackResources] = await Promise.all([
      awsSdkManager.cloudFormation.getDetails(stackName),
      awsSdkManager.cloudFormation
        .getResources(stackName)
        .then(this.#filterNonExistentResources)
        .then(this.#withoutResourcesBeingCleanedUp)
        .then(this.#getDetailOfSelectedResources)
    ]);
    this.existingStackDetails = existingStackDetails ?? undefined;
    this.existingStackResources = existingStackResources;
    refetchStackDataActivity.succeed({ message: 'Stack data refreshed' });
  };

  getExistingResourceDetails = (cfLogicalName: string) => {
    return this.existingStackResources.find((resource) => resource.LogicalResourceId === cfLogicalName);
  };

  getExistingResourceDetailsByPhysicalResourceId = (physicalResourceName: string) => {
    return this.existingStackResources.find((resource) => resource.PhysicalResourceId === physicalResourceName);
  };

  getExistingStackOutput = (outputName: string) => {
    return this.existingStackDetails?.Outputs?.find(({ OutputKey }) => OutputKey === outputName);
  };

  getStatementsForDatabaseDeleteProtection = () => {
    // CloudFormation rejects a policy naming a resource the template does not contain. A dev stack leaves its
    // databases out because they run on the developer's machine, so their protection has nothing to apply to.
    const templateResources = templateManager.template.Resources ?? {};
    return (
      configManager.cfLogicalNamesToBeProtected
        ?.filter((cfLogicalName) => cfLogicalName in templateResources)
        .map(
          (cfLogicalName) =>
            ({
              Effect: 'Deny',
              Action: ['Update:Replace', 'Update:Delete'],
              Principal: '*',
              Resource: [`LogicalResourceId/${cfLogicalName}`]
            }) as IamRoleStatement
        ) || []
    );
  };

  getStatementToAllowBasicUpdate = () => {
    return {
      Effect: 'Allow',
      Action: 'Update:*',
      Principal: '*',
      Resource: ['*']
    } as IamRoleStatement;
  };

  getStackParams = () => {
    const {
      cloudformationRoleArn,
      publishEventsToArn,
      monitoringTimeAfterDeploymentInMinutes,
      triggerRollbackOnAlarms,
      terminationProtection
    } = configManager.deploymentConfig;
    const stackPolicy = []; // configManager.guardrails?.cloudformationStackPolicies
    // `dev` creates and updates the dev stack, which needs the same configured and Stacktape tags as a deployed stack.
    const { stackActionType } = this;
    const operationRequiresTags = !!stackActionType && ['create', 'update', 'dev'].includes(stackActionType);
    const rollbackAlarmArns = (triggerRollbackOnAlarms || [])
      .map((alarmNameOrArn) => {
        // if alarm is arn we use the arn
        if (alarmNameOrArn.startsWith('arn:')) {
          return alarmNameOrArn;
        }
        // if we got here, it means we are referencing alarm name defined in alarms section
        const alarmFromConfig = resolveReferenceToAlarm({
          activeConfig: configManager,
          stpAlarmReference: alarmNameOrArn,
          referencedFrom: 'deployment configuration'
        });
        // only if alarm is already created it can be used as rollback trigger alarm
        // newly created alarms cannot be used as rollback alarms (https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-rollback-triggers.html)
        if (
          this.existingStackResources.find(
            ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.cloudwatchAlarm(alarmFromConfig.name)
          )
        ) {
          return arns.cloudwatchAlarm({
            accountId: globalStateManager.targetAwsAccountId,
            region: globalStateManager.region,
            alarmAwsName: awsResourceNames.cloudwatchAlarm(this.#stackName, alarmFromConfig.name)
          });
        }
        return undefined;
      })
      .filter(Boolean);
    return {
      StackName: this.#stackMutationTarget ?? this.#stackName,
      Tags: operationRequiresTags ? this.getTags() : [],
      Parameters: [],
      Capabilities: ['CAPABILITY_IAM', 'CAPABILITY_NAMED_IAM', 'CAPABILITY_AUTO_EXPAND'] as Capability[],
      ...(!this.rollsBackOnFailure && { DisableRollback: true }),
      ...(terminationProtection && { EnableTerminationProtection: true }),
      ...(cloudformationRoleArn && { RoleARN: cloudformationRoleArn as string }),
      ...(publishEventsToArn && { NotificationARNs: publishEventsToArn as string[] }),
      ...{
        StackPolicyBody: JSON.stringify({
          Statement: [
            this.getStatementToAllowBasicUpdate(),
            ...this.getStatementsForDatabaseDeleteProtection(),
            ...stackPolicy
          ]
        })
      },

      RollbackConfiguration: {
        MonitoringTimeInMinutes: monitoringTimeAfterDeploymentInMinutes || 0,
        RollbackTriggers: rollbackAlarmArns.map((arn) => ({
          Type: 'AWS::CloudWatch::Alarm',
          Arn: arn as string
        }))
      }
    };
  };

  /**
   * Creates the first version of a dev stack that CloudFormation creates with a role of its own: the deployment bucket,
   * image repository and service log group. People who start it may not be allowed to create these themselves.
   */
  createResourcesForArtifacts = async () => {
    const template = templateManager.initialTemplate;
    await operationProgress.run(
      { kind: 'CREATE_RESOURCES_FOR_ARTIFACTS', title: 'Creating AWS resources for deployment artifacts (S3, ECR...)' },
      (activity) => this.#createStackForArtifacts(template, activity)
    );
  };

  #createStackForArtifacts = async (template: CloudFormationTemplate, activity: Activity) => {
    const stackParams = this.getStackParams();
    // stack policy body includes information about protected resources
    // these are not created during "creation" of the stack, rather at the first update.
    // therefore this policy is not valid during stack creation.
    // eslint-disable-next-line no-unused-vars -- the stack policy is set after the stack is created.
    const { StackPolicyBody, ...onCreateParams } = stackParams;
    await applicationManager.stopIfInterrupted();
    const { StackId, OperationId } = await awsSdkManager.cloudFormation.create(template, {
      ...onCreateParams,
      ...(this.rollsBackOnFailure && { OnFailure: OnFailure.DELETE })
    });
    await this.monitorStack('create', requireAwsField(StackId, 'StackId'), activity, {
      createdTemplate: template,
      operationId: OperationId
    });
  };

  waitForStackToBeReadyForOperation = async ({
    activity,
    commandModifiesStack,
    commandRequiresDeployedStack,
    stackDetails: currentStackDetails
  }: {
    activity: Activity;
    commandModifiesStack: boolean;
    commandRequiresDeployedStack: boolean;
    stackDetails: StackDetails | null;
  }) => {
    const stackName = this.#stackName;
    const command = globalStateManager.command;

    let stackDetails: StackDetails | null = currentStackDetails;
    if (!stackDetails) {
      if (commandRequiresDeployedStack) {
        throw stpErrors.e32({
          stackName,
          stage: globalStateManager.targetStack.stage,
          organizationName: globalStateManager.organizationData?.name,
          awsAccountName: globalStateManager.targetAwsAccount.name
        });
      }
      return { stackDetails };
    }
    if (commandModifiesStack) {
      // wait for stack to be stable
      const announced = new Set<string>();
      while (STACK_OPERATION_IN_PROGRESS_STATUS.some((status) => status === stackDetails?.StackStatus)) {
        const humanStatus = getHumanReadableStackStatus(stackDetails?.StackStatus);
        // `delete` can return while AWS still removes resources that cost nothing.
        const description =
          stackDetails?.StackStatus === StackStatus.DELETE_IN_PROGRESS
            ? `Waiting for AWS to finish the earlier delete of this stack before ${publicCommandName(globalStateManager.runningCommand)}`
            : `Waiting for stack to be ready for ${publicCommandName(globalStateManager.runningCommand)} (current state: ${humanStatus})`;
        activity.update({ title: description });
        // Only an interactive terminal shows the description. A CI log that shows nothing while it waits looks hung.
        if (!announced.has(description)) {
          announced.add(description);
          tuiManager.info(`${description}.`);
        }
        await wait(4000);
        stackDetails = await awsSdkManager.cloudFormation.getDetails(stackName);
      }
      // A failed first deploy deletes its stack. Once that finishes, the stack no longer exists.
      if (!stackDetails) return { stackDetails };
      const settledStatus = stackDetails.StackStatus;
      // check state after stack was stabilized
      const stackIsNotReadyForOperation =
        ((command === 'deploy' || command === 'dev' || command === 'deployment-script:run' || command === 'rollback') &&
          !STACK_IS_READY_FOR_MODIFYING_OPERATION_STATUS.some((status) => status === settledStatus)) ||
        (command === 'cf:rollback' &&
          !STACK_IS_READY_FOR_ROLLBACK_OPERATION_STATUS.some((status) => status === settledStatus));
      if (stackIsNotReadyForOperation) {
        throw stpErrors.e100({
          command: command as 'deploy' | 'delete' | 'dev' | 'rollback' | 'cf:rollback' | 'deployment-script:run',
          stackName,
          stackStatus: stackDetails.StackStatus as StackStatus,
          stackStatusReason: stackDetails.StackStatusReason
        });
      }
    }
    return { stackDetails };
  };

  validateTemplate = async ({ templateBody, templateUrl }: { templateUrl?: string; templateBody?: string }) => {
    const validateTemplateActivity = operationProgress.start({
      kind: 'VALIDATE_TEMPLATE',
      title: 'Validating template'
    });
    try {
      await awsSdkManager.cloudFormation.validateTemplate({ templateBody, templateUrl });
    } catch (error) {
      validateTemplateActivity.fail(error);
      throw error;
    }
    validateTemplateActivity.succeed({ message: 'CloudFormation template validated' });
  };

  getChangeSet = async ({
    templateBody,
    templateUrl,
    includePropertyValues
  }: {
    templateUrl?: string;
    templateBody?: string;
    includePropertyValues?: boolean;
  }) => {
    const res = await operationProgress.run({ kind: 'CALCULATE_CHANGES', title: 'Calculating changes' }, () =>
      awsSdkManager.cloudFormation.createChangeSet({
        ...this.getStackParams(),
        ChangeSetName: `${this.#stackName}-${Date.now()}-${this.nextVersion}`,
        includePropertyValues,
        ...(templateUrl && { TemplateURL: templateUrl }),
        ...(templateBody && { TemplateBody: templateBody })
      })
    );
    return { ...res, changes: maskChangeSetSecrets(res.changes) };
  };

  /** Stack settings live outside the template, so a template diff misses them. Returns the first one that changed. */
  findChangedStackSetting = (): string | undefined => {
    const current = this.existingStackDetails;
    if (!current) return undefined;
    const desired = this.getStackParams();
    const tags = (list: { Key?: string; Value?: string }[] = []) =>
      list.map(({ Key, Value }) => `${Key}=${Value}`).toSorted();
    if (!isEqual(tags(desired.Tags), tags(current.Tags))) return 'the stack tags changed';
    if (!!desired.EnableTerminationProtection !== !!current.EnableTerminationProtection) {
      return 'termination protection changed';
    }
    // UpdateStack keeps the notification targets and the role when the request omits them.
    if (
      desired.NotificationARNs &&
      !isEqual(desired.NotificationARNs.toSorted(), (current.NotificationARNs ?? []).toSorted())
    ) {
      return 'the stack notification targets changed';
    }
    if (desired.RoleARN && desired.RoleARN !== current.RoleARN) return 'the CloudFormation role changed';
    const rollbackSettings = ({ MonitoringTimeInMinutes = 0, RollbackTriggers = [] }: RollbackConfiguration = {}) => ({
      MonitoringTimeInMinutes,
      triggers: RollbackTriggers.map(({ Arn }) => Arn).toSorted((left, right) =>
        compareCodeUnits(left ?? '', right ?? '')
      )
    });
    if (!isEqual(rollbackSettings(desired.RollbackConfiguration), rollbackSettings(current.RollbackConfiguration))) {
      return 'the rollback triggers changed';
    }
    return undefined;
  };

  /** A custom tag value is `null` only for a function synthesized without packaging, whose code digest is not known. */
  getTags = <TagValue extends string | null = string>(
    customTags?: { name: string; value: TagValue }[]
  ): {
    Key: string;
    Value: string | NoInfer<TagValue>;
  }[] => {
    const configTags: { name: string; value: string | TagValue }[] = configManager.config
      ? configManager.stackConfig.tags || []
      : [];
    return uniqBy(
      configTags
        .concat(customTags || [])
        .map(({ name, value }) => ({ Key: name, Value: value }))
        .concat([
          { Key: tagNames.stackName(), Value: this.#stackName },
          { Key: tagNames.projectName(), Value: globalStateManager.targetStack.projectName },
          { Key: tagNames.stage(), Value: globalStateManager.targetStack.stage },
          { Key: tagNames.globallyUniqueStackHash(), Value: globalStateManager.targetStack.globallyUniqueStackHash },
          ...(this.stackActionType === 'dev' ? [{ Key: tagNames.devStack(), Value: 'true' }] : [])
        ]),
      (el) => el.Key
    );
  };

  /** The stack this command created with `createStack`, so a failed first deploy only ever ends its own creation. */
  createdStackId: string | undefined;

  /** `createStack` sent its request, also when the answer has not come yet. */
  stackCreationRequested = false;

  /**
   * Creates a new stack with its whole template in one operation. Its deployment bucket and image repository exist
   * before it (see `deploymentArtifactManager.createArtifactStore`). With automatic rollback, a failed creation deletes
   * the stack.
   */
  createStack = async (templateUrl: string) => {
    const stackParams = this.getStackParams();
    return operationProgress.run(
      { kind: 'UPDATE_STACK', title: 'Deploying infrastructure resources' },
      async (updateStackActivity) => {
        await applicationManager.stopIfInterrupted();
        this.stackCreationRequested = true;
        const { StackId, OperationId } = await awsSdkManager.cloudFormation.createFromUrl(templateUrl, {
          ...stackParams,
          ...(this.rollsBackOnFailure && { OnFailure: OnFailure.DELETE })
        });
        const stackId = requireAwsField(StackId, 'StackId');
        this.createdStackId = stackId;
        const result = await this.monitorStack('create', stackId, updateStackActivity, {
          createdTemplate: templateManager.template,
          operationId: OperationId
        });
        updateStackActivity.succeed({ message: 'Deployment successful.' });
        return result;
      }
    );
  };

  /**
   * `allowExpressMode` lets an update that only adds EventBridge rules use CloudFormation's express mode; see
   * `chooseUpdateDeploymentMode`.
   */
  deployStack = async (
    templateUrl: string,
    {
      finishWhenCleanupStarts = false,
      allowExpressMode = false,
      disableRollback = false
    }: { finishWhenCleanupStarts?: boolean; allowExpressMode?: boolean; disableRollback?: boolean } = {}
  ) => {
    const stackParams = { ...this.getStackParams(), ...(disableRollback && { DisableRollback: true }) };
    // Continuing a failed stack keeps its own rollback rules, so it keeps the standard mode.
    const deploymentMode =
      allowExpressMode && !this.continuesFailedStack
        ? chooseUpdateDeploymentMode({
            oldTemplate: templateManager.oldTemplate,
            newTemplate: templateManager.template,
            stackSettingChanged: !!this.findChangedStackSetting()
          })
        : 'STANDARD';
    if (deploymentMode === 'EXPRESS') {
      tuiManager.debug('Using CloudFormation express mode: the update only adds or changes EventBridge rules.');
    }
    return operationProgress.run(
      { kind: 'UPDATE_STACK', title: 'Deploying infrastructure resources' },
      async (updateStackActivity) => {
        await applicationManager.stopIfInterrupted();
        const updateResult = await awsSdkManager.cloudFormation.update(templateUrl, {
          ...stackParams,
          // Express mode disables rollback unless told otherwise; it must agree with the stack's usual setting.
          ...(deploymentMode === 'EXPRESS' && {
            DeploymentConfig: { Mode: 'EXPRESS', DisableRollback: !!stackParams.DisableRollback }
          })
        });
        const { skipped } = updateResult;
        if (!skipped) {
          const result = await this.monitorStack('update', stackParams.StackName, updateStackActivity, {
            finishWhenCleanupStarts,
            operationId: 'OperationId' in updateResult ? updateResult.OperationId : undefined
          });
          if (finishWhenCleanupStarts) {
            this.#resourcesRemovedByUpdate = new Set(
              Object.keys(templateManager.oldTemplate.Resources ?? {}).filter(
                (logicalId) => !(logicalId in templateManager.template.Resources)
              )
            );
          }
          // UpdateStack has already set the stack policy from `StackPolicyBody`. SetStackPolicy would fail while
          // CloudFormation still deletes old resources. Termination protection can be changed in any state; UpdateStack
          // does not take it.
          if (!!stackParams.EnableTerminationProtection !== !!this.existingStackDetails?.EnableTerminationProtection) {
            await awsSdkManager.cloudFormation.setTerminationProtection(
              !!stackParams.EnableTerminationProtection,
              stackParams.StackName
            );
          }
          updateStackActivity.succeed({ message: 'Deployment successful.' });
          return result;
        }
        updateStackActivity.succeed({ message: 'No updates needed.' });
        return {};
      }
    );
  };

  /** Applies a release's template, `template`, which `templateUrl` serves. */
  deployStackForRollback = async (templateUrl: string, template: CloudFormationTemplate) => {
    const stackName = this.#stackName;
    const roleArn =
      configManager.deploymentConfig?.cloudformationRoleArn ||
      (deployedStackOverviewManager.getStackMetadata(stackMetadataNames.cloudformationRoleArn()) as string);
    const stackParams = {
      StackName: stackName,
      Tags: this.getTags(),
      Parameters: [] as { ParameterKey: string; ParameterValue: string }[],
      Capabilities: ['CAPABILITY_IAM', 'CAPABILITY_NAMED_IAM', 'CAPABILITY_AUTO_EXPAND'] as Capability[],
      ...(this.continuesFailedStack && { DisableRollback: true }),
      ...(roleArn && { RoleARN: roleArn })
    };
    return operationProgress.run(
      { kind: 'UPDATE_STACK', title: 'Deploying infrastructure resources' },
      async (updateStackActivity) => {
        await applicationManager.stopIfInterrupted();
        const updateResult = await awsSdkManager.cloudFormation.update(templateUrl, stackParams);
        const { skipped } = updateResult;
        if (!skipped) {
          const result = await this.monitorStack('update', stackName, updateStackActivity, {
            updatedTemplate: template,
            operationId: 'OperationId' in updateResult ? updateResult.OperationId : undefined
          });
          updateStackActivity.succeed({ message: 'Deployment successful.' });
          return result;
        }
        updateStackActivity.succeed({ message: 'No updates needed.' });
        return {};
      }
    );
  };

  /**
   * Deletes the stack. `beforeDelete` is work that must finish before CloudFormation starts, such as emptying the
   * buckets and the image repository. It runs alongside the steps below, which start slow AWS-side work early.
   * `beforeDeleteRequest` runs last before the request, and its failure stops the delete. `onDeleteRequested` runs once
   * CloudFormation has accepted the delete; a failure there doesn't stop the delete.
   * With `finishInBackground`, it returns once only resources that cost nothing remain (see `background-delete.ts`);
   * the result then lists them in `deletionContinuesInBackground`.
   */
  deleteStack = async (options: DeleteStackOptions = {}) => {
    const run = (runOptions: DeleteStackOptions) =>
      operationProgress.run({ kind: 'DELETE_STACK', title: 'Deleting infrastructure resources' }, (activity) =>
        this.#deleteStack(activity, runOptions)
      );
    let requested = false;
    try {
      return await run({
        ...options,
        onDeleteRequested: async () => {
          requested = true;
          await options.onDeleteRequested?.();
        }
      });
    } catch (error) {
      // Before this run's own request, the failures on AWS are those of an earlier delete, and the work around the
      // request may not be done.
      if (!requested || !(await this.#deleteFailedOnlyOnLockedFunctions())) throw error;
      tuiManager.info('AWS had locked a Lambda function for a few minutes. Deleting the remaining resources again.');
      // The work around the request is done: the buckets are empty, and the stack's lock and records are gone.
      return run({ finishInBackground: options.finishInBackground });
    }
  };

  /**
   * Whether every resource that could not be deleted belongs to a function Lambda refused to change. Lambda can keep a
   * function locked although nothing else changes it: in one delete it refused both permissions of a function for 145
   * seconds, longer than CloudFormation retries. The same delete worked half a minute later.
   */
  #deleteFailedOnlyOnLockedFunctions = async (): Promise<boolean> => {
    const stackId = this.existingStackDetails?.StackId;
    if (!stackId) return false;
    try {
      const details = await awsSdkManager.cloudFormation.getDetails(stackId);
      if (details?.StackStatus !== StackStatus.DELETE_FAILED) return false;
      const failed = (await awsSdkManager.cloudFormation.getResources(stackId)).filter(
        ({ ResourceStatus: status }) => status === ResourceStatus.DELETE_FAILED
      );
      return (
        failed.length > 0 &&
        failed.every(({ ResourceStatusReason: reason }) =>
          reason?.includes('The function could not be updated due to a concurrent update operation')
        )
      );
    } catch (err) {
      tuiManager.debug(`Could not check why the delete failed: ${err}`);
      return false;
    }
  };

  /**
   * The resources of the stack to delete, or `undefined` when they cannot be read. Stops the delete when the stack is
   * already gone.
   */
  #readResourcesBeforeDelete = async (stackId: string) => {
    const unreadable = (err: unknown) => {
      tuiManager.debug(`Could not read the stack before deleting it: ${err}`);
      return undefined;
    };
    const [details, resources] = await Promise.all([
      awsSdkManager.cloudFormation.getDetails(stackId).catch(unreadable),
      awsSdkManager.cloudFormation.getResources(stackId).catch(unreadable)
    ]);
    if (details === null || details?.StackStatus === StackStatus.DELETE_COMPLETE) {
      throw this.#stackReplacedError();
    }
    return resources;
  };

  #deleteStack = async (
    deleteStackActivity: Activity,
    { beforeDelete, beforeDeleteRequest, onDeleteRequested, finishInBackground = false }: DeleteStackOptions
  ) => {
    const roleArn =
      configManager.deploymentConfig?.cloudformationRoleArn ||
      (deployedStackOverviewManager.getStackMetadata(stackMetadataNames.cloudformationRoleArn()) as string);

    const disabledDistributionIds: string[] = [];
    const scaledDownServiceArns: string[] = [];
    const earlyDeleted: EarlyDelete[] = [];
    let disabling: Promise<unknown> | undefined;
    let deletingEarly: Promise<unknown> | undefined;
    let deleteRequested = false;
    // Resolves to true once CloudFormation has started deleting the stack's resources. CloudFormation accepts a
    // DeleteStack request first and may then cancel the delete (for example when another stack imports one of its
    // outputs), leaving every resource in place. Stacktape deletes nothing itself before that point.
    let settleResourceDeletesStarted: (started: boolean) => void = () => {};
    const resourceDeletesStarted = new Promise<boolean>((resolve) => {
      settleResourceDeletesStarted = resolve;
    });
    // When the delete never reaches CloudFormation (an error or Ctrl+C before that), the stack stays and its
    // distributions are enabled again, so the site comes back.
    applicationManager.registerCleanUpHook(async (outcome) => {
      await disabling;
      if (!deleteRequested && disabledDistributionIds.length) {
        await this.#enableDistributionsAfterAbortedDelete(disabledDistributionIds);
      }
      if (!deleteRequested && scaledDownServiceArns.length) {
        tuiManager.warn(
          `The stack delete did not start, but these ECS services were already scaled to 0 tasks: ${scaledDownServiceArns.join(', ')}. Set their desired count again in the AWS console, or run the delete again.`
        );
      }
      settleResourceDeletesStarted(false);
      await deletingEarly;
      const deletedDataStores = earlyDeleted.filter(isDataStoreDelete);
      if (!outcome?.success && deletedDataStores.length) {
        const list = deletedDataStores.map((item) => `- ${describeEarlyDelete(item)}`).join('\n');
        tuiManager.warn(
          outcome?.interrupted
            ? `Stacktape stopped watching, but CloudFormation keeps deleting the stack in AWS. Stacktape had already started deleting these resources itself, without final snapshots:\n${list}`
            : `The stack delete did not finish. Stacktape had already started deleting these resources itself, without final snapshots:\n${list}\nRun the delete again after fixing the error; CloudFormation skips resources that no longer exist.`
        );
      }
    });
    // An earlier request of this command did this already. By now the services' names can belong to a stack that was
    // created again under the same name.
    const isRepeated = this.#deleteRequestedFor === this.deployedStackDetails;
    if (!isRepeated) disabling = this.#disableDistributionsBeforeDelete(disabledDistributionIds, deleteStackActivity);
    const [beforeDeleteResult] = await Promise.allSettled([
      beforeDelete?.(),
      isRepeated ? undefined : this.#scaleDownEcsServicesBeforeDelete(scaledDownServiceArns, deleteStackActivity),
      disabling
    ]);
    if (beforeDeleteResult.status === 'rejected') {
      throw beforeDeleteResult.reason;
    }

    const stackId = requireAwsField(this.deployedStackDetails.StackId, 'StackId');
    // DeleteStack returns no operation ID. This delete's events are newer than every event the stack has now, such as
    // those of an earlier attempt that failed seconds ago.
    const startedAfter = await this.#eventsFenceBefore(stackId, 'delete');
    // Set before the request: once it may have reached CloudFormation, enabling a distribution would race its delete.
    deleteRequested = true;
    // From the resources the stack has now: a deploy since loading the stack may have added a type that needs the
    // standard mode. When they cannot be read, the standard mode is the safe choice.
    const currentResources = await this.#readResourcesBeforeDelete(stackId);
    const retainResources = defaultDomainResourcesToRetain({
      stackStatus: this.deployedStackDetails.StackStatus,
      resources: currentResources ?? []
    });
    if (retainResources.length) {
      tuiManager.info(
        `Leaving ${retainResources.join(', ')} out of this delete: an earlier Stacktape version could not delete ${retainResources.length > 1 ? 'these default-domain resources' : 'this default-domain resource'}, and ${retainResources.length > 1 ? 'they hold' : 'it holds'} nothing in your AWS account.`
      );
    }
    // RetainResources needs the standard mode.
    const deleteMode =
      currentResources && !retainResources.length
        ? chooseDeleteDeploymentMode(currentResources.map(({ ResourceType }) => ResourceType))
        : 'STANDARD';
    if (deleteMode === 'STANDARD') {
      tuiManager.debug(
        'Using the standard CloudFormation delete: an ElastiCache user group must be gone before its users.'
      );
    }
    try {
      await beforeDeleteRequest?.();
      // By ID: the name can belong to a stack that was created again since this one was read.
      await awsSdkManager.cloudFormation.delete(stackId, {
        roleArn,
        express: deleteMode === 'EXPRESS',
        retainResources
      });
      this.#deleteRequestedFor = this.deployedStackDetails;
    } catch (err) {
      deleteRequested = false;
      throw err;
    }
    await onDeleteRequested?.().catch((err) => tuiManager.debug(`A step after the delete request failed: ${err}`));
    // The template CloudFormation is deleting, read once the delete has started: a deploy between loading the stack and
    // the DeleteStack request may have changed a DeletionPolicy.
    let deletedTemplate: Promise<CloudFormationTemplate> | undefined;
    const getDeletedTemplate = () =>
      (deletedTemplate ??= awsSdkManager.cloudFormation.getTemplate(stackId).catch((err) => {
        deletedTemplate = undefined;
        throw err;
      }));
    deletingEarly = resourceDeletesStarted
      .then((started) =>
        started ? this.#startEarlyDeletes({ stackId, earlyDeleted, roleArn, getDeletedTemplate }) : undefined
      )
      .catch((err) => tuiManager.debug(`Could not start deleting resources early: ${err}`));
    let result: StackMonitoringResult;
    try {
      result = await this.monitorStack('delete', stackId, deleteStackActivity, {
        startedAfter,
        onResourceDeletesStarted: () => settleResourceDeletesStarted(true),
        ...(finishInBackground && {
          canFinishDeleteInBackground: (pending: PendingDelete[]) =>
            this.#deletesLeftToBackground({ stackId, pending, getDeletedTemplate })
        })
      });
    } finally {
      settleResourceDeletesStarted(false);
    }
    await deletingEarly;
    return result;
  };

  /** For the hint of a failed delete, so it is empty when the resources cannot be read. */
  #findResourcesThatFailedToDelete = async (stackId: string) => {
    const resources = await awsSdkManager.cloudFormation.getResources(stackId).catch(() => []);
    return resources.flatMap(({ LogicalResourceId, ResourceStatus: status }) =>
      status === ResourceStatus.DELETE_FAILED && LogicalResourceId ? [LogicalResourceId] : []
    );
  };

  /**
   * The AWS time after which the events of the next operation start, for a request that returns no operation ID
   * (DeleteStack, ContinueUpdateRollback): when the stack's newest event happened. It is read from AWS, so a local
   * clock that is off does not move it. Without it, an operation retried right after a failed one could take the
   * failed attempt's events for its own, so the operation does not start.
   */
  #eventsFenceBefore = async (stackId: string, operation: 'delete' | 'rollback'): Promise<Date> => {
    for (let attempt = 1; ; attempt++) {
      try {
        const newest = await awsSdkManager.cloudFormation.getNewestEventTime(stackId);
        // A stack always has events; two seconds cover the one-second resolution of the clock sync.
        return newest ?? new Date((await getAwsSynchronizedTime()).getTime() - 2000);
      } catch (err) {
        tuiManager.debug(`Could not read the stack's events before the ${operation} (attempt ${attempt}): ${err}`);
        if (attempt === 3) {
          throw new ExpectedError(
            'STACK_MONITORING',
            `Could not read the events of stack ${this.#stackName}, so its ${operation} was not started: ${err}`,
            [`Run the ${operation} again.`]
          );
        }
        await wait(1000 * attempt);
      }
    }
  };

  /**
   * Starts deleting the stack's databases, tables, caches, search domains, load balancers and function URLs once CloudFormation has started
   * deleting the stack's resources, so they delete in parallel with the workloads that reference them instead of after
   * them. See `early-deletes.ts` for which resources qualify.
   */
  #startEarlyDeletes = async ({
    stackId,
    earlyDeleted,
    roleArn,
    getDeletedTemplate
  }: {
    stackId: string;
    earlyDeleted: EarlyDelete[];
    roleArn?: string;
    getDeletedTemplate: () => Promise<CloudFormationTemplate>;
  }) => {
    // A stack deleted through a CloudFormation service role is deleted with that role's permissions, which may forbid
    // deleting data stores on purpose. The CLI's own credentials must not get around that.
    if (roleArn || this.deployedStackDetails.RoleARN) return;
    // Both read once the delete has started, like the template: a deploy before the DeleteStack request may have replaced a
    // resource and kept the old one (UpdateReplacePolicy Retain) under the physical ID loaded before the prompt.
    let template: CloudFormationTemplate;
    const list = async () => {
      const readAtMs = Date.now();
      return { resources: await awsSdkManager.cloudFormation.getResources(stackId), readAtMs };
    };
    let listing: Awaited<ReturnType<typeof list>>;
    try {
      [template, listing] = await Promise.all([getDeletedTemplate(), list()]);
    } catch (err) {
      tuiManager.debug(`Leaving all resources to CloudFormation: could not read the deployed stack: ${err}`);
      return;
    }
    const items = planEarlyDeletes({ resources: listing.resources, template });
    // Ctrl+C while the delete was starting: the cleanup has already reported what was started.
    if (!items.length || applicationManager.isInterrupted) return;
    const started = await startEarlyDeletes({
      items,
      listing,
      listAgain: list,
      onDebug: (message) => tuiManager.debug(message)
    });
    earlyDeleted.push(...started);
    if (started.length) {
      tuiManager.info(
        `Deleting these resources now, in parallel with the resources that use them:\n${started.map((item) => `- ${describeEarlyDelete(item)}`).join('\n')}`
      );
    }
  };

  /**
   * The resources CloudFormation still has to delete, when every one of them costs nothing while it waits; undefined
   * otherwise. `pending` (from the stack's events) only rules out a check early: the decision uses CloudFormation's
   * current resource list, which also has resources the events missed and ones a failed deploy left in CREATE_FAILED.
   */
  #deletesLeftToBackground = async ({
    stackId,
    pending,
    getDeletedTemplate
  }: {
    stackId: string;
    pending: PendingDelete[];
    getDeletedTemplate: () => Promise<CloudFormationTemplate>;
  }): Promise<PendingDelete[] | undefined> => {
    const template = await getDeletedTemplate();
    if (!planBackgroundDeleteChecks({ pending, template })) return undefined;
    const remainingResources = (await awsSdkManager.cloudFormation.getResources(stackId)).filter(
      ({ ResourceStatus: status }) =>
        status !== ResourceStatus.DELETE_COMPLETE && status !== ResourceStatus.DELETE_SKIPPED
    );
    // A failure the events have not shown yet: the delete is reported as it ends.
    if (remainingResources.some(({ ResourceStatus: status }) => status === ResourceStatus.DELETE_FAILED)) {
      return undefined;
    }
    const remaining = remainingResources.map(toPendingDelete);
    if (!remaining.length) return undefined;
    const checks = planBackgroundDeleteChecks({ pending: remaining, template });
    if (!checks) return undefined;
    const results = await Promise.all(
      checks.map(async (check) => {
        if (check.kind === 'ecs-service-stopped') {
          return !(await awsSdkManager.ecs.serviceHasUnstoppedTasks({ serviceArn: check.serviceArn }));
        }
        if (check.kind === 'distribution-disabled') {
          return awsSdkManager.cloudFront.isDistributionDisabled({ distributionId: check.distributionId });
        }
        if (check.kind === 'bucket-empty') return awsSdkManager.s3.isBucketEmpty(check.bucketName);
        if (check.kind === 'function-url-gone') {
          const { functionName, qualifier } = functionUrlTarget(check.functionArn);
          return !(await awsSdkManager.lambda.functionUrlExists({ functionName, qualifier }));
        }
        if (check.kind === 'db-instance-gone') {
          return !(await awsSdkManager.rds.instanceExists({ identifier: check.instanceId }));
        }
        if (check.kind === 'dynamodb-table-gone') {
          return !(await awsSdkManager.dynamoDb.tableExists({ tableName: check.tableName }));
        }
        if (check.kind === 'serverless-cache-gone') {
          return !(await awsSdkManager.elastiCache.serverlessCacheExists({
            serverlessCacheName: check.serverlessCacheName
          }));
        }
        if (check.kind === 'replication-group-gone') {
          return !(await awsSdkManager.elastiCache.replicationGroupExists({
            replicationGroupId: check.replicationGroupId
          }));
        }
        return !(await awsSdkManager.loadBalancers.exists({ loadBalancerArn: check.loadBalancerArn }));
      })
    );
    return results.every(Boolean) ? remaining : undefined;
  };

  /**
   * Physical IDs of the deployed resources of these types that CloudFormation deletes with the stack. A resource whose
   * deployed template sets another DeletionPolicy (possible in `cloudformationResources`) outlives the stack and must
   * keep working, so the delete leaves it alone. Without the deployed template nothing is known to be deleted.
   */
  #resourcesDeletedWithStack = (resourceTypes: string[]) =>
    (this.existingStackResources || []).flatMap(({ ResourceType, PhysicalResourceId, LogicalResourceId }) => {
      if (!ResourceType || !resourceTypes.includes(ResourceType) || !PhysicalResourceId || !LogicalResourceId)
        return [];
      const deployed = templateManager.oldTemplate?.Resources?.[LogicalResourceId] as
        | { DeletionPolicy?: unknown }
        | undefined;
      return deployed && (deployed.DeletionPolicy === undefined || deployed.DeletionPolicy === 'Delete')
        ? [PhysicalResourceId]
        : [];
    });

  /**
   * Asks ECS to stop every service's tasks, without waiting for them. CloudFormation's own service delete waits for the
   * drain, in parallel with the stack's other long deletes (CloudFront, databases, NAT gateways) instead of before all
   * of them. Starting the drain here shortens that wait, which once ran into CloudFormation's "Resource timed out
   * waiting for completion" when tasks drained slowly. Best effort: a failure leaves the work to CloudFormation.
   */
  #scaleDownEcsServicesBeforeDelete = async (scaledDownServiceArns: string[], deleteStackActivity: Activity) => {
    const ecsServiceArns = this.#resourcesDeletedWithStack(['AWS::ECS::Service', 'Stacktape::ECSBlueGreenV1::Service']);

    if (!ecsServiceArns.length) {
      return;
    }

    deleteStackActivity.update({
      note: `Scaling down ${ecsServiceArns.length} ECS service${ecsServiceArns.length > 1 ? 's' : ''} before delete...`
    });

    await Promise.all(
      ecsServiceArns.map(async (ecsServiceArn) => {
        const cluster = ecsServiceArn.split('/')[1];
        if (!cluster) return;
        try {
          await awsSdkManager.ecs.startRollingUpdate({ service: ecsServiceArn, cluster, desiredCount: 0 });
          scaledDownServiceArns.push(ecsServiceArn);
        } catch (err) {
          tuiManager.debug(`Could not scale down ECS service ${ecsServiceArn} before delete: ${err}`);
        }
      })
    );
  };

  /**
   * CloudFormation deletes a distribution only after disabling it and waiting until every edge location has the change
   * (minutes), and it starts only when it reaches the distribution. Disabling it here lets that propagation overlap
   * emptying the buckets and deleting the resources that depend on the distribution. The user has already confirmed
   * the delete, so the site stops serving a little earlier. Best effort: a failure leaves the work to CloudFormation.
   */
  #disableDistributionsBeforeDelete = async (disabledDistributionIds: string[], deleteStackActivity: Activity) => {
    const distributionIds = this.#resourcesDeletedWithStack(['AWS::CloudFront::Distribution']);
    await Promise.all(
      distributionIds.map(async (distributionId) => {
        try {
          if (await awsSdkManager.cloudFront.setDistributionEnabled({ distributionId, enabled: false })) {
            disabledDistributionIds.push(distributionId);
          }
        } catch (err) {
          tuiManager.debug(`Could not disable CloudFront distribution ${distributionId} before delete: ${err}`);
        }
      })
    );
    if (disabledDistributionIds.length) {
      deleteStackActivity.update({
        note: `Disabled ${disabledDistributionIds.length} CloudFront distribution${disabledDistributionIds.length > 1 ? 's' : ''} before delete...`
      });
    }
  };

  #enableDistributionsAfterAbortedDelete = async (distributionIds: string[]) => {
    await Promise.all(
      distributionIds.map(async (distributionId) => {
        try {
          await awsSdkManager.cloudFront.setDistributionEnabled({ distributionId, enabled: true });
          tuiManager.info(
            `The stack delete did not start, so CloudFront distribution ${distributionId} is enabled again.`
          );
        } catch (err) {
          tuiManager.warn(
            `CloudFront distribution ${distributionId} was disabled for a stack delete that did not start. Enable it in the AWS console, or run the delete again. (${err})`
          );
        }
      })
    );
  };

  rollbackStack = async () =>
    operationProgress.run({ kind: 'ROLLBACK_STACK', title: 'Rolling back stack resources' }, (activity) =>
      this.#rollbackStack(activity)
    );

  #rollbackStack = async (rollbackStackActivity: Activity) => {
    const { StackId, StackStatus: stackStatus } = this.deployedStackDetails;
    const stackId = requireAwsField(StackId, 'StackId');
    const roleArn =
      configManager.deploymentConfig?.cloudformationRoleArn ||
      (deployedStackOverviewManager.getStackMetadata(stackMetadataNames.cloudformationRoleArn()) as string);
    const resourcesToSkip = globalStateManager.args.resourcesToSkip
      ? [...new Set(globalStateManager.args.resourcesToSkip)]
      : undefined;
    let operationId: string | undefined;
    let startedAfter: Date | undefined;
    if (stackStatus === StackStatus.UPDATE_FAILED || stackStatus === StackStatus.CREATE_FAILED) {
      ({ OperationId: operationId } = await awsSdkManager.cloudFormation.rollback(this.#stackName, { roleArn }));
    } else if (stackStatus === StackStatus.UPDATE_ROLLBACK_FAILED) {
      // The rollback that failed is in the stack's recent events; the one continued here starts after them.
      startedAfter = await this.#eventsFenceBefore(stackId, 'rollback');
      await awsSdkManager.cloudFormation.continueRollback(this.#stackName, {
        roleArn,
        resourcesToSkip
      });
    }
    return this.monitorStack('rollback', stackId, rollbackStackActivity, {
      operationId,
      startedAfter
    });
  };

  monitorStack = async (
    cfStackAction: 'create' | 'update' | 'delete' | 'rollback',
    stackId: string,
    activity: Activity,
    {
      finishWhenCleanupStarts = false,
      createdTemplate = templateManager.initialTemplate,
      updatedTemplate = templateManager.template,
      operationId,
      startedAfter,
      onResourceDeletesStarted,
      canFinishDeleteInBackground
    }: {
      /** The template a `create` operation creates the stack from. */
      createdTemplate?: CloudFormationTemplate;
      /**
       * The template an `update` applies, when it is not the configuration's: a release rollback restores a release's
       * template. Its difference from the deployed template is what the update is planned to change.
       */
      updatedTemplate?: CloudFormationTemplate;
      /**
       * An update is finished for the user once CloudFormation starts deleting the resources it removed or replaced:
       * the stack can no longer roll back and the new resources serve traffic. The cleanup continues in AWS, and the
       * next command that modifies the stack waits for it.
       */
      finishWhenCleanupStarts?: boolean;
      /**
       * The operation to monitor. A deploy can run two updates in a row, and the events of the first one, still within
       * the polling window, must not be taken for the second one's.
       */
      operationId?: string;
      /**
       * For operations whose request returns no operation ID (DeleteStack): the operation's start event is newer than
       * this AWS time. A delete retried right after a failed one must not take the failed attempt's events for its own.
       */
      startedAfter?: Date;
      /**
       * Called once a stack delete has started deleting resources. Before that, CloudFormation can still cancel it and
       * keep every resource.
       */
      onResourceDeletesStarted?: () => void;
      /**
       * A stack delete is finished for the user once this resolves to the resources CloudFormation still deletes in
       * the background; undefined keeps waiting. It gets the resources the stack's events do not show deleted yet, asked
       * at most every few seconds, and only while no resource has failed to delete.
       */
      canFinishDeleteInBackground?: (pending: PendingDelete[]) => Promise<PendingDelete[] | undefined>;
    } = {}
  ): Promise<StackMonitoringResult> => {
    const handledEvents = new Set<string>();
    const potentialErrorCausingEvents: { [logicalResourceId: string]: FailureEvent } = {};
    const completeResources = new Set<string>();
    // Resources a delete leaves in place because of their DeletionPolicy.
    const skippedResources = new Set<string>();
    let resourceDeletesStarted = false;
    let lastBackgroundFinishCheck = Number.NEGATIVE_INFINITY;
    /**
     * The resources a delete still has to remove, when `canFinishDeleteInBackground` says the user need not wait for
     * them. Undefined otherwise.
     */
    const pendingDeletesLeftToBackground = async (): Promise<PendingDelete[] | undefined> => {
      if (cfStackAction !== 'delete' || !canFinishDeleteInBackground || !resourceDeletesStarted) return undefined;
      if (Object.keys(potentialErrorCausingEvents).length) return undefined;
      if (performance.now() - lastBackgroundFinishCheck < BACKGROUND_DELETE_CHECK_INTERVAL_MS) return undefined;
      lastBackgroundFinishCheck = performance.now();
      const pending = this.existingStackResources
        .filter(
          ({ LogicalResourceId }) =>
            LogicalResourceId === undefined ||
            (!completeResources.has(LogicalResourceId) && !skippedResources.has(LogicalResourceId))
        )
        .map(toPendingDelete);
      // Nothing left: CloudFormation reports the end of the delete in a moment.
      if (!pending.length) return undefined;
      try {
        const leftToBackground = await canFinishDeleteInBackground(pending);
        return leftToBackground?.length ? leftToBackground : undefined;
      } catch (err) {
        tuiManager.debug(`Could not check whether the remaining deletes can finish in the background: ${err}`);
        return undefined;
      } finally {
        lastBackgroundFinishCheck = performance.now();
      }
    };
    const templateDiff =
      cfStackAction === 'update' ? diffTemplates(templateManager.oldTemplate, updatedTemplate) : undefined;
    const changeLists = formatChangeSummary({ cfStackAction, templateDiff }).lists;
    const { totalSeconds, resourceEstimatesSeconds } = getStackDeploymentEstimate({
      cfStackAction,
      template: cfStackAction === 'create' ? createdTemplate : updatedTemplate,
      oldTemplate: templateManager.oldTemplate,
      existingStackResources: this.existingStackResources,
      resourceLogicalNames: templateDiff?.resources?.logicalIds.filter(Boolean)
    });
    // Every resource the operation is known to touch, before it starts. CloudFormation can touch more (an unchanged
    // resource that reads a replaced one's attributes); those join the list when their first event arrives.
    const ownerOf = this.#resourceOwners();
    operationProgress.stackOperation(
      activity,
      cfStackAction,
      this.#plannedStackResources({ cfStackAction, createdTemplate, updatedTemplate, changeLists }).map((resource) => ({
        ...resource,
        ...(ownerOf(resource.logicalId) && { owner: ownerOf(resource.logicalId) }),
        ...(resourceEstimatesSeconds[resource.logicalId] && {
          expectedSeconds: resourceEstimatesSeconds[resource.logicalId]
        })
      }))
    );
    const recordResource = (
      event: MonitoredStackEvent,
      status: 'in-progress' | 'complete' | 'failed' | 'cancelled' | 'skipped'
    ) => {
      const owner = ownerOf(event.LogicalResourceId);
      operationProgress.stackResource(activity, {
        logicalId: event.LogicalResourceId,
        action: resourceActionOfStatus(event.ResourceStatus ?? ''),
        status,
        ...(event.ResourceType && { resourceType: event.ResourceType }),
        ...(status === 'failed' && event.ResourceStatusReason && { reason: event.ResourceStatusReason }),
        ...(owner && { owner }),
        ...(event.Timestamp && { at: new Date(event.Timestamp).getTime() })
      });
    };

    /**
     * The CloudFormation operation being monitored, known from its start event at the latest. The rollback after a
     * failure is another operation with its own ID, so the resources it touches are not taken for this operation's.
     * (The rollback after a cancel can keep the ID; there the order of the events tells them apart.)
     */
    let monitoredOperationId = operationId;
    const belongsToOperation = (event: StackEvent) =>
      !monitoredOperationId || !event.OperationId || event.OperationId === monitoredOperationId;
    const newestHandledEvent: { [logicalResourceId: string]: MonitoredStackEvent } = {};
    /** CloudFormation can list an event after newer ones of the same resource; those already say where it is. */
    const isSuperseded = (event: MonitoredStackEvent) => {
      const newest = newestHandledEvent[event.LogicalResourceId];
      if (!newest) return false;
      const [at, newestAt] = [event.Timestamp.getTime(), newest.Timestamp.getTime()];
      return (
        at < newestAt ||
        (at === newestAt &&
          event.ResourceStatus.endsWith('IN_PROGRESS') &&
          !newest.ResourceStatus.endsWith('IN_PROGRESS'))
      );
    };
    /**
     * `live` is false for the events read once the operation has ended: nothing is started for those, neither the
     * watchers of slow resources nor what a delete does once CloudFormation starts deleting.
     */
    const handleResourceEvent = (event: MonitoredStackEvent, { live }: { live: boolean }) => {
      if (isSuperseded(event)) return;
      newestHandledEvent[event.LogicalResourceId] = event;
      // arbitrary reaction to event (used for i.e detecting where to start polling for ecs service status)
      if (live) this.#reactToEvent({ stackEvent: event });
      const { ResourceStatus: status, LogicalResourceId } = event;
      if (status.endsWith('IN_PROGRESS')) {
        // A resource can start again after it completed, such as one an update replaces.
        completeResources.delete(LogicalResourceId);
        recordResource(event, 'in-progress');
      } else if (
        status.endsWith('COMPLETE') &&
        // UPDATE_ROLLBACK_COMPLETE during an update only says that the resource whose update failed was rolled back.
        // It still caused the failure, so the error remains.
        (status !== ResourceStatus.UPDATE_ROLLBACK_COMPLETE || cfStackAction !== 'update')
      ) {
        if (!completeResources.has(LogicalResourceId)) recordResource(event, 'complete');
        completeResources.add(LogicalResourceId);
        delete potentialErrorCausingEvents[LogicalResourceId];
      } else if (status.endsWith('FAILED')) {
        // A failed resource fails the operation only when the stack says so: the cleanup after an update retries
        // deletions. The events are kept and used once the operation has failed.
        potentialErrorCausingEvents[LogicalResourceId] = event;
        recordResource(event, isCancellation(event) ? 'cancelled' : 'failed');
      } else if (status === ResourceStatus.DELETE_SKIPPED) {
        skippedResources.add(LogicalResourceId);
        recordResource(event, 'skipped');
      }
      if (live && cfStackAction === 'delete' && !resourceDeletesStarted) {
        resourceDeletesStarted = true;
        onResourceDeletesStarted?.();
      }
    };

    let fetchSince = await getAwsSynchronizedTime();
    fetchSince.setSeconds(fetchSince.getSeconds() - 20);
    let lastStackActionTimestamp: Date;
    /** The stack event that started the monitored operation. */
    let startEvent: MonitoredStackEvent | undefined;
    const isStackEvent = (stackEvent: StackEvent) => this.#isCloudformationStackEvent({ stackEvent });
    const isAfterStart = (event: MonitoredStackEvent) => {
      if (!startEvent || event.EventId === startEvent.EventId) return false;
      const [at, startedAt] = [event.Timestamp.getTime(), startEvent.Timestamp.getTime()];
      // A resource can start in the millisecond the stack did.
      return at > startedAt || (at === startedAt && !isStackEvent(event));
    };
    let pollsWithoutStart = 0;
    let eventReadsFailingSince: number | undefined;
    let eventBatchEvaluationInProgress = false;
    let cleanupAfterSuccessfulUpdateInProgress = false;

    let fetchNumber = 0;
    // Events are polled every second, so the CLI notices the end of an operation about a second after CloudFormation
    // reports it. Once an operation has run for minutes, every other poll is skipped: it is waiting for slow resources,
    // and fewer requests keep many parallel deployments in one account clear of CloudFormation's API rate limits.
    const monitoringStartedAt = performance.now();
    let tickNumber = 0;
    // The stack status is a fallback for missed completion events. DescribeStacks can take several seconds, so it runs
    // beside event polling instead of holding up the next batch of events. It is requested only after this operation's
    // start event was seen: an earlier request could still return the previous operation's final status.
    let latestStackStatus: StackStatus | undefined;
    // Explains a failure seen only in the stack status, such as a delete CloudFormation canceled.
    let latestStackStatusReason: string | undefined;
    let stackStatusRequestInFlight = false;
    let failedStackStatusRequests = 0;
    let stackStatusError: Error | undefined;
    const refreshStackStatus = () => {
      if (stackStatusRequestInFlight || !lastStackActionTimestamp) return;
      stackStatusRequestInFlight = true;
      awsSdkManager.cloudFormation
        .getDetails(stackId)
        .then((stackDetails) => {
          latestStackStatus = stackDetails?.StackStatus as StackStatus;
          latestStackStatusReason = stackDetails?.StackStatusReason;
          failedStackStatusRequests = 0;
        })
        .catch((err) => {
          // A single failure is retried on a later poll; repeated failures stop the monitoring.
          if (++failedStackStatusRequests >= 3) stackStatusError = err instanceof Error ? err : new Error(String(err));
        })
        .finally(() => {
          stackStatusRequestInFlight = false;
        });
    };
    let cancelRequested = false;
    let cancelBannerShown = false;

    this.stackOperationActivity = activity;
    const cleanupMonitoring = () => {
      if (this.stackOperationActivity === activity) this.stackOperationActivity = undefined;
      clearInterval(this.stackMonitoringInterval);
      Object.values(this.#ecsDeploymentStatusPoller).forEach((statusPoller) => statusPoller.stopPolling());
      Object.values(this.#lambdaProvisionedConcurrencyPoller).forEach((poller) => poller.stopPolling());
      tuiManager.clearCancelDeployment();
    };

    /**
     * A failure the CLI sees before CloudFormation does, as the numbered entry of the failure text: the resource of the
     * configuration on the first line, as in the entries CloudFormation's own failures get.
     */
    const getEarlyStartupFailureMessage = () => {
      const nameOf = (cfLogicalName: string) =>
        calculatedStackOverviewManager.findStpParentNameOfCfResource({ cfLogicalName }) || cfLogicalName;
      const failedEcs = Object.entries(this.#ecsDeploymentStatusPoller).find(([, poller]) => poller.hasFailedTask);
      if (failedEcs) {
        const [logicalId, poller] = failedEcs;
        const name = nameOf(logicalId);
        const details = poller.getFailureMessage();
        return `${name}\n     ${
          details
            ? `Service ${name} failed to start\n\n${details}`
            : `Service ${name} failed to start. Check ECS task logs for details.`
        }`;
      }

      const failedLambda = Object.entries(this.#lambdaProvisionedConcurrencyPoller).find(
        ([, poller]) => poller.hasFailure
      );
      if (failedLambda) {
        const [logicalId, poller] = failedLambda;
        const details = poller.getFailureMessage();
        return `${nameOf(logicalId)}\n     ${
          details
            ? `Lambda provisioned concurrency failed\n\n${details}`
            : 'Lambda provisioned concurrency failed. Check CloudWatch logs for details.'
        }`;
      }

      return undefined;
    };

    // Function to show cancel banner when ECS task failure is detected
    const showCancelBannerIfNeeded = (resolveFn: (result: { warningMessages?: string[] }) => void) => {
      if (cancelBannerShown || cancelRequested) return;
      if (cfStackAction !== 'create' && cfStackAction !== 'update') return;

      // Check if any ECS poller has a failed task or Lambda poller has a failure
      const hasFailedEcsTask = Object.values(this.#ecsDeploymentStatusPoller).some((poller) => poller.hasFailedTask);
      const hasFailedLambdaProvisionedConcurrency = Object.values(this.#lambdaProvisionedConcurrencyPoller).some(
        (poller) => poller.hasFailure
      );
      if (hasFailedEcsTask || hasFailedLambdaProvisionedConcurrency) {
        cancelBannerShown = true;
        const outcome = this.rollsBackOnFailure
          ? 'CloudFormation will eventually time out and roll back.'
          : 'CloudFormation will eventually time out and keep the stack in a failed state.';
        const message = `${hasFailedEcsTask ? 'Container startup failed.' : 'Lambda provisioned concurrency failed.'} ${outcome}`;
        tuiManager.setCancelDeployment({
          message,
          onCancel: async () => {
            if (cancelRequested) return;
            cancelRequested = true;
            tuiManager.updateCancelDeployment({ isCancelling: true });
            try {
              await awsSdkManager.cloudFormation.cancelUpdate(this.#stackName);
              // Don't continue monitoring - just resolve and let the user know rollback is happening
              // The rollback will continue in AWS even after we exit
              cleanupMonitoring();
              resolveFn({
                warningMessages: [
                  'Deployment was cancelled. The stack is being rolled back in AWS. You can monitor the rollback progress in the AWS CloudFormation console.'
                ]
              });
            } catch (err) {
              tuiManager.warn(`Failed to cancel deployment: ${err.message}`);
              cancelRequested = false;
              tuiManager.updateCancelDeployment({ isCancelling: false });
            }
          }
        });
      }
    };

    const handleProgress = () => {
      // Read back from the resource records. A silent operation records nothing, so it has nothing to show either.
      const progress = selectStackProgress(operationSession.store.getSnapshot());
      if (!progress || operationSession.store.getSnapshot().stack?.activityId !== activity.id) return;
      const remainingPercent = getEstimatedRemainingPercent({
        totalSeconds,
        startTime: lastStackActionTimestamp,
        now: new Date()
      });
      activity.update({
        note: describeStackProgress({ progress, cfStackAction, changeLists, remainingPercent }),
        ...(progress.totalPlanned !== undefined && {
          progress: { done: progress.completedCount, total: progress.totalPlanned, unit: 'resources' }
        })
      });
    };

    const lookFurtherBackForTheStart = () => {
      pollsWithoutStart++;
      if (pollsWithoutStart === POLLS_BEFORE_LOOKING_FURTHER_BACK) {
        fetchSince = new Date(fetchSince.getTime() - FURTHER_BACK_MS);
      }
      if (pollsWithoutStart >= POLLS_BEFORE_GIVING_UP_ON_THE_START) {
        throw new Error('CloudFormation accepted the operation, but its start did not appear in the stack events.');
      }
    };
    const startCleanup = () => {
      cleanupAfterSuccessfulUpdateInProgress = true;
      completeResources.clear();
      operationProgress.stackCleanupStarted(activity);
    };
    const hasFailureCause = () => Object.values(potentialErrorCausingEvents).some((event) => !isCancellation(event));
    type End = 'succeeded' | 'failed' | 'cleanup-started';
    const signalsEarlyFinish = (stackStatus: StackStatus | undefined) =>
      finishWhenCleanupStarts &&
      cfStackAction === 'update' &&
      stackStatus === StackStatus.UPDATE_COMPLETE_CLEANUP_IN_PROGRESS;
    /** What a status of the stack means for the monitored operation, once the operation has started. */
    const endOfStatus = (stackStatus: StackStatus | undefined): End | undefined => {
      if (!stackStatus) return undefined;
      if (signalsEarlyFinish(stackStatus)) return 'cleanup-started';
      if (this.#stackStatusSignalsStackOperationSuccess({ stackStatus, cfStackAction })) return 'succeeded';
      if (this.#stackStatusSignalsStackOperationFailure({ stackStatus, cfStackAction })) return 'failed';
      return undefined;
    };
    /**
     * What a stack event means for the monitored operation. A success carries the operation's ID, so another
     * operation's success is never taken for this one's. A failure can carry another ID: the rollback after a failed
     * update is its own operation. (So can the end of a rollback, which is monitored without this check.)
     */
    const endOf = (event: MonitoredStackEvent): End | undefined => {
      const end = endOfStatus(event.ResourceStatus as StackStatus);
      return end && end !== 'failed' && cfStackAction !== 'rollback' && !belongsToOperation(event) ? undefined : end;
    };
    const startsCleanup = (event: MonitoredStackEvent) =>
      cfStackAction === 'update' &&
      belongsToOperation(event) &&
      (event.ResourceStatus as string) === StackStatus.UPDATE_COMPLETE_CLEANUP_IN_PROGRESS;
    /**
     * Reads the operation's events from its start once more, when the operation is taken to have ended, and returns the
     * stack event that ended it when CloudFormation lists it. A poll can miss events listed late, and an end known only
     * from the stack's status comes with no events at all. Without them a failure has no cause, finished resources stay
     * in progress, and a status left over from another operation could decide this one.
     *
     * The events are applied in the order they happened and only up to the end, so a rollback's events are never taken
     * for the operation's. While the end or the cause of a failure is not listed yet, it reads again.
     */
    const readToTheEnd = async (
      proposed: End,
      known: { endEvent?: MonitoredStackEvent; stackStatusReason?: string }
    ): Promise<MonitoredStackEvent | undefined> => {
      if (!startEvent) return undefined;
      for (let read = 1; ; read++) {
        const events = oldestFirst(await awsSdkManager.cloudFormation.getEvents(stackId, startEvent.Timestamp)).filter(
          isAfterStart
        );
        // A success seen while polling ends at its event. Anything else ends at the first event that ends the
        // operation: of a failure that is the one with the reason.
        const knownEndEventId = known.endEvent?.EventId;
        const endIndex =
          knownEndEventId && proposed !== 'failed'
            ? events.findIndex(({ EventId }) => EventId === knownEndEventId)
            : events.findIndex((event) => isStackEvent(event) && endOf(event) !== undefined);
        const end = endIndex === -1 ? undefined : events[endIndex];
        const untilEnd = end ? events.slice(0, endIndex) : events;
        const failed = (known.endEvent || !end ? proposed : endOf(end)) === 'failed';
        const reason = (end ?? known.endEvent)?.ResourceStatusReason ?? known.stackStatusReason;
        const causeMissing =
          failed &&
          // The stack names the resources that failed, or says nothing at all: a resource's own failure explains it.
          (!reason || /resource\(s\) failed/i.test(reason)) &&
          !hasFailureCause() &&
          !untilEnd.some(
            (event) =>
              !isStackEvent(event) &&
              belongsToOperation(event) &&
              event.ResourceStatus.endsWith('FAILED') &&
              !isCancellation(event)
          );
        if (read < READS_AT_THE_END && ((!end && !known.endEvent) || causeMissing)) {
          await wait(1000);
          continue;
        }
        for (const event of untilEnd) {
          if (isStackEvent(event)) {
            if (startsCleanup(event) && !cleanupAfterSuccessfulUpdateInProgress) startCleanup();
            continue;
          }
          if (handledEvents.has(event.EventId) || !belongsToOperation(event)) continue;
          // Without the event that ended a failed operation, what follows the failure may already be its rollback.
          // Only the failures are certain to be the operation's.
          if (failed && !end && !event.ResourceStatus.endsWith('FAILED')) continue;
          handleResourceEvent(event, { live: false });
          handledEvents.add(event.EventId);
        }
        return end;
      }
    };
    /** Closes what the events left open, for an operation that creates or updates resources. */
    const settleResources = (outcome: 'succeeded' | 'failed') => {
      if (cfStackAction === 'create' || cfStackAction === 'update') {
        operationProgress.stackOperationSettled(activity, outcome);
      }
    };

    const result: StackMonitoringResult = await new Promise((resolve, reject) => {
      const finishWhileCleanupRuns = () => {
        settleResources('succeeded');
        handleProgress();
        const resourcesToDelete = countResourcesDeletedDuringCleanup(templateDiff);
        resolve(resourcesToDelete ? { resourcesDeletedInBackground: resourcesToDelete } : {});
      };
      const finishDeleteInBackground = (pending: PendingDelete[]) => {
        cleanupMonitoring();
        resolve({ deletionContinuesInBackground: pending });
      };

      // operations to be executed after we detect stack operation success
      const afterStackOperationSuccess = async () => {
        settleResources('succeeded');
        handleProgress();
        // add warning message if there were failed deletions during CLEANUP after UPDATE_COMPLETE
        if (cleanupAfterSuccessfulUpdateInProgress && Object.keys(potentialErrorCausingEvents).length) {
          const handledStackErrors = await this.#handleFailedEvents({
            potentialErrorCausingEvents
          });
          const formattedStackErrorText = tuiManager.formatComplexStackErrors(handledStackErrors, 2);
          return resolve({
            warningMessages: [
              `Stack was successfully updated, but errors occurred during old resources CLEANUP:\n${formattedStackErrorText}`
            ]
          });
        }
        return resolve({});
      };

      const afterStackOperationFailure = async ({
        endEvent,
        stackStatus,
        stackStatusReason
      }: {
        endEvent?: MonitoredStackEvent;
        stackStatus?: StackStatus;
        stackStatusReason?: string;
      }) => {
        const failedStackStatus = (endEvent?.ResourceStatus as StackStatus | undefined) ?? stackStatus;
        settleResources('failed');
        handleProgress();
        // Without a resource that failed, the failure is the stack's as a whole (an update the user cancelled, a
        // template CloudFormation refused), and the stack's own reason says why.
        if (!hasFailureCause()) {
          if (endEvent && (endEvent.ResourceStatusReason || !stackStatusReason)) {
            potentialErrorCausingEvents[endEvent.LogicalResourceId] = endEvent;
          } else if (stackStatusReason) {
            potentialErrorCausingEvents[this.#stackName] = {
              StackId: stackId,
              StackName: this.#stackName,
              LogicalResourceId: this.#stackName,
              ResourceType: 'AWS::CloudFormation::Stack',
              ResourceStatus: failedStackStatus,
              ResourceStatusReason: stackStatusReason,
              Timestamp: new Date(),
              EventId: `${this.#stackName}-status`,
              ...(monitoredOperationId && { OperationId: monitoredOperationId })
            };
          }
        }

        recordFailedStackResources(
          Object.values(potentialErrorCausingEvents).flatMap(({ ResourceType, ResourceStatusReason }) =>
            isCancellation({ ResourceStatusReason }) ? [] : [ResourceType]
          )
        );
        const handledFailedEvents = await this.#handleFailedEvents({ potentialErrorCausingEvents });
        tuiManager.debug(`Processed ${handledFailedEvents.length} failed stack event(s)`);
        const formattedStackErrorText = tuiManager.formatComplexStackErrors(handledFailedEvents, 2);
        // Collect hints from individual error handlers
        const errorSpecificHints = handledFailedEvents.flatMap((event) => event.hints || []);
        const generalHints =
          cfStackAction === 'create' || cfStackAction === 'update'
            ? getHintsAfterStackFailureOperation({
                cfStackAction,
                stackId,
                // An update CloudFormation could not keep in UPDATE_FAILED (for example a failed replacement) rolls back.
                rolledBack: this.rollsBackOnFailure || !!failedStackStatus?.startsWith('UPDATE_ROLLBACK'),
                isFirstDeploy: this.isFirstDeploy
              })
            : getHintsAfterStackFailureOperation({
                cfStackAction,
                stackId,
                rolledBack: false,
                isFirstDeploy: false,
                ...(failedStackStatus === 'DELETE_FAILED' && {
                  failedDelete: {
                    stackName: this.#stackName,
                    logicalResourceIds: await this.#findResourcesThatFailedToDelete(stackId)
                  }
                })
              });
        // Merge all hints - error-specific hints first, then general hints
        // CloudFormation refuses to replace resources in an update without rollback, and a deploy that continues the
        // failed stack cannot roll back either. Only a recovery (or, for a stack never deployed, a delete) gets past it.
        const replacementRefused = Object.values(potentialErrorCausingEvents).some(({ ResourceStatusReason }) =>
          /replacement[^.]* (are )?not (supported|allowed)/i.test(ResourceStatusReason ?? '')
        );
        // A stack that was never deployed has such resources recreated by the next deploy, so the general hints apply.
        const allHints =
          replacementRefused && !this.isFirstDeploy
            ? [
                ...errorSpecificHints,
                `CloudFormation cannot replace resources while continuing a failed deploy. Run ${tuiManager.prettyCommand('stack recover')} to return to the last successful deploy, then deploy again.`
              ]
            : [...errorSpecificHints, ...generalHints];
        return reject(
          new ExpectedError(
            'STACK',
            `Stack action ${this.stackActionType} failed.\n\n${formattedStackErrorText}\n`,
            allHints
          )
        );
      };

      /**
       * Ends the monitoring. An end seen as a stack event is the operation's. One known only from the stack's status
       * is checked against the events first: the status could be another operation's, read a moment too early or late.
       */
      const finish = async (
        proposed: End,
        known: { endEvent?: MonitoredStackEvent; stackStatus?: StackStatus; stackStatusReason?: string }
      ) => {
        cleanupMonitoring();
        const listedEnd = await readToTheEnd(proposed, known).catch((err) => {
          tuiManager.debug(`Could not read the stack events once more: ${err}`);
          return undefined;
        });
        const outcome = known.endEvent || !listedEnd ? proposed : endOf(listedEnd);
        if (outcome === 'cleanup-started') return finishWhileCleanupRuns();
        if (outcome === 'succeeded') return await afterStackOperationSuccess();
        return await afterStackOperationFailure({
          ...known,
          endEvent: listedEnd && endOf(listedEnd) === 'failed' ? listedEnd : known.endEvent
        });
      };

      this.stackMonitoringInterval = setInterval(async () => {
        // if the operation in previous iteration of interval did not finish yet, we will not even try to fetch events (instant return).
        if (eventBatchEvaluationInProgress) {
          return;
        }
        tickNumber++;
        if (performance.now() - monitoringStartedAt > SLOWER_EVENT_POLLING_AFTER_MS && tickNumber % 2 === 1) {
          return;
        }
        // as we are about to fetch and evaluate event batch
        eventBatchEvaluationInProgress = true;
        try {
          if (stackStatusError) throw stackStatusError;
          // The status is used once, and only after the events were read: a read that failed must not lose it.
          const stackStatus = latestStackStatus;
          const stackStatusReason = latestStackStatusReason;
          let stackEvents: MonitoredStackEvent[];
          try {
            // we are only fetching for new events "fetchSince", and go from oldest to newest
            stackEvents = oldestFirst(await awsSdkManager.cloudFormation.getEvents(stackId, fetchSince));
            eventReadsFailingSince = undefined;
          } catch (err) {
            // One failed read (the network dropping, a throttled request) is not the operation failing, which goes on
            // in AWS either way. The next poll reads again; only reads that keep failing stop the monitoring.
            eventReadsFailingSince ??= performance.now();
            if (performance.now() - eventReadsFailingSince < GIVE_UP_ON_FAILING_EVENT_READS_AFTER_MS) {
              tuiManager.debug(`Could not read the stack events, reading again: ${err}`);
              eventBatchEvaluationInProgress = false;
              return;
            }
            cleanupMonitoring();
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          if (latestStackStatus === stackStatus) latestStackStatus = undefined;
          const endByStatus = endOfStatus(stackStatus);
          // A quiet stack may have finished without us seeing the completion event, so check its status more often.
          if (!stackEvents.length || fetchNumber % 4 === 0) refreshStackStatus();
          ++fetchNumber;
          // if there are no new events, check stack status as fallback to detect if operation completed
          // this is critical - without this check, the monitoring could hang indefinitely if completion events are missed
          if (!stackEvents.length) {
            if (lastStackActionTimestamp) handleProgress();
            else lookFurtherBackForTheStart();
            if (endByStatus) return await finish(endByStatus, { stackStatus, stackStatusReason });
            const leftToBackground = await pendingDeletesLeftToBackground();
            if (leftToBackground) return finishDeleteInBackground(leftToBackground);
            eventBatchEvaluationInProgress = false;
            return;
          }
          if (!lastStackActionTimestamp) {
            // we are searching for event which denotes beginning of action that should take place (i.e CREATE_IN_PROGRESS UPDATE_IN_PROGRESS...)
            const isStart = (stackEvent: MonitoredStackEvent) =>
              isStackEvent(stackEvent) &&
              // CloudFormation repeats the stack's "in progress" once every resource is configured.
              stackEvent.DetailedStatus !== 'CONFIGURATION_COMPLETE' &&
              (!operationId || !stackEvent.OperationId || stackEvent.OperationId === operationId) &&
              (!startedAfter || stackEvent.Timestamp > startedAfter) &&
              this.#stackStatusSignalsStackOperationStart({
                stackStatus: stackEvent.ResourceStatus as StackStatus,
                cfStackAction
              });
            // The newest one: this request was accepted last, so an older start is an earlier operation's.
            const newestStart = stackEvents.findLast(isStart);
            // if we were not able to find last stack action, the action have not started yet.
            if (!newestStart) {
              lookFurtherBackForTheStart();
              eventBatchEvaluationInProgress = false;
              return;
            }
            startEvent = newestStart;
            lastStackActionTimestamp = startEvent.Timestamp;
            monitoredOperationId ??= startEvent.OperationId;
          }
          // setting new fetch since to the time of the newest fetched event
          fetchSince = new Date(stackEvents[stackEvents.length - 1].Timestamp);
          // we are extending the fetch since window to avoid potentially missing events (this is based on some hanging deployments, but was never confirmed)
          fetchSince.setSeconds(fetchSince.getSeconds() - 2);
          // filter handled events and events which are older than event that denotes beginning of action
          const filteredEvents = stackEvents.filter(
            (e) => !handledEvents.has(e.EventId) && isAfterStart(e) && (isStackEvent(e) || belongsToOperation(e))
          );
          // handle new events
          for (const event of filteredEvents) {
            // cloudformation stack resource gets special treatment
            if (isStackEvent(event)) {
              const end = endOf(event);
              // the event signals that the operation is complete or failed
              if (end === 'succeeded' || end === 'failed') {
                handleProgress();
                return await finish(end, { endEvent: event });
              }
              // if we are performing update and cleanup is happening after successful update
              const cleanupStarts = startsCleanup(event);
              // When the same batch already holds the end of the cleanup, its failures can still be reported here.
              const cleanupAlreadyFinished =
                cleanupStarts &&
                filteredEvents.some((laterEvent) => isStackEvent(laterEvent) && endOf(laterEvent) === 'succeeded');
              if (cleanupStarts && end === 'cleanup-started' && !cleanupAlreadyFinished) {
                handleProgress();
                return await finish(end, { endEvent: event });
              }
              if (cleanupStarts) startCleanup();
            } else {
              handleResourceEvent(event, { live: true });
            }
            handledEvents.add(event.EventId);
          }
          handleProgress();
          // additional checking for stack status
          // if we somehow missed a cloudformation event signaling stack operation end, then operation might be hanging
          if (endByStatus) return await finish(endByStatus, { stackStatus, stackStatusReason });
          const earlyFailureMessage = getEarlyStartupFailureMessage();
          if (earlyFailureMessage) {
            cleanupMonitoring();
            // CloudFormation keeps waiting for a container that starts and exits, for up to three hours, and holds the
            // stack for that long. An update that rolls back is cancelled here, so the rollback this failure reports
            // starts now, as the deletion of a failed first deploy does (`deleteArtifactStoreOfFailedFirstDeploy`).
            if (cfStackAction === 'update' && this.rollsBackOnFailure) {
              await awsSdkManager.cloudFormation.cancelUpdate(this.#stackName).catch((error) => {
                tuiManager.debug(`Could not cancel the failing update: ${error}`);
              });
            }
            return reject(
              new ExpectedError(
                'STACK',
                `Stack action ${this.stackActionType} failed.\n\n  1. ${earlyFailureMessage}`,
                cfStackAction === 'create' || cfStackAction === 'update'
                  ? getHintsAfterStackFailureOperation({
                      cfStackAction,
                      stackId,
                      rolledBack: this.rollsBackOnFailure,
                      isFirstDeploy: this.isFirstDeploy,
                      stillRunning: true
                    })
                  : undefined,
                { stackOperationStillRunning: true }
              )
            );
          }
          const leftToBackground = await pendingDeletesLeftToBackground();
          if (leftToBackground) return finishDeleteInBackground(leftToBackground);

          // Check if we should show the cancel banner (ECS task failed)
          showCancelBannerIfNeeded(resolve);
        } catch (err) {
          cleanupMonitoring();
          reject(
            new ExpectedError('STACK_MONITORING', `Error occurred while monitoring stack: ${err}`, [
              `You can monitor the process in console ${consoleLinks.stackUrl(
                globalStateManager.region,
                stackId,
                'events'
              )}.`
            ])
          );
        }
        eventBatchEvaluationInProgress = false;
      }, EVENT_POLLING_INTERVAL_MS);
    });
    cleanupMonitoring();
    return result;
  };

  #reactToEvent = ({ stackEvent }: { stackEvent: MonitoredStackEvent }) => {
    if (isEcsServiceCreateOrUpdateCloudformationEvent(stackEvent)) {
      const stpParentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
        cfLogicalName: stackEvent.LogicalResourceId
      });
      // CloudFormation reports "in progress" more than once for one resource.
      this.#ecsDeploymentStatusPoller[stackEvent.LogicalResourceId]?.stopPolling();
      this.#ecsDeploymentStatusPoller[stackEvent.LogicalResourceId] = new EcsServiceDeploymentStatusPoller({
        ecsServiceArn: stackEvent.PhysicalResourceId,
        pollerPrintName: stpParentResourceName,
        // time of event minus 10 seconds
        inspectDeploymentsCreatedAfterDate: new Date(new Date(stackEvent.Timestamp).getTime() - 10000),
        ecs: awsSdkManager.ecs,
        observability: awsSdkManager.observability,
        printer: awsSdkManager.printer,
        region: awsSdkManager.region
      });
    }
    // Monitor Lambda alias provisioned concurrency configuration
    if (isLambdaAliasProvisionedConcurrencyEvent(stackEvent) && stackEvent.PhysicalResourceId) {
      // Physical resource ID is the alias ARN: arn:aws:lambda:region:account:function:function-name:alias-name
      const arnParts = stackEvent.PhysicalResourceId.split(':');
      if (arnParts.length >= 8) {
        const functionName = arnParts[6];
        const aliasName = arnParts[7];
        const stpParentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
          cfLogicalName: stackEvent.LogicalResourceId
        });
        // Derive log group name from function name
        const logGroupName = `/aws/lambda/${functionName}`;
        this.#lambdaProvisionedConcurrencyPoller[stackEvent.LogicalResourceId]?.stopPolling();
        this.#lambdaProvisionedConcurrencyPoller[stackEvent.LogicalResourceId] = new LambdaProvisionedConcurrencyPoller(
          {
            functionName,
            aliasName,
            pollerPrintName: stpParentResourceName,
            lambda: awsSdkManager.lambda,
            observability: awsSdkManager.observability,
            printer: awsSdkManager.printer,
            region: awsSdkManager.region,
            logGroupName
          }
        );
      }
    }
  };

  #isCloudformationStackEvent = ({ stackEvent }: { stackEvent: StackEvent }) => {
    return (
      stackEvent.ResourceType === 'AWS::CloudFormation::Stack' && stackEvent.StackName === stackEvent.LogicalResourceId
    );
  };

  #stackStatusSignalsStackOperationStart = ({
    stackStatus,
    cfStackAction
  }: {
    stackStatus: StackStatus;
    cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  }) => {
    return (
      (cfStackAction === 'create' && stackStatus === StackStatus.CREATE_IN_PROGRESS) ||
      (cfStackAction === 'update' && stackStatus === StackStatus.UPDATE_IN_PROGRESS) ||
      // @todo - this is just workaround because sometimes we don't get UPDATE_IN_PROGRESS event for some reason
      // (cfStackAction === 'update' && stackStatus === StackStatus.UPDATE_COMPLETE_CLEANUP_IN_PROGRESS) ||
      // I believe this problem was solved (it was related to Matus' retarded computer which had un-synced clock multiple minutes) - fixed by syncing clocks with AWS
      (cfStackAction === 'delete' && stackStatus === StackStatus.DELETE_IN_PROGRESS) ||
      (cfStackAction === 'rollback' &&
        (stackStatus === StackStatus.UPDATE_ROLLBACK_IN_PROGRESS ||
          stackStatus === StackStatus.ROLLBACK_IN_PROGRESS ||
          stackStatus === StackStatus.DELETE_IN_PROGRESS))
    );
  };

  #stackStatusSignalsStackOperationSuccess = ({
    stackStatus,
    cfStackAction
  }: {
    stackStatus: StackStatus;
    cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  }) => {
    return (
      (cfStackAction === 'create' && stackStatus === StackStatus.CREATE_COMPLETE) ||
      (cfStackAction === 'update' && stackStatus === StackStatus.UPDATE_COMPLETE) ||
      (cfStackAction === 'delete' && stackStatus === StackStatus.DELETE_COMPLETE) ||
      (cfStackAction === 'rollback' &&
        (stackStatus === StackStatus.UPDATE_ROLLBACK_COMPLETE ||
          stackStatus === StackStatus.DELETE_COMPLETE ||
          stackStatus === StackStatus.ROLLBACK_COMPLETE ||
          stackStatus === StackStatus.UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS))
    );
  };

  #stackStatusSignalsStackOperationFailure = ({
    stackStatus,
    cfStackAction
  }: {
    stackStatus: StackStatus;
    cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  }) => {
    return (
      // A failed creation ends in CREATE_FAILED without rollback, is deleted with `OnFailure: DELETE`, and is rolled
      // back by CloudFormation's own default.
      (cfStackAction === 'create' &&
        (stackStatus === StackStatus.CREATE_FAILED ||
          stackStatus === StackStatus.DELETE_IN_PROGRESS ||
          stackStatus === StackStatus.ROLLBACK_IN_PROGRESS ||
          stackStatus === StackStatus.ROLLBACK_COMPLETE ||
          stackStatus === StackStatus.ROLLBACK_FAILED)) ||
      // A failed update stays in UPDATE_FAILED, or rolls back. The rollback's start can be missed (it can take
      // seconds), so the statuses it ends in say the same.
      (cfStackAction === 'update' &&
        (stackStatus === StackStatus.UPDATE_FAILED ||
          stackStatus === StackStatus.UPDATE_ROLLBACK_IN_PROGRESS ||
          stackStatus === StackStatus.UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS ||
          stackStatus === StackStatus.UPDATE_ROLLBACK_COMPLETE ||
          stackStatus === StackStatus.UPDATE_ROLLBACK_FAILED)) ||
      (cfStackAction === 'delete' && stackStatus === StackStatus.DELETE_FAILED) ||
      // CloudFormation cancels a delete it cannot do (for example when another stack imports one of the stack's
      // outputs): the stack returns to its previous status with every resource in place.
      (cfStackAction === 'delete' && !!stackStatus && !stackStatus.startsWith('DELETE_')) ||
      (cfStackAction === 'rollback' &&
        (stackStatus === StackStatus.UPDATE_ROLLBACK_FAILED ||
          stackStatus === StackStatus.ROLLBACK_FAILED ||
          stackStatus === StackStatus.DELETE_FAILED))
    );
  };

  #handleFailedEvents = async ({
    // cfStackOperation,
    potentialErrorCausingEvents
  }: {
    // cfStackOperation: 'create' | 'update' | 'remove';
    potentialErrorCausingEvents: { [logicalResourceId: string]: FailureEvent };
  }): Promise<{ errorMessage: string; hints?: string[] }[]> => {
    // not all off the error events are relevant
    // we filter out those which are relevant for the user
    const relevantErrorEvents = Object.values(potentialErrorCausingEvents).filter((event) => !isCancellation(event));
    const handled = await Promise.all(
      relevantErrorEvents.map(async (event) => {
        if (isPreDeploymentValidationFailure(event) && event.OperationId) {
          const validationErrors = await awsSdkManager.cloudFormation
            .getValidationErrors({ stackName: event.StackId ?? this.#stackName, operationId: event.OperationId })
            .catch((error) => {
              tuiManager.debug(`Could not fetch the validation errors: ${error}`);
              return [];
            });
          if (validationErrors.length) return formatPreDeploymentValidationErrors(validationErrors);
        }
        const failedEvent = {
          ...event,
          ResourceStatusReason: requireAwsField(event.ResourceStatusReason, 'ResourceStatusReason')
        };
        const handler = cfFailedEventHandlers.find(({ eventMatchFunction }) => eventMatchFunction(failedEvent));
        if (!handler) throw new Error(`No handler matches the failed event of ${failedEvent.LogicalResourceId}.`);
        return [
          await handler.handlerFunction(failedEvent, {
            ecsDeploymentStatusPollers: this.#ecsDeploymentStatusPoller,
            lambdaProvisionedConcurrencyPollers: this.#lambdaProvisionedConcurrencyPoller
          })
        ];
      })
    );
    return handled.flat();
  };

  /** The resources a stack operation is known to touch before it starts. */
  #plannedStackResources = ({
    cfStackAction,
    createdTemplate,
    updatedTemplate,
    changeLists
  }: {
    cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
    createdTemplate: CloudFormationTemplate;
    updatedTemplate: CloudFormationTemplate;
    changeLists: { created: string[]; updated: string[]; deleted: string[] };
  }): PlannedStackResource[] => {
    if (cfStackAction === 'create') {
      return Object.entries(createdTemplate.Resources ?? {}).map(([logicalId, resource]) => ({
        logicalId,
        type: resource.Type,
        action: 'CREATE'
      }));
    }
    if (cfStackAction === 'delete' || cfStackAction === 'rollback') {
      // A rollback's action per resource is known only from its events.
      return this.existingStackResources.map(({ LogicalResourceId, ResourceType }) => ({
        logicalId: requireAwsField(LogicalResourceId, 'LogicalResourceId'),
        ...(ResourceType && { type: ResourceType }),
        action: cfStackAction === 'delete' ? 'DELETE' : 'UPDATE'
      }));
    }
    const typeOf = (logicalId: string) =>
      (updatedTemplate.Resources?.[logicalId] ?? templateManager.oldTemplate?.Resources?.[logicalId])?.Type;
    return (
      [
        ['CREATE', changeLists.created],
        ['UPDATE', changeLists.updated],
        ['DELETE', changeLists.deleted]
      ] as const
    ).flatMap(([action, logicalIds]) =>
      logicalIds.map((logicalId) => {
        const type = typeOf(logicalId);
        return { logicalId, action, ...(type && { type }) };
      })
    );
  };

  /**
   * The configuration resource each AWS resource belongs to, by logical ID. Resources the stack keeps for itself (its
   * shared resources and the configuration's raw CloudFormation) have none. A delete knows the deployed stack only.
   */
  #resourceOwners = (): ((logicalId: string) => string | undefined) => {
    const owners = new Map<string, string>();
    const stackOwned = new Set([PARENT_IDENTIFIER_SHARED_GLOBAL, PARENT_IDENTIFIER_CUSTOM_CF]);
    for (const resources of [
      deployedStackOverviewManager.stackInfoMap?.resources,
      calculatedStackOverviewManager.stackInfoMap?.resources
    ]) {
      for (const [name, resource] of Object.entries(resources ?? {})) {
        if (stackOwned.has(name)) continue;
        for (const logicalId of Object.keys(getCloudformationChildResources({ resource }) ?? {})) {
          owners.set(logicalId, name);
        }
      }
    }
    return (logicalId) => owners.get(logicalId);
  };

  #getDetailOfSelectedResources = (resources: StackResourceSummary[]): Promise<EnrichedStackResourceInfo[]> => {
    return Promise.all(
      resources.map(async (resource) => {
        const physicalId = resource.PhysicalResourceId;
        // A resource CloudFormation has not created yet has no physical ID, and no details to read.
        if (!physicalId) return resource;
        try {
          if (
            resource.ResourceType === 'AWS::ECS::Service' ||
            resource.ResourceType === 'Stacktape::ECSBlueGreenV1::Service'
          ) {
            const ecsService = await awsSdkManager.ecs.getService({
              serviceArn: physicalId
            });
            if (!ecsService) {
              return {
                ...resource,
                ecsService: undefined,
                ecsServiceTaskDefinition: {},
                ecsServiceTaskDefinitionTags: []
              };
            }
            const taskDefinitionInUse =
              ecsService.deployments?.find(
                ({ status, rolloutState }) => status === 'PRIMARY' && rolloutState !== DeploymentRolloutState.FAILED
              )?.taskDefinition ||
              ecsService.deployments
                ?.filter(
                  ({ status, rolloutState }) => status === 'ACTIVE' && rolloutState !== DeploymentRolloutState.FAILED
                )
                ?.sort(
                  ({ createdAt: ca1 }, { createdAt: ca2 }) =>
                    new Date(ca2 ?? Number.NaN).getTime() - new Date(ca1 ?? Number.NaN).getTime()
                )
                ?.at(0)?.taskDefinition ||
              ecsService.taskSets?.find(({ status }) => status === 'PRIMARY')?.taskDefinition;

            const { tags = [], taskDefinition = {} } = taskDefinitionInUse
              ? await awsSdkManager.ecs.getTaskDefinition({
                  ecsTaskDefinitionFamily: taskDefinitionInUse
                })
              : {};
            return {
              ...resource,
              ecsService,
              ecsServiceTaskDefinition: taskDefinition,
              ecsServiceTaskDefinitionTags: tags
            };
          }
          if (resource.ResourceType === 'AWS::Lambda::Function') {
            return { ...resource, ...(await this.#getFunctionTags(physicalId)) };
          }
          if (resource.ResourceType === 'AWS::AutoScaling::AutoScalingGroup') {
            const asgDetail = await awsSdkManager.autoScaling.getGroup({
              name: physicalId
            });
            return { ...resource, asgDetail };
          }
          if (resource.ResourceType === 'AWS::RDS::DBInstance') {
            const rdsInstanceDetail = await awsSdkManager.rds.getInstance({
              identifier: physicalId
            });
            return { ...resource, rdsInstanceDetail };
          }
          if (resource.ResourceType === 'AWS::RDS::DBCluster') {
            const auroraClusterDetail = await awsSdkManager.rds.getCluster({
              identifier: physicalId
            });
            return { ...resource, auroraClusterDetail };
          }
          return resource;
        } catch (error) {
          tuiManager.debug(
            `[STP_DEBUG] Unable to enrich resource details for ${resource.LogicalResourceId} (${resource.ResourceType}): ${error}`
          );
          return resource;
        }
      })
    );
  };

  /**
   * The tags say which code and layers a function runs. When they cannot be read, the function gets the tags of an
   * interrupted update, so every reader treats its code and layers as unknown and deploys them again.
   */
  #getFunctionTags = async (functionName: string): Promise<Pick<EnrichedStackResourceInfo, 'tags' | 'tagsUnknown'>> => {
    try {
      const tags = await awsSdkManager.lambda.getFunctionTags({
        lambdaResourceName: functionName,
        lambdaArn: arns.lambdaFromFullName({
          accountId: globalStateManager.targetAwsAccountId,
          region: globalStateManager.region,
          lambdaAwsName: functionName
        })
      });
      return { tags: Object.entries(tags).map(([key, value]) => ({ key, value })) };
    } catch (error) {
      // Deleted outside CloudFormation: it runs no code.
      const reason = error instanceof CliError ? error.cause : error;
      if (reason instanceof Error && reason.name === 'ResourceNotFoundException') return {};
      tuiManager.debug(`[STP_DEBUG] Unable to read the tags of function ${functionName}: ${error}`);
      return {
        tags: [tagNames.codeDigest(), tagNames.artifactDigest(), tagNames.sharedLayers()].map((key) => ({
          key,
          value: 'updating'
        })),
        tagsUnknown: true
      };
    }
  };

  /**
   * A deploy finishes when CloudFormation starts deleting old resources (see `monitorStack`), so a deletion that fails
   * after that is reported by the next command that modifies the stack. Best effort: it never fails the command.
   */
  #getFailedCleanupDeletionsOfLastUpdate = async (stackDetails: StackDetails | undefined) => {
    if (stackDetails?.StackStatus !== StackStatus.UPDATE_COMPLETE || !stackDetails.LastUpdatedTime) return [];
    const updateStart = new Date(stackDetails.LastUpdatedTime.getTime() - 1000);
    return awsSdkManager.cloudFormation
      .getEvents(stackDetails.StackId ?? this.#stackName, updateStart)
      .then(findFailedCleanupDeletions)
      .catch(() => []);
  };

  #getUnreportedFailedCleanupDeletionsOfLastUpdate = async (
    stackDetails: StackDetails | undefined
  ): Promise<MonitoredStackEvent[]> =>
    takeUnreportedCleanupFailures({
      failures: await this.#getFailedCleanupDeletionsOfLastUpdate(stackDetails),
      deploymentBucketName: this.existingStackResources.find(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.deploymentBucket()
      )?.PhysicalResourceId
    });

  #withoutResourcesBeingCleanedUp = (resources: StackResourceSummary[]) => {
    const removedResources = this.#resourcesRemovedByUpdate;
    if (!removedResources) return resources;
    return resources.filter(({ LogicalResourceId }) => !(LogicalResourceId && removedResources.has(LogicalResourceId)));
  };

  #filterNonExistentResources = (resources: StackResourceSummary[]) => {
    return resources.filter((resource) => {
      const resourceExists =
        resource.ResourceStatus !== ResourceStatus.DELETE_COMPLETE &&
        resource.ResourceStatus !== ResourceStatus.CREATE_FAILED;
      return resourceExists;
    });
  };
}

export const stackManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new StackManager());
