import type { ExecutionStatus } from '@aws-sdk/client-lambda';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import type { RunDetailJson, RunSummaryJson } from '@domain-services/durable-workflows/run-output';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { tuiManager } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { buildRunHistory, pendingCallbacks } from '@domain-services/durable-workflows/run-history';
import {
  formatRunDetail,
  parsePayload,
  formatRunStatus,
  RUN_LIST_HEADER,
  runListRows,
  toRunDetail,
  toRunSummary
} from '@domain-services/durable-workflows/run-output';
import { chooseCallback, parseSince, rerunRunId, RUN_ID_PATTERN } from '@domain-services/durable-workflows/run-rules';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';

type WorkflowArgs = StacktapeCliArgs & {
  payload?: string;
  payloadFile?: string;
  runId?: string;
  wait?: boolean;
  runStatus?: ExecutionStatus;
  startTime?: string | number;
  limit?: number;
  callbackId?: string;
  result?: string;
  reason?: string;
};

type DeployedWorkflow = { name: string; aliasArn: string; functionName: string; stage: string; region: string };

const WAIT_LIMIT_MS = 15 * 60_000;
const WAIT_POLL_MS = 2000;
/** Bulk reruns start runs one after another, well below Lambda's invoke quota. */
const MAX_BULK_RERUNS = 1000;

const print = (json: unknown, text: () => string) => {
  tuiManager.info(isAgentMode() ? JSON.stringify(json, null, 2) : text());
};

const setUp = async () => {
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false
  });
  const workflowArgs = args as WorkflowArgs;
  return { args: workflowArgs, workflow: resolveWorkflow(workflowArgs.resourceName, stackContext) };
};

const resolveWorkflow = (
  resourceName: string | undefined,
  { stage, region }: { stage: string; region: string }
): DeployedWorkflow => {
  const workflowNames = Object.entries(deployedStackOverviewManager.stackInfoMap?.resources ?? {})
    .filter(([, resource]) => resource.resourceType === 'durable-workflow')
    .map(([name]) => name);
  const known = workflowNames.length
    ? `Durable workflows in this stack: ${workflowNames.join(', ')}.`
    : 'This stack has no durable workflows.';
  if (!resourceName) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_NAME_REQUIRED',
      message: 'Name the workflow.',
      hints: known
    });
  }
  const resource = deployedStackOverviewManager.getStpResource({ nameChain: resourceName });
  if (!resource) {
    throw new CliError({
      category: 'NON_EXISTING_RESOURCE',
      code: 'WORKFLOW_NOT_DEPLOYED',
      message: `The deployed stack has no resource named "${resourceName}".`,
      hints: known
    });
  }
  if (resource.resourceType !== 'durable-workflow') {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RESOURCE_TYPE_INVALID',
      message: `"${resourceName}" is a ${resource.resourceType}, not a durable workflow.`,
      hints: known
    });
  }
  const params = resource.referencableParams as Record<string, { value?: unknown } | undefined>;
  const outputs = resource.outputs as Record<string, unknown>;
  const aliasArn = (params.arn?.value ?? outputs.aliasArn) as string | undefined;
  const functionName = (params.functionName?.value ?? outputs.functionName) as string | undefined;
  if (!aliasArn || !functionName) {
    throw new CliError({
      category: 'MISSING_OUTPUT',
      code: 'WORKFLOW_STACK_INFO_INCOMPLETE',
      message: `The stack information of "${resourceName}" has no function name or alias ARN.`,
      hints: 'Deploy the stack again with the current Stacktape version.'
    });
  }
  return { name: resourceName, aliasArn, functionName, stage, region };
};

const commandHint = (command: string, workflow: DeployedWorkflow, ...rest: string[]) =>
  ['stacktape workflow', command, workflow.name, ...rest, '--stage', workflow.stage, '--region', workflow.region].join(
    ' '
  );

/** A run ARN as given, or the run with this id. Listing is eventually consistent, so a brand-new run can be missing. */
const findRun = async (workflow: DeployedWorkflow, runId: string | undefined) => {
  if (!runId) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_REQUIRED',
      message: 'Give the run ID.',
      hints: `List runs with \`${commandHint('runs', workflow)}\`.`
    });
  }
  if (runId.startsWith('arn:')) return awsSdkManager.durableExecutions.get({ runArn: runId });
  const [listed] = await awsSdkManager.durableExecutions.list({
    functionName: workflow.functionName,
    runName: runId,
    limit: 1
  });
  if (!listed?.DurableExecutionArn) {
    throw new CliError({
      category: 'NON_EXISTING_RESOURCE',
      code: 'WORKFLOW_RUN_NOT_FOUND',
      message: `Workflow "${workflow.name}" has no run with the ID "${runId}".`,
      hints: [
        'A run that started a few seconds ago can take a moment to appear.',
        `List runs with \`${commandHint('runs', workflow)}\`.`
      ]
    });
  }
  return awsSdkManager.durableExecutions.get({ runArn: listed.DurableExecutionArn });
};

