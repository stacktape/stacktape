import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import type { DeployPriceV1 } from '@domain-services/price-estimate/deploy-price';
import { holdStackLock, releaseHeldStackLock } from '@domain-services/stack-operation-lock';
import { templateManager } from '@domain-services/template-manager';
import {
  type StackOperationKind,
  featuresOfTemplate,
  findDeployedInternalWorkflows,
  getDeployedSettingsRevision,
  isStageForced,
  reconcileStage,
  settingsRevisionOfTemplate,
  STAGE_FORCE_ENV,
  stageForceHint
} from '@domain-services/stacktape-features/reconcile';
import {
  activateStageSettings,
  ensureStageWriteGate,
  forgetStageDeleteMarker,
  keepStateOfReleaseInEffect,
  markStageReconciledForDelete,
  prepareStageRecords,
  readStageSettingsRecord,
  recordStageTypeAfterUpdate,
  removeStageRecordsBeforeDelete,
  removeStageWriteGate,
  stageStateBackupStore,
  stageStateStore,
  wasStageReconciledForDelete,
  writeStageSettings
} from '@domain-services/stacktape-features/stage-records';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import { type StacktapeFeature, STAGE_RUNTIME_ENV } from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { globalStateManager } from '@application-services/global-state-manager';

/**
 * What deploy, rollback, `cf:rollback`, `dev` and delete do for the features that act inside a stack (sleep, database
 * auto-resize, spend protection). All of it does nothing, and calls nothing, for a stack without such a feature.
 *
 * The order inside an operation:
 *
 * 1. `reconcileStageBeforeOperation`: before anything changes. Each feature brings back what it changed at run time.
 * 2. `endInternalWorkflowRuns`: just before the stack changes, for the workflows the operation deletes or replaces.
 * 3. `nameStageReleaseBeforeUpdate`: before CloudFormation gets the template. From here on the functions of the new
 *    release are the ones in effect, and the functions of the old one change nothing.
 * 4. `settleStageAfterUpdate`: after CloudFormation finished. A failed update that rolled back puts the old release
 *    back in effect.
 */

/** Whether the reconcile of this command succeeded. Only then may the command remove an internal workflow. */
let stageReconciled = false;
/** What the stack had when this command started. */
let before: { settingsRevision: string | undefined; hasFeature: boolean } | undefined;
/** The settings revision of the release this command puts in effect: `undefined` for a release without a feature. */
let after: { settingsRevision: string | undefined } | undefined;
/** `dev` takes the lease only for the update, not for the session. */
let heldForDevUpdate = false;
/** When this command began to reconcile. It has held the stack's lease at least since then. */
let reconcileBeganAt: number | undefined;
/** What this command does to the stack, as it told the reconcile. */
let operationKind: StackOperationKind | undefined;

const bucket = () => deploymentArtifactManager.deploymentBucketName;
const deployedStackId = () => stackManager.existingStackDetails?.StackId;

/**
 * Runs the feature reconcilers under the stack's lease. Deploy, rollback and delete hold the lease from their start;
 * `dev` and `cf:rollback` take it here, and only when the stack has a feature.
 */
