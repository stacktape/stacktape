import {
  acquireStackLock,
  STACK_LOCK_LEASE_MS,
  STACK_LOCK_RUNTIME_GUARD_MS,
  StackLockedError,
  StackLockLostError,
  type HeldStackLock
} from '@domain-services/stack-operation-lock/lock';
import type { StacktapeFeature } from './contracts';
import { isSettledStackStatus, type RecordStore } from './record-store';
import {
  type FeatureState,
  type StageOperation,
  type StageStateRecord,
  type UnknownOutcome,
  OperationInFlightError,
  readStageState,
  StageStateBusyError,
  StageStateFormatError,
  StageStateMissingError,
  StageWriterReplacedError,
  StaleGenerationError,
  updateStageState
} from './stage-state';

/**
 * The rules for changing a customer's resources at run time, in one place.
 *
 * Sleep, resize and spend stops change resources that CloudFormation and the CLI also change. A writer may change a
 * resource only while all of this holds, and `openRuntimeWriter` and `confirm()` check all of it:
 *
 * 1. It holds the stack's lease, the same one a deploy, rollback or delete holds for its whole run
 *    (`src/domain/stack-operation-lock/lock.ts`). It never takes over a lease that a CLI operation left behind.
 * 2. More than the guard time is left of that lease (`STACK_LOCK_RUNTIME_GUARD_MS`). Nobody takes a run's lease over
 *    until it has ended and the guard time has passed, so a call that is started in time has landed before the next
 *    holder looks at the resource.
 * 3. The lease is still the tenure it took, live and continued at most once. The state record refuses the claim of a
 *    writer whose lease is older than the last writer's, and the writes of every writer but the last.
 * 4. The generation is the one it started with. Every CLI operation changes it.
 * 5. The settings revision this code was deployed with is the one in effect. A run of an earlier release stops.
 * 6. CloudFormation is not changing the stack and did not leave it half-done.
 *
 * Change a resource only through `mutate()`. It checks all of this right before the call, gives the call 15 seconds,
 * and says what became of it. A call without a clear answer may still be applied by AWS, however the resource looks
 * right after it. The writer then stops and leaves its lease to end instead of giving it back, so whoever takes the
 * lease next has waited long enough for AWS to have applied the request or dropped it.
 */