const readPayload = async ({ payload, payloadFile }: WorkflowArgs): Promise<string> => {
  if (payload !== undefined && payloadFile !== undefined) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_PAYLOAD_CONFLICT',
      message: 'Use either `--payload` or `--payload-file`, not both.'
    });
  }
  const text = payloadFile !== undefined ? await readFile(payloadFile, 'utf8') : (payload ?? '{}');
  try {
    JSON.parse(text);
  } catch {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_PAYLOAD_INVALID',
      message: `${payloadFile !== undefined ? `The file ${payloadFile}` : '`--payload`'} does not contain valid JSON.`,
      hints: 'For example: `--payload \'{"userId":"u_1"}\'`.'
    });
  }
  return text;
};

const parseJsonFlag = (value: string, flag: string) => {
  try {
    JSON.parse(value);
    return value;
  } catch {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RESULT_INVALID',
      message: `\`${flag}\` must be valid JSON.`,
      hints: `For example: \`${flag} '{"approvedBy":"ana"}'\`.`
    });
  }
};

// ============ start ============

export const commandWorkflowStart = async () => {
  const { args, workflow } = await setUp();
  const runId = args.runId ?? randomUUID();
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_INVALID',
      message: `"${runId}" is not a valid run ID. Use 1–64 letters, digits, \`-\` or \`_\`.`
    });
  }
  const payload = await readPayload(args);
  const started = await awsSdkManager.durableExecutions.start({
    qualifiedFunctionArn: workflow.aliasArn,
    functionName: workflow.functionName,
    runName: runId,
    payload
  });
  const { runArn } = started;
  let { execution } = started;
  if (args.wait) {
    const deadline = Date.now() + WAIT_LIMIT_MS;
    while (execution.Status === 'RUNNING' && Date.now() < deadline) {
      await sleep(WAIT_POLL_MS);
      execution = await awsSdkManager.durableExecutions.get({ runArn });
    }
  }
  const summary = toRunSummary(execution);
  const result = {
    workflow: workflow.name,
    /** False when a run with this ID and the same payload existed already; nothing new started. */
    started: started.started,
    ...summary,
    ...(args.wait && execution.Result !== undefined && { output: parsePayload(execution.Result) }),
    ...(execution.Error && { error: { type: execution.Error.ErrorType, message: execution.Error.ErrorMessage } })
  };

  if (args.wait && summary.status !== 'RUNNING' && summary.status !== 'SUCCEEDED') {
    throw new CliError({
      category: 'SCRIPT',
      code: 'WORKFLOW_RUN_FAILED',
      message: `Run ${runId} of ${workflow.name} ended with status ${formatRunStatus(summary.status)}${execution.Error ? `: ${[execution.Error.ErrorType, execution.Error.ErrorMessage].filter(Boolean).join(': ')}` : '.'}`,
      hints: `See its steps with \`${commandHint('show', workflow, runId)}\`.`,
      data: result
    });
  }

  print(result, () => {
    const startedAt = new Date(summary.startedAt).toLocaleString();
    const lines = [
      started.started
        ? `Started run ${runId} of ${workflow.name}: ${formatRunStatus(summary.status)}.`
        : `Run ${runId} of ${workflow.name} already exists with this payload (started ${startedAt}): ${formatRunStatus(summary.status)}. Nothing new started.`
    ];
    if (args.wait && summary.status === 'RUNNING') {
      lines.push('It is still running after 15 minutes; the command stopped waiting.');
    }
    if ('output' in result)
      lines.push('', 'Output', `  ${JSON.stringify(result.output, null, 2).replace(/\n/g, '\n  ')}`);
    lines.push('', `See its steps with: ${commandHint('show', workflow, runId)}`);
    return lines.join('\n');
  });
  return result;
};

// ============ runs ============

