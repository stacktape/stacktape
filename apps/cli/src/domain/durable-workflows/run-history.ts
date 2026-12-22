/**
 * Turns the flat event list of `GetDurableExecutionHistory` into the steps of one workflow run.
 *
 * Events of one operation share an `Id`; nested operations (parallel branches, map items, child contexts) point to
 * their parent through `ParentId`. The model is pure so the CLI and its tests read the same thing from AWS output and
 * from saved JSON. Timestamps arrive as `Date` from the SDK and as strings from saved JSON; both are accepted.
 */

type Timestamp = Date | string;

type HistoryPayload = { Payload?: string; Truncated?: boolean };
type HistoryErrorObject = { ErrorMessage?: string; ErrorType?: string; ErrorData?: string; StackTrace?: string[] };
type HistoryError = { Payload?: HistoryErrorObject; Truncated?: boolean };

export type DurableHistoryEvent = {
  EventType?: string;
  SubType?: string;
  EventId?: number;
  Id?: string;
  Name?: string;
  EventTimestamp?: Timestamp;
  ParentId?: string;
  ExecutionStartedDetails?: { Input?: HistoryPayload; ExecutionTimeout?: number };
  ExecutionSucceededDetails?: { Result?: HistoryPayload };
  ExecutionFailedDetails?: { Error?: HistoryError };
  ExecutionTimedOutDetails?: { Error?: HistoryError };
  ExecutionStoppedDetails?: { Error?: HistoryError };
  ExecutionPausedDetails?: {
    PauseRequestTimestamp?: Timestamp;
    ExecutionTimeoutPaused?: boolean;
    Reason?: HistoryPayload;
  };
  ExecutionResumedDetails?: { ResumeRequestTimestamp?: Timestamp; Reason?: HistoryPayload };
  ContextSucceededDetails?: { Result?: HistoryPayload };
  ContextFailedDetails?: { Error?: HistoryError };
  WaitStartedDetails?: { Duration?: number; ScheduledEndTimestamp?: Timestamp };
  WaitCancelledDetails?: { Error?: HistoryError };
  StepSucceededDetails?: { Result?: HistoryPayload; RetryDetails?: HistoryRetryDetails };
  StepFailedDetails?: { Error?: HistoryError; RetryDetails?: HistoryRetryDetails };
  ChainedInvokeStartedDetails?: { FunctionName?: string; Input?: HistoryPayload; DurableExecutionArn?: string };
  ChainedInvokeSucceededDetails?: { Result?: HistoryPayload };
  ChainedInvokeFailedDetails?: { Error?: HistoryError };
  ChainedInvokeTimedOutDetails?: { Error?: HistoryError };
  ChainedInvokeStoppedDetails?: { Error?: HistoryError };
  CallbackStartedDetails?: { CallbackId?: string; HeartbeatTimeout?: number; Timeout?: number };
  CallbackSucceededDetails?: { Result?: HistoryPayload };
  CallbackFailedDetails?: { Error?: HistoryError };
  CallbackTimedOutDetails?: { Error?: HistoryError };
  InvocationCompletedDetails?: {
    StartTimestamp?: Timestamp;
    EndTimestamp?: Timestamp;
    RequestId?: string;
    Error?: HistoryError;
  };
};

type HistoryRetryDetails = { CurrentAttempt?: number; NextAttemptDelaySeconds?: number };

export type RunStepKind = 'step' | 'wait' | 'callback' | 'invoke' | 'group';

/**
 * - `running`: started and not finished.
 * - `retrying`: the last attempt failed and AWS scheduled another one (`nextAttemptAt`).
 * - `paused`: the last attempt failed and the workflow's retry strategy paused the run instead of retrying.
 * - `waiting`: a wait that has not ended yet (`waitUntil`), or a `waitForCondition` check that runs again at
 *   `nextAttemptAt`.
 * - `waiting-for-callback`: a callback that nobody has answered yet (`callbackId`).
 * - `not-finished`: the run ended (stopped, failed elsewhere or timed out) before this operation finished.
 */
export type RunStepStatus =
  | 'running'
  | 'retrying'
  | 'paused'
  | 'waiting'
  | 'waiting-for-callback'
  | 'succeeded'
  | 'failed'
  | 'timed-out'
  | 'stopped'
  | 'cancelled'
  | 'not-finished';

