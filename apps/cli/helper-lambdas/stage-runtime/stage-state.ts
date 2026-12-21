import { randomInt, randomUUID } from 'node:crypto';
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
  /**
   * When the last operation finished (`withOperationFinished` sets it). The stage check closes an alert about runs that
   * failed only when an operation finished after it: a run that merely ended is no proof that anything works again.
   */
  finishedAt?: string;
  /**
   * A call that changes a resource got no clear answer, so AWS may have applied it or not. The writer sets it
   * (`RuntimeWriter.mutate`) and stops, and `withOperationFinished` and `withOperationFailed` remove it. Whoever finds
   * it reads the resource itself before deciding anything: the next run, or the CLI's reconcile. Both get the lease
   * only after it has ended, and by then AWS has applied the call or dropped it.
   */
  unknownOutcome?: UnknownOutcome;
  /** Anything else the feature keeps, for example a wake request or a resize proposal. */
  data?: Record<string, unknown>;
};

/** `description`: what the call was to change, in plain words. `at`: when the writer gave up on it. */
export type UnknownOutcome = { description: string; at: string };

export type StageStateRecord = {
  formatVersion: typeof STAGE_STATE_FORMAT_VERSION;
  /**
   * Changes with every CLI operation that reconciled this stack: each deploy, rollback, `dev` update and delete adds
   * one before it changes anything. A run-time writer remembers the generation it started with and stops, without
   * touching anything, once the record has moved on.
   *
   * Treat it as a name, not as a count. A new record starts at a random place (`newGeneration`) and counts up from
   * there, so no record of a stack ever has a generation that an earlier record of it had.
   */
  generation: number;
  /**
   * Counts the writes of this record. The copy of the record is replaced only by a higher count, so a write of the
   * copy that arrives late cannot undo a later one.
   */
  version?: number;
  /**
   * The IDs of the last writes. A writer whose answer from S3 was lost finds its own write here, also after others
   * wrote, instead of applying it a second time.
   */
  appliedWrites?: string[];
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
  features: { [feature in StacktapeFeature]?: FeatureState };
  /**
   * Kept by the stage check, not by the features: the alert that is out for a feature. While one is here, no further
   * alert goes out for that feature. The check removes it when it has reported that the problem is gone.
   */
  alerts?: { [feature in StacktapeFeature]?: StageAlert };
  /**
   * Kept by the stage check: why nothing acts in this stage right now, since when, and the alert that went out for it.
   * A deploy that was killed leaves its lease behind, and a deploy that died while CloudFormation rolled back leaves
   * another release named than the one that runs. Either way no run changes anything until the next deploy, rollback
   * or delete, and someone should know.
   */
  paused?: StagePause;
  /**
   * The stage counts as production, whatever the settings of the release in effect say. Every feature that acts without
   * asking reads the stage type through `isPositivelyNonProduction` or `withStageTypeInEffect`, never from the settings
   * alone: a rollback restores the settings of an earlier release, and they may still say non-production.
   *
   * The CLI writes it under the lease: after a deploy whose settings say production, and after a rollback (a failed
   * deploy's, `cf:rollback`, `stacktape rollback`) on a stage that counts as production now. Only a later successful
   * deploy whose settings say non-production removes it.
   */
  production?: StageProductionMark;
};

/** `since`: when it was first recorded. `why`: what recorded it, in plain words. */
export type StageProductionMark = { since: string; why: string };

/**
 * Whether the stage counts as positively non-production now: the settings of the release in effect say so, and no
 * deploy or rollback recorded the stage as production since. Sleep, spend protection and database resizing act without
 * asking only when this is true. `record` may be `undefined` when there is none: the settings decide then.
 */
export const isPositivelyNonProduction = ({
  settings,
  record
}: {
  settings: { stageType: { positivelyNonProduction: boolean } };
  record: Pick<StageStateRecord, 'production'> | undefined;
}) => settings.stageType.positivelyNonProduction && !record?.production;

/**
 * The settings with the stage type in effect: `stageType.positivelyNonProduction` is false once the state record says
 * the stage is production. The stage check and the CLI's reconcile hand features settings made by this, so a feature
 * that reads `settings.stageType` gets the stage's real type.
 */
export const withStageTypeInEffect = <Settings extends { stageType: { positivelyNonProduction: boolean } }>(
  settings: Settings,
  record: Pick<StageStateRecord, 'production'> | undefined
): Settings =>
  isPositivelyNonProduction({ settings, record }) === settings.stageType.positivelyNonProduction
    ? settings
    : { ...settings, stageType: { ...settings.stageType, positivelyNonProduction: false } };

/** `key` names the cause: the tenure of the lease that was left behind, or the release that is named. */
export type StagePause = {
  key: string;
  since: string;
  alert?: { raisedAt: string; reported: boolean };
  /** The warnings of features sent during this pause (`StageCheck.whilePaused`), once each. */
  warnings?: { [feature in StacktapeFeature]?: { raisedAt: string } };
};

export type StageAlert = {
  operationId: string;
  raisedAt: string;
  /** What the alert was raised for, so it is closed only on evidence that this problem is gone. */
  reason?: 'failed' | 'stuck' | 'run-failed' | 'paused';
  /**
   * False until the Console has the alert. The alert is recorded before it is sent, so a problem that could not be
   * reported is not forgotten: every tick tries again until this is true. Missing in records of earlier versions,
   * where an alert was recorded only after it was sent.
   */
  reported?: boolean;
  /** What the alert says, kept for the ticks that send it again. */
  kind?: string;
  message?: string;
};