export const commandWorkflowRuns = async () => {
  const { args, workflow } = await setUp();
  const startedAfter = args.startTime !== undefined ? parseSinceFlag(args.startTime) : undefined;
  const runs = await awsSdkManager.durableExecutions.list({
    functionName: workflow.functionName,
    statuses: args.runStatus ? [args.runStatus] : undefined,
    startedAfter,
    limit: args.limit ?? 25
  });
  const summaries: RunSummaryJson[] = runs.map((run) => toRunSummary(run));
  const result = { workflow: workflow.name, runs: summaries };
  if (isAgentMode()) {
    tuiManager.info(JSON.stringify(result, null, 2));
  } else if (!summaries.length) {
    const status = args.runStatus ? `${formatRunStatus(args.runStatus).toLowerCase()} ` : '';
    tuiManager.info(`No ${status}runs of ${workflow.name}${startedAfter ? ' in that period' : ''}.`);
  } else {
    tuiManager.printTable({ header: RUN_LIST_HEADER, rows: runListRows(summaries) });
    tuiManager.info(`See one run with: ${commandHint('show', workflow, '<run-id>')}`);
  }
  return result;
};

const parseSinceFlag = (value: string | number) => {
  const date = parseSince(value);
  if (!date) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_SINCE_INVALID',
      message: `\`--since ${value}\` is not a time Stacktape can read.`,
      hints: 'Use a duration such as `30m`, `24h` or `7d`, or a date such as `2026-11-30T08:00:00Z`.'
    });
  }
  return date;
};

// ============ show ============

const readRun = async (workflow: DeployedWorkflow, runId: string | undefined) => {
  const execution = await findRun(workflow, runId);
  const history = buildRunHistory(
    await awsSdkManager.durableExecutions.history({ runArn: execution.DurableExecutionArn })
  );
  return { execution, history, detail: toRunDetail(execution, history) };
};

export const commandWorkflowShow = async () => {
  const { args, workflow } = await setUp();
  const { history, detail } = await readRun(workflow, args.runId);
  const result: RunDetailJson & { workflow: string } = { workflow: workflow.name, ...detail };
  print(result, () => {
    const lines = [formatRunDetail({ workflowName: workflow.name, detail, history })];
    if (detail.status === 'PAUSED') {
      lines.push('', `Resume it with: ${commandHint('resume', workflow, detail.runId)}`);
    }
    for (const callback of detail.waitingCallbacks) {
      const target =
        detail.waitingCallbacks.length > 1 ? [detail.runId, '--callback-id', callback.callbackId] : [detail.runId];
      lines.push(
        '',
        `${callback.name ?? 'A callback'} waits for an answer. Approve it with: ${commandHint('approve', workflow, ...target)}`,
        `Or reject it with: ${commandHint('reject', workflow, ...target, '--reason "<why>"')}`
      );
    }
    return lines.join('\n');
  });
  return result;
};

// ============ stop ============

export const commandWorkflowStop = async () => {
  const { args, workflow } = await setUp();
  const execution = await findRun(workflow, args.runId);
  const runId = execution.DurableExecutionName;
  if (execution.Status !== 'RUNNING') {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_NOT_RUNNING',
      message: `Run ${runId} of ${workflow.name} is not running; it ended with status ${formatRunStatus(execution.Status)}.`
    });
  }
  await awsSdkManager.durableExecutions.stop({
    runArn: execution.DurableExecutionArn,
    reason: 'Stopped with stacktape workflow stop.'
  });
  const result = { workflow: workflow.name, runId, runArn: execution.DurableExecutionArn, status: 'STOPPED' };
  print(
    result,
    () => `Stopped run ${runId} of ${workflow.name}. Start it again with: ${commandHint('rerun', workflow, runId)}`
  );
  return result;
};

// ============ resume ============

export const commandWorkflowResume = async () => {
  const { args, workflow } = await setUp();
  const execution = await findRun(workflow, args.runId);
  const runId = execution.DurableExecutionName;
  if (execution.Status !== 'PAUSED') {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_NOT_PAUSED',
      message: `Run ${runId} of ${workflow.name} is not paused; its status is ${formatRunStatus(execution.Status)}.`,
      ...(execution.Status !== 'RUNNING' && {
        hints: `To start it again on the code deployed now, use \`${commandHint('rerun', workflow, runId)}\`.`
      })
    });
  }
  await awsSdkManager.durableExecutions.resume({ runArn: execution.DurableExecutionArn, reason: args.reason });
  const result = {
    workflow: workflow.name,
    runId,
    runArn: execution.DurableExecutionArn,
    status: 'RUNNING',
    ...(execution.Version && { codeVersion: execution.Version })
  };
  print(
    result,
    () =>
      `Resumed run ${runId} of ${workflow.name}. It continues on the code it started with${execution.Version ? ` (version ${execution.Version})` : ''}.`
  );
  return result;
};

// ============ rerun ============

