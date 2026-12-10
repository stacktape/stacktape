import { setTimeout as sleep } from 'node:timers/promises';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { deployedTemplateUsesSharedNetwork } from '@domain-services/shared-network';
import {
  findDeployedInternalWorkflows,
  getDeployedSettingsRevision
} from '@domain-services/stacktape-features/reconcile';
import {
  readStageSettingsRecord,
  stageStateBackupStore,
  stageStateStore
} from '@domain-services/stacktape-features/stage-records';
import type { InternalRunInput } from '@helper-lambdas/stage-runtime/contracts';
import {
  type FeatureState,
  type StageProductionMark,
  readStageState,
  StageStateFormatError,
  updateFeatureState
} from '@helper-lambdas/stage-runtime/stage-state';
import {
  type PowerAction,
  type PowerRequest,
  type StagePowerSettings,
  runIdFor,
  STAGE_POWER_FEATURE,
  targetOf
} from '@helper-lambdas/stagePower/contract';
import { phaseOf, powerDataOf, sleepStopsDatabase, withAttempt, withRequest } from '@helper-lambdas/stagePower/decide';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';
import { type PricedStage, estimateDeployedStage } from './amounts';
import { type RecordProblem, type StageStatus, buildStageStatus, formatStageStatus } from './status';

/**
 * `stacktape stage sleep`, `stage wake` and `stage status`: the commands for a stage that uses `sleep`.
 *
 * Sleep and wake write the request to the stage's state record and then start a run of the `stage-power` workflow,
 * which Stacktape deployed into the stack. The request comes first so that it is not lost when the run cannot take the
 * stack's lock right away: the stage check finds it and starts another run.
 */

/** How long `stage sleep` and `stage wake` wait for the stage. A stopped database takes several minutes either way. */
const WAIT_LIMIT_MS = 45 * 60_000;
const WAIT_POLL_MS = 5000;

/**
 * What sleep, wake and status need to know about the deployed stage. Reads the deployed stack the command has already
 * loaded. `withAmounts` starts the price estimate, which only `stage` commands print.
 */
export const readPowerContext = async ({
  stage,
  region,
  withAmounts
}: {
  stage: string;
  region: string;
  withAmounts: boolean;
}) => {
  const stackInfoMap = deployedStackOverviewManager.stackInfoMap;
  const bucketName = stageBucketName();
  const [workflow] = findDeployedInternalWorkflows(stackInfoMap).filter(
    ({ feature }) => feature === STAGE_POWER_FEATURE
  );
  const revision = getDeployedSettingsRevision(stackInfoMap);
  const settings = workflow && revision ? await readStageSettingsRecord({ bucketName, revision }) : undefined;
  const power = settings?.features[STAGE_POWER_FEATURE] as StagePowerSettings | undefined;
  // Started now, read when the status is printed: the amounts never hold up a sleep or a wake.
  const priced: Promise<PricedStage | undefined> =
    power && withAmounts
      ? estimateDeployedStage({
          bucketName,
          deployedVersion: stackManager.lastVersion,
          region,
          sharedNetwork: deployedTemplateUsesSharedNetwork()
        })
      : Promise.resolve(undefined);
  return {
    stage,
    priced,
    stackName: globalStateManager.targetStack.stackName,
    store: stageStateStore(bucketName),
    // Every write of the state record is followed by a write of its copy.
    backupStore: stageStateBackupStore(bucketName),
    workflow,
    power,
    positivelyNonProduction: settings?.stageType.positivelyNonProduction ?? false
  };
};

/** `script run` does not load the deployment artifacts; the bucket's name derives from the account, region and stack. */
export const stageBucketName = () =>
  deploymentArtifactManager.deploymentBucketName ||
  awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash);

type PowerContext = Awaited<ReturnType<typeof readPowerContext>>;

const setUp = async () => {
  const { stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false,
    projectMustExist: true
  });
  return readPowerContext({ stage: stackContext.stage, region: stackContext.region, withAmounts: true });
};