export const reconcileStageBeforeOperation = async ({
  operation,
  featuresAfterOperation,
  releaseAfterOperation,
  keptByStackDelete
}: {
  operation: StackOperationKind;
  /** The features the stack has once the operation is done: none for a delete. */
  featuresAfterOperation: StacktapeFeature[];
  /**
   * The release in effect once the operation is done: `config` for the config a deploy or `dev` update puts in place,
   * or the template a rollback restores. Without it, a feature cannot leave a failure for that release to finish.
   */
  releaseAfterOperation?: 'config' | Pick<CloudFormationTemplate, 'Resources'>;
  /** A delete: the resources CloudFormation keeps (`StageReconcilerContext.keptByStackDelete`). */
  keptByStackDelete?: (logicalId: string) => boolean;
}) => {
  const { stackName } = globalStateManager.targetStack;
  const { region } = globalStateManager;
  const bucketName = bucket();
  const deployed = deployedStackOverviewManager.stackInfoMap;
  const settingsRevision = getDeployedSettingsRevision(deployed);
  before = {
    settingsRevision,
    hasFeature: Boolean(settingsRevision) || findDeployedInternalWorkflows(deployed).length > 0
  };
  const leased = leasedStores({ bucketName, operation });
  operationKind = operation;
  reconcileBeganAt = performance.now();
  await reconcileStage({
    operation,
    featuresAfterOperation,
    deployedStackInfoMap: deployed,
    stack: { stackName, region, accountId: globalStateManager.targetAwsAccount.awsAccountId },
    // The lease is taken the first time something reads the state, which only happens for a stack with a feature.
    stateStore: leased(stageStateStore(bucketName)),
    backupStore: leased(stageStateBackupStore(bucketName)),
    readSettings: (revision) => readStageSettingsRecord({ bucketName, revision }),
    readSettingsAfterOperation: async () => {
      if (releaseAfterOperation === 'config') return configManager.stageSettings;
      const revision = releaseAfterOperation && settingsRevisionOfTemplate(releaseAfterOperation);
      return revision ? readStageSettingsRecord({ bucketName, revision }) : undefined;
    },
    bucketExists: () => awsSdkManager.s3.bucketExists({ bucketName }),
    bucketName: `the stack's deployment bucket (${bucketName})`,
    reconciledForDelete: () => wasStageReconciledForDelete({ bucketName, stackId: deployedStackId() }),
    forgetDeleteMarker: () => forgetStageDeleteMarker({ bucketName }),
    info: (message) => tuiManager.info(message),
    warn: (message) => tuiManager.warn(message),
    keptByStackDelete
  });
  stageReconciled = true;
};

const leasedStores = ({ bucketName, operation }: { bucketName: string; operation: StackOperationKind }) => {
  let leased: Promise<boolean> | undefined;
  /** False when the bucket is gone: a delete that failed half-way removed it, and with it every record. */
  const lease = () =>
    (leased ??= (async () => {
      if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return false;
      const lock = await holdStackLock({ bucketName, operation: operation === 'dev' ? 'deploy' : operation });
      heldForDevUpdate = operation === 'dev';
      await lock.confirm();
      return true;
    })());
  return (store: RecordStore): RecordStore => ({
    create: async (body) => ((await lease()) ? store.create(body) : ('conflict' as const)),
    read: async () => ((await lease()) ? store.read() : undefined),
    replace: async (body, etag) => ((await lease()) ? store.replace(body, etag) : ('conflict' as const))
  });
};

/** The features of the config being deployed. */
export const featuresOfConfig = (): StacktapeFeature[] =>
  configManager.stacktapeFeatures.map(({ definition }) => definition.feature);

/** The features of the release a rollback restores. */
export const featuresOfRelease = (template: Pick<CloudFormationTemplate, 'Resources'>) => featuresOfTemplate(template);

/**
 * Before CloudFormation gets a template: makes the release it deploys the one in effect.
 *
 * For a release with a feature it writes the settings record (a deploy; a rollback's record is still there), creates
 * the state record of a stack that gets its first feature, names the release in the state record, and puts the write
 * gate on the bucket. All of that under the stack's lease, which the command holds.
 *
 * `rollbackTo` is the template a rollback restores. Without it, the release is the config being deployed.
 */
export const nameStageReleaseBeforeUpdate = async ({
  rollbackTo,
  price
}: {
  rollbackTo?: Pick<CloudFormationTemplate, 'Resources'>;
  /** The deploy's price estimate, for the notices that name a price. */
  price?: DeployPriceV1;
} = {}) => {
  const settings = rollbackTo ? undefined : configManager.stageSettings;
  const settingsRevision = rollbackTo ? settingsRevisionOfTemplate(rollbackTo) : settings?.revision;
  after = { settingsRevision };
  if (!settingsRevision) return;
  const bucketName = bucket();
  if (settings) await writeStageSettings({ bucketName, settings });
  await prepareStageRecords({ bucketName, settingsRevision, firstFeature: !before?.hasFeature });
  await ensureStageWriteGate({ bucketName, region: globalStateManager.region });
  if (settings) printDeployNotices(price);
};