export type RunError = { type?: string; message?: string; data?: string; stackTrace?: string[]; truncated?: boolean };

export type RunStepAttemptError = RunError & { attempt?: number; at?: string };

export type RunPayload = { value: string; truncated: boolean };

export type RunStep = {
  /** AWS operation id. Stable within one run. */
  id: string;
  name?: string;
  /**
   * `name`, or for an unnamed operation its role under the nearest named ancestor, for example the callback and the
   * submitter step that `waitForCallback('approval', ...)` creates: `approval (callback)`, `approval (submitter)`.
   */
  displayName: string;
  kind: RunStepKind;
  /** AWS sub type, for example `Step`, `Wait`, `Parallel`, `Map`, `RunInChildContext`, `WaitForCallback`. */
  subType?: string;
  status: RunStepStatus;
  startedAt?: string;
  endedAt?: string;
  /** Milliseconds. For steps whose start was checkpointed with their end, measured from the previous checkpoint. */
  durationMs?: number;
  /** The step may have run longer than `durationMs`: AWS may have saved its start late (`LATE_START_MS`). */
  durationIsLowerBound?: true;
  attempts?: number;
  /** One entry per failed attempt, oldest first. */
  errors: RunStepAttemptError[];
  nextAttemptAt?: string;
  waitUntil?: string;
  waitSeconds?: number;
  callbackId?: string;
  callbackTimeoutSeconds?: number;
  callbackHeartbeatTimeoutSeconds?: number;
  invokedFunction?: string;
  input?: RunPayload;
  output?: RunPayload;
  children: RunStep[];
};

export type RunInvocation = { requestId?: string; startedAt?: string; endedAt?: string; error?: RunError };

export type RunHistory = {
  status?: 'RUNNING' | 'PAUSED' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'STOPPED';
  /** Why the run paused, while it is paused. */
  pauseReason?: string;
  startedAt?: string;
  endedAt?: string;
  runTimeoutSeconds?: number;
  input?: RunPayload;
  output?: RunPayload;
  error?: RunError;
  steps: RunStep[];
  invocations: RunInvocation[];
};

