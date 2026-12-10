import type { RunError, RunHistory, RunPayload, RunStep } from './run-history';
import { flattenRunSteps, pendingCallbacks } from './run-history';

/**
 * Stable shapes for agent-mode JSON and the plain text people read. Field names here are a public contract for coding
 * agents: add fields, do not rename them.
 *
 * Callback IDs never appear here. Anyone with the ID and the IAM permission can answer the run, and this output reaches
 * terminals, logs and coding agents' transcripts. `workflow approve` and `workflow reject` take the run and the step.
 */

type Timestamp = Date | string | undefined;

export type RunExecution = {
  DurableExecutionArn?: string;
  DurableExecutionName?: string;
  FunctionArn?: string;
  Status?: string;
  StartTimestamp?: Timestamp;
  EndTimestamp?: Timestamp;
  Version?: string;
  InputPayload?: string;
  Result?: string;
  Error?: { ErrorType?: string; ErrorMessage?: string; ErrorData?: string; StackTrace?: string[] };
};

export type RunSummaryJson = {
  runId: string;
  status: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** The function version the run is pinned to. */
  codeVersion?: string;
  runArn: string;
};

export type RunStepJson = {
  id: string;
  name?: string;
  displayName: string;
  kind: RunStep['kind'];
  subType?: string;
  status: RunStep['status'];
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** The step may have run longer than `durationMs`: AWS may have saved its start late. */
  durationIsLowerBound?: true;
  attempts?: number;
  errors: RunStep['errors'];
  nextAttemptAt?: string;
  waitUntil?: string;
  callbackTimeoutSeconds?: number;
  invokedFunction?: string;
  input?: unknown;
  inputTruncated?: boolean;
  output?: unknown;
  outputTruncated?: boolean;
  children: RunStepJson[];
};

export type RunDetailJson = RunSummaryJson & {
  /** Why the run paused, while it is paused. */
  pauseReason?: string;
  input?: unknown;
  output?: unknown;
  error?: RunError;
  steps: RunStepJson[];
  waitingCallbacks: {
    stepId: string;
    name?: string;
    displayName: string;
    timeoutSeconds?: number;
  }[];
  /** Lambda request ids of the run's invocations, oldest first. Each one finds that invocation's log lines. */
  invocations: RunHistory['invocations'];
};