/** One line per feature that has something to say on a deploy, for example what spend protection itself costs. */
const printDeployNotices = (price: DeployPriceV1 | undefined) => {
  const context = { config: configManager, stack: calculatedStackOverviewManager.context };
  const features = configManager.stacktapeFeatures;
  const featureSettings = Object.fromEntries(
    features.map(({ definition, settings }) => [definition.feature, settings])
  ) as Partial<Record<StacktapeFeature, Record<string, unknown>>>;
  const deployedFeatures = findDeployedInternalWorkflows(deployedStackOverviewManager.stackInfoMap).map(
    ({ feature }) => feature as StacktapeFeature
  );
  for (const { definition, settings } of features) {
    const notice = definition.deployNotice?.({
      settings,
      context,
      template: templateManager.getTemplate(),
      price,
      featureSettings,
      deployedFeatures
    });
    if (notice) tuiManager.info(notice);
  }
};

/**
 * After CloudFormation finished, or failed and rolled back.
 *
 * - Succeeded, and the release has no feature although the stack had one: nothing is in effect, and the bucket no
 *   longer refuses older Stacktape versions.
 * - Rolled back: the release from before the command is in effect again. Without this, the functions of that release
 *   would find another release named in the state record and do nothing until the next deploy.
 * - The stage's production mark, and the first entry of `sleep`: see `recordStageTypeAfterUpdate`.
 *
 * It never fails the command: a deploy that worked stays a deploy that worked. What it could not do, the next command
 * does when it reconciles.
 */
export const settleStageAfterUpdate = async ({ rolledBack }: { rolledBack: boolean }) => {
  if (!before || !after || (!before.hasFeature && !after.settingsRevision)) return;
  const bucketName = bucket();
  const inEffect = rolledBack ? before.settingsRevision : after.settingsRevision;
  const deployed = !rolledBack && (operationKind === 'deploy' || operationKind === 'dev');
  // The mark comes first. When a rollback cannot write it, the release it brought back is not named here, so after
  // `stacktape rollback` the stage check pauses on the mismatch instead of acting on restored settings that may say
  // the stage is not production. A failed deploy restores the release the record still names: there only the warning
  // is left.
  if (!(await recordStageType({ bucketName, settingsRevision: inEffect, deployed })) && !deployed) return;
  try {
    await activateStageSettings({ bucketName, settingsRevision: inEffect });
    // The state of a feature this command removed goes only now: a deploy that rolled back keeps it.
    await keepStateOfReleaseInEffect({ bucketName, settingsRevision: inEffect });
    if (!inEffect) await removeStageWriteGate({ bucketName });
  } catch (error) {
    tuiManager.warn(
      `Could not record which release of this stage is in effect (${(error as Error)?.message ?? error}). Sleep, database resizing and spend protection may stay paused in this stage until its next deploy.`
    );
  }
};

/** The stage's production mark after an update (`recordStageTypeAfterUpdate`). Never throws; `false` if it failed. */
const recordStageType = ({
  bucketName,
  settingsRevision,
  deployed
}: {
  bucketName: string;
  settingsRevision: string | undefined;
  deployed: boolean;
}) =>
  recordStageTypeAfterUpdate({
    bucketName,
    settingsRevision,
    deployed,
    stageName: globalStateManager.targetStack.stage,
    // By the config of this command, the Console and the stage's name.
    countsAsProductionNow:
      stageTypeForAutomaticActions({
        stageName: globalStateManager.targetStack.stage,
        explicitStageType: parseStageType(configManager.config?.stackConfig?.stageType),
        consoleStageType: parseStageType(configManager.consoleStageType)
      }).type !== 'non-production',
    warn: (message) => tuiManager.warn(message)
  });

/** `dev` holds the lease for its stack update only. Releases it once the update has settled, also when it failed. */
export const releaseStageLeaseAfterDevUpdate = async () => {
  if (!heldForDevUpdate) return;
  heldForDevUpdate = false;
  await releaseHeldStackLock();
};

/**
 * Which release CloudFormation left deployed, read from the stage check's own configuration.
 *
 * - `revision`: the stage check is there and names a release.
 * - `none`: the stage check does not exist. AWS said so: this is the only answer that means "no feature".
 * - `unknown`: the read failed (throttled, refused, a network error), or the function is there without a release.
 *   Nothing may be concluded from it.
 */
