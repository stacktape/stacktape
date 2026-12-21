import type { ExecutionStatus, GetDurableExecutionResponse } from '@aws-sdk/client-lambda';
import { requireAwsField } from 'src/aws/response';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import type { RunDetailJson, RunSummaryJson } from '@domain-services/durable-workflows/run-output';
import type { RunStep } from '@domain-services/durable-workflows/run-history';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { buildRunHistory, pendingCallbacks } from '@domain-services/durable-workflows/run-history';
import { isStageMarkedProduction } from '@domain-services/stacktape-features/stage-records';
import {
  formatRunDetail,
  parsePayload,
  formatRunStatus,
  RUN_LIST_HEADER,
  runListRows,
  toRunDetail,
  toRunSummary
} from '@domain-services/durable-workflows/run-output';
import {
  chooseCallback,
  isMutableRunQualifier,
  isRunOfFunction,
  parseFunctionArn,
  parseRunArn,
  parseSince,
  productionConfirmation,
  RUN_ID_PATTERN,
  stacktapeWorkflowRefusal,
  WORKFLOW_ALIAS
} from '@domain-services/durable-workflows/run-rules';
import { classifyStage, parseStageType } from '@stacktape/console-api/stages';
import { rerunRunId } from '@stacktape/workflows/rerun';
import type { StartOutcome } from 'src/aws/durable-executions';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';

type WorkflowArgs = StacktapeCliArgs & {
  payload?: string;
  payloadFile?: string;
  runId?: string;
  wait?: boolean;
  runStatus?: ExecutionStatus;
  startTime?: string | number;
  limit?: number;
  step?: string;
  result?: string;
  reason?: string;
  autoConfirmOperation?: boolean;
};

type DeployedWorkflow = {
  name: string;
  aliasArn: string;
  functionName: string;
  accountId: string;
  stage: string;
  region: string;
  production: boolean;
  /** Set when Stacktape added the workflow itself for a feature. Its runs are not changed through these commands. */
  stacktapeFeature?: string;
};

const WAIT_LIMIT_MS = 15 * 60_000;
const WAIT_POLL_MS = 2000;
/** `workflow rerun --since` starts at most this many new runs per command unless `--limit` says otherwise. */
const DEFAULT_BULK_RERUN_LIMIT = 100;
/** Statuses a run leaves on its own. `PAUSING` ends in `PAUSED`. */
const IN_PROGRESS = new Set(['RUNNING', 'PAUSING']);
/** Statuses `StopDurableExecution` accepts. */
const STOPPABLE = new Set(['RUNNING', 'PAUSING', 'PAUSED']);

const print = (json: unknown, text: () => string) => {
  tuiManager.info(isAgentMode() ? JSON.stringify(json, null, 2) : text());
};

/**
 * Loads the deployed stack and the workflow. `workflow` commands act on an existing stage, so they never create a
 * Console project.
 */
const setUp = async ({ changesRuns }: { changesRuns?: string } = {}) => {
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false,
    projectMustExist: true
  });
  const workflowArgs = args as WorkflowArgs;
  const workflow = resolveWorkflow(workflowArgs.resourceName, stackContext);
  if (changesRuns) assertNotStacktapeWorkflow(workflow, changesRuns);
  return { args: workflowArgs, workflow };
};

/**
 * Refuses a command that changes runs of a workflow Stacktape added itself for a feature (`stacktapeWorkflowRefusal`).
 */
const assertNotStacktapeWorkflow = (workflow: DeployedWorkflow, command: string) => {
  const refusal = stacktapeWorkflowRefusal({
    workflowName: workflow.name,
    stacktapeFeature: workflow.stacktapeFeature,
    command
  });
  if (!refusal) return;
  throw new CliError({
    category: 'INPUT',
    code: 'WORKFLOW_MANAGED_BY_STACKTAPE',
    message: refusal.message,
    hints: [refusal.hint, `To see its runs: \`${commandHint('runs', workflow)}\`.`]
  });
};

/**
 * Whether a run command asks before it changes runs. Signed in, the stage type the stage's last deploy declared, as the
 * Console stored it, decides first, as in the Console's own production checks: this command may run outside the
 * checkout that deployed the stage. The local config's `stackConfig.stageType` stands in when the Console has none.
 */
