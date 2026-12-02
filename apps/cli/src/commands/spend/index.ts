import { setTimeout as sleep } from 'node:timers/promises';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { productionConfirmation } from '@domain-services/durable-workflows/run-rules';
import { buildRunHistory, pendingCallbacks } from '@domain-services/durable-workflows/run-history';
import { getDeployedSettingsRevision } from '@domain-services/stacktape-features/reconcile';
import { readStageSettingsRecord, stageStateStore } from '@domain-services/stacktape-features/stage-records';
import {
  readSpendData,
  SPEND_CALLBACKS,
  type SpendCallbackResult,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop
} from '@helper-lambdas/spendStop/contract';
import { formatUsd, LEVER_DESCRIPTIONS } from '@helper-lambdas/stageCheck/checks/spend/decide';
import { METER_TITLES } from '@helper-lambdas/stageCheck/checks/spend/meters';
import { readStageState, withStageTypeInEffect } from '@helper-lambdas/stage-runtime/stage-state';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';

/**
 * `spend list|approve|reject|undo`: spend protection's alerts and stops for one stage.
 *
 * The commands read the stage's records in its deployment bucket. Each stop is carried by its own `spend-stop` run,
 * which the stage check started; approving, refusing and undoing answer that run's callback. The run reads what to act
 * on from the stage's own records and holds the stack's lease while it changes anything.
 */

type SpendArgs = StacktapeCliArgs & { stopId?: string; autoConfirmOperation?: boolean };

const notOn = (stage: string) =>
  new CliError({
    category: 'INPUT',
    code: 'SPEND_PROTECTION_NOT_ON',
    message: `Spend protection is not on for stage ${stage}.`,
    hints: 'Turn it on with `stackConfig.spendProtection` in the config and deploy.'
  });

const loadStage = async () => {
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false,
    projectMustExist: true
  });
  const { stage, region } = stackContext;
  const stackInfoMap = deployedStackOverviewManager.stackInfoMap;
  const bucketName = deploymentArtifactManager.deploymentBucketName;
  const revision = getDeployedSettingsRevision(stackInfoMap);
  const deployed = revision ? await readStageSettingsRecord({ bucketName, revision }) : undefined;
  const spend = deployed?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!deployed || !spend) throw notOn(stage);
  // The stage's production mark outweighs settings a rollback restored.
  const settings = withStageTypeInEffect(deployed, (await readStageState(stageStateStore(bucketName)))?.record);
  const readData = async (): Promise<SpendData> => {
    const stored = await readStageState(stageStateStore(bucketName));
    const data = readSpendData(stored?.record.features['spend-stop']?.data);
    if (!data) {
      throw new CliError({
        category: 'CLI',
        code: 'SPEND_PROTECTION_NEWER_FORMAT',
        message: 'The stage keeps its spend protection data in a newer format.',
        hints: 'Update Stacktape.'
      });
    }
    return data;
  };
  return { args: args as SpendArgs, stage, region, settings, spend, readData };
};

const time = (value: string | null | undefined) => (value ? `${value.slice(0, 16).replace('T', ' ')} UTC` : '');

const describeStop = (stop: SpendStop) => {
  const state =
    stop.state === 'proposed'
      ? `waits for approval until ${time(stop.expiresAt)}`
      : stop.state === 'active'
        ? `in effect since ${time(stop.startedAt)}, ends by itself at ${time(stop.expiresAt)}`
        : `ended ${time(stop.endedAt)} (${stop.endedBy ?? 'ended'})`;
  return `${stop.stopId}: ${stop.resourceName}: ${LEVER_DESCRIPTIONS[stop.lever]}. ${state}.${stop.heldBack?.messagesWaiting != null ? ` ${stop.heldBack.messagesWaiting} messages wait.` : ''}${stop.projectedUsdNotSpent != null ? ` Projection of what was not spent: ${formatUsd(stop.projectedUsdNotSpent)}.` : ''}${stop.note ? ` ${stop.note}` : ''}`;
};

export const commandSpendList = async () => {
  const { stage, settings, spend, readData } = await loadStage();
  const data = await readData();
  const stopPolicy = spend.stop ?? (settings.stageType.positivelyNonProduction ? 'automatic' : 'ask');
  const result = {
    stage,
    stopPolicy,
    stageType: settings.stageType.positivelyNonProduction ? settings.stageType.type : 'production',
    alarm: spend.alarm,
    stackUsdPerHour: data.stackUsdPerHour,
    lastWindowEnd: data.lastWindowEnd,
    events: data.events,
    stops: data.stops,
    prices: { asOf: spend.prices.asOf, source: spend.prices.source }
  };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
    return result;
  }
  const lines = [
    `Spend protection on stage ${stage}: alerts above ${spend.alarm?.timesNormal} times a resource's normal and above ${formatUsd(spend.alarm?.minimumUsdPerHour ?? 0)} an hour; stops: ${stopPolicy}.`,
    data.stackUsdPerHour === null
      ? 'No estimate yet: the check has not read a complete five-minute window.'
      : `The stack spends about ${formatUsd(data.stackUsdPerHour)} an hour on the metered resources (window ending ${time(data.lastWindowEnd)}).`
  ];
  lines.push('', data.events.length ? 'Alerts:' : 'No alerts in the last 7 days.');
  for (const event of data.events) {
    lines.push(
      `  ${event.resourceName} (${METER_TITLES[event.meter]}): about ${formatUsd(event.usdPerHourNow)} an hour since ${time(event.since)}${event.normalUsdPerHour !== null ? `, normal ${formatUsd(event.normalUsdPerHour)} an hour` : ''}${event.endedAt ? `; back under the alert level at ${time(event.endedAt)}` : ''}.`
    );
  }
  lines.push('', data.stops.length ? 'Stops:' : 'No stops in the last 7 days.');
  for (const stop of data.stops) lines.push(`  ${describeStop(stop)}`);
  tuiManager.info(lines.join('\n'));
  return result;
};

