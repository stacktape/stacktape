import { setTimeout as sleep } from 'node:timers/promises';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { productionConfirmation } from '@domain-services/durable-workflows/run-rules';
import { buildRunHistory, pendingCallbacks } from '@domain-services/durable-workflows/run-history';
import { getDeployedSettingsRevision } from '@domain-services/stacktape-features/reconcile';
import {
  isStageMarkedProduction,
  readStageSettingsRecord,
  stageStateStore
} from '@domain-services/stacktape-features/stage-records';
import {
  AUTO_RESIZE_CALLBACK,
  type AutoResizeCallbackResult,
  type AutoResizeData,
  type AutoResizeSettings,
  describeApproval,
  needsApproval,
  readAutoResizeData,
  type ResizeProposal
} from '@helper-lambdas/databaseResize/contract';
import { readStageState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';

/**
 * `database proposals|approve|reject`: the moves `autoResize` proposes for a stage's databases.
 *
 * The commands read the stage's records in its deployment bucket. A proposal that needs a person is waited on by its
 * own approval run, which the stage check started; approving and refusing answer that run's callback, and an approval
 * names the plan the person saw. Nothing here starts a run or changes a database: the workflow moves the database at
 * the proposal's due time.
 */

type ProposalArgs = StacktapeCliArgs & { proposalId?: string; autoConfirmOperation?: boolean };

const loadStage = async () => {
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false,
    projectMustExist: true
  });
  const { stage, region } = stackContext;
  const bucketName = deploymentArtifactManager.deploymentBucketName;
  const revision = getDeployedSettingsRevision(deployedStackOverviewManager.stackInfoMap);
  const settings = revision ? await readStageSettingsRecord({ bucketName, revision }) : undefined;
  const autoResize = settings?.features['database-resize'] as AutoResizeSettings | undefined;
  if (!settings || !autoResize) {
    throw new CliError({
      category: 'INPUT',
      code: 'AUTO_RESIZE_NOT_ON',
      message: `No database of stage ${stage} has autoResize.`,
      hints: 'Turn it on with `autoResize` on a relational database in the config and deploy.'
    });
  }
  const readData = async (): Promise<AutoResizeData> => {
    const stored = await readStageState(stageStateStore(bucketName));
    const data = readAutoResizeData(stored?.record.features['database-resize']?.data);
    if (!data) {
      throw new CliError({
        category: 'CLI',
        code: 'AUTO_RESIZE_NEWER_FORMAT',
        message: 'The stage keeps its autoResize data in a newer format.',
        hints: 'Update Stacktape.'
      });
    }
    return data;
  };
  return { args: args as ProposalArgs, stage, region, bucketName, settings, autoResize, readData };
};

const time = (value: string | null | undefined) => (value ? `${value.slice(0, 16).replace('T', ' ')} UTC` : '');

const usd = (value: number) => `${value < 0 ? '−' : '+'}$${Math.abs(value).toFixed(2)}`;

export const describeProposal = (proposal: ResizeProposal) => {
  const state =
    proposal.state === 'proposed'
      ? proposal.approval === 'pending'
        ? `waits for approval; due ${time(proposal.dueAt)}, offered until ${time(proposal.expiresAt)}`
        : `due ${time(proposal.dueAt)}${proposal.approval === 'approved' ? ', approved' : ''}`
      : proposal.state === 'running'
        ? `moving since ${time(proposal.startedAt)}`
        : `${proposal.endedBy === 'done' ? 'done' : `ended (${proposal.endedBy ?? 'ended'})`} ${time(proposal.endedAt)}`;
  const cost =
    proposal.monthlyUsdChange !== null ? ` About ${usd(proposal.monthlyUsdChange)} a month at list prices.` : '';
  return `${proposal.proposalId}: ${proposal.resourceName} ${proposal.fromClass} → ${proposal.toClass} (${proposal.direction === 'back' ? 'move back' : `move ${proposal.direction}`}): ${state}. ${proposal.reason}${cost}${proposal.note ? ` ${proposal.note}` : ''}`;
};

export const commandDatabaseProposals = async () => {
  const { stage, settings, autoResize, readData } = await loadStage();
  const data = await readData();
  const result = {
    stage,
    stageType: settings.stageType.type,
    databases: autoResize.databases.map(({ resourceName, smallest, largest, approval }) => ({
      resourceName,
      smallest,
      largest,
      approval,
      approvalNeeded: needsApproval(approval, settings.stageType.positivelyNonProduction),
      lastEvaluation: data.databases[resourceName]?.lastEvaluation ?? null,
      watchUntil: data.databases[resourceName]?.watch?.until ?? null
    })),
    proposals: data.proposals,
    history: data.history
  };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
    return result;
  }
  const lines: string[] = [];
  for (const database of result.databases) {
    lines.push(
      `${database.resourceName}: ${database.smallest} to ${database.largest}; ${database.approvalNeeded ? 'each move needs approval' : 'moves need no approval'}.${
        database.lastEvaluation
          ? ` Last look ${time(database.lastEvaluation.at)}: ${database.lastEvaluation.note}`
          : ' Not looked at yet.'
      }${database.watchUntil ? ` Watched after its last move until ${time(database.watchUntil)}.` : ''}`
    );
  }
  lines.push('', data.proposals.length ? 'Proposals:' : 'No proposals.');
  for (const proposal of data.proposals) lines.push(`  ${describeProposal(proposal)}`);
  if (data.history.length) {
    lines.push('', 'Moves:');
    for (const event of data.history) {
      lines.push(
        `  ${time(event.at)}: ${event.resourceName} ${event.fromClass} → ${event.toClass} (${event.direction === 'back' ? 'moved back' : `moved ${event.direction}`}, ${event.minutes} min, approval: ${event.approvedBy}).`
      );
    }
  }
  tuiManager.info(lines.join('\n'));
  return result;
};

