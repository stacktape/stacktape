import type { RecordStore } from './record-store';
import type { StacktapeFeature } from './contracts';

/**
 * The state record: one object per stack that says what each feature changed at run time and how far it got.
 *
 * It lives outside the workflow runs on purpose. A run that fails, times out or is stopped half-way leaves here what
 * someone else needs to finish or undo the change: the stage check on its next tick, or the CLI before a deploy.
 *
 * Every write is conditional on the version that was read, so two writers never overwrite each other. Writing the
 * record needs no lock. Changing an AWS resource does: see `runtime-writer.ts`.
 */

export const STAGE_STATE_FORMAT_VERSION = 1;

/** A transition in flight: set before the first change to a resource, removed together with the last one. */
export type StageOperation = {
  /** Unique per attempt. The alert for this operation is raised once, under this ID. */
  id: string;
  /** Feature-defined, for example `sleep` or `wake`. */
  kind: string;
  startedAt: string;
  /** After this time the stage check treats the operation as stuck. */
  dueBy: string;
  /** The workflow run that carries it, when one does. */
  runId?: string;
};

/** The last operation that failed. Removed when a later operation of the feature succeeds. */
export type StageFailure = {
  operationId: string;
  kind: string;
  at: string;
  /** Plain words for a person. It is sent to the alert channels: never put a payload, a secret or an AWS response in it. */
  message: string;
};

export type FeatureState = {
  /** Feature-defined: where the feature's resources are now, for example `awake`, `going-to-sleep`, `asleep`. */
  phase: string;
  operation?: StageOperation;
  /**
   * What was there before the change (desired counts, scaling flags, route targets, mapping states, classes). A restore
   * writes these back, and only where the live value is still the one this feature put there.
   */
  before?: Record<string, unknown>;
  failure?: StageFailure;
  /** Anything else the feature keeps, for example a wake request or a resize proposal. */
  data?: Record<string, unknown>;
};

export type StageStateRecord = {
  formatVersion: typeof STAGE_STATE_FORMAT_VERSION;
  /**
   * Counts the CLI operations that reconciled this stack: each deploy, rollback, `dev` update and delete adds one
   * before it changes anything. A run-time writer remembers the generation it started with and stops, without touching
   * anything, once the record has moved on.
   */
  generation: number;
  features: { [feature in StacktapeFeature]?: FeatureState };
  /**
   * Kept by the stage check, not by the features: the alert that is out for a feature. While one is here, no further
   * alert goes out for that feature. The check removes it when it has reported that the problem is gone.
   */
  alerts?: { [feature in StacktapeFeature]?: StageAlert };
};

export type StageAlert = { operationId: string; raisedAt: string };

/** A CLI operation reconciled the stack after this writer started. The writer must stop without changing anything. */
export class StaleGenerationError extends Error {
  constructor(expected: number, actual: number) {
    super(
      `The stack's state moved from generation ${expected} to ${actual}: a deploy, rollback or delete ran in between.`
    );
  }
}

/** The stack has no state record: no feature is deployed, or the stack is being deleted. Nothing may be changed. */
export class StageStateMissingError extends Error {
  constructor() {
    super('The stack has no state record, so nothing may change its resources at run time.');
  }
}

/** The record was written by a newer version in a format this code does not know. Nothing may be changed. */
export class StageStateFormatError extends Error {
  constructor(detail: string) {
    super(`The stack's state record cannot be read: ${detail}`);
  }
}

/** Other writers kept changing the record. The caller may try again later. */
export class StageStateBusyError extends Error {
  constructor() {
    super("The stack's state record kept changing while it was written.");
  }
}

export const emptyStageState = (): StageStateRecord => ({
  formatVersion: STAGE_STATE_FORMAT_VERSION,
  generation: 0,
  features: {}
});

export const parseStageState = (body: string): StageStateRecord => {
  let parsed: Partial<StageStateRecord> | null;
  try {
    parsed = JSON.parse(body) as Partial<StageStateRecord> | null;
  } catch {
    throw new StageStateFormatError('it is not valid JSON.');
  }
  if (parsed?.formatVersion !== STAGE_STATE_FORMAT_VERSION) {
    throw new StageStateFormatError(`its format version is ${JSON.stringify(parsed?.formatVersion)}.`);
  }
  if (!Number.isInteger(parsed.generation) || !parsed.features || typeof parsed.features !== 'object') {
    throw new StageStateFormatError('it has no generation or no features.');
  }
  return parsed as StageStateRecord;
};

export const readStageState = async (
  store: RecordStore
): Promise<{ record: StageStateRecord; etag: string } | undefined> => {
  const stored = await store.read();
  return stored && { record: parseStageState(stored.body), etag: stored.etag };
};

const WRITE_ATTEMPTS = 6;

/**
 * Reads the record, applies `update` and writes the result if nobody wrote in between; otherwise reads again and
 * repeats. `update` returns `undefined` to leave the record as it is. With `expectedGeneration`, a record of another
 * generation throws `StaleGenerationError` before anything is written.
 */
export const updateStageState = async ({
  store,
  update,
  expectedGeneration
}: {
  store: RecordStore;
  update: (record: StageStateRecord) => StageStateRecord | undefined;
  expectedGeneration?: number;
}): Promise<StageStateRecord> => {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const current = await readStageState(store);
    if (!current) throw new StageStateMissingError();
    if (expectedGeneration !== undefined && current.record.generation !== expectedGeneration) {
      throw new StaleGenerationError(expectedGeneration, current.record.generation);
    }
    const next = update(structuredClone(current.record));
    if (!next) return current.record;
    const written = await store.replace(JSON.stringify(next), current.etag);
    if (written !== 'conflict') return next;
  }
  throw new StageStateBusyError();
};

/** Changes one feature's state. `update` gets the current state, or `undefined` when the feature has none yet. */
export const updateFeatureState = async ({
  store,
  feature,
  update,
  expectedGeneration
}: {
  store: RecordStore;
  feature: StacktapeFeature;
  update: (state: FeatureState | undefined) => FeatureState | undefined;
  expectedGeneration?: number;
}): Promise<FeatureState | undefined> => {
  const record = await updateStageState({
    store,
    expectedGeneration,
    update: (current) => {
      const next = update(current.features[feature]);
      return next && { ...current, features: { ...current.features, [feature]: next } };
    }
  });
  return record.features[feature];
};

const MAX_FAILURE_MESSAGE_LENGTH = 500;

/** The state at the start of a transition: the operation is recorded before the first resource changes. */
export const withOperationStarted = (
  state: FeatureState | undefined,
  { phase, operation, before }: { phase: string; operation: StageOperation; before?: Record<string, unknown> }
): FeatureState => ({
  ...state,
  phase,
  operation,
  ...(before ? { before } : {})
});

/** The state after a transition's last change: no operation and no failure. */
export const withOperationFinished = (state: FeatureState | undefined, { phase }: { phase: string }): FeatureState => {
  const { operation: _operation, failure: _failure, ...rest } = state ?? { phase };
  return { ...rest, phase };
};

/** The state after a transition failed. The phase says where the resources were left. */
export const withOperationFailed = (
  state: FeatureState | undefined,
  { phase, message, at }: { phase: string; message: string; at: string }
): FeatureState => {
  const { operation, ...rest } = state ?? { phase };
  return {
    ...rest,
    phase,
    failure: {
      operationId: operation?.id ?? 'unknown',
      kind: operation?.kind ?? 'unknown',
      at,
      message: message.slice(0, MAX_FAILURE_MESSAGE_LENGTH)
    }
  };
};