const isProductionStage = ({ stage, projectName }: { stage: string; projectName: string }) => {
  const project = globalStateManager.projects?.find(({ name }) => name === projectName);
  return classifyStage({
    stageName: stage,
    explicitStageType:
      parseStageType(project?.deployedStageTypes?.[stage]) ??
      parseStageType(configManager.config?.stackConfig?.stageType),
    consoleStageType: parseStageType(project?.consoleStageTypes?.[stage])
  }).isProduction;
};

const resolveWorkflow = (
  resourceName: string | undefined,
  context: { stage: string; region: string; accountId: string; projectName: string }
): DeployedWorkflow => {
  // The workflows Stacktape runs itself are not offered: only their runs can be listed and shown.
  const workflowNames = Object.entries(deployedStackOverviewManager.stackInfoMap?.resources ?? {})
    .filter(
      ([, resource]) =>
        resource.resourceType === 'durable-workflow' &&
        !(resource.outputs as { stacktapeFeature?: unknown } | undefined)?.stacktapeFeature
    )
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
  const outputs = (resource.outputs ?? {}) as Record<string, unknown>;
  const aliasArn = (params.arn?.value ?? outputs.aliasArn) as string | undefined;
  const functionName = (params.functionName?.value ?? outputs.functionName) as string | undefined;
  const alias = aliasArn ? parseFunctionArn(aliasArn) : undefined;
  // Every run and callback is checked against this function, so it must be the stage's own workflow, on its alias.
  if (
    !aliasArn ||
    !functionName ||
    alias?.qualifier !== WORKFLOW_ALIAS ||
    alias.functionName !== functionName ||
    alias.region !== context.region ||
    alias.accountId !== context.accountId
  ) {
    throw new CliError({
      category: 'MISSING_OUTPUT',
      code: 'WORKFLOW_STACK_INFO_INCOMPLETE',
      message: `The stack information of "${resourceName}" does not name the workflow's ${WORKFLOW_ALIAS} alias in this account and region.`,
      hints: 'Deploy the stack again with the current Stacktape version.'
    });
  }
  return {
    name: resourceName,
    aliasArn,
    functionName,
    accountId: context.accountId,
    stage: context.stage,
    region: context.region,
    production: isProductionStage(context),
    ...(typeof outputs.stacktapeFeature === 'string' && { stacktapeFeature: outputs.stacktapeFeature })
  };
};

const commandHint = (command: string, workflow: DeployedWorkflow, ...rest: string[]) =>
  ['stacktape workflow', command, workflow.name, ...rest, '--stage', workflow.stage, '--region', workflow.region].join(
    ' '
  );

/**
 * Production stages ask before a workflow command changes a run, like a deploy that replaces resources. `--yes`
 * confirms; agent mode and machine output cannot answer, so they need it.
 */
const confirmProductionChange = async (workflow: DeployedWorkflow, args: WorkflowArgs, action: string) => {
  const confirmation = productionConfirmation({
    // The stage's production mark outweighs a config, Console type or name that says otherwise (a failed promotion).
    production: workflow.production || (await isStageMarkedProduction(deploymentArtifactManager.deploymentBucketName)),
    autoConfirmOperation: args.autoConfirmOperation,
    canAsk: canAskForConfirmation()
  });
  if (confirmation === 'none') return;
  if (confirmation === 'refuse') {
    throw confirmationRequiredError({
      message: `${action} changes the production stage ${workflow.stage}, which needs confirmation.`,
      hints: 'Run it in a terminal, or add --yes. --agent does not confirm it.'
    });
  }
  const proceed = await tuiManager.promptConfirm({ message: `${action} in the production stage ${workflow.stage}?` });
  if (!proceed) throw new UserCancelledError();
};

/** Refuses a run that belongs to another function, account or region than the selected workflow. */
const assertRunOfWorkflow = (workflow: DeployedWorkflow, runArn: string | undefined) => {
  if (runArn && isRunOfFunction(runArn, workflow)) return;
  throw new CliError({
    category: 'INPUT',
    code: 'WORKFLOW_RUN_NOT_IN_WORKFLOW',
    message: `That run is not a run of the workflow "${workflow.name}" in stage ${workflow.stage} (${workflow.region}).`,
    hints: `Give the run ID as \`${commandHint('runs', workflow)}\` lists it.`
  });
};