const toIso = (value: Timestamp) => {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/** The version in a qualified function ARN (`...:function:name:7` → `7`). */
export const versionFromFunctionArn = (functionArn: string | undefined) =>
  functionArn?.match(/:function:[^:]+:([^:/]+)$/)?.[1];

/** JSON when the payload is JSON, the raw string otherwise. */
export const parsePayload = (payload: string | undefined): unknown => {
  if (payload === undefined) return undefined;
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
};

export const toRunSummary = (execution: RunExecution, now = Date.now()): RunSummaryJson => {
  const startedAt = toIso(execution.StartTimestamp);
  const endedAt = toIso(execution.EndTimestamp);
  const end = endedAt ? Date.parse(endedAt) : execution.Status === 'RUNNING' ? now : undefined;
  return {
    runId: execution.DurableExecutionName ?? '',
    status: execution.Status ?? 'UNKNOWN',
    ...(startedAt && { startedAt }),
    ...(endedAt && { endedAt }),
    ...(startedAt && end !== undefined && { durationMs: Math.max(0, end - Date.parse(startedAt)) }),
    ...((execution.Version ?? versionFromFunctionArn(execution.FunctionArn)) && {
      codeVersion: execution.Version ?? versionFromFunctionArn(execution.FunctionArn)
    }),
    runArn: execution.DurableExecutionArn ?? ''
  };
};

const payloadFields = (key: 'input' | 'output', payload: RunPayload | undefined) =>
  payload ? { [key]: parsePayload(payload.value), ...(payload.truncated && { [`${key}Truncated`]: true }) } : {};

const toStepJson = (step: RunStep): RunStepJson => ({
  id: step.id,
  ...(step.name !== undefined && { name: step.name }),
  displayName: step.displayName,
  kind: step.kind,
  ...(step.subType !== undefined && { subType: step.subType }),
  status: step.status,
  ...(step.startedAt && { startedAt: step.startedAt }),
  ...(step.endedAt && { endedAt: step.endedAt }),
  ...(step.durationMs !== undefined && { durationMs: step.durationMs }),
  ...(step.durationIsLowerBound && { durationIsLowerBound: true }),
  ...(step.attempts !== undefined && { attempts: step.attempts }),
  errors: step.errors,
  ...(step.nextAttemptAt && { nextAttemptAt: step.nextAttemptAt }),
  ...(step.waitUntil && { waitUntil: step.waitUntil }),
  ...(step.callbackTimeoutSeconds !== undefined && { callbackTimeoutSeconds: step.callbackTimeoutSeconds }),
  ...(step.invokedFunction && { invokedFunction: step.invokedFunction }),
  ...payloadFields('input', step.input),
  ...payloadFields('output', step.output),
  children: step.children.map(toStepJson)
});

export const toRunDetail = (execution: RunExecution, history: RunHistory, now = Date.now()): RunDetailJson => {
  const error = execution.Error
    ? {
        ...(execution.Error.ErrorType !== undefined && { type: execution.Error.ErrorType }),
        ...(execution.Error.ErrorMessage !== undefined && { message: execution.Error.ErrorMessage }),
        ...(execution.Error.ErrorData !== undefined && { data: execution.Error.ErrorData }),
        ...(!!execution.Error.StackTrace?.length && { stackTrace: execution.Error.StackTrace })
      }
    : history.error;
  return {
    ...toRunSummary(execution, now),
    ...(history.pauseReason !== undefined && { pauseReason: history.pauseReason }),
    ...(execution.InputPayload !== undefined
      ? { input: parsePayload(execution.InputPayload) }
      : payloadFields('input', history.input)),
    ...(execution.Result !== undefined
      ? { output: parsePayload(execution.Result) }
      : payloadFields('output', history.output)),
    ...(error && { error }),
    steps: history.steps.map(toStepJson),
    waitingCallbacks: pendingCallbacks(history).map((step) => ({
      stepId: step.id,
      ...(step.name !== undefined && { name: step.name }),
      displayName: step.displayName,
      ...(step.callbackTimeoutSeconds !== undefined && { timeoutSeconds: step.callbackTimeoutSeconds })
    })),
    invocations: history.invocations
  };
};

// ============ Plain text ============

export type TextOptions = { now?: number; formatTime?: (iso: string) => string };

const defaultFormatTime = (iso: string) => new Date(iso).toLocaleString();

export const formatDuration = (ms: number | undefined): string => {
  if (ms === undefined) return '';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  const seconds = Math.round(ms / 1000);
  const units: [number, string][] = [
    [86_400, 'd'],
    [3600, 'h'],
    [60, 'min'],
    [1, 's']
  ];
  const parts: string[] = [];
  let rest = seconds;
  for (const [size, unit] of units) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)} ${unit}`);
      rest %= size;
    }
    if (parts.length === 2) break;
  }
  return parts.join(' ');
};

const statusWords: Record<string, string> = {
  RUNNING: 'Running',
  PAUSED: 'Paused',
  PAUSING: 'Pausing',
  SUCCEEDED: 'Succeeded',
  FAILED: 'Failed',
  TIMED_OUT: 'Timed out',
  STOPPED: 'Stopped',
  DELETING: 'Deleting'
};

export const formatRunStatus = (status: string) => statusWords[status] ?? status;

const stepStatusWords: Record<RunStep['status'], string> = {
  running: 'running',
  retrying: 'retrying',
  paused: 'paused',
  waiting: 'waiting',
  'waiting-for-callback': 'needs answer',
  succeeded: 'done',
  failed: 'failed',
  'timed-out': 'timed out',
  stopped: 'stopped',
  cancelled: 'cancelled',
  'not-finished': 'not finished'
};

const errorText = (error: RunError | undefined) =>
  error ? [error.type, error.message].filter(Boolean).join(': ') || 'unknown error' : '';

const oneLine = (value: string, max = 120) => {
  const compact = value.replace(/\s+/g, ' ');
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
};

const payloadText = (payload: RunPayload | undefined) => {
  if (!payload) return undefined;
  const parsed = parsePayload(payload.value);
  const text = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
  return `${oneLine(text)}${payload.truncated ? ' (truncated by AWS)' : ''}`;
};

const prettyPayload = (value: unknown) =>
  (typeof value === 'string' ? value : JSON.stringify(value, null, 2)).replace(/\n/g, '\n  ');

const kindLabel = (step: RunStep) => {
  if (step.kind === 'group' || step.subType === 'WaitForCondition') {
    return (step.subType ?? 'group').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  }
  return step.kind;
};

/** In the indented tree the parent is visible, so an unnamed operation shows only its role. */
const treeLabel = (step: RunStep) => step.name ?? step.displayName.replace(/^.* \((.+)\)$/, '$1');

const stepDetail = (step: RunStep, { formatTime }: Required<Pick<TextOptions, 'formatTime'>>) => {
  const parts: string[] = [];
  // AWS may have saved the step's start late (`LATE_START_MS`), so its recorded duration may be short.
  if (step.durationMs !== undefined)
    parts.push(`${step.durationIsLowerBound ? 'at least ' : ''}${formatDuration(step.durationMs)}`);
  const isCondition = step.subType === 'WaitForCondition';
  if (isCondition && step.attempts) parts.push(`${step.attempts} check${step.attempts === 1 ? '' : 's'}`);
  else if ((step.attempts ?? 0) > 1) parts.push(`${step.attempts} attempts`);
  if (step.nextAttemptAt && (step.status === 'retrying' || step.status === 'waiting')) {
    parts.push(`${isCondition ? 'next check' : 'next attempt'} ${formatTime(step.nextAttemptAt)}`);
  }
  if (step.kind === 'wait' && step.waitUntil && (step.status === 'waiting' || step.status === 'not-finished')) {
    parts.push(`until ${formatTime(step.waitUntil)}`);
  }
  if (step.invokedFunction) parts.push(`calls ${step.invokedFunction}`);
  return parts.join(', ');
};

/** One line per step, nested operations indented, followed by their errors and outputs. */
export const formatRunSteps = (steps: readonly RunStep[], options: TextOptions = {}): string[] => {
  const formatTime = options.formatTime ?? defaultFormatTime;
  const rows = flattenRunSteps(steps);
  const labels = rows.map(({ step, depth }) => `${'  '.repeat(depth)}${treeLabel(step)}`);
  const width = Math.min(40, Math.max(...labels.map((label) => label.length), 4));
  const lines: string[] = [];
  rows.forEach(({ step, depth }, index) => {
    const indent = `  ${' '.repeat(14)}${'  '.repeat(depth)}  `;
    const detail = stepDetail(step, { formatTime });
    lines.push(
      `  ${stepStatusWords[step.status].padEnd(12)}  ${labels[index].padEnd(width)}${step.name && (step.kind !== 'step' || step.subType === 'WaitForCondition') ? `  ${kindLabel(step)}` : ''}${detail ? `  ${detail}` : ''}`.trimEnd()
    );
    const shownErrors =
      step.errors.length > 3 && step.errors.every((error) => errorText(error) === errorText(step.errors[0]))
        ? [{ ...step.errors.at(-1), attempt: undefined, label: `all ${step.errors.length} attempts failed` }]
        : step.errors.map((error) => ({
            ...error,
            label: error.attempt !== undefined ? `attempt ${error.attempt} failed` : 'failed'
          }));
    for (const error of shownErrors) lines.push(`${indent}${error.label}: ${oneLine(errorText(error))}`);
    if (step.status === 'waiting-for-callback') lines.push(`${indent}step id: ${step.id}`);
    const output = payloadText(step.output);
    if (output !== undefined && step.kind !== 'group') lines.push(`${indent}output: ${output}`);
  });
  return lines;
};

export const formatRunDetail = (
  { workflowName, detail, history }: { workflowName: string; detail: RunDetailJson; history: RunHistory },
  options: TextOptions = {}
): string => {
  const formatTime = options.formatTime ?? defaultFormatTime;
  const header = [
    formatRunStatus(detail.status),
    detail.startedAt && `started ${formatTime(detail.startedAt)}`,
    detail.durationMs !== undefined &&
      `${detail.status === 'RUNNING' ? 'running for' : 'took'} ${formatDuration(detail.durationMs)}`,
    detail.codeVersion && `code version ${detail.codeVersion}`
  ].filter(Boolean);
  const lines = [`${workflowName} run ${detail.runId}`, header.join(' · '), ''];
  if (detail.pauseReason) lines.push(`Paused: ${detail.pauseReason}`, '');
  if (history.steps.length) {
    lines.push('Steps', ...formatRunSteps(history.steps, { ...options, formatTime }), '');
    if (flattenRunSteps(history.steps).some(({ step }) => step.durationIsLowerBound))
      lines.push(
        '"at least": AWS may have saved the step\'s start late, so the step may have run longer. Its start was saved over 500 ms after the invocation began. A new Lambda instance can cause that, and so can work done before the step, like replaying earlier steps or building a map\'s input.',
        ''
      );
  } else {
    lines.push(detail.status === 'RUNNING' ? 'No steps yet.' : 'No steps.', '');
  }
  const failedInvocations = history.invocations.filter((invocation) => invocation.error);
  if (failedInvocations.length) {
    // Errors outside any step, for example a crash while the code loads, appear only here.
    const counts = new Map<string, number>();
    for (const { error } of failedInvocations) counts.set(errorText(error), (counts.get(errorText(error)) ?? 0) + 1);
    lines.push(
      'Invocation errors',
      ...[...counts].map(([text, count]) => `  ${count > 1 ? `${count} invocations: ` : ''}${oneLine(text)}`),
      ''
    );
  }
  if (detail.input !== undefined) lines.push(`Input\n  ${prettyPayload(detail.input)}`, '');
  if (detail.output !== undefined) lines.push(`Output\n  ${prettyPayload(detail.output)}`, '');
  if (detail.error) lines.push(`Error\n  ${errorText(detail.error)}`, '');
  return lines.join('\n').trimEnd();
};

export const runListRows = (runs: readonly RunSummaryJson[], options: TextOptions = {}) => {
  const formatTime = options.formatTime ?? defaultFormatTime;
  return runs.map((run) => [
    run.runId,
    formatRunStatus(run.status),
    run.startedAt ? formatTime(run.startedAt) : '-',
    formatDuration(run.durationMs) || '-',
    run.codeVersion ?? '-'
  ]);
};

export const RUN_LIST_HEADER = ['Run ID', 'Status', 'Started', 'Duration', 'Code version'];