const sleepNotConfigured = (stage: string) =>
  new CliError({
    category: 'INPUT',
    code: 'STAGE_SLEEP_NOT_CONFIGURED',
    message: `Stage \`${stage}\` does not use \`sleep\`, so there is nothing to put to sleep or to wake.`,
    hints:
      'Add `sleep` to `stackConfig` in the config and deploy. It is allowed only on a stage that is not production.'
  });

/**
 * The feature's entry, or why there is no readable record. A record without the entry means an awake stage.
 * `production` is the record's production mark: the stage counts as production whatever the settings say.
 */
const readFeatureState = async (
  store: PowerContext['store']
): Promise<{ state: FeatureState | undefined; production?: StageProductionMark; recordProblem?: RecordProblem }> => {
  try {
    const stored = await readStageState(store);
    if (!stored) return { state: undefined, recordProblem: 'missing' };
    return {
      state: stored.record.features[STAGE_POWER_FEATURE],
      ...(stored.record.production && { production: stored.record.production })
    };
  } catch (error) {
    if (error instanceof StageStateFormatError) return { state: undefined, recordProblem: 'unreadable' };
    throw error;
  }
};

const recordLost = (stage: string, recordProblem: RecordProblem) =>
  new CliError({
    category: 'STACK',
    code: 'STAGE_STATE_RECORD_LOST',
    message: `The record of what Stacktape changed in stage \`${stage}\` is ${recordProblem}, so Stacktape cannot tell whether the stage sleeps.`,
    hints:
      'Run `stacktape deploy` for this stage: it restores the record from its copy and wakes what the sleep stopped, or says what to do when the copy is gone too.'
  });

const status = (
  context: PowerContext,
  read: { state: FeatureState | undefined; production?: StageProductionMark; recordProblem?: RecordProblem },
  priced?: PricedStage
): StageStatus =>
  buildStageStatus({
    stage: context.stage,
    settings: context.power,
    positivelyNonProduction: context.positivelyNonProduction && !read.production,
    state: read.state,
    ...(read.recordProblem && { recordProblem: read.recordProblem }),
    priced,
    nowMs: Date.now()
  });

export const commandStageStatus = async () => {
  const context = await setUp();
  const result = status(
    context,
    context.workflow ? await readFeatureState(context.store) : { state: undefined },
    await context.priced
  );
  tuiManager.info(isAgentMode() ? JSON.stringify(result, null, 2) : formatStageStatus(result));
  return result;
};

