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
 * Call `confirm()` right before every call that changes a resource, pass `signal()` to that call, and give its client
 * a timeout of at most `RUNTIME_CALL_TIMEOUT_MS`.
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
  interrupted: { operation: StageOperation; before?: Record<string, unknown> } | undefined;
  /** The feature's state as read when the writer opened or last confirmed. */
  state: () => FeatureState | undefined;
  /** The whole record as last read, to look at what another feature has in flight on a resource both change. */
  record: () => StageStateRecord;
  /**
   * Renews the lease and checks everything above again. Throws an error for which `isBackOffError` is true when this
   * writer may no longer change anything. Returns the feature's current state.
   */
  confirm: () => Promise<FeatureState | undefined>;
  /**
   * Until when (epoch milliseconds) the last `confirm()` covers a change: the lease time, less the guard time. A call
   * that changes a resource must be started before it. `signal()` aborts at that moment: pass it to the call, so the
   * client sends nothing after it, also no retry.
   */
  deadline: () => number;
  signal: () => AbortSignal;
  /** Writes the feature's state, fenced by the generation and by this writer's tenure. */
  update: (update: (state: FeatureState | undefined) => FeatureState) => Promise<FeatureState>;
  /**
   * Gives the lease back. With `keepLease`, the lease stays held for a later invocation of the same run, which must
   * open its writer with `resume: tenure` within the lease time (two minutes).
   */
  close: (options?: { keepLease?: boolean }) => Promise<void>;
};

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
  error instanceof StageWriterReplacedError ||
  error instanceof StaleGenerationError ||
  error instanceof StaleSettingsError ||
  error instanceof StackNotSettledError ||
  error instanceof StageStateMissingError ||
  error instanceof StageStateFormatError ||
  error instanceof StageStateBusyError;

/** Too little of the lease is left to start a change. Renewing it took too long, or this invocation stalled. */
export class LeaseEndingError extends Error {
  constructor() {
    super('Too little of the lease is left to start a change.');
  }
}

/**
 * The longest a client may wait for a call that changes a resource, retries included. Half the guard time: a call
 * that is started right before the deadline has been given up by its client well before anybody takes the lease over.
 * Use it as the `requestTimeout` of the clients a workflow changes resources with.
 */
export const RUNTIME_CALL_TIMEOUT_MS = STACK_LOCK_RUNTIME_GUARD_MS / 2;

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
  monotonicNow = () => performance.now()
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
      interrupted = left?.operation && { operation: left.operation, ...(left.before ? { before: left.before } : {}) };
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
  const assertOpen = () => {
    if (closed) throw new StackLockLostError('writer-closed');
  };
  // Whole milliseconds, rounded down. The clock that only goes forward counts in fractions, and Node, which runs
  // these functions, refuses a fraction as the delay of a signal.
  const timeLeftMs = () => Math.max(0, Math.floor(CHANGE_WINDOW_MS - (monotonicNow() - renewedAt)));

  return {
    generation: generation as number,
    tenure,
    interrupted,
    state: () => record.features[feature],
    record: () => record,
    confirm: async () => {
      assertOpen();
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
    },
    deadline: () => Date.now() + timeLeftMs(),
    signal: () => AbortSignal.timeout(timeLeftMs()),
    update: async (update) => {
      assertOpen();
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
    close: async ({ keepLease = false } = {}) => {
      if (closed) return;
      closed = true;
      if (keepLease) await lease.keep();
      else await lease.release();
    }
  };
};