/**
 * Answers the callback the proposal's approval run waits on, and waits until the stage's state record shows it. The
 * answer names the plan the person saw, so it cannot approve another proposal, or one proposed again since.
 */
const answerProposal = async ({ answer }: { answer: 'approve' | 'reject' }) => {
  const { args, stage, region, bucketName, settings, readData } = await loadStage();
  const proposalId = args.proposalId;
  if (!proposalId) {
    throw new CliError({
      category: 'INPUT',
      code: 'AUTO_RESIZE_PROPOSAL_ID_MISSING',
      message: 'Name the proposal: `stacktape database proposals` shows their IDs.'
    });
  }
  const proposal = (await readData()).proposals.find((candidate) => candidate.proposalId === proposalId);
  const refusal = !proposal
    ? `Stage ${stage} has no proposal ${proposalId}.`
    : proposal.state !== 'proposed' || proposal.approval !== 'pending'
      ? 'This proposal is not waiting for approval.'
      : Date.parse(proposal.expiresAt) <= Date.now()
        ? 'This proposal is no longer offered.'
        : !proposal.approvalRunArn || proposal.awaiting !== 'approval'
          ? 'The run that waits for the answer has not started yet. Try again in a few minutes.'
          : undefined;
  if (refusal || !proposal?.approvalRunArn) {
    throw new CliError({
      category: 'INPUT',
      code: 'AUTO_RESIZE_PROPOSAL_NOT_AVAILABLE',
      message: refusal ?? `Stage ${stage} has no proposal ${proposalId}.`,
      hints: `See the proposals with \`stacktape database proposals --stage ${stage} --region ${region}\`.`
    });
  }
  if (answer === 'approve') {
    const confirmation = productionConfirmation({
      // The production mark outweighs settings a rollback restored.
      production: !settings.stageType.positivelyNonProduction || (await isStageMarkedProduction(bucketName)),
      autoConfirmOperation: args.autoConfirmOperation,
      canAsk: canAskForConfirmation()
    });
    if (confirmation === 'refuse') {
      throw confirmationRequiredError({
        message: `Approving this move changes the size of ${proposal.resourceName} in stage ${stage}, which is not known to be non-production.`,
        hints: 'Run it in a terminal, or add --yes. --agent does not confirm it.'
      });
    }
    if (confirmation === 'ask') {
      tuiManager.info(
        `${describeApproval(proposal)} It starts at ${time(proposal.dueAt)} and pauses writes for seconds.`
      );
      const proceed = await tuiManager.promptConfirm({ message: 'Approve?' });
      if (!proceed) throw new UserCancelledError();
    }
  }
  const history = buildRunHistory(await awsSdkManager.durableExecutions.history({ runArn: proposal.approvalRunArn }));
  const step = pendingCallbacks(history).find(
    (candidate) => (candidate.name ?? candidate.displayName) === AUTO_RESIZE_CALLBACK
  );
  if (!step?.callbackId) {
    throw new CliError({
      category: 'INPUT',
      code: 'AUTO_RESIZE_PROPOSAL_NOT_WAITING',
      message: `The run of proposal ${proposalId} does not wait for an answer right now.`,
      hints: `See the proposals with \`stacktape database proposals --stage ${stage} --region ${region}\`.`
    });
  }
  const label = `approval of database resize ${proposalId}`;
  if (answer === 'approve') {
    const result: AutoResizeCallbackResult = { planId: proposal.plan.planId };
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
  let after: ResizeProposal | undefined;
  for (let attempt = 0; attempt < 45; attempt++) {
    await sleep(2000);
    after = (await readData()).proposals.find((candidate) => candidate.proposalId === proposalId);
    if (!after || after.approval !== 'pending' || after.state !== 'proposed') break;
  }
  const result = { stage, proposalId, run: proposal.approvalRunArn, proposal: after ?? null };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
  } else if (!after || (after.approval === 'pending' && after.state === 'proposed')) {
    tuiManager.warn(
      `The run has the answer but has not recorded it yet. Check again with \`stacktape database proposals --stage ${stage} --region ${region}\`.`
    );
  } else {
    tuiManager.info(describeProposal(after));
  }
  return result;
};

export const commandDatabaseApprove = () => answerProposal({ answer: 'approve' });
export const commandDatabaseReject = () => answerProposal({ answer: 'reject' });
