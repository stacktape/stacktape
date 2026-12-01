import { authorizedGenerationOf } from '../stage-runtime/contracts';
import { leverFor } from '../stageCheck/checks/spend/decide';
import type { RuntimeWriter } from '../stage-runtime/runtime-writer';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { FeatureState, StageOperation } from '../stage-runtime/stage-state';
import {
  MAX_STOP_HOURS,
  MIN_STOP_HOURS,
  mayStopWithoutPerson,
  readSpendData,
  SPEND_ACTIONS,
  type SpendAction,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendStopBefore,
  type SpendSubject
} from './contract';
import {
  applyStop,
  type ChangeGuard,
  type LeverClients,
  LeverRefusedError,
  type PhysicalIds,
  readBefore,
  restoreStop,
  retentionHeadroomHours
} from './levers';

/**
 * The logic of one `spend-stop` run, with the durable context and AWS clients passed in so tests can drive it.
 * See `index.ts` for the rules it follows.
 */

export type SpendStopResult =
  | { outcome: 'refused'; reason: string }
  | { outcome: 'feature-off' | 'backed-off' | 'superseded' }
  | { outcome: 'stopped' | 'released' | 'rejected'; stopId: string }
  | { outcome: 'not-stopped' | 'failed'; stopId: string; reason: string };

export type SpendStopDependencies = {
  settings: StageSettingsRecord | null;
  holderId: string;
  listStackResources: (stackName: string) => Promise<PhysicalIds>;
  leverClients: LeverClients;
  openWriter: (options: { expectedGeneration?: number; resume?: string }) => Promise<RuntimeWriter>;
  isBackOffError: (error: unknown) => boolean;
  states: {
    withOperationStarted: (
      state: FeatureState | undefined,
      options: { phase: string; operation: StageOperation; before?: Record<string, unknown> }
    ) => FeatureState;
    withOperationFinished: (state: FeatureState | undefined, options: { phase: string }) => FeatureState;
    withOperationFailed: (
      state: FeatureState | undefined,
      options: { phase: string; message: string; at: string }
    ) => FeatureState;
  };
  now: () => number;
};

const SUBJECT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const HOUR_MS = 3_600_000;
/** A stop or an undo is a few API calls; after this the stage check reports it as stuck. */
const OPERATION_MINUTES = 10;

type Begun =
  | { busy: true }
  | { done: SpendStopResult }
  | { generation: number; tenure: string; before: SpendStopBefore; expiresAt: string | null; kind: 'stop' | 'release' };

const phaseOf = (data: SpendData) => (data.stops.some(({ state }) => state === 'active') ? 'stopped' : 'watching');

/** Each change runs right after a confirm of this writer's lease, and is aborted when the lease's time is up. */
const guarded = (writer: RuntimeWriter): ChangeGuard => ({
  beforeChange: () => writer.confirm(),
  signal: () => writer.signal()
});

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