export const releaseLeftDeployed = async (
  readEnvironment: () => Promise<Record<string, string> | null>
): Promise<{ kind: 'revision'; settingsRevision: string } | { kind: 'none' } | { kind: 'unknown'; reason: string }> => {
  let environment: Record<string, string> | null;
  try {
    environment = await readEnvironment();
  } catch (error) {
    return { kind: 'unknown', reason: (error as { name?: string })?.name ?? 'Error' };
  }
  if (environment === null) return { kind: 'none' };
  const settingsRevision = environment[STAGE_RUNTIME_ENV.settingsRevision];
  return settingsRevision
    ? { kind: 'revision', settingsRevision }
    : { kind: 'unknown', reason: 'the stage check names no release' };
};

/**
 * After `cf:rollback` brought a failed stack back to its last good release: names that release in the state record.
 * Only a confirmed answer changes anything. When the read fails, the record and the bucket's guard stay as they are:
 * taking a failed read for "the feature is gone" would switch off the guard of a stage that may be asleep.
 */
export const settleStageAfterCloudFormationRollback = async () => {
  if (!before?.hasFeature) return;
  const bucketName = bucket();
  const left = await releaseLeftDeployed(() =>
    awsSdkManager.lambda.getFunctionEnvironmentIfExists({
      lambdaResourceName: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, globalStateManager.targetStack.stackName)
    })
  );
  try {
    if (left.kind === 'unknown') throw new Error(`the deployed release could not be read: ${left.reason}`);
    if (left.kind === 'revision') {
      // The mark first, as after an update: without it the release stays unnamed and the stage paused.
      if (!(await recordStageType({ bucketName, settingsRevision: left.settingsRevision, deployed: false }))) return;
      await activateStageSettings({ bucketName, settingsRevision: left.settingsRevision });
      await keepStateOfReleaseInEffect({ bucketName, settingsRevision: left.settingsRevision });
      await ensureStageWriteGate({ bucketName, region: globalStateManager.region });
    } else {
      await activateStageSettings({ bucketName, settingsRevision: undefined });
      await keepStateOfReleaseInEffect({ bucketName, settingsRevision: undefined });
      await removeStageWriteGate({ bucketName });
    }
  } catch (error) {
    tuiManager.warn(
      `Could not record which release of this stage is in effect (${(error as Error)?.message ?? error}). Sleep, database resizing and spend protection may stay paused in this stage until its next deploy.`
    );
  }
};

/**
 * Once CloudFormation has accepted a stack delete, before the rest of the deployment bucket is emptied. The records
 * stay until then: a delete that stops earlier leaves a stage whose features still know what they changed (a sleeping
 * stage is only partly woken before a delete). The state record goes first: see `removeStageRecordsBeforeDelete`.
 *
 * A marker is left before the records go. If this delete stops before the stack is gone, the next command finds a
 * stack with a feature and no record, and the marker tells it why.
 */
export const removeStageRecordsBeforeStackDelete = async () => {
  if (!before?.hasFeature) return;
  const bucketName = bucket();
  if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return;
  const stackId = deployedStackId();
  if (stackId) await markStageReconciledForDelete({ bucketName, stackId });
  await removeStageWriteGate({ bucketName });
  await removeStageRecordsBeforeDelete({ bucketName });
};

export type InternalWorkflowEnded = { stpResourceName: string; functionName: string };

/** Runs are listed and stopped a page at a time, until a listing comes back empty. */
const STOP_ROUNDS = 20;
const RUNS_PER_PAGE = 50;
/**
 * How long after a command took the stack's lease a run may still appear that the stage check started. The check
 * looks at the lease right before it starts a run, and its start request gives up after 8 seconds, twice at most.
 */
export const RUN_START_DRAIN_MS = 20_000;

/** How long a command still has to wait before every run the stage check could have started is visible. */
export const runStartDrainLeftMs = ({ leaseHeldForMs }: { leaseHeldForMs: number }) =>
  Math.max(0, RUN_START_DRAIN_MS - leaseHeldForMs);

/**
 * Stops the runs in progress of one workflow and returns how many are left when it gives up: zero when all ended.
 *
 * A run that ended meanwhile cannot be stopped, and neither can one behind a throttled or refused call. An error from
 * `stop` therefore says nothing. The next listing tells the two apart: the first run is gone from it, the second is
 * still there, and is tried again.
 */