export type RuntimeWriter = {
  /** The generation this writer started with. */
  generation: number;
  /**
   * This writer's hold on the lease. To continue in a later invocation of the same run: `close({ keepLease: true })`,
   * keep this value in the run, and open the next writer with `resume: tenure`. It works once, and only while the
   * lease is live: the writer that continues has a new `tenure`.
   */
  tenure: string;
  /**
   * The operation of this feature that another writer left in flight: it recorded the operation and did not record its
   * end. Only a writer that opens fresh sees one. Finish or undo it, from its `before`, before starting another
   * operation: `withOperationStarted` refuses to record a second one over it.
   */
  interrupted:
    | {
        operation: StageOperation;
        before?: Record<string, unknown>;
        /**
         * A call of that writer got no clear answer (`mutate()` returned `unknown`). The lease has ended since, so AWS
         * has applied the call or dropped it: read the resource to learn which, before finishing or undoing anything.
         */
        unknownOutcome?: UnknownOutcome;
      }
    | undefined;
  /** The feature's state as read when the writer opened or last confirmed. */
  state: () => FeatureState | undefined;
  /** The whole record as last read, to look at what another feature has in flight on a resource both change. */
  record: () => StageStateRecord;
  /**
   * The one way to change a resource. `call` makes one request that changes something, and passes `signal` to it:
   * `writer.mutate('set the size of the web service to 0', (signal) => ecs.send(command, { abortSignal: signal }))`.
   * Return what the AWS client returns, so the writer sees how many attempts the client made.
   *
   * It renews the lease and checks everything above first, and throws an error for which `isBackOffError` is true when
   * this writer may not change anything: `call` is then not run. The call gets `RUNTIME_CALL_TIMEOUT_MS` in all, the
   * client's retries included: at that moment `signal` aborts and `mutate` returns, also when the client ignores the
   * signal.
   *
   * `description` says in plain words what the call changes. It is written to the state record when the outcome is
   * unknown: no payload, no secret, no AWS response.
   */
  mutate: <T>(description: string, call: (signal: AbortSignal) => Promise<T> | T) => Promise<MutationResult<T>>;
  /**
   * Renews the lease and checks everything above again. Throws an error for which `isBackOffError` is true when this
   * writer may no longer change anything. Returns the feature's current state. `mutate()` does this itself: call it
   * directly only to read the state under the lease.
   */
  confirm: () => Promise<FeatureState | undefined>;
  /**
   * For code from before `mutate()`, which called `confirm()` and passed `signal()` to its call. `deadline()` is until
   * when (epoch milliseconds) the last `confirm()` covers the start of a change, and `signal()` aborts at that moment.
   * A writer whose signal fired leaves its lease to end. That is all the protection this way has: a call that failed
   * for any other reason without a clear answer is not noticed. Use `mutate()`.
   */
  deadline: () => number;
  signal: () => AbortSignal;
  /** Writes the feature's state, fenced by the generation and by this writer's tenure. */
  update: (update: (state: FeatureState | undefined) => FeatureState) => Promise<FeatureState>;
  /**
   * Writes another feature's state, fenced like `update`. Only for a hand-over both features define: spend
   * protection's undo puts a service's task count into what sleep brings back (`SleepingServices`). Return `undefined`
   * to leave it as it is.
   */
  updateOther: (
    feature: StacktapeFeature,
    update: (state: FeatureState | undefined) => FeatureState | undefined
  ) => Promise<void>;
  /**
   * Gives the lease back. With `keepLease`, the lease stays held for a later invocation of the same run, which must
   * open its writer with `resume: tenure` within the lease time (two minutes).
   *
   * After a call with an unknown outcome it does neither: the lease is left to end, and nobody takes it before the
   * lease time and the guard time have passed.
   */
  close: (options?: { keepLease?: boolean }) => Promise<void>;
};

/** What became of a call that changes a resource. */
export type MutationResult<T> =
  /** AWS applied it. */
  | { outcome: 'succeeded'; value: T }
  /**
   * AWS answered that it did not apply it: an error of the 4xx kind to the only attempt that was sent. `code` is the
   * name of AWS's error, for example `AccessDeniedException`. The writer goes on as before.
   */
  | { outcome: 'refused'; code: string; error: unknown }
  /**
   * Nobody knows: the 15 seconds ran out, the connection failed, AWS reported an error of its own (5xx), the client
   * tried more than once, or `call` threw something else. AWS may still apply the request. Reading the resource now
   * settles nothing. Stop: leave the operation recorded as in flight and return. The writer refuses everything from
   * here on but `close()`, and the next writer finds `interrupted.unknownOutcome`.
   */
  | { outcome: 'unknown'; error: unknown };

export { OperationInFlightError, StackLockedError, StackLockLostError, StageWriterReplacedError };

/** The settings revision this code was deployed with is not the one in effect: it belongs to another release. */
export class StaleSettingsError extends Error {
  constructor(own: string, active: string | undefined) {
    super(`This code runs with settings revision ${own}, and the stack now uses ${active ?? 'none'}.`);
  }
}

/** CloudFormation is changing the stack, or left it in a state that needs a deploy or a rollback first. */
export class StackNotSettledError extends Error {
  constructor(status: string | undefined) {
    super(`The stack is ${status ?? 'gone'}, so nothing may change its resources at run time.`);
  }
}

/**
 * True for the errors that tell a writer to stop without changing anything and leave the work to a later attempt:
 * another operation holds or took the lease, a CLI operation reconciled the stack, the stack runs another release or is
 * being changed by CloudFormation, or the stack has no readable state.
 */
export const isBackOffError = (error: unknown): boolean =>
  error instanceof StackLockedError ||
  error instanceof StackLockLostError ||
  error instanceof LeaseEndingError ||
  error instanceof ChangeOutcomeUnknownError ||
  error instanceof StageWriterReplacedError ||
  error instanceof StaleGenerationError ||
  error instanceof StaleSettingsError ||
  error instanceof StackNotSettledError ||
  error instanceof StageStateMissingError ||
  error instanceof StageStateFormatError ||
  error instanceof StageStateBusyError;