/**
 * `fence` is the number of the writer's lease (`HeldStackLock.fence`): higher for every holder than for the one
 * before. A writer claims the record only over a lower number, so one that stalled after it took the lease, and comes
 * back after its successor, cannot push the successor out.
 */
export type StageWriter = { tenureId: string; holderId: string; feature: StacktapeFeature; fence?: number };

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

/** How far apart two records start. A record adds one per CLI operation and never gets near the next start. */
const GENERATION_SPAN = 2 ** 21;

/**
 * Where a new record starts to count: a random place, far from every other. Not zero and not the time: a record that
 * is created again after one was lost, or restored from its copy, must never have a generation that a run of the
 * earlier record still remembers, also when both are made in the same second or on a machine with a wrong clock.
 */
export const newGeneration = (random: () => number = () => randomInt(1, 2 ** 31)): number => random() * GENERATION_SPAN;

/** Whether two generations belong to the same record: one that only counted up in between. */
const sameLineage = (a: number, b: number) => Math.floor(a / GENERATION_SPAN) === Math.floor(b / GENERATION_SPAN);

export const emptyStageState = ({ random }: { random?: () => number } = {}): StageStateRecord => ({
  formatVersion: STAGE_STATE_FORMAT_VERSION,
  generation: newGeneration(random),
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
/** How many write IDs a record remembers. Far more than the writes that fit between a write and its read-back. */
const APPLIED_WRITES_KEPT = 32;
const BACKUP_ATTEMPTS = 3;

/**
 * Keeps the copy the CLI restores from when the record itself is lost. Never fails the write it follows, and never
 * puts an older record over a newer one: two writers write the copy in any order, and the copy may be the only place
 * left that holds what a restore of the stage needs.
 */
const writeBackup = async (backupStore: RecordStore | undefined, record: StageStateRecord) => {
  if (!backupStore) return;
  const body = JSON.stringify(record);
  try {
    for (let attempt = 0; attempt < BACKUP_ATTEMPTS; attempt++) {
      const current = await backupStore.read();
      if (!current) {
        if ((await backupStore.create(body)) !== 'conflict') return;
        continue;
      }
      let copy: StageStateRecord | undefined;
      try {
        copy = parseStageState(current.body);
      } catch {
        // A copy that cannot be read is worth nothing: replace it.
      }
      if (copy && sameLineage(copy.generation, record.generation) && (copy.version ?? 0) >= (record.version ?? 0))
        return;
      if ((await backupStore.replace(body, current.etag)) !== 'conflict') return;
    }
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
 * - `signal`: nothing is sent once it has aborted, also when a read was already on its way.
 *
 * A write can be applied although its answer is lost. S3 then answers the repeated request with "precondition failed",
 * which looks like another writer. Every write therefore has an ID that stays in the record (`appliedWrites`). A write
 * that finds its own ID there is done, whoever wrote after it, so `update` is never applied twice.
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
  // The error of the last attempt whose request may have been applied.
  let failure: { error: unknown } | undefined;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    const current = await readStageState(store);
    if (!current) throw new StageStateMissingError();
    // An earlier attempt of this call was applied, although S3's answer said otherwise or never arrived.
    if (current.record.appliedWrites?.includes(writeId)) {
      await writeBackup(backupStore, current.record);
      return current.record;
    }
    if (failure) throw failure.error;
    if (expectedGeneration !== undefined && current.record.generation !== expectedGeneration) {
      throw new StaleGenerationError(expectedGeneration, current.record.generation);
    }
    if (expectedWriter !== undefined && current.record.writer?.tenureId !== expectedWriter) {
      throw new StageWriterReplacedError();
    }
    const updated = update(structuredClone(current.record));
    if (!updated) return current.record;
    const next: StageStateRecord = {
      ...updated,
      version: (current.record.version ?? 0) + 1,
      appliedWrites: [...(current.record.appliedWrites ?? []), writeId].slice(-APPLIED_WRITES_KEPT)
    };
    // The caller's time may have run out while the read was on its way.
    signal?.throwIfAborted();
    try {
      if ((await store.replace(JSON.stringify(next), current.etag)) !== 'conflict') {
        await writeBackup(backupStore, next);
        return next;
      }
    } catch (error) {
      // The request may have been applied. The next round reads the record: it returns if the write is there, and
      // otherwise reports this error.
      failure = { error };
    }
  }
  if (failure) throw failure.error;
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

/** The state after a transition's last change: no operation and no failure, and the time it finished. */
export const withOperationFinished = (
  state: FeatureState | undefined,
  { phase, at = new Date().toISOString() }: { phase: string; at?: string }
): FeatureState => {
  const { operation: _operation, failure: _failure, unknownOutcome: _unknownOutcome, ...rest } = state ?? { phase };
  return { ...rest, phase, finishedAt: at };
};

/** The state after a transition failed. The phase says where the resources were left. */
export const withOperationFailed = (
  state: FeatureState | undefined,
  { phase, message, at }: { phase: string; message: string; at: string }
): FeatureState => {
  const { operation, unknownOutcome: _unknownOutcome, ...rest } = state ?? { phase };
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