export const stopRunsUntilNoneRemain = async ({
  list,
  stop,
  rounds = STOP_ROUNDS,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}: {
  /** One page of the runs that are in progress now. */
  list: () => Promise<{ DurableExecutionArn?: string }[]>;
  stop: (runArn: string) => Promise<unknown>;
  rounds?: number;
  wait?: (ms: number) => Promise<unknown>;
}): Promise<number> => {
  let remaining = 0;
  for (let round = 0; round < rounds; round++) {
    const runs = await list();
    remaining = runs.length;
    if (!remaining) return 0;
    const results = await Promise.allSettled(runs.map(({ DurableExecutionArn }) => stop(DurableExecutionArn!)));
    if (results.some(({ status }) => status === 'rejected')) await wait(Math.min(5000, 500 * (round + 1)));
  }
  return (await list()).length;
};

/**
 * Stops the runs in progress of the internal workflows an operation deletes or replaces, and goes on only when none is
 * left. A user is asked before runs of their own workflow are ended; these runs are Stacktape's, so nobody is asked.
 * That is safe only after the reconcile: it has brought back what the runs were changing, and it moved the generation,
 * so a run does nothing more.
 *
 * A run that is left going would lose its role when CloudFormation removes the workflow, and fail later in the middle
 * of whatever it was waiting to do. So the command stops when runs remain, unless the user set `STAGE_FORCE_ENV`.
 */
export const endInternalWorkflowRuns = async (workflows: InternalWorkflowEnded[]) => {
  if (!workflows.length) return;
  if (!stageReconciled) {
    throw new CliError({
      category: 'CLI',
      code: 'STAGE_NOT_RECONCILED',
      message: `This command would remove ${workflows.map(({ stpResourceName }) => stpResourceName).join(', ')} without first bringing back what it changed in the stage.`,
      hints: 'This is a bug in Stacktape. Please report it.'
    });
  }
  // The stage check starts nothing while this command holds the lease. A run it started just before that is on its
  // way for a few seconds more: wait until it would show up, so that the listing below sees it and stops it.
  const drainMs = runStartDrainLeftMs({
    leaseHeldForMs: reconcileBeganAt === undefined ? 0 : performance.now() - reconcileBeganAt
  });
  if (drainMs) await new Promise((resolve) => setTimeout(resolve, drainMs));
  await Promise.all(
    workflows.map(async ({ stpResourceName, functionName }) => {
      const remaining = await stopRunsUntilNoneRemain({
        list: () => awsSdkManager.lambda.listOpenDurableExecutions({ functionName, maxItems: RUNS_PER_PAGE }),
        stop: (runArn) =>
          awsSdkManager.durableExecutions.stop({ runArn, reason: 'Stacktape is removing this workflow.' })
      });
      if (!remaining) return;
      refuseRunsLeftGoing({
        remaining,
        stpResourceName,
        stackName: globalStateManager.targetStack.stackName,
        warn: (message) => tuiManager.warn(message)
      });
    })
  );
};

/** Runs of an internal workflow that could not be stopped stop the command, unless the user set `STAGE_FORCE_ENV`. */
export const refuseRunsLeftGoing = ({
  remaining,
  stpResourceName,
  stackName,
  warn,
  force = isStageForced(stackName)
}: {
  remaining: number;
  stpResourceName: string;
  stackName: string;
  warn: (message: string) => void;
  force?: boolean;
}) => {
  const runs = `${remaining} ${remaining === 1 ? 'run' : 'runs'} of ${stpResourceName} could not be stopped.`;
  const risk =
    'A run left going changes nothing more, because the reconcile moved the stage on, and fails once its workflow is removed.';
  if (force) {
    warn(`${runs} ${risk} ${STAGE_FORCE_ENV} is set, so the command goes on.`);
    return;
  }
  throw new CliError({
    category: 'STACK',
    code: 'STAGE_RUNS_NOT_STOPPED',
    message: `${runs} The command stopped before it removed the workflow.`,
    hints: ['Run the command again in a minute.', stageForceHint({ stackName, risk })]
  });
};