export const runSpendStop = async ({
  event,
  dependencies,
  step,
  wait,
  leaseAttempts = 3,
  leaseRetrySeconds = 20
}: {
  event: unknown;
  dependencies: SpendStopDependencies;
  step: <T>(name: string, work: () => Promise<T>) => Promise<T>;
  wait: (name: string, seconds: number) => Promise<void>;
  leaseAttempts?: number;
  leaseRetrySeconds?: number;
}): Promise<SpendStopResult> => {
  const input = (event ?? {}) as { action?: unknown; subjectId?: unknown };
  const action = input.action as SpendAction;
  if (!SPEND_ACTIONS.includes(action))
    return { outcome: 'refused', reason: 'The action is not one spend protection knows.' };
  if (typeof input.subjectId !== 'string' || !SUBJECT_ID.test(input.subjectId)) {
    return { outcome: 'refused', reason: 'The run does not name a stop.' };
  }
  const stopId = input.subjectId;
  // A stop without a person is the stage check's decision, for the state of the stack it read. A person's action
  // (approve, reject, release) may come without one.
  const authorizedGeneration = authorizedGenerationOf(event);
  if (action === 'stop' && authorizedGeneration === undefined) {
    return { outcome: 'refused', reason: 'Only the stage check starts a stop without a person.' };
  }
  const { settings, openWriter, isBackOffError, states, now } = dependencies;
  const spend = settings?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!settings || !spend) return { outcome: 'feature-off' };

  /** Writes one stop and the feature's phase, under the writer's generation. */
  const updateStop = (
    writer: RuntimeWriter,
    change: (stop: SpendStop) => void,
    finish?: 'finished' | { failed: string }
  ) =>
    writer.update((state) => {
      const data = readSpendData(state?.data)!;
      const stop = data.stops.find((candidate) => candidate.stopId === stopId);
      if (stop) change(stop);
      const next = { ...state, phase: phaseOf(data), data: data as unknown as Record<string, unknown> } as FeatureState;
      if (finish === 'finished') return states.withOperationFinished(next, { phase: phaseOf(data) });
      if (finish)
        return states.withOperationFailed(next, {
          phase: phaseOf(data),
          message: finish.failed,
          at: new Date(now()).toISOString()
        });
      return next;
    });

  /**
   * A run before this one recorded a stop or an undo and did not record its end. What it changed is restored from the
   * stop's `before` (a restore writes back only what is still the stopped value), and the stop ends.
   */
  const finishInterrupted = async (writer: RuntimeWriter) => {
    const { operation } = writer.interrupted!;
    const interruptedId = operation.id.replace(/^(stop|release)-/, '');
    const stop = readSpendData(writer.state()?.data)?.stops.find((candidate) => candidate.stopId === interruptedId);
    if (stop?.before) await restoreStop(stop.before, dependencies.leverClients, guarded(writer));
    const at = new Date(now()).toISOString();
    await writer.update((state) => {
      const data = readSpendData(state?.data)!;
      const interrupted = data.stops.find((candidate) => candidate.stopId === interruptedId);
      if (interrupted && interrupted.state !== 'released') {
        Object.assign(interrupted, {
          state: 'released',
          endedAt: at,
          endedBy: operation.kind === 'release' ? 'person' : 'refused',
          note:
            operation.kind === 'release'
              ? null
              : 'A run stopped half-way through this stop. What it had changed was restored.'
        });
      }
      return states.withOperationFinished(
        { ...state, data: data as unknown as Record<string, unknown> } as FeatureState,
        { phase: phaseOf(data) }
      );
    });
  };

  let begun: Begun = { busy: true };
  for (let attempt = 1; attempt <= leaseAttempts && 'busy' in begun; attempt++) {
    begun = await step(`begin-${attempt}`, async (): Promise<Begun> => {
      let writer: RuntimeWriter;
      try {
        writer = await openWriter({ expectedGeneration: authorizedGeneration });
      } catch (error) {
        if (isBackOffError(error)) return { busy: true };
        throw error;
      }
      let keepLease = false;
      try {
        if (writer.interrupted) await finishInterrupted(writer);
        const data = readSpendData(writer.state()?.data);
        if (!data) return { done: { outcome: 'refused', reason: 'The state record is from a newer version.' } };
        const stop = data.stops.find((candidate) => candidate.stopId === stopId);
        if (!stop) return { done: { outcome: 'refused', reason: 'Spend protection has no stop with this ID.' } };
        const at = now();
        const refuse = async (reason: string): Promise<Begun> => ({ done: { outcome: 'refused', reason } });

        if (action === 'reject') {
          if (stop.state !== 'proposed') return refuse('This stop is not waiting for an answer.');
          await updateStop(writer, (current) =>
            Object.assign(current, { state: 'released', endedAt: new Date(at).toISOString(), endedBy: 'rejected' })
          );
          return { done: { outcome: 'rejected', stopId } };
        }

        if (action === 'release') {
          if (stop.state !== 'active' || !stop.before) return refuse('This stop is not in effect.');
          await writer.update((state) =>
            states.withOperationStarted(state, {
              phase: 'releasing',
              operation: operation('release', at)
            })
          );
          keepLease = true;
          return {
            generation: writer.generation,
            tenure: writer.tenure,
            before: stop.before,
            expiresAt: stop.expiresAt,
            kind: 'release'
          };
        }

        // `stop` and `approve`: the stop must still be offered, and the deployed settings must allow it.
        if (stop.state !== 'proposed') return refuse('This stop is not waiting to be carried out.');
        if (Date.parse(stop.expiresAt ?? '') <= at) return refuse('This stop is no longer offered.');
        if (spend.stop === 'never') return refuse('The config says `stop: never`.');
        const subject = spend.subjects.find(
          ({ resourceName, meter }) => resourceName === stop.resourceName && meter === stop.meter
        );
        const fit = leverFor(subject);
        if (!subject || !('lever' in fit) || fit.lever !== stop.lever) {
          return refuse('The deployed settings do not allow this stop on this resource.');
        }
        if (
          action === 'stop' &&
          !mayStopWithoutPerson({
            lever: stop.lever,
            stop: spend.stop,
            positivelyNonProduction: settings.stageType.positivelyNonProduction
          })
        ) {
          return refuse('This stop needs a person to approve it.');
        }

        const physicalIds = await dependencies.listStackResources(settings.stack.name);
        let before: SpendStopBefore;
        let expiresAt = new Date(at + MAX_STOP_HOURS * HOUR_MS).toISOString();
        try {
          before = await readBefore({
            lever: stop.lever,
            subject: testTarget(subject, spend),
            physicalIds,
            capTo: stop.capTo,
            clients: dependencies.leverClients
          });
          if (stop.lever === 'disable-trigger' && subject.meter === 'lambda') {
            const { hours } = await retentionHeadroomHours({
              subject,
              physicalIds,
              clients: dependencies.leverClients,
              now: at
            });
            if (hours < MIN_STOP_HOURS) {
              throw new LeverRefusedError(
                'Its queue could not keep the waiting messages long enough: they would expire before the stop ends.'
              );
            }
            expiresAt = new Date(at + Math.min(MAX_STOP_HOURS, hours) * HOUR_MS).toISOString();
          }
        } catch (error) {
          const note =
            error instanceof LeverRefusedError
              ? error.message
              : `AWS refused to read what the stop would change (${errorName(error)}).`;
          await updateStop(writer, (current) =>
            Object.assign(current, { state: 'released', endedAt: new Date(at).toISOString(), endedBy: 'refused', note })
          );
          return { done: { outcome: 'not-stopped', stopId, reason: note } };
        }
        // What was there is recorded before anything changes, so a run that dies leaves enough to undo it.
        await writer.update((state) => {
          const data = readSpendData(state?.data)!;
          const current = data.stops.find((candidate) => candidate.stopId === stopId)!;
          current.before = before;
          if (action === 'approve') current.approvedAt = new Date(at).toISOString();
          return states.withOperationStarted(
            { ...state, data: data as unknown as Record<string, unknown> } as FeatureState,
            { phase: 'stopping', operation: operation('stop', at) }
          );
        });
        keepLease = true;
        return { generation: writer.generation, tenure: writer.tenure, before, expiresAt, kind: 'stop' };
      } catch (error) {
        // A deploy, rollback or delete took over before anything changed: its reconcile handles what is recorded.
        if (isBackOffError(error)) return { done: { outcome: 'superseded' } };
        throw error;
      } finally {
        await writer.close({ keepLease });
      }
    });
    if ('busy' in begun && attempt < leaseAttempts) await wait(`lease-busy-${attempt}`, leaseRetrySeconds);
  }
  if ('busy' in begun) return { outcome: 'backed-off' };
  if ('done' in begun) return begun.done;
  const { generation, tenure, before, expiresAt, kind } = begun;

  return step('change', async (): Promise<SpendStopResult> => {
    let writer: RuntimeWriter;
    try {
      // Only under the lease the first step kept: if anyone else held it in between, this throws.
      writer = await openWriter({ expectedGeneration: generation, resume: tenure });
    } catch (error) {
      // A deploy took over: its reconcile handles what this run recorded.
      if (isBackOffError(error)) return { outcome: 'superseded' };
      throw error;
    }
    try {
      await writer.confirm();
      const at = new Date(now()).toISOString();
      if (kind === 'release') {
        try {
          await restoreStop(before, dependencies.leverClients, guarded(writer));
        } catch (error) {
          const reason = `AWS refused to restore what the stop changed (${errorName(error)}). The stop stays in effect.`;
          await updateStop(writer, () => {}, { failed: reason });
          return { outcome: 'failed', stopId, reason };
        }
        await updateStop(
          writer,
          (stop) =>
            Object.assign(stop, {
              state: 'released',
              endedAt: at,
              endedBy: Date.parse(stop.expiresAt ?? '') <= Date.parse(at) ? 'expiry' : 'person'
            }),
          'finished'
        );
        return { outcome: 'released', stopId };
      }
      try {
        await applyStop(before, dependencies.leverClients, guarded(writer));
      } catch (error) {
        // Put back whatever part of the change went through (a restore reads each value first), then report.
        await restoreStop(before, dependencies.leverClients, guarded(writer)).catch(() => undefined);
        const reason = `AWS refused the change (${errorName(error)}), so nothing is stopped.`;
        await updateStop(
          writer,
          (stop) => Object.assign(stop, { state: 'released', endedAt: at, endedBy: 'refused', note: reason }),
          { failed: reason }
        );
        return { outcome: 'failed', stopId, reason };
      }
      await updateStop(
        writer,
        (stop) => Object.assign(stop, { state: 'active', startedAt: at, expiresAt }),
        'finished'
      );
      return { outcome: 'stopped', stopId };
    } catch (error) {
      if (isBackOffError(error)) return { outcome: 'superseded' };
      throw error;
    } finally {
      await writer.close();
    }
  });

  function operation(kind: 'stop' | 'release', at: number): StageOperation {
    return {
      id: `${kind}-${stopId}`.slice(0, 120),
      kind,
      startedAt: new Date(at).toISOString(),
      dueBy: new Date(at + OPERATION_MINUTES * 60_000).toISOString(),
      runId: dependencies.holderId
    };
  }
};

/**
 * Test only: the settings can name a function of another stack. The stop then acts on it, and the role must be refused
 * by AWS. A config cannot set it; only the CLI's test variable does.
 */
const testTarget = (subject: SpendSubject, spend: SpendProtectionSettings): SpendSubject =>
  spend.testForeignFunctionName && subject.meter === 'lambda'
    ? { ...subject, functionLogicalId: '', functionName: spend.testForeignFunctionName, provisionedConcurrency: false }
    : subject;
