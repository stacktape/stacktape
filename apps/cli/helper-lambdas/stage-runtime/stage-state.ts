import { randomUUID } from 'node:crypto';
import type { RecordStore } from './record-store';
import type { StacktapeFeature } from './contracts';

/**
 * The state record: one object per stack that says what each feature changed at run time and how far it got.
 *
 * It lives outside the workflow runs on purpose. A run that fails, times out or is stopped half-way leaves here what
 * someone else needs to finish or undo the change: the stage check on its next tick, or the CLI before a deploy.
 *
 * Every write is conditional on the version that was read, so two writers never overwrite each other. Changing an AWS
 * resource, and writing what a restore needs (`operation`, `before`), is done under the stack's lease: see
 * `runtime-writer.ts`. The stage check writes without the lease, and may therefore not touch those two fields.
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
  /**
   * The settings revision of the release that is in effect. The CLI sets it under the lease: before it hands a new
   * template to CloudFormation, and again when a failed deploy or a rollback goes back to an earlier release. Code in
   * the stack that runs with another revision is from another release and changes nothing.
   */
  settingsRevision?: string;
  /**
   * The run-time writer that last opened the record under the lease. A writer's state writes are refused once another
   * writer opened the record, so a run that slept past its lease cannot overwrite what its successor recorded.
   */
  writer?: StageWriter;
  /** Unique per write. A writer whose answer from S3 was lost finds its own write by it instead of applying it twice. */
  writeId?: string;
  features: { [feature in StacktapeFeature]?: FeatureState };
  /**
   * Kept by the stage check, not by the features: the alert that is out for a feature. While one is here, no further
   * alert goes out for that feature. The check removes it when it has reported that the problem is gone.
   */
  alerts?: { [feature in StacktapeFeature]?: StageAlert };
};

export type StageAlert = {
  operationId: string;
  raisedAt: string;
  /** What the alert was raised for, so it is closed only on evidence that this problem is gone. */
  reason?: 'failed' | 'stuck' | 'run-failed' | 'paused';
};

export type StageWriter = { tenureId: string; holderId: string; feature: StacktapeFeature };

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

/** Another run-time writer opened the record after this one: this one's lease ended. It must stop without changing anything. */
export class StageWriterReplacedError extends Error {
  constructor() {
    super('Another writer took over this stack after this one stopped renewing its lease.');
  }
}

/**
 * The state already records an operation in flight, left by a writer that stopped half-way. Starting another one over
 * it would lose what a restore needs. Finish or undo the recorded operation first (`RuntimeWriter.interrupted`).
 */
export class OperationInFlightError extends Error {
  constructor(recorded: StageOperation) {
    super(
      `The "${recorded.kind}" operation ${recorded.id} is still recorded as in flight. Finish or undo it before starting another one.`
    );
  }
}

/** Other writers kept changing the record. The caller may try again later. */
export class StageStateBusyError extends Error {
  constructor() {
    super("The stack's state record kept changing while it was written.");
  }
}

/**
 * A new record. Its generation starts at the current time in seconds, not at zero: a record that is created again after
 * one was lost can then never repeat a generation that a run of the lost record still remembers.
 */