/**
 * Answers the callback the stop's own run waits on, and waits until the stage's state record shows the result.
 *
 * The run was started by the stage check; nothing here starts a run or passes input to one. Answering needs
 * `lambda:SendDurableExecutionCallbackSuccess` (or `...Failure`), and an approval names the plan the person saw, so it
 * cannot approve a different stop or one the check proposed again since.
 */
const answerStop = async ({
  callback,
  answer,
  verb,
  isAllowed,
  production
}: {
  callback: (typeof SPEND_CALLBACKS)[keyof typeof SPEND_CALLBACKS];
  answer: 'success' | 'failure';
  verb: string;
  isAllowed: (stop: SpendStop) => string | undefined;
  production?: boolean;
}) => {
  const { args, stage, region, settings, readData } = await loadStage();
  const stopId = args.stopId;
  if (!stopId) {
    throw new CliError({
      category: 'INPUT',
      code: 'SPEND_STOP_ID_MISSING',
      message: 'Name the stop: `stacktape spend list` shows their IDs.'
    });
  }
  const data = await readData();
  const stop = data.stops.find((candidate) => candidate.stopId === stopId);
  const refusal = !stop
    ? `Stage ${stage} has no stop ${stopId}.`
    : (isAllowed(stop) ??
      (!stop.runArn || stop.awaiting !== callback
        ? `The run that carries this stop does not wait for this answer yet. Try again in a few minutes.`
        : undefined));
  if (refusal || !stop?.runArn) {
    throw new CliError({
      category: 'INPUT',
      code: 'SPEND_STOP_NOT_AVAILABLE',
      message: refusal ?? `Stage ${stage} has no stop ${stopId}.`,
      hints: `See the stops with \`stacktape spend list --stage ${stage} --region ${region}\`.`
    });
  }
  if (production && !settings.stageType.positivelyNonProduction) {
    const confirmation = productionConfirmation({
      production: true,
      autoConfirmOperation: args.autoConfirmOperation,
      canAsk: canAskForConfirmation()
    });
    if (confirmation === 'refuse') {
      throw confirmationRequiredError({
        message: `Approving this stop changes ${stop.resourceName} in stage ${stage}, which is not known to be non-production.`,
        hints: 'Run it in a terminal, or add --yes. --agent does not confirm it.'
      });
    }
    if (confirmation === 'ask') {
      const proceed = await tuiManager.promptConfirm({
        message: `${verb} the stop of ${stop.resourceName} in stage ${stage}? It will ${LEVER_DESCRIPTIONS[stop.lever]}.`
      });
      if (!proceed) throw new UserCancelledError();
    }
  }
  const history = buildRunHistory(await awsSdkManager.durableExecutions.history({ runArn: stop.runArn }));
  const step = pendingCallbacks(history).find((candidate) => (candidate.name ?? candidate.displayName) === callback);
  if (!step?.callbackId) {
    throw new CliError({
      category: 'INPUT',
      code: 'SPEND_STOP_NOT_WAITING',
      message: `The run that carries stop ${stopId} does not wait for an answer right now.`,
      hints: `See the stops with \`stacktape spend list --stage ${stage} --region ${region}\`.`
    });
  }
  const label = `${callback} of spend stop ${stopId}`;
  if (answer === 'success') {
    const result: SpendCallbackResult = { planId: stop.plan.planId };
    await awsSdkManager.durableExecutions.approveCallback({
      callbackId: step.callbackId,
      step: label,
      result: JSON.stringify(result)
    });
  } else {
    await awsSdkManager.durableExecutions.rejectCallback({
      callbackId: step.callbackId,
      step: label,
      message: 'Refused.'
    });
  }
  const before = stop.state;
  let after: SpendStop | undefined;
  for (let attempt = 0; attempt < 45; attempt++) {
    await sleep(2000);
    after = (await readData()).stops.find((candidate) => candidate.stopId === stopId);
    if (!after || after.state !== before) break;
  }
  const result = { stage, stopId, run: stop.runArn, stop: after ?? null };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
  } else if (!after || after.state === before) {
    tuiManager.warn(
      `The stop's run has the answer but has not changed the stop yet. Check again with \`stacktape spend list --stage ${stage} --region ${region}\`.`
    );
  } else {
    tuiManager.info(describeStop(after));
  }
  return result;
};

export const commandSpendApprove = () =>
  answerStop({
    callback: SPEND_CALLBACKS.approval,
    answer: 'success',
    verb: 'Approve',
    production: true,
    isAllowed: (stop) =>
      stop.state !== 'proposed'
        ? 'This stop is not waiting for approval.'
        : Date.parse(stop.expiresAt ?? '') <= Date.now()
          ? 'This stop is no longer offered.'
          : undefined
  });

export const commandSpendReject = () =>
  answerStop({
    callback: SPEND_CALLBACKS.approval,
    answer: 'failure',
    verb: 'Refuse',
    isAllowed: (stop) => (stop.state !== 'proposed' ? 'This stop is not waiting for approval.' : undefined)
  });

export const commandSpendUndo = () =>
  answerStop({
    callback: SPEND_CALLBACKS.undo,
    answer: 'success',
    verb: 'Undo',
    isAllowed: (stop) => (stop.state !== 'active' ? 'This stop is not in effect.' : undefined)
  });