/**
 * The run with this ID, or the run ARN as given, of the selected workflow only. Listing is eventually consistent, so a
 * brand-new run can be missing for a second.
 */
const findRun = async (workflow: DeployedWorkflow, runId: string | undefined) => {
  if (!runId) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_REQUIRED',
      message: 'Give the run ID.',
      hints: `List runs with \`${commandHint('runs', workflow)}\`.`
    });
  }
  let runArn: string | undefined = runId;
  if (!runId.startsWith('arn:')) {
    const [listed] = await awsSdkManager.durableExecutions.list({
      functionName: workflow.functionName,
      runName: runId,
      limit: 1
    });
    runArn = listed?.DurableExecutionArn;
    if (!runArn) {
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
  }
  assertRunOfWorkflow(workflow, runArn);
  const execution = await awsSdkManager.durableExecutions.get({ runArn });
  assertRunOfWorkflow(workflow, execution.DurableExecutionArn);
  return {
    ...execution,
    DurableExecutionArn: requireAwsField(execution.DurableExecutionArn, 'DurableExecutionArn'),
    DurableExecutionName: requireAwsField(execution.DurableExecutionName, 'DurableExecutionName')
  };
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
      message: `${payloadFile !== undefined ? 'The payload file' : '`--payload`'} does not contain valid JSON.`,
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

const runErrorText = (execution: GetDurableExecutionResponse) =>
  execution.Error ? [execution.Error.ErrorType, execution.Error.ErrorMessage].filter(Boolean).join(': ') : undefined;

// ============ start ============

export const commandWorkflowStart = async () => {
  const { args, workflow } = await setUp({ changesRuns: 'start' });
  const runId = args.runId ?? randomUUID();
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_INVALID',
      message: 'The run ID is not valid. Use 1–64 letters, digits, `-` or `_`.'
    });
  }
  const payload = await readPayload(args);
  await confirmProductionChange(workflow, args, `Starting run ${runId} of ${workflow.name}`);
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
    while (IN_PROGRESS.has(execution.Status ?? '') && Date.now() < deadline) {
      await sleep(WAIT_POLL_MS);
      execution = await awsSdkManager.durableExecutions.get({ runArn });
    }
  }
  const summary = toRunSummary(execution);
  const errorText = runErrorText(execution);
  const result = {
    workflow: workflow.name,
    /** True only when this command created the run (`outcome: 'started'`). */
    started: started.started,
    /**
     * `started`: this command started the run. `existing`: a run with this ID and payload existed already, or another
     * start with the same ID created it at the same moment; nothing new started. `started-or-existing`: the run exists,
     * and the CLI cannot tell whether this command or another one started it.
     */
    outcome: started.outcome,
    ...summary,
    ...(args.wait && execution.Result !== undefined && { output: parsePayload(execution.Result) }),
    ...(execution.Error && { error: { type: execution.Error.ErrorType, message: execution.Error.ErrorMessage } })
  };

  if (args.wait && summary.status === 'PAUSED') {
    throw new CliError({
      category: 'SCRIPT',
      code: 'WORKFLOW_RUN_PAUSED',
      message: `Run ${runId} of ${workflow.name} paused. It has not failed and can continue.`,
      hints: [
        `See why with \`${commandHint('show', workflow, runId)}\`.`,
        `Resume it with \`${commandHint('resume', workflow, runId)}\`. It continues on the code it started with.`
      ],
      data: result
    });
  }
  if (args.wait && !IN_PROGRESS.has(summary.status) && summary.status !== 'SUCCEEDED') {
    // The run's error stays out of the message: an operation's message reaches the Stacktape Console, run data does not.
    throw new CliError({
      category: 'SCRIPT',
      code: 'WORKFLOW_RUN_FAILED',
      message: `Run ${runId} of ${workflow.name} ended with status ${formatRunStatus(summary.status)}.`,
      hints: [
        ...(errorText ? [`Error: ${errorText}`] : []),
        `See its steps with \`${commandHint('show', workflow, runId)}\`.`
      ],
      data: result
    });
  }

  print(result, () => {
    const startedAt = summary.startedAt ? new Date(summary.startedAt).toLocaleString() : 'earlier';
    const status = formatRunStatus(summary.status);
    const lines = [
      {
        started: `Started run ${runId} of ${workflow.name}: ${status}.`,
        existing: `Run ${runId} of ${workflow.name} already exists with this payload (started ${startedAt}): ${status}. Nothing new started.`,
        'started-or-existing': `Run ${runId} of ${workflow.name} exists with this payload (started ${startedAt}): ${status}. It was started by this command or by another start with the same ID at the same moment; there is one run.`
      }[started.outcome]
    ];
    if (args.wait && IN_PROGRESS.has(summary.status)) {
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
  const summaries: RunSummaryJson[] = runs
    .filter((run) => run.DurableExecutionArn && isRunOfFunction(run.DurableExecutionArn, workflow))
    .map((run) => toRunSummary(run));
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
      const target = detail.waitingCallbacks.length > 1 ? [detail.runId, '--step', callback.stepId] : [detail.runId];
      lines.push(
        '',
        `${callback.name ?? callback.displayName} waits for an answer. Approve it with: ${commandHint('approve', workflow, ...target)}`,
        `Or reject it with: ${commandHint('reject', workflow, ...target, '--reason "<why>"')}`
      );
    }
    return lines.join('\n');
  });
  return result;
};