/**
 * A call of this writer may have reached AWS without a clear answer, so AWS may still apply it. The writer changes
 * nothing more, records nothing more and leaves its lease to end.
 */
export class ChangeOutcomeUnknownError extends Error {
  constructor(description: string) {
    super(`It is not known whether AWS applied "${description}", so this writer changes nothing more.`);
  }
}

/** Too little of the lease is left to start a change. Renewing it took too long, or this invocation stalled. */
export class LeaseEndingError extends Error {
  constructor() {
    super('Too little of the lease is left to start a change.');
  }
}

/**
 * How long `mutate()` gives a call that changes a resource, the client's retries included. Half the guard time. The
 * limit is the writer's own: the timeout of an AWS client does not end a request (the handler only logs a warning when
 * `requestTimeout` passes), and its retries each start a new one.
 */
export const RUNTIME_CALL_TIMEOUT_MS = STACK_LOCK_RUNTIME_GUARD_MS / 2;

/** How many requests the AWS client sent for an answer or an error. One when it does not say. */
const attemptsOf = (answer: unknown): number => {
  const attempts = (answer as { $metadata?: { attempts?: unknown } } | null | undefined)?.$metadata?.attempts;
  return typeof attempts === 'number' ? attempts : 1;
};

/**
 * The name of AWS's error when the error says for certain that the request was not applied: AWS answered the only
 * attempt with a status of the 4xx kind. Everything else leaves it open: no answer at all, an error of AWS's own
 * (5xx), an answer to a retry (the attempt before it may still land), or a timeout that AWS reports with a 4xx status.
 */
const refusalCodeOf = (error: unknown): string | undefined => {
  const { name, $metadata } = (error ?? {}) as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  const status = $metadata?.httpStatusCode;
  if (typeof status !== 'number' || status < 400 || status > 499 || status === 408) return undefined;
  if (attemptsOf(error) > 1) return undefined;
  const code = typeof name === 'string' && name ? name : `HTTP ${status}`;
  return /timeout/iu.test(code) ? undefined : code;
};

/** How long after it was renewed a lease covers the start of a change. */
const CHANGE_WINDOW_MS = STACK_LOCK_LEASE_MS - STACK_LOCK_RUNTIME_GUARD_MS;

/**
 * Takes the stack's lease and opens the state record for one feature.
 *
 * `leaseStore`, `stateStore`, `backupStore`, `settingsRevision` and `stackStatus` come from `createRuntimeStores`.
 * `holderId` names the writer: use the workflow run's ARN. `expectedGeneration` is the generation the run was started
 * for (`authorizedGenerationOf(event)`). `resume` continues the lease an earlier invocation of the run kept: once, and
 * only while that lease is live. A run whose lease has ended starts over with a writer without `resume`, which reads
 * the state again and finds what the run left as `interrupted`.
 *
 * Throws an error for which `isBackOffError` is true when the writer may not act now.
 */