/** Records the request, starts a run for it and waits until the stage is there. */
const changePower = async (context: PowerContext, action: PowerAction) => {
  const { stage, store, backupStore, workflow, power } = context;
  if (!workflow || !power) throw sleepNotConfigured(stage);
  const before = await readFeatureState(store);
  if (before.recordProblem) throw recordLost(stage, before.recordProblem);
  const positivelyNonProduction = context.positivelyNonProduction && !before.production;
  if (action === 'sleep' && !positivelyNonProduction) {
    throw new CliError({
      category: 'INPUT',
      code: 'STAGE_SLEEP_NOT_ALLOWED_IN_PRODUCTION',
      message: `Stage \`${stage}\` counts as production, and a production stage is never put to sleep.`,
      hints: 'If it is not production, set `stackConfig: { stageType: non-production }` and deploy.'
    });
  }
  const target = targetOf(action);
  const startedAt = Date.now();
  // First the record, then the run.
  const requested = await updateFeatureState({
    store,
    backupStore,
    feature: STAGE_POWER_FEATURE,
    update: (state) =>
      withRequest(state, {
        target,
        source: 'manual',
        awakeHours: power.awakeHours,
        stopsDatabase: sleepStopsDatabase(power),
        positivelyNonProduction,
        nowMs: startedAt
      })
  });
  const request = powerDataOf(requested).request as PowerRequest;
  const alreadyThere = phaseOf(requested) === target && !requested?.operation;
  if (!alreadyThere) {
    await updateFeatureState({
      store,
      backupStore,
      feature: STAGE_POWER_FEATURE,
      update: (state) => withAttempt(state, { request, attempt: 1, nowMs: startedAt })
    });
    // The run acts only on the stack as it is now: after a deploy, rollback or delete in between it does nothing.
    const generation = (await readStageState(store))?.record.generation;
    await awsSdkManager.durableExecutions.start({
      qualifiedFunctionArn: workflow.aliasArn,
      functionName: workflow.functionName,
      runName: runIdFor(request, 1),
      payload: JSON.stringify({
        action,
        subjectId: request.id,
        ...(generation !== undefined && { authorizedBy: { generation } })
      } satisfies InternalRunInput)
    });
    if (!isAgentMode()) {
      const hasDatabase = power.targets.some(({ kind }) => kind === 'cluster' || kind === 'instance');
      tuiManager.info(
        action === 'wake'
          ? `Waking stage ${stage}. Containers take a minute or two${hasDatabase ? ', a stopped database several minutes' : ''}.`
          : `Putting stage ${stage} to sleep.${hasDatabase ? ' Stopping a database takes several minutes.' : ''}`
      );
    }
  }

  let state = requested;
  let waitingFor: string | undefined;
  for (let waiting = !alreadyThere; waiting;) {
    await sleep(WAIT_POLL_MS);
    const read = await readFeatureState(store);
    if (read.recordProblem) throw recordLost(stage, read.recordProblem);
    state = read.state;
    const data = powerDataOf(state);
    if (data.request?.id !== request.id) {
      throw new CliError({
        category: 'STACK',
        code: 'STAGE_POWER_REQUEST_REPLACED',
        message: `Someone asked for the opposite while stage \`${stage}\` was ${action === 'wake' ? 'waking' : 'going to sleep'}, so this request was dropped.`,
        hints: 'Run `stacktape stage status` to see where the stage is now.'
      });
    }
    waiting = !(phaseOf(state) === target && !state?.operation);
    if (!waiting) break;
    // A failure of this request's run. The stage check starts another run within five minutes.
    if (state?.failure && Date.parse(state.failure.at) >= startedAt && !state.operation) {
      throw new CliError({
        category: 'STACK',
        code: 'STAGE_POWER_FAILED',
        message: `Stage \`${stage}\` did not ${action === 'wake' ? 'wake' : 'go to sleep'}: ${state.failure.message}`,
        hints: [
          'Stacktape tries again by itself within five minutes and keeps trying.',
          'Run `stacktape stage status` to see where the stage is now.'
        ]
      });
    }
    if (Date.now() - startedAt > WAIT_LIMIT_MS) {
      throw new CliError({
        category: 'STACK',
        code: 'STAGE_POWER_STILL_CHANGING',
        message: `Stage \`${stage}\` is still ${action === 'wake' ? 'waking' : 'going to sleep'} after ${Math.round(WAIT_LIMIT_MS / 60_000)} minutes.`,
        hints: 'It goes on by itself. Run `stacktape stage status` to see where it is.'
      });
    }
    const left = status(context, { state }).notThereYet.join(', ');
    if (left && left !== waitingFor && !isAgentMode()) {
      tuiManager.info(`Waiting for ${left}.`);
    }
    waitingFor = left;
  }

  return { state, alreadyThere, tookSeconds: alreadyThere ? 0 : Math.round((Date.now() - startedAt) / 1000) };
};

const change = async (action: PowerAction) => {
  const context = await setUp();
  const { state, alreadyThere, tookSeconds } = await changePower(context, action);
  const result = {
    ...status(context, { state }, await context.priced),
    tookSeconds,
    alreadyThere
  };
  tuiManager.info(isAgentMode() ? JSON.stringify(result, null, 2) : formatStageStatus(result));
  return result;
};

export const commandStageSleep = () => change('sleep');
export const commandStageWake = () => change('wake');

/**
 * Wakes the stage for another command that needs what the sleep stopped, the way `stage wake` does, and returns how long
 * it took. The command has already loaded the deployed stack.
 */
export const wakeStageForCommand = async ({ stage, region }: { stage: string; region: string }) => {
  const context = await readPowerContext({ stage, region, withAmounts: false });
  if (!context.workflow || !context.power) throw sleepNotConfigured(stage);
  return changePower(context, 'wake');
};