export const toIso = (value: Timestamp | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const toMs = (value: string | undefined) => (value === undefined ? undefined : Date.parse(value));

const toPayload = (payload: HistoryPayload | undefined): RunPayload | undefined =>
  payload?.Payload === undefined ? undefined : { value: payload.Payload, truncated: !!payload.Truncated };

export const toRunError = (error: HistoryError | undefined): RunError | undefined => {
  if (!error?.Payload) return undefined;
  const { ErrorType, ErrorMessage, ErrorData, StackTrace } = error.Payload;
  return {
    ...(ErrorType !== undefined && { type: ErrorType }),
    ...(ErrorMessage !== undefined && { message: ErrorMessage }),
    ...(ErrorData !== undefined && { data: ErrorData }),
    ...(!!StackTrace?.length && { stackTrace: StackTrace }),
    ...(error.Truncated && { truncated: true })
  };
};

const kindOf = (eventType: string): RunStepKind | undefined => {
  if (eventType.startsWith('Step')) return 'step';
  if (eventType.startsWith('Wait')) return 'wait';
  if (eventType.startsWith('Callback')) return 'callback';
  if (eventType.startsWith('ChainedInvoke')) return 'invoke';
  if (eventType.startsWith('Context')) return 'group';
  return undefined;
};

const addSeconds = (iso: string | undefined, seconds: number) =>
  iso === undefined ? undefined : new Date(Date.parse(iso) + seconds * 1000).toISOString();

const isUnfinished = (status: RunStepStatus) =>
  status === 'running' ||
  status === 'retrying' ||
  status === 'paused' ||
  status === 'waiting' ||
  status === 'waiting-for-callback';

const applyEvent = (step: RunStep, event: DurableHistoryEvent, at: string | undefined) => {
  switch (event.EventType) {
    case 'StepStarted': {
      step.attempts = (step.attempts ?? 0) + 1;
      step.status = 'running';
      step.nextAttemptAt = undefined;
      break;
    }
    case 'StepSucceeded': {
      const details = event.StepSucceededDetails;
      step.output = toPayload(details?.Result);
      step.attempts = Math.max(step.attempts ?? 0, details?.RetryDetails?.CurrentAttempt ?? 1);
      // A waitForCondition check that is not satisfied yet succeeds with the state and a delay before the next check.
      const delay = details?.RetryDetails?.NextAttemptDelaySeconds;
      if (delay !== undefined) {
        step.status = 'waiting';
        step.nextAttemptAt = addSeconds(at, delay);
      } else {
        step.status = 'succeeded';
        step.endedAt = at;
      }
      break;
    }
    case 'StepFailed': {
      const details = event.StepFailedDetails;
      const attempt = details?.RetryDetails?.CurrentAttempt;
      step.errors.push({ ...toRunError(details?.Error), ...(attempt !== undefined && { attempt }), at });
      step.attempts = Math.max(step.attempts ?? 0, attempt ?? 1);
      const delay = details?.RetryDetails?.NextAttemptDelaySeconds;
      if (delay !== undefined) {
        step.status = 'retrying';
        step.nextAttemptAt = addSeconds(at, delay);
      } else {
        step.status = 'failed';
        step.endedAt = at;
      }
      break;
    }
    case 'WaitStarted': {
      const details = event.WaitStartedDetails;
      step.status = 'waiting';
      step.waitUntil = toIso(details?.ScheduledEndTimestamp);
      step.waitSeconds = details?.Duration;
      break;
    }
    case 'WaitSucceeded': {
      step.status = 'succeeded';
      step.endedAt = at;
      break;
    }
    case 'WaitCancelled': {
      step.status = 'cancelled';
      step.endedAt = at;
      const error = toRunError(event.WaitCancelledDetails?.Error);
      if (error) step.errors.push({ ...error, at });
      break;
    }
    case 'CallbackStarted': {
      const details = event.CallbackStartedDetails;
      step.status = 'waiting-for-callback';
      step.callbackId = details?.CallbackId;
      step.callbackTimeoutSeconds = details?.Timeout || undefined;
      step.callbackHeartbeatTimeoutSeconds = details?.HeartbeatTimeout || undefined;
      break;
    }
    case 'CallbackSucceeded': {
      step.status = 'succeeded';
      step.output = toPayload(event.CallbackSucceededDetails?.Result);
      step.endedAt = at;
      break;
    }
    case 'CallbackFailed':
    case 'CallbackTimedOut': {
      const details = event.CallbackFailedDetails ?? event.CallbackTimedOutDetails;
      step.status = event.EventType === 'CallbackFailed' ? 'failed' : 'timed-out';
      const error = toRunError(details?.Error);
      if (error) step.errors.push({ ...error, at });
      step.endedAt = at;
      break;
    }
    case 'ChainedInvokeStarted': {
      const details = event.ChainedInvokeStartedDetails;
      step.status = 'running';
      step.invokedFunction = details?.FunctionName;
      step.input = toPayload(details?.Input);
      break;
    }
    case 'ChainedInvokeSucceeded': {
      step.status = 'succeeded';
      step.output = toPayload(event.ChainedInvokeSucceededDetails?.Result);
      step.endedAt = at;
      break;
    }
    case 'ChainedInvokeFailed':
    case 'ChainedInvokeTimedOut':
    case 'ChainedInvokeStopped': {
      const details =
        event.ChainedInvokeFailedDetails ?? event.ChainedInvokeTimedOutDetails ?? event.ChainedInvokeStoppedDetails;
      step.status =
        event.EventType === 'ChainedInvokeFailed'
          ? 'failed'
          : event.EventType === 'ChainedInvokeTimedOut'
            ? 'timed-out'
            : 'stopped';
      const error = toRunError(details?.Error);
      if (error) step.errors.push({ ...error, at });
      step.endedAt = at;
      break;
    }
    case 'ContextStarted': {
      step.status = 'running';
      break;
    }
    case 'ContextSucceeded': {
      step.status = 'succeeded';
      step.output = toPayload(event.ContextSucceededDetails?.Result);
      step.endedAt = at;
      break;
    }
    case 'ContextFailed': {
      step.status = 'failed';
      const error = toRunError(event.ContextFailedDetails?.Error);
      if (error) step.errors.push({ ...error, at });
      step.endedAt = at;
      break;
    }
    case undefined:
      // An event without a type changes nothing.
      break;
  }
};

const terminalExecutionStatus: Record<string, RunHistory['status']> = {
  ExecutionSucceeded: 'SUCCEEDED',
  ExecutionFailed: 'FAILED',
  ExecutionTimedOut: 'TIMED_OUT',
  ExecutionStopped: 'STOPPED'
};

/**
 * How long after its invocation started a step's recorded start must come for that start to count as late. The SDK
 * saves a step's start while the step runs. On a warm instance an invocation's first step start is recorded 30 to 190
 * ms after the invocation started, within about 50 ms of the code (recorded on AWS, 1 Dec 2026). On a new instance it
 * comes 1.0 to 1.6 s after, and that first save lands 300 to 500 ms after the step's code started, so a step of about
 * 600 ms is recorded as about 100 ms. Only the starts saved first in the invocation are affected.
 */
export const LATE_START_MS = 500;

/**
 * Builds the run's steps in the order they started, with nested operations under their parent. Pass every page of the
 * history; events are ordered by their id.
 */
export const buildRunHistory = (events: readonly DurableHistoryEvent[]): RunHistory => {
  const sorted = [...events].sort((a, b) => (a.EventId ?? 0) - (b.EventId ?? 0));
  const run: RunHistory = { steps: [], invocations: [] };
  const steps = new Map<string, RunStep>();
  const parents = new Map<string, string | undefined>();
  /** Last event time before each operation's first event, used when its start was checkpointed lazily. */
  const previousEventAt = new Map<string, string | undefined>();
  let lastEventAt: string | undefined;
  /** Step starts recorded since the last completed invocation, and the steps whose first start was saved late. */
  let startsSinceInvocation: { id: string; at: number; savedWithEnd?: true }[] = [];
  const lateFirstStarts = new Set<string>();

  for (const event of sorted) {
    const at = toIso(event.EventTimestamp);
    const eventType = event.EventType ?? '';

    if (eventType === 'ExecutionStarted') {
      run.status = 'RUNNING';
      run.startedAt = at;
      run.input = toPayload(event.ExecutionStartedDetails?.Input);
      run.runTimeoutSeconds = event.ExecutionStartedDetails?.ExecutionTimeout;
    } else if (eventType === 'ExecutionPaused') {
      run.status = 'PAUSED';
      run.pauseReason = event.ExecutionPausedDetails?.Reason?.Payload;
    } else if (eventType === 'ExecutionResumed') {
      run.status = 'RUNNING';
      run.pauseReason = undefined;
    } else if (terminalExecutionStatus[eventType]) {
      run.status = terminalExecutionStatus[eventType];
      run.endedAt = at;
      run.output = toPayload(event.ExecutionSucceededDetails?.Result);
      run.error = toRunError(
        event.ExecutionFailedDetails?.Error ??
          event.ExecutionTimedOutDetails?.Error ??
          event.ExecutionStoppedDetails?.Error
      );
    } else if (eventType === 'InvocationCompleted') {
      const details = event.InvocationCompletedDetails;
      run.invocations.push({
        requestId: details?.RequestId,
        startedAt: toIso(details?.StartTimestamp),
        endedAt: toIso(details?.EndTimestamp),
        ...(details?.Error && { error: toRunError(details.Error) })
      });
      const invocationStart = toMs(toIso(details?.StartTimestamp));
      const firstStart = Math.min(...startsSinceInvocation.map(({ at: startAt }) => startAt));
      if (invocationStart !== undefined && firstStart - invocationStart > LATE_START_MS) {
        // A start saved together with its end has no duration of its own to bound; only one saved on its own is late.
        const lateStarts = startsSinceInvocation.filter(
          (start) =>
            start.at === firstStart && !start.savedWithEnd && toMs(steps.get(start.id)?.startedAt) === firstStart
        );
        for (const start of lateStarts) lateFirstStarts.add(start.id);
      }
      startsSinceInvocation = [];
    } else {
      const kind = kindOf(eventType);
      if (kind && event.Id) {
        let step = steps.get(event.Id);
        if (!step) {
          step = {
            id: event.Id,
            ...(event.Name !== undefined && { name: event.Name }),
            displayName: event.Name ?? '',
            kind,
            ...(event.SubType !== undefined && { subType: event.SubType }),
            status: 'running',
            startedAt: at,
            errors: [],
            children: []
          };
          steps.set(event.Id, step);
          parents.set(event.Id, event.ParentId);
          previousEventAt.set(event.Id, lastEventAt);
        }
        applyEvent(step, event, at);
        const eventAt = toMs(at);
        if (eventType === 'StepStarted' && eventAt !== undefined)
          startsSinceInvocation.push({ id: event.Id, at: eventAt });
        const start =
          eventType === 'StepSucceeded' || eventType === 'StepFailed'
            ? startsSinceInvocation.findLast(({ id }) => id === event.Id)
            : undefined;
        if (start && start.at === eventAt) start.savedWithEnd = true;
      }
    }
    lastEventAt = at;
  }

  for (const step of steps.values()) {
    if (run.status === 'PAUSED' && step.status === 'retrying') {
      step.status = 'paused';
      step.nextAttemptAt = undefined;
    } else if (run.status && run.status !== 'RUNNING' && run.status !== 'PAUSED' && isUnfinished(step.status)) {
      step.status = 'not-finished';
      step.nextAttemptAt = undefined;
    }
    step.durationMs = durationOf(step, previousEventAt.get(step.id), run.invocations);
    if (step.durationMs !== undefined && lateFirstStarts.has(step.id) && toMs(step.endedAt) !== toMs(step.startedAt))
      step.durationIsLowerBound = true;
  }

  for (const [id, step] of steps) {
    const parentId = parents.get(id);
    const parent = parentId ? steps.get(parentId) : undefined;
    (parent ? parent.children : run.steps).push(step);
    if (!step.displayName) step.displayName = displayNameOf(step, id, parents, steps);
  }
  return run;
};

const roleOf = (step: RunStep, parent: RunStep | undefined) => {
  if (step.kind === 'step' && parent?.subType === 'WaitForCallback') return 'submitter';
  if (step.kind === 'group') return (step.subType ?? 'group').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return step.kind;
};

const displayNameOf = (
  step: RunStep,
  id: string,
  parents: Map<string, string | undefined>,
  steps: Map<string, RunStep>
): string => {
  const parent = steps.get(parents.get(id) ?? '');
  let ancestorId = parents.get(id);
  while (ancestorId) {
    const ancestor = steps.get(ancestorId);
    if (ancestor?.name) return `${ancestor.name} (${roleOf(step, parent)})`;
    ancestorId = parents.get(ancestorId);
  }
  return roleOf(step, parent);
};

/**
 * AWS checkpoints a step's start together with its result unless the step asks for at-most-once semantics, so both
 * events carry the end time. In that case the step ran at most from the previous checkpoint, or from the start of the
 * invocation that ran it, whichever is later. Across retries, the duration spans the first start to the end.
 */
const durationOf = (step: RunStep, previousAt: string | undefined, invocations: RunInvocation[]) => {
  const end = toMs(step.endedAt);
  const start = toMs(step.startedAt);
  if (end === undefined || start === undefined) return undefined;
  if (step.kind !== 'step' || end > start) return end - start;
  const invocation = invocations.find(
    ({ startedAt, endedAt }) => (toMs(startedAt) ?? Infinity) <= end && end <= (toMs(endedAt) ?? -Infinity)
  );
  const lowerBound = Math.max(toMs(invocation?.startedAt) ?? -Infinity, toMs(previousAt) ?? -Infinity);
  return Number.isFinite(lowerBound) ? Math.max(0, end - lowerBound) : 0;
};

/** Steps flattened depth first, with their nesting depth. */
export const flattenRunSteps = (steps: readonly RunStep[], depth = 0): { step: RunStep; depth: number }[] =>
  steps.flatMap((step) => [{ step, depth }, ...flattenRunSteps(step.children, depth + 1)]);

/** Callbacks that wait for an answer, depth first. */
export const pendingCallbacks = (history: RunHistory): RunStep[] =>
  flattenRunSteps(history.steps)
    .map(({ step }) => step)
    .filter((step) => step.status === 'waiting-for-callback' && step.callbackId);

/** The innermost unfinished operation, used as the run's "current step". */
export const currentStep = (history: RunHistory): RunStep | undefined =>
  flattenRunSteps(history.steps)
    .map(({ step }) => step)
    .filter((step) => isUnfinished(step.status))
    .at(-1);