export const openRuntimeWriter = async ({
  feature,
  leaseStore,
  stateStore,
  backupStore,
  settingsRevision,
  stackStatus,
  holderId,
  operation,
  expectedGeneration,
  resume,
  now = Date.now,
  monotonicNow = () => performance.now(),
  setTimer = (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  }
}: {
  feature: StacktapeFeature;
  leaseStore: RecordStore;
  stateStore: RecordStore;
  backupStore?: RecordStore;
  /** The settings revision this code was deployed with (`STP_STAGE_SETTINGS_REVISION`). */
  settingsRevision: string;
  /** The stack's CloudFormation status now, or `undefined` when the stack is gone. */
  stackStatus: () => Promise<string | undefined>;
  holderId: string;
  /** Shown to a CLI command that waits for this writer, for example `stage-power sleep`. */
  operation: string;
  expectedGeneration?: number;
  /** The `tenure` of the writer that an earlier invocation of this run closed with `keepLease`. */
  resume?: string;
  now?: () => number;
  /** A clock that only goes forward, for the time left of the lease. */
  monotonicNow?: () => number;
  /** Runs `callback` after `ms` and returns what cancels it: the timer for the limit of a call. */
  setTimer?: (callback: () => void, ms: number) => () => void;
}): Promise<RuntimeWriter> => {
  // Counted from before the lease is asked for, so the time left is never overestimated.
  let renewedAt = monotonicNow();
  const assertTimeLeft = () => {
    if (monotonicNow() - renewedAt >= CHANGE_WINDOW_MS) throw new LeaseEndingError();
  };
  const lease: HeldStackLock = await acquireStackLock({
    store: leaseStore,
    invocationId: holderId,
    operation,
    heldBy: 'Stacktape, inside the stack',
    kind: 'runtime',
    resumeTenureId: resume,
    // The lease a CLI operation left behind stays for the next CLI operation, which repairs what was left half-done.
    mayTakeOver: (holder) => holder.kind === 'runtime',
    now
  });
  const tenure = lease.tenureId;
  let generation = expectedGeneration;

  /** Everything but the lease: the record must be this generation and release, and CloudFormation must be at rest. */
  const check = async (): Promise<StageStateRecord> => {
    const stored = await readStageState(stateStore);
    if (!stored) throw new StageStateMissingError();
    const { record } = stored;
    if (generation !== undefined && record.generation !== generation) {
      throw new StaleGenerationError(generation, record.generation);
    }
    if (record.settingsRevision !== settingsRevision) {
      throw new StaleSettingsError(settingsRevision, record.settingsRevision);
    }
    const status = await stackStatus();
    if (!isSettledStackStatus(status)) throw new StackNotSettledError(status);
    return record;
  };

  let record: StageStateRecord;
  let interrupted: RuntimeWriter['interrupted'];
  const claim = { tenureId: tenure, holderId, feature, fence: lease.fence };
  try {
    record = await check();
    generation = record.generation;
    // An invocation that stalled after it took the lease must not claim the record once its lease may be gone.
    assertTimeLeft();
    if (resume) {
      // The lock still carried the kept tenure, so nobody else held the lease. The record must agree. Its entry is
      // moved to the new tenure, and the write is refused if anyone else opened the record meanwhile.
      record = await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: generation,
        expectedWriter: resume,
        update: (current) => ({ ...current, writer: claim })
      });
    } else {
      const left = record.features[feature];
      interrupted = left?.operation && {
        operation: left.operation,
        ...(left.before ? { before: left.before } : {}),
        ...(left.unknownOutcome ? { unknownOutcome: left.unknownOutcome } : {})
      };
      // From here on, the record refuses the writes of whoever held the lease before. The claim itself is refused
      // when a holder with a higher number has claimed the record: that one took the lease after this one.
      record = await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: generation,
        update: (current) => {
          if ((current.writer?.fence ?? 0) >= lease.fence && current.writer?.tenureId !== tenure) {
            throw new StageWriterReplacedError();
          }
          return { ...current, writer: claim };
        }
      });
    }
  } catch (error) {
    await lease.release();
    throw error;
  }

  let closed = false;
  /** What the call without a clear answer was to change. Set once, and the writer is done for. */
  let unknownOutcome: string | undefined;
  /** An attempt before the one that was answered may still be on its way to AWS. */
  let requestMayStillLand = false;
  /** The signals of `signal()`, for code from before `mutate()`. */
  const handedOut: AbortSignal[] = [];
  const assertUsable = () => {
    if (closed) throw new StackLockLostError('writer-closed');
    if (unknownOutcome !== undefined) throw new ChangeOutcomeUnknownError(unknownOutcome);
  };
  // Whole milliseconds, rounded down. The clock that only goes forward counts in fractions, and Node, which runs
  // these functions, refuses a fraction as the delay of a signal.
  const timeLeftMs = () => Math.max(0, Math.floor(CHANGE_WINDOW_MS - (monotonicNow() - renewedAt)));

  const confirm = async () => {
    assertUsable();
    const startedAt = monotonicNow();
    await lease.confirm();
    const current = await check();
    if (current.writer?.tenureId !== tenure) throw new StageWriterReplacedError();
    record = current;
    // Counted from before the renewal was sent. If the checks took so long that too little of the lease is left,
    // the change is not started.
    renewedAt = startedAt;
    assertTimeLeft();
    return record.features[feature];
  };

  /** Runs `call` and waits for it no longer than `limitMs`. `signal` aborts when the time is up. */
  const callWithin = async <T>(limitMs: number, call: (signal: AbortSignal) => Promise<T> | T) => {
    const controller = new AbortController();
    let cancelTimer = () => {};
    const timeUp = new Promise<{ ended: 'time-up'; error: unknown }>((resolve) => {
      cancelTimer = setTimer(() => {
        const error = Object.assign(new Error(`The call got no answer within ${limitMs / 1000} seconds.`), {
          name: 'TimeoutError'
        });
        // Whatever the client still has queued (a retry, a wait before one) ends here.
        controller.abort(error);
        resolve({ ended: 'time-up', error });
      }, limitMs);
    });
    const answered = Promise.resolve()
      .then(() => call(controller.signal))
      .then(
        (value) => ({ ended: 'answered' as const, value }),
        (error: unknown) => ({ ended: 'failed' as const, error })
      );
    try {
      // The wait ends when the time is up, also for a client that does not look at the signal.
      return await Promise.race([answered, timeUp]);
    } finally {
      cancelTimer();
    }
  };

  /** Best effort: the writer stops and keeps its lease either way, and the operation stays recorded as in flight. */
  const recordUnknownOutcome = async (description: string) => {
    try {
      record = await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: generation,
        expectedWriter: tenure,
        update: (current) => ({
          ...current,
          features: {
            ...current.features,
            [feature]: {
              ...(current.features[feature] ?? { phase: 'unknown' }),
              unknownOutcome: { description, at: new Date(now()).toISOString() }
            }
          }
        })
      });
    } catch {
      // The next writer still waits for the lease to end, and still finds the operation in flight.
    }
  };

  return {
    generation: generation as number,
    tenure,
    interrupted,
    state: () => record.features[feature],
    record: () => record,
    mutate: async (description, call) => {
      await confirm();
      const limitMs = Math.min(RUNTIME_CALL_TIMEOUT_MS, timeLeftMs());
      if (limitMs <= 0) throw new LeaseEndingError();
      const result = await callWithin(limitMs, call);
      if (result.ended === 'answered') {
        if (attemptsOf(result.value) > 1) requestMayStillLand = true;
        return { outcome: 'succeeded', value: result.value };
      }
      const code = result.ended === 'failed' ? refusalCodeOf(result.error) : undefined;
      if (code !== undefined) return { outcome: 'refused', code, error: result.error };
      // From here on this writer changes and records nothing, and never renews or gives back its lease.
      unknownOutcome = description;
      lease.detach();
      await recordUnknownOutcome(description);
      return { outcome: 'unknown', error: result.error };
    },
    confirm,
    deadline: () => Date.now() + timeLeftMs(),
    signal: () => {
      const signal = AbortSignal.timeout(timeLeftMs());
      handedOut.push(signal);
      return signal;
    },
    update: async (update) => {
      assertUsable();
      if (!lease.isHeld()) throw new StackLockLostError();
      record = await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: generation,
        expectedWriter: tenure,
        update: (current) => ({
          ...current,
          features: { ...current.features, [feature]: update(current.features[feature]) }
        })
      });
      return record.features[feature] as FeatureState;
    },
    updateOther: async (other, update) => {
      assertUsable();
      if (!lease.isHeld()) throw new StackLockLostError();
      record = await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: generation,
        expectedWriter: tenure,
        update: (current) => {
          const next = update(current.features[other]);
          return next && { ...current, features: { ...current.features, [other]: next } };
        }
      });
    },
    close: async ({ keepLease = false } = {}) => {
      if (closed) return;
      closed = true;
      // A request may still be on its way to AWS. The lease is not given back and not kept: it ends by itself, and
      // whoever takes it next has waited the lease time and the guard time since this writer last renewed it.
      if (unknownOutcome !== undefined || requestMayStillLand || handedOut.some((signal) => signal.aborted)) {
        lease.detach();
        return;
      }
      if (keepLease) await lease.keep();
      else await lease.release();
    }
  };
};