// ============ stop ============

export const commandWorkflowStop = async () => {
  const { args, workflow } = await setUp({ changesRuns: 'stop' });
  const execution = await findRun(workflow, args.runId);
  const runId = execution.DurableExecutionName;
  if (!STOPPABLE.has(execution.Status ?? '')) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_NOT_RUNNING',
      message: `Run ${runId} of ${workflow.name} cannot be stopped; its status is ${formatRunStatus(execution.Status ?? 'UNKNOWN')}.`
    });
  }
  await confirmProductionChange(workflow, args, `Stopping run ${runId} of ${workflow.name}`);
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
  const { args, workflow } = await setUp({ changesRuns: 'resume' });
  const execution = await findRun(workflow, args.runId);
  const runId = execution.DurableExecutionName;
  const qualifier = parseRunArn(execution.DurableExecutionArn)?.qualifier ?? '';
  if (isMutableRunQualifier(qualifier)) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_NOT_PINNED',
      message: `Run ${runId} of ${workflow.name} was started on ${qualifier || 'unpublished code'}, outside Stacktape. Resumed, it would continue on whatever code is deployed now, so Stacktape does not resume it.`,
      hints: `To run it on the code deployed now, use \`${commandHint('rerun', workflow, runId)}\`.`
    });
  }
  if (execution.Status !== 'PAUSED') {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_NOT_PAUSED',
      message: `Run ${runId} of ${workflow.name} is not paused; its status is ${formatRunStatus(execution.Status ?? 'UNKNOWN')}.`,
      ...(!IN_PROGRESS.has(execution.Status ?? '') && {
        hints: `To start it again on the code deployed now, use \`${commandHint('rerun', workflow, runId)}\`.`
      })
    });
  }
  await confirmProductionChange(workflow, args, `Resuming run ${runId} of ${workflow.name}`);
  await awsSdkManager.durableExecutions.resume({ runArn: execution.DurableExecutionArn, reason: args.reason });
  const result = {
    workflow: workflow.name,
    runId,
    runArn: execution.DurableExecutionArn,
    status: 'RUNNING',
    codeVersion: qualifier
  };
  print(
    result,
    () => `Resumed run ${runId} of ${workflow.name}. It continues on the code it started with (version ${qualifier}).`
  );
  return result;
};

// ============ rerun ============

type Rerun = { fromRunId: string; runId: string; runArn: string; started: boolean; outcome: StartOutcome };

/** Starts the rerun of one run, or finds the rerun a previous command started (its ID derives from the run). */
const startRerun = async (
  workflow: DeployedWorkflow,
  original: { DurableExecutionArn?: string; DurableExecutionName?: string; InputPayload?: string }
): Promise<Rerun> => {
  assertRunOfWorkflow(workflow, original.DurableExecutionArn);
  // Listed runs carry no input; read each one.
  const execution =
    original.InputPayload !== undefined
      ? original
      : await awsSdkManager.durableExecutions.get({ runArn: original.DurableExecutionArn! });
  const fromRunId = execution.DurableExecutionName ?? '';
  const runId = rerunRunId(original.DurableExecutionArn!);
  const { runArn, started, outcome } = await awsSdkManager.durableExecutions.start({
    qualifiedFunctionArn: workflow.aliasArn,
    functionName: workflow.functionName,
    runName: runId,
    payload: execution.InputPayload ?? '{}'
  });
  return { fromRunId, runId, runArn, started, outcome };
};