export const commandWorkflowRerun = async () => {
  const { args, workflow } = await setUp();
  if (args.runId && args.startTime !== undefined) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RERUN_TARGET_CONFLICT',
      message: 'Give either a run ID or `--since`, not both.'
    });
  }
  let originals: { DurableExecutionName?: string; DurableExecutionArn?: string }[];
  if (args.runId) {
    originals = [await findRun(workflow, args.runId)];
  } else if (args.startTime !== undefined) {
    originals = await awsSdkManager.durableExecutions.list({
      functionName: workflow.functionName,
      statuses: ['FAILED', 'TIMED_OUT'],
      startedAfter: parseSinceFlag(args.startTime),
      limit: MAX_BULK_RERUNS
    });
  } else {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RERUN_TARGET_REQUIRED',
      message: 'Give the ID of the run to rerun, or `--since` to rerun every failed run since then.',
      hints: `For example: \`${commandHint('rerun', workflow, '--since 24h')}\`.`
    });
  }

  const reruns: { fromRunId: string; runId: string; runArn: string }[] = [];
  for (const original of originals) {
    // Listed runs carry no input; read each one.
    const execution =
      'InputPayload' in original
        ? original
        : await awsSdkManager.durableExecutions.get({ runArn: original.DurableExecutionArn });
    const runId = rerunRunId(execution.DurableExecutionName);
    const { runArn } = await awsSdkManager.durableExecutions.start({
      qualifiedFunctionArn: workflow.aliasArn,
      functionName: workflow.functionName,
      runName: runId,
      payload: (execution as { InputPayload?: string }).InputPayload ?? '{}'
    });
    reruns.push({ fromRunId: execution.DurableExecutionName, runId, runArn });
  }

  const result = { workflow: workflow.name, reruns };
  print(result, () => {
    if (!reruns.length) return `No failed runs of ${workflow.name} in that period.`;
    return [
      `Started ${reruns.length} new run${reruns.length === 1 ? '' : 's'} of ${workflow.name} with the original input:`,
      ...reruns.map(({ fromRunId, runId }) => `  ${fromRunId} → ${runId}`),
      '',
      `Follow one with: ${commandHint('show', workflow, reruns[0].runId)}`
    ].join('\n');
  });
  return result;
};

// ============ approve and reject ============

const resolveCallback = async (workflow: DeployedWorkflow, args: WorkflowArgs) => {
  if (!args.runId) {
    if (args.callbackId) return { callbackId: args.callbackId, runId: undefined };
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_REQUIRED',
      message: 'Give the ID of the run that waits for an answer, or `--callback-id`.'
    });
  }
  const { history, detail } = await readRun(workflow, args.runId);
  const choice = chooseCallback(pendingCallbacks(history), args.callbackId);
  if (choice.ok === false) {
    const listed = choice.waiting.map((step) => `${step.name ?? step.id}: ${step.callbackId}`);
    const message = {
      'none-waiting': `Run ${detail.runId} of ${workflow.name} does not wait for an answer (status ${formatRunStatus(detail.status)}).`,
      'several-waiting': `Run ${detail.runId} of ${workflow.name} waits for ${choice.waiting.length} answers. Choose one with \`--callback-id\`.`,
      'not-in-run': `Run ${detail.runId} of ${workflow.name} does not wait for the callback ${args.callbackId}.`
    }[choice.reason];
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_CALLBACK_NOT_FOUND',
      message,
      ...(listed.length && { hints: [`Waiting callbacks: ${listed.join(', ')}.`] })
    });
  }
  return { callbackId: choice.callbackId, runId: detail.runId };
};

export const commandWorkflowApprove = async () => {
  const { args, workflow } = await setUp();
  const answer = args.result !== undefined ? parseJsonFlag(args.result, '--result') : undefined;
  const { callbackId, runId } = await resolveCallback(workflow, args);
  await awsSdkManager.durableExecutions.approveCallback({ callbackId, result: answer });
  const result = { workflow: workflow.name, ...(runId && { runId }), callbackId, answer: 'approved' as const };
  print(
    result,
    () => `Approved${runId ? ` run ${runId} of ${workflow.name}` : ` callback ${callbackId}`}. The workflow continues.`
  );
  return result;
};

export const commandWorkflowReject = async () => {
  const { args, workflow } = await setUp();
  const { callbackId, runId } = await resolveCallback(workflow, args);
  await awsSdkManager.durableExecutions.rejectCallback({ callbackId, message: args.reason });
  const result = {
    workflow: workflow.name,
    ...(runId && { runId }),
    callbackId,
    answer: 'rejected' as const,
    ...(args.reason && { reason: args.reason })
  };
  print(
    result,
    () =>
      `Rejected${runId ? ` run ${runId} of ${workflow.name}` : ` callback ${callbackId}`}. The workflow's wait fails with your reason.`
  );
  return result;
};
