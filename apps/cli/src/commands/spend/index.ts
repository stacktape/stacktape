import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { productionConfirmation } from '@domain-services/durable-workflows/run-rules';
import {
  findDeployedInternalWorkflows,
  getDeployedSettingsRevision
} from '@domain-services/stacktape-features/reconcile';
import { readStageSettingsRecord, stageStateStore } from '@domain-services/stacktape-features/stage-records';
import {
  readSpendData,
  type SpendAction,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop
} from '@helper-lambdas/spendStop/contract';
import { formatUsd, LEVER_DESCRIPTIONS } from '@helper-lambdas/stageCheck/checks/spend/decide';
import { METER_TITLES } from '@helper-lambdas/stageCheck/checks/spend/meters';
import { readStageState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';

/**
 * `spend list|approve|reject|undo`: spend protection's alerts and stops for one stage.
 *
 * The commands read the stage's records in its deployment bucket. A change goes through the stage's `spend-stop`
 * workflow, which takes only the action and the stop's ID: it reads what to act on from the stage's own records, and
 * holds the stack's lease while it changes anything.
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
  const settings = revision ? await readStageSettingsRecord({ bucketName, revision }) : undefined;
  const spend = settings?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!settings || !spend) throw notOn(stage);
  const workflow = findDeployedInternalWorkflows(stackInfoMap).find(({ feature }) => feature === 'spend-stop');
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
  return { args: args as SpendArgs, stage, region, settings, spend, workflow, readData };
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
    stageType: settings.stageType.type,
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

const runIdFor = (action: SpendAction, stopId: string) =>
  `${action === 'release' ? 'undo' : action}-${createHash('sha256').update(stopId).digest('hex').slice(0, 12)}-cli-${Date.now().toString(36)}`;

/** Starts the workflow for one stop and waits until the stage's state record shows the result. */
const actOnStop = async ({
  action,
  verb,
  isAllowed,
  production
}: {
  action: SpendAction;
  verb: string;
  isAllowed: (stop: SpendStop) => string | undefined;
  production?: boolean;
}) => {
  const { args, stage, region, settings, workflow, readData } = await loadStage();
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
  const refusal = stop ? isAllowed(stop) : `Stage ${stage} has no stop ${stopId}.`;
  if (refusal || !stop) {
    throw new CliError({
      category: 'INPUT',
      code: 'SPEND_STOP_NOT_AVAILABLE',
      message: refusal ?? `Stage ${stage} has no stop ${stopId}.`,
      hints: `See the stops with \`stacktape spend list --stage ${stage} --region ${region}\`.`
    });
  }
  if (!workflow) throw notOn(stage);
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
  const runName = runIdFor(action, stopId);
  await awsSdkManager.durableExecutions.start({
    qualifiedFunctionArn: workflow.aliasArn,
    functionName: workflow.functionName,
    runName,
    payload: JSON.stringify({ action, subjectId: stopId })
  });
  const before = stop.state;
  let after: SpendStop | undefined;
  for (let attempt = 0; attempt < 45; attempt++) {
    await sleep(2000);
    after = (await readData()).stops.find((candidate) => candidate.stopId === stopId);
    if (!after || after.state !== before) break;
  }
  const result = { stage, stopId, run: runName, stop: after ?? null };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
  } else if (!after || after.state === before) {
    tuiManager.warn(
      `The spend-stop run ${runName} has not changed the stop yet. Check again with \`stacktape spend list --stage ${stage}\`, or see the run with \`stacktape workflow show stp_spendStop ${runName} --stage ${stage}\`.`
    );
  } else {
    tuiManager.info(describeStop(after));
  }
  return result;
};

export const commandSpendApprove = () =>
  actOnStop({
    action: 'approve',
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
  actOnStop({
    action: 'reject',
    verb: 'Refuse',
    isAllowed: (stop) => (stop.state !== 'proposed' ? 'This stop is not waiting for approval.' : undefined)
  });

export const commandSpendUndo = () =>
  actOnStop({
    action: 'release',
    verb: 'Undo',
    isAllowed: (stop) => (stop.state !== 'active' ? 'This stop is not in effect.' : undefined)
  });