/**
 * FAILED runs that ended at or after `since`, oldest failure first. AWS filters runs by start time only, and a run
 * that started at any time can fail now: a paused run's timeout does not count while it is paused, and a run keeps the
 * timeout of the version that started it. So every page is read with no start bound; AWS lists a finished run only
 * until its history retention ends (at most 90 days).
 */
const failedRunsSince = async (workflow: DeployedWorkflow, since: Date) => {
  const failed = await awsSdkManager.durableExecutions.list({
    functionName: workflow.functionName,
    statuses: ['FAILED']
  });
  return failed
    .filter((run) => (run.EndTimestamp?.getTime() ?? 0) >= since.getTime())
    .sort((a, b) => (a.EndTimestamp?.getTime() ?? 0) - (b.EndTimestamp?.getTime() ?? 0));
};

export const commandWorkflowRerun = async () => {
  const { args, workflow } = await setUp({ changesRuns: 'rerun' });
  if (args.runId && args.startTime !== undefined) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RERUN_TARGET_CONFLICT',
      message: 'Give either a run ID or `--since`, not both.'
    });
  }
  if (args.runId) {
    const original = await findRun(workflow, args.runId);
    await confirmProductionChange(workflow, args, `Rerunning run ${original.DurableExecutionName} of ${workflow.name}`);
    const rerun = await startRerun(workflow, original);
    const result = { workflow: workflow.name, reruns: [rerun], remaining: 0, complete: true };
    print(result, () =>
      [
        {
          started: `Started run ${rerun.runId} of ${workflow.name} with the input of run ${rerun.fromRunId}.`,
          existing: `Run ${rerun.fromRunId} was rerun before as ${rerun.runId}; nothing new started. To rerun that run, give its ID.`,
          'started-or-existing': `Run ${rerun.fromRunId} is rerun as ${rerun.runId}, by this command or by another rerun at the same moment; there is one new run.`
        }[rerun.outcome],
        '',
        `Follow it with: ${commandHint('show', workflow, rerun.runId)}`
      ].join('\n')
    );
    return result;
  }
  if (args.startTime === undefined) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RERUN_TARGET_REQUIRED',
      message: 'Give the ID of the run to rerun, or `--since` to rerun every run that failed since then.',
      hints: `For example: \`${commandHint('rerun', workflow, '--since 24h')}\`.`
    });
  }

  const since = parseSinceFlag(args.startTime);
  const limit = args.limit ?? DEFAULT_BULK_RERUN_LIMIT;
  const failed = await failedRunsSince(workflow, since);
  if (failed.length) {
    await confirmProductionChange(
      workflow,
      args,
      `Rerunning ${failed.length} failed run${failed.length === 1 ? '' : 's'} of ${workflow.name}`
    );
  }
  const reruns: Rerun[] = [];
  let newRuns = 0;
  let next = 0;
  for (; next < failed.length && newRuns < limit; next++) {
    try {
      const rerun = await startRerun(workflow, failed[next]!);
      reruns.push(rerun);
      if (rerun.started) newRuns++;
    } catch (error) {
      const failedRunId = failed[next]!.DurableExecutionName;
      throw new CliError({
        category: 'AWS',
        code: 'WORKFLOW_RERUN_INCOMPLETE',
        message: `Rerunning the failed runs of ${workflow.name} stopped at run ${failedRunId}: ${error instanceof CliError ? error.code : 'UNEXPECTED_ERROR'}.`,
        hints: [
          `${reruns.length} of ${failed.length} failed runs are rerun; ${failed.length - next} are not.`,
          'Run the same command again to continue. Each rerun ID derives from its original run, so nothing that started already starts twice.'
        ],
        data: { workflow: workflow.name, reruns, failedRunId, remaining: failed.length - next },
        cause: error
      });
    }
  }
  const remaining = failed.length - next;
  const result = {
    workflow: workflow.name,
    failedSince: since.toISOString(),
    reruns,
    /** Failed runs in the period that this command did not reach because of `--limit`. */
    remaining,
    complete: remaining === 0
  };
  print(result, () => {
    if (!failed.length) return `No runs of ${workflow.name} failed in that period.`;
    const lines = [
      `Started ${newRuns} new run${newRuns === 1 ? '' : 's'} of ${workflow.name} with the original input:`,
      ...reruns.map(
        ({ fromRunId, runId, outcome }) =>
          `  ${fromRunId} → ${runId}${
            {
              started: '',
              existing: ' (rerun before; not started again)',
              'started-or-existing': ' (started by this command or another rerun at the same moment)'
            }[outcome]
          }`
      )
    ];
    if (remaining) {
      lines.push(
        '',
        `${remaining} more failed run${remaining === 1 ? '' : 's'} not rerun yet: the limit is ${limit} new runs per command. Run the same command again to continue, or raise --limit.`
      );
    }
    if (reruns[0]) lines.push('', `Follow one with: ${commandHint('show', workflow, reruns[0].runId)}`);
    return lines.join('\n');
  });
  return result;
};