export const emptyStageState = (nowMs: number = Date.now()): StageStateRecord => ({
  formatVersion: STAGE_STATE_FORMAT_VERSION,
  generation: Math.floor(nowMs / 1000),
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
  if (Object.values(parsed.features).some((state) => typeof (state as FeatureState | null)?.phase !== 'string')) {
    throw new StageStateFormatError('a feature in it has no phase.');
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

/** Keeps the copy the CLI restores from when the record itself is lost. Never fails the write it follows. */
const writeBackup = async (backupStore: RecordStore | undefined, body: string) => {
  if (!backupStore) return;
  try {
    const current = await backupStore.read();
    if (current) await backupStore.replace(body, current.etag);
    else await backupStore.create(body);
  } catch {
    // The next write tries again.
  }
};

/**
 * Reads the record, applies `update` and writes the result if nobody wrote in between; otherwise reads again and
 * repeats. `update` returns `undefined` to leave the record as it is.
 *
 * - `expectedGeneration`: a record of another generation throws `StaleGenerationError` before anything is written.
 * - `expectedWriter`: a record that another run-time writer opened since throws `StageWriterReplacedError`.
 * - `signal`: stops between attempts once it aborts, for a caller with a deadline.
 *
 * A write can be applied although its answer is lost. S3 then answers the repeated request with "precondition failed",
 * which looks like another writer. Every write therefore carries an ID: reading the record back shows whether the
 * write is already there, so `update` is never applied twice.
 */
export const updateStageState = async ({
  store,
  update,
  expectedGeneration,
  expectedWriter,
  backupStore,
  signal,
  createWriteId = randomUUID
}: {
  store: RecordStore;
  update: (record: StageStateRecord) => StageStateRecord | undefined;
  expectedGeneration?: number;
  /** The tenure of the run-time writer that makes this write. */
  expectedWriter?: string;
  /** A second object that gets a copy of every write, for the CLI to restore from. */
  backupStore?: RecordStore;
  signal?: AbortSignal;
  createWriteId?: () => string;
}): Promise<StageStateRecord> => {
  const writeId = createWriteId();
  let failure: unknown;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    const current = await readStageState(store);
    if (!current) throw new StageStateMissingError();
    // An earlier attempt of this call was applied, although S3's answer said otherwise or never arrived.
    if (current.record.writeId === writeId) {
      await writeBackup(backupStore, JSON.stringify(current.record));
      return current.record;
    }
    if (failure) throw failure;
    if (expectedGeneration !== undefined && current.record.generation !== expectedGeneration) {
      throw new StaleGenerationError(expectedGeneration, current.record.generation);
    }
    if (expectedWriter !== undefined && current.record.writer?.tenureId !== expectedWriter) {
      throw new StageWriterReplacedError();
    }
    const updated = update(structuredClone(current.record));
    if (!updated) return current.record;
    const next = { ...updated, writeId };
    const body = JSON.stringify(next);
    try {
      if ((await store.replace(body, current.etag)) !== 'conflict') {
        await writeBackup(backupStore, body);
        return next;
      }
    } catch (error) {
      // The request may have been applied. The next round reads the record: it returns if the write is there, and
      // otherwise reports this error.
      failure = error;
    }
  }
  if (failure) throw failure;
  throw new StageStateBusyError();
};

/** Changes one feature's state. `update` gets the current state, or `undefined` when the feature has none yet. */
export const updateFeatureState = async ({
  store,
  feature,
  update,
  ...options
}: {
  store: RecordStore;
  feature: StacktapeFeature;
  update: (state: FeatureState | undefined) => FeatureState | undefined;
  expectedGeneration?: number;
  expectedWriter?: string;
  backupStore?: RecordStore;
  signal?: AbortSignal;
}): Promise<FeatureState | undefined> => {
  const record = await updateStageState({
    store,
    ...options,
    update: (current) => {
      const next = update(current.features[feature]);
      return next && { ...current, features: { ...current.features, [feature]: next } };
    }
  });
  return record.features[feature];
};

const MAX_FAILURE_MESSAGE_LENGTH = 500;

/**
 * The state at the start of a transition: the operation is recorded before the first resource changes.
 *
 * Recording the same operation again changes nothing: a step that runs twice keeps the `before` of its first run, which
 * is the one that was read before anything changed. Recording an operation while another one is in flight throws
 * `OperationInFlightError`: the other one's `before` is what a restore needs, so it is finished or undone first.
 */
export const withOperationStarted = (
  state: FeatureState | undefined,
  { phase, operation, before }: { phase: string; operation: StageOperation; before?: Record<string, unknown> }
): FeatureState => {
  if (state?.operation?.id === operation.id) return state;
  if (state?.operation) throw new OperationInFlightError(state.operation);
  return { ...state, phase, operation, ...(before ? { before } : {}) };
};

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
