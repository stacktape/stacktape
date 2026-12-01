import {
  acquireStackLock,
  StackLockedError,
  StackLockLostError,
  type HeldStackLock
} from '@domain-services/stack-operation-lock/lock';
import type { StacktapeFeature } from './contracts';
import type { RecordStore } from './record-store';
import {
  type FeatureState,
  type StageStateRecord,
  readStageState,
  StageStateBusyError,
  StageStateFormatError,
  StageStateMissingError,
  StaleGenerationError,
  updateFeatureState
} from './stage-state';

/**
 * The rules for changing a customer's resources at run time, in one place.
 *
 * Sleep, resize and spend stops change resources that CloudFormation and the CLI also change. Three things keep them
 * from racing:
 *
 * 1. One lock. A writer takes the stack's lease, the same one a deploy, rollback or delete holds for its whole run
 *    (`src/domain/stack-operation-lock/lock.ts`). While a deploy runs, taking it fails with `StackLockedError`.
 * 2. State outside the run. The writer records what it is about to do, and what was there before, in the state record
 *    before it changes anything (`stage-state.ts`).
 * 3. Fencing. The writer remembers the generation it started with. Every CLI operation adds one to it. `confirm()`
 *    renews the lease and reads the record again, and throws when the lease was taken over or the generation moved.
 *
 * Call `confirm()` right before every call that changes a resource.
 */
export type RuntimeWriter = {
  /** The generation this writer started with. Keep it in the run and pass it to the writer of a later invocation. */
  generation: number;
  /** The feature's state as read when the writer opened or last confirmed. */
  state: () => FeatureState | undefined;
  /**
   * Renews the lease and checks the generation. Throws `StackLockLostError` or `StaleGenerationError` when this writer
   * may no longer change anything. Returns the feature's current state.
   */
  confirm: () => Promise<FeatureState | undefined>;
  /** Writes the feature's state, fenced by the generation. */
  update: (update: (state: FeatureState | undefined) => FeatureState) => Promise<FeatureState>;
  /**
   * Gives the lease back. With `keepLease`, the lease stays held so a later invocation of the same run can continue
   * under it: open a writer with the same `holderId` within the lease time (two minutes).
   */
  close: (options?: { keepLease?: boolean }) => Promise<void>;
};

export { StackLockedError, StackLockLostError };

/**
 * True for the errors that tell a writer to stop without changing anything and leave the work to a later attempt:
 * another operation holds or took the lease, a CLI operation reconciled the stack, or the stack has no readable state.
 */
export const isBackOffError = (error: unknown): boolean =>
  error instanceof StackLockedError ||
  error instanceof StackLockLostError ||
  error instanceof StaleGenerationError ||
  error instanceof StageStateMissingError ||
  error instanceof StageStateFormatError ||
  error instanceof StageStateBusyError;

/**
 * Takes the stack's lease and opens the state record for one feature.
 *
 * `holderId` names the writer. Use the workflow run's ID: a later invocation of the same run then takes the lease it
 * already holds. `expectedGeneration` is the generation an earlier invocation of the run started with; leave it out in
 * the first one. Throws `StackLockedError` when another operation holds the lease.
 */
export const openRuntimeWriter = async ({
  feature,
  leaseStore,
  stateStore,
  holderId,
  operation,
  expectedGeneration,
  now = Date.now
}: {
  feature: StacktapeFeature;
  leaseStore: RecordStore;
  stateStore: RecordStore;
  holderId: string;
  /** Shown to a CLI command that waits for this writer, for example `stage-power sleep`. */
  operation: string;
  expectedGeneration?: number;
  now?: () => number;
}): Promise<RuntimeWriter> => {
  const lease: HeldStackLock = await acquireStackLock({
    store: leaseStore,
    invocationId: holderId,
    operation,
    heldBy: 'Stacktape, inside the stack',
    now
  });
  let record: StageStateRecord;
  try {
    const stored = await readStageState(stateStore);
    if (!stored) throw new StageStateMissingError();
    record = stored.record;
    if (expectedGeneration !== undefined && record.generation !== expectedGeneration) {
      throw new StaleGenerationError(expectedGeneration, record.generation);
    }
  } catch (error) {
    await lease.release();
    throw error;
  }
  const generation = record.generation;
  let state = record.features[feature];

  return {
    generation,
    state: () => state,
    confirm: async () => {
      await lease.confirm();
      const stored = await readStageState(stateStore);
      if (!stored) throw new StageStateMissingError();
      if (stored.record.generation !== generation) {
        throw new StaleGenerationError(generation, stored.record.generation);
      }
      state = stored.record.features[feature];
      return state;
    },
    update: async (update) => {
      state = await updateFeatureState({ store: stateStore, feature, update, expectedGeneration: generation });
      return state as FeatureState;
    },
    close: async ({ keepLease = false } = {}) => {
      if (keepLease) lease.detach();
      else await lease.release();
    }
  };
};