// ============ approve and reject ============

const stepLabel = (step: RunStep, runId: string) => `step "${step.name ?? step.displayName}" of run ${runId}`;

/** The waiting callback step of the given run. The callback ID is read from the run's history and never shown. */
const resolveCallback = async (workflow: DeployedWorkflow, args: WorkflowArgs) => {
  if (!args.runId) {
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_REQUIRED',
      message: 'Give the ID of the run that waits for an answer.',
      hints: `List runs with \`${commandHint('runs', workflow)}\`.`
    });
  }
  const { history, detail } = await readRun(workflow, args.runId);
  const choice = chooseCallback(pendingCallbacks(history), args.step);
  if (choice.ok === false) {
    const listed = choice.waiting.map((step) => `${step.id} (${step.name ?? step.displayName})`);
    const message = {
      'none-waiting': `Run ${detail.runId} of ${workflow.name} does not wait for an answer (status ${formatRunStatus(detail.status)}).`,
      'several-waiting': `Run ${detail.runId} of ${workflow.name} waits for ${choice.waiting.length} answers. Choose one with \`--step\`.`,
      'not-waiting': `Run ${detail.runId} of ${workflow.name} has no step "${args.step}" that waits for an answer.`,
      ambiguous: `Several steps named "${args.step}" in run ${detail.runId} of ${workflow.name} wait for an answer. Choose one by its step ID.`
    }[choice.reason];
    throw new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_CALLBACK_NOT_FOUND',
      message,
      ...(listed.length && { hints: [`Steps waiting for an answer: ${listed.join(', ')}.`] })
    });
  }
  return { step: choice.step, runId: detail.runId };
};

export const commandWorkflowApprove = async () => {
  const { args, workflow } = await setUp({ changesRuns: 'approve' });
  const answer = args.result !== undefined ? parseJsonFlag(args.result, '--result') : undefined;
  const { step, runId } = await resolveCallback(workflow, args);
  const label = stepLabel(step, runId);
  await confirmProductionChange(workflow, args, `Approving the ${label}`);
  await awsSdkManager.durableExecutions.approveCallback({ callbackId: step.callbackId, step: label, result: answer });
  const result = {
    workflow: workflow.name,
    runId,
    stepId: step.id,
    step: step.name ?? step.displayName,
    answer: 'approved' as const
  };
  print(result, () => `Approved the ${label}. The workflow continues.`);
  return result;
};

export const commandWorkflowReject = async () => {
  const { args, workflow } = await setUp({ changesRuns: 'reject' });
  const { step, runId } = await resolveCallback(workflow, args);
  const label = stepLabel(step, runId);
  await confirmProductionChange(workflow, args, `Rejecting the ${label}`);
  await awsSdkManager.durableExecutions.rejectCallback({
    callbackId: step.callbackId,
    step: label,
    message: args.reason
  });
  const result = {
    workflow: workflow.name,
    runId,
    stepId: step.id,
    step: step.name ?? step.displayName,
    answer: 'rejected' as const
  };
  print(result, () => `Rejected the ${label}. The workflow's wait fails with your reason.`);
  return result;
};
