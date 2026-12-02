import { authorizedGenerationOf } from '../stage-runtime/contracts';
import { ChangeOutcomeUnknownError, type RuntimeWriter } from '../stage-runtime/runtime-writer';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import { type FeatureState, isPositivelyNonProduction, type StageOperation } from '../stage-runtime/stage-state';
import { leverFor, planNoLongerHolds } from '../stageCheck/checks/spend/decide';
import { leverTargets } from '../stageCheck/checks/spend/meters';
import {
  MAX_STOP_HOURS,
  MIN_STOP_HOURS,
  readSpendData,
  SPEND_ACTIONS,
  type SpendAction,
  type SpendCallbackResult,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendStopBefore,
  type SpendSubject,
  spendScheduleName
} from './contract';
import {
  applyStop,
  type ChangeGuard,
  createExpirySchedule,
  deleteExpirySchedule,
  LeverBusyError,
  type LeverClients,
  LeverOutcomeUnknownError,
  LeverRefusedError,
  otherWaysIn,
  ownQueueUrl,
  type PhysicalIds,
  readBefore,
  restoreStop,
  retentionHeadroomHours,
  sleepingServices
} from './levers';

/**
 * The logic of one `spend-stop` run, with the durable context and AWS clients passed in so tests can drive it.
 *
 * One run carries one stop from its proposal to its end:
 *
 * 1. **Claim.** Under the stack's lease it finds the stop the check proposed, checks that the plan still holds (same
 *    release, same physical resource, same stage type and `stop` setting) and records itself as the stop's run. A
 *    second run for the same stop is refused.
 * 2. **Approval**, unless the stop may run without a person: the run waits on its `approval` callback. Only a person
 *    with `lambda:SendDurableExecutionCallbackSuccess` can answer it, and the answer must name the plan. Starting a run,
 *    or any input, approves nothing.
 * 3. **Stop.** It checks the plan again, records what is there, creates the schedule that ends a disabled trigger by
 *    itself, and makes the change.
 * 4. **End.** It waits on its `undo` callback until the stop's end time, then restores item by item, retrying until
 *    every item is done.
 */

export type SpendStopResult =
  | { outcome: 'refused'; reason: string }
  | { outcome: 'feature-off' | 'backed-off' | 'superseded' }
  | { outcome: 'released' | 'rejected' | 'not-answered' | 'expired'; stopId: string }
  | { outcome: 'not-stopped' | 'failed' | 'release-pending'; stopId: string; reason: string };

export type CallbackAnswer = { outcome: 'answered'; result: string } | { outcome: 'failed' };

export type SpendStopDependencies = {
  settings: StageSettingsRecord | null;
  holderId: string;
  listStackResources: (stackName: string) => Promise<PhysicalIds>;
  leverClients: LeverClients;
  openWriter: (options: { expectedGeneration?: number; resume?: string }) => Promise<RuntimeWriter>;
  isBackOffError: (error: unknown) => boolean;
  /** The role the end schedule acts with. */
  schedulerRoleArn: string | undefined;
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
const RELEASE_ATTEMPTS = 8;
const RELEASE_RETRY_SECONDS = 60;

const phaseOf = (data: SpendData) => (data.stops.some(({ state }) => state === 'active') ? 'stopped' : 'watching');
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';
const secondsUntil = (at: string | null, now: number) => Math.max(60, Math.ceil((Date.parse(at ?? '') - now) / 1000));

/** Every change goes through the writer's `mutate`: it confirms the lease first and says what became of the call. */
const guarded = (writer: RuntimeWriter): ChangeGuard => ({ mutate: writer.mutate });

/** The services the stage's sleep holds: an undo puts their task counts there (`SleepingServices`). */
const sleepingOf = (writer: RuntimeWriter) =>
  sleepingServices({
    read: () => writer.record(),
    write: (update) => writer.updateOther('stage-power', update)
  });

/**
 * A change got no clear answer, here or in the writer (`ChangeOutcomeUnknownError`). The run records nothing more, lets
 * the lease end, and comes back after `UNKNOWN_WAIT_SECONDS` with a fresh writer, which reads the real resource first.
 */
const isOutcomeUnknown = (error: unknown) =>
  error instanceof LeverOutcomeUnknownError || error instanceof ChangeOutcomeUnknownError;

/** The lease ends 150 s after the writer's last renewal; a fresh writer can open after that. */
const UNKNOWN_WAIT_SECONDS = 170;

type Busy = { busy: true; unknown?: true };
const busyOf = (error: unknown): Busy => (isOutcomeUnknown(error) ? { busy: true, unknown: true } : { busy: true });

type Claimed = { generation: number; automatic: boolean; planId: string; expiresAt: string | null };
type Begun = {
  generation: number;
  tenure: string;
  before: SpendStopBefore;
  expiresAt: string;
  scheduleName: string | null;
};

export const runSpendStop = async ({
  event,
  dependencies,
  step,
  wait,
  callback,
  leaseAttempts = 3,
  leaseRetrySeconds = 20
}: {
  event: unknown;
  dependencies: SpendStopDependencies;
  step: <T>(name: string, work: () => Promise<T>) => Promise<T>;
  wait: (name: string, seconds: number) => Promise<void>;
  /** Waits on one of the run's callbacks until it is answered, failed or timed out. */
  callback: (name: 'approval' | 'undo', timeoutSeconds: number) => Promise<CallbackAnswer>;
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
  const authorizedGeneration = authorizedGenerationOf(event);
  if (action === 'stop' && authorizedGeneration === undefined) {
    return { outcome: 'refused', reason: 'Only the stage check starts a stop.' };
  }
  const { settings, openWriter, isBackOffError, states, now, holderId } = dependencies;
  const spend = settings?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!settings || !spend) return { outcome: 'feature-off' };
  const subjectOf = (stop: SpendStop) =>
    spend.subjects.find(({ resourceName, meter }) => resourceName === stop.resourceName && meter === stop.meter);

  const findStop = (writer: RuntimeWriter) =>
    readSpendData(writer.state()?.data)?.stops.find((stop) => stop.stopId === stopId);

  /** Writes this stop and the feature's phase, under the writer's generation. */
  const updateStop = (
    writer: RuntimeWriter,
    changeStop: (stop: SpendStop) => void,
    finish?: 'finished' | 'started' | { failed: string }
  ) =>
    writer.update((state) => {
      const data = readSpendData(state?.data)!;
      const stop = data.stops.find((candidate) => candidate.stopId === stopId);
      if (stop) changeStop(stop);
      const phase = phaseOf(data);
      const next = { ...state, phase, data: data as unknown as Record<string, unknown> } as FeatureState;
      if (finish === 'finished') return states.withOperationFinished(next, { phase });
      if (finish === 'started') {
        return states.withOperationStarted(next, { phase: 'stopping', operation: operation('stop', now()) });
      }
      if (finish)
        return states.withOperationFailed(next, { phase, message: finish.failed, at: new Date(now()).toISOString() });
      return next;
    });

  const release = (stop: SpendStop, endedBy: SpendStop['endedBy'], note: string | null) =>
    Object.assign(stop, { state: 'released', endedAt: new Date(now()).toISOString(), endedBy, note, awaiting: null });

  /**
   * A run before this one recorded a stop or its end and did not record finishing it. What it changed is restored from
   * the stop's `before`, and the stop ends.
   */
  const finishInterrupted = async (writer: RuntimeWriter) => {
    // With `unknownOutcome` set, one of that run's calls got no clear answer; restoring reads every item first.
    const { operation: interrupted, unknownOutcome } = writer.interrupted!;
    const interruptedId = interrupted.id.replace(/^(stop|release)-/, '');
    const stop = readSpendData(writer.state()?.data)?.stops.find((candidate) => candidate.stopId === interruptedId);
    let before = stop?.before ?? null;
    let done = true;
    if (before)
      ({ before, done } = await restoreStop(before, dependencies.leverClients, guarded(writer), sleepingOf(writer)));
    const scheduleRemoved = Boolean(done && stop?.scheduleName && spend.scheduleGroupName);
    if (scheduleRemoved) {
      await deleteExpirySchedule({
        clients: dependencies.leverClients,
        groupName: spend.scheduleGroupName!,
        name: stop!.scheduleName!,
        guard: guarded(writer)
      });
    }
    await writer.update((state) => {
      const data = readSpendData(state?.data)!;
      const found = data.stops.find((candidate) => candidate.stopId === interruptedId);
      if (found) {
        found.before = before;
        if (scheduleRemoved) found.scheduleName = null;
        if (done && found.state !== 'released') {
          release(
            found,
            interrupted.kind === 'release' ? 'person' : 'refused',
            withRestoreNote(
              before,
              interrupted.kind === 'release'
                ? null
                : unknownOutcome
                  ? 'AWS did not answer clearly whether the stop went through, so what it may have changed was put back.'
                  : 'A run stopped half-way through this stop. What it had changed was restored.'
            )
          );
        }
      }
      const phase = phaseOf(data);
      return states.withOperationFinished(
        { ...state, phase, data: data as unknown as Record<string, unknown> } as FeatureState,
        { phase }
      );
    });
  };

  /** Tries `work` under the lease a few times while another operation holds it. */
  const underLease = async <T>(name: string, work: () => Promise<T | Busy>): Promise<T | Busy> => {
    let result: T | Busy = { busy: true };
    for (let attempt = 1; attempt <= leaseAttempts && isBusy(result); attempt++) {
      result = await step(`${name}-${attempt}`, work);
      if (isBusy(result) && attempt < leaseAttempts) {
        await wait(`${name}-busy-${attempt}`, result.unknown ? UNKNOWN_WAIT_SECONDS : leaseRetrySeconds);
      }
    }
    return result;
  };

  const open = async (options: { expectedGeneration?: number; resume?: string }) => {
    try {
      return await openWriter(options);
    } catch (error) {
      if (isBackOffError(error)) return undefined;
      throw error;
    }
  };

  // `expire`: end a stop whose end time has passed. Before that time it does nothing.
  if (action === 'expire') {
    const ended = await underLease('expire', async (): Promise<SpendStopResult | Busy> => {
      const writer = await open({});
      if (!writer) return { busy: true };
      try {
        if (writer.interrupted) await finishInterrupted(writer);
        const stop = findStop(writer);
        // A stop that ended without its run left its end schedule behind: remove it, unless a later stop of the
        // resource uses the same schedule now.
        if (stop?.state === 'released' && stop.scheduleName) {
          const data = readSpendData(writer.state()?.data)!;
          const inUse = data.stops.some(
            (other) => other.stopId !== stopId && other.state !== 'released' && other.scheduleName === stop.scheduleName
          );
          if (!inUse && spend.scheduleGroupName) {
            await deleteExpirySchedule({
              clients: dependencies.leverClients,
              groupName: spend.scheduleGroupName,
              name: stop.scheduleName,
              guard: guarded(writer)
            });
          }
          await updateStop(writer, (current) => (current.scheduleName = null));
          return { outcome: 'released', stopId };
        }
        if (!stop || stop.state === 'released' || !stop.before)
          return { outcome: 'refused', reason: 'This stop is not in effect.' };
        if (Date.parse(stop.expiresAt ?? '') > now())
          return { outcome: 'refused', reason: 'This stop has not reached its end.' };
        return await endStop(writer, stop, 'expiry');
      } catch (error) {
        if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
        throw error;
      } finally {
        await writer.close();
      }
    });
    return isBusy(ended) ? { outcome: 'backed-off' } : ended;
  }

  /** Restores the stop item by item; ends it only when every item is done. */
  async function endStop(
    writer: RuntimeWriter,
    stop: SpendStop,
    endedBy: 'person' | 'expiry'
  ): Promise<SpendStopResult | Busy> {
    let before = stop.before!;
    let done: boolean;
    try {
      ({ before, done } = await restoreStop(before, dependencies.leverClients, guarded(writer), sleepingOf(writer)));
    } catch (error) {
      // After an unknown outcome nothing is recorded: the next attempt reads every item again.
      if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
      // The items restored so far stay recorded, so the next attempt finishes only the rest.
      const partial = (error as { before?: SpendStopBefore }).before;
      if (error instanceof LeverBusyError) {
        if (partial) await updateStop(writer, (current) => (current.before = partial));
        return { busy: true };
      }
      const reason = `AWS refused to restore what the stop changed (${errorName(error)}). The stop stays in effect.`;
      await updateStop(
        writer,
        (current) => {
          if (partial) current.before = partial;
          current.note = reason;
        },
        { failed: reason }
      );
      return { busy: true };
    }
    if (!done) {
      await updateStop(writer, (current) => (current.before = before));
      return { busy: true };
    }
    const scheduleRemoved = Boolean(stop.scheduleName && spend!.scheduleGroupName);
    if (scheduleRemoved) {
      await deleteExpirySchedule({
        clients: dependencies.leverClients,
        groupName: spend!.scheduleGroupName!,
        name: stop.scheduleName!,
        guard: guarded(writer)
      });
    }
    await updateStop(
      writer,
      (current) => {
        current.before = before;
        if (scheduleRemoved) current.scheduleName = null;
        release(current, endedBy, withRestoreNote(before, endedBy === 'expiry' ? 'It ended at its end time.' : null));
      },
      'finished'
    );
    return { outcome: endedBy === 'expiry' ? 'expired' : 'released', stopId };
  }

  // 1. Claim the stop.
  const claimed = await underLease('claim', async (): Promise<Claimed | { done: SpendStopResult } | Busy> => {
    const writer = await open({ expectedGeneration: authorizedGeneration });
    if (!writer) return { busy: true };
    try {
      if (writer.interrupted) await finishInterrupted(writer);
      const stop = findStop(writer);
      if (!stop) return { done: { outcome: 'refused', reason: 'Spend protection has no stop with this ID.' } };
      if (stop.state !== 'proposed')
        return { done: { outcome: 'refused', reason: 'This stop is not waiting to be carried out.' } };
      if (stop.runArn && stop.runArn !== holderId) {
        return { done: { outcome: 'refused', reason: 'Another run carries this stop.' } };
      }
      if (Date.parse(stop.expiresAt ?? '') <= now())
        return { done: { outcome: 'refused', reason: 'This stop is no longer offered.' } };
      const voided = await planProblem(writer, stop);
      if (voided) {
        await updateStop(writer, (current) => release(current, 'void', `Not carried out: ${voided}.`));
        return { done: { outcome: 'refused', reason: voided } };
      }
      // An automatic stop only for a function that AWS, too, shows nothing else invokes. Otherwise it waits for a person.
      const doubt = stop.plan.automatic ? await automaticDoubt(stop) : null;
      const automatic = stop.plan.automatic && !doubt;
      await updateStop(writer, (current) => {
        current.runArn = holderId;
        current.awaiting = automatic ? null : 'approval';
        current.automatic = automatic;
        if (doubt) current.note = `It waits for a person: ${doubt}.`;
      });
      return { generation: writer.generation, automatic, planId: stop.plan.planId, expiresAt: stop.expiresAt };
    } catch (error) {
      if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
      throw error;
    } finally {
      await writer.close();
    }
  });
  if (isBusy(claimed)) return { outcome: 'backed-off' };
  if ('done' in claimed) return claimed.done;

  // 2. A person's approval, when the stop may not run without one. Only the callback approves.
  let approvedAt: string | null = null;
  if (!claimed.automatic) {
    const answer = await callback('approval', secondsUntil(claimed.expiresAt, now()));
    const named = answer.outcome === 'answered' ? parseAnswer(answer.result) : undefined;
    const decided = await step('approval-answer', async () => {
      const at = now();
      if (answer.outcome === 'answered' && named?.planId === claimed.planId) return { approved: true, at };
      return {
        approved: false,
        at,
        endedBy:
          answer.outcome === 'answered'
            ? ('refused' as const)
            : at < Date.parse(claimed.expiresAt ?? '') - 60_000
              ? ('rejected' as const)
              : ('not-answered' as const)
      };
    });
    if (!decided.approved) {
      const closed = await underLease('close-proposal', async () => {
        const writer = await open({});
        if (!writer) return { busy: true as const };
        try {
          const stop = findStop(writer);
          if (stop?.state === 'proposed' && stop.runArn === holderId) {
            await updateStop(writer, (current) =>
              release(
                current,
                decided.endedBy!,
                decided.endedBy === 'refused' ? 'The answer did not name this stop’s plan.' : current.note
              )
            );
          }
          return { closed: true as const };
        } catch (error) {
          if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
          throw error;
        } finally {
          await writer.close();
        }
      });
      if (isBusy(closed)) return { outcome: 'backed-off' };
      return decided.endedBy === 'refused'
        ? { outcome: 'refused', reason: 'The answer did not name this stop’s plan.' }
        : { outcome: decided.endedBy === 'rejected' ? 'rejected' : 'not-answered', stopId };
    }
    approvedAt = new Date(decided.at).toISOString();
  }

  // 3. Record what is there, schedule the end, then stop.
  const begun = await underLease('act', async (): Promise<Begun | { done: SpendStopResult } | Busy> => {
    const writer = await open({ expectedGeneration: claimed.generation });
    if (!writer) return { busy: true };
    let keepLease = false;
    try {
      const stop = findStop(writer);
      if (!stop || stop.state !== 'proposed' || stop.runArn !== holderId) {
        return { done: { outcome: 'refused', reason: 'This stop is no longer waiting to be carried out.' } };
      }
      const voided = await planProblem(writer, stop);
      if (voided) {
        await updateStop(writer, (current) => release(current, 'void', `Not carried out: ${voided}.`));
        return { done: { outcome: 'refused', reason: voided } };
      }
      const subject = subjectOf(stop)!;
      const at = now();
      let before: SpendStopBefore;
      let expiresAt = at + maxStopHours(spend) * HOUR_MS;
      let scheduleName: string | null = null;
      try {
        before = await readBefore({
          plan: stop.plan,
          subject,
          clients: dependencies.leverClients,
          sleeping: sleepingOf(writer),
          ...(spend.testForeignTarget?.resourceName === stop.resourceName && stop.lever === 'zero-concurrency'
            ? { foreignFunctionName: spend.testForeignTarget.functionName }
            : {})
        });
        if (stop.lever === 'disable-trigger') {
          const queueUrl = ownQueueUrl(subject, await dependencies.listStackResources(settings.stack.name));
          if (!queueUrl) throw new LeverRefusedError('Its queue is not a queue of this stack.');
          if (!spend.scheduleGroupName || !dependencies.schedulerRoleArn) {
            throw new LeverRefusedError('The schedule that ends the stop by itself is not deployed.');
          }
          const event = readSpendData(writer.state()?.data)?.events.find(({ eventId }) => eventId === stop.eventId);
          const { hours } = await retentionHeadroomHours({
            queueUrl,
            clients: dependencies.leverClients,
            now: at,
            eventSince: Date.parse(event?.since ?? stop.proposedAt),
            maxStopHours: maxStopHours(spend)
          });
          if (hours < Math.min(MIN_STOP_HOURS, maxStopHours(spend))) {
            throw new LeverRefusedError(
              'Its queue could not keep the waiting messages long enough: they would expire before the stop ends.'
            );
          }
          expiresAt = at + hours * HOUR_MS;
          scheduleName = spendScheduleName(stop.resourceName);
        }
      } catch (error) {
        const note =
          error instanceof LeverRefusedError
            ? error.message
            : `AWS refused to read what the stop would change (${errorName(error)}).`;
        await updateStop(writer, (current) => release(current, 'refused', note));
        return { done: { outcome: 'not-stopped', stopId, reason: note } };
      }
      // What is there is recorded before anything changes, so a run that dies leaves enough to undo it.
      await updateStop(
        writer,
        (current) => {
          current.before = before;
          current.scheduleName = scheduleName;
          current.expiresAt = new Date(expiresAt).toISOString();
          if (approvedAt) current.approvedAt = approvedAt;
          current.awaiting = null;
        },
        'started'
      );
      keepLease = true;
      return {
        generation: writer.generation,
        tenure: writer.tenure,
        before,
        expiresAt: new Date(expiresAt).toISOString(),
        scheduleName
      };
    } catch (error) {
      if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
      throw error;
    } finally {
      await writer.close({ keepLease });
    }
  });
  if (isBusy(begun)) return { outcome: 'backed-off' };
  if ('done' in begun) return begun.done;

  const changed = await step('change', async (): Promise<SpendStopResult | { active: true } | { unknown: true }> => {
    const writer = await open({ expectedGeneration: begun.generation, resume: begun.tenure });
    // A deploy took over: its reconcile handles what this run recorded.
    if (!writer) return { outcome: 'superseded' };
    try {
      const guard = guarded(writer);
      try {
        if (begun.scheduleName && begun.before.lever === 'disable-trigger') {
          await createExpirySchedule({
            clients: dependencies.leverClients,
            groupName: spend.scheduleGroupName!,
            name: begun.scheduleName,
            at: Date.parse(begun.expiresAt),
            mappingUuid: begun.before.mappings[0]!.uuid,
            roleArn: dependencies.schedulerRoleArn!,
            guard
          });
        }
        await applyStop(begun.before, dependencies.leverClients, guard, sleepingOf(writer));
      } catch (error) {
        // No clear answer: record nothing, read nothing. The run comes back with a fresh writer (below).
        if (isOutcomeUnknown(error)) return { unknown: true };
        if (isBackOffError(error)) return { outcome: 'superseded' };
        // AWS refused: put back whatever part of the change went through; the stop ends only once every item is
        // restored.
        let restored = { before: begun.before, done: false };
        try {
          restored = await restoreStop(begun.before, dependencies.leverClients, guard, sleepingOf(writer));
        } catch (restoreError) {
          if (isOutcomeUnknown(restoreError)) return { unknown: true };
          // Recorded below as still in effect, so its end restores it.
        }
        const reason = `AWS refused the change (${errorName(error)}).`;
        if (restored.done) {
          let scheduleRemoved = false;
          if (begun.scheduleName) {
            try {
              await deleteExpirySchedule({
                clients: dependencies.leverClients,
                groupName: spend.scheduleGroupName!,
                name: begun.scheduleName,
                guard
              });
              scheduleRemoved = true;
            } catch (deleteError) {
              if (isOutcomeUnknown(deleteError)) return { unknown: true };
              // Left recorded: the check starts a run that removes it.
            }
          }
          await updateStop(
            writer,
            (stop) => {
              if (scheduleRemoved) stop.scheduleName = null;
              release(stop, 'refused', `${reason} Nothing is stopped.`);
            },
            { failed: reason }
          );
          return { outcome: 'failed', stopId, reason };
        }
        await updateStop(
          writer,
          (stop) => {
            Object.assign(stop, {
              state: 'active',
              startedAt: new Date(now()).toISOString(),
              before: restored.before,
              awaiting: 'undo'
            });
            stop.note = `${reason} Part of the change may be in effect; it is undone at the stop's end.`;
          },
          { failed: reason }
        );
        return { active: true };
      }
      await updateStop(
        writer,
        (stop) => Object.assign(stop, { state: 'active', startedAt: new Date(now()).toISOString(), awaiting: 'undo' }),
        'finished'
      );
      return { active: true };
    } catch (error) {
      if (isOutcomeUnknown(error)) return { unknown: true };
      if (isBackOffError(error)) return { outcome: 'superseded' };
      throw error;
    } finally {
      await writer.close();
    }
  });
  if ('unknown' in changed) {
    // The lease ends by itself; then a fresh writer finds this run's stop as interrupted, reads what is really there
    // and puts it back.
    await wait('change-unknown', UNKNOWN_WAIT_SECONDS);
    const recovered = await underLease('recover', async (): Promise<SpendStopResult | Busy> => {
      const writer = await open({});
      if (!writer) return { busy: true };
      try {
        if (writer.interrupted) await finishInterrupted(writer);
        return {
          outcome: 'not-stopped',
          stopId,
          reason:
            'AWS did not answer clearly whether the change went through, so what it may have changed was put back.'
        };
      } catch (error) {
        if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
        throw error;
      } finally {
        await writer.close();
      }
    });
    return isBusy(recovered) ? { outcome: 'backed-off' } : recovered;
  }
  if (!('active' in changed)) return changed;

  // 4. Wait for a person's undo, or the stop's end, then restore until every item is done.
  const undo = await callback('undo', secondsUntil(begun.expiresAt, now()));
  // Any answer before the end time is a person's: a refusal of the undo callback ends the stop just the same.
  const endedBy = await step('undo-answer', async () =>
    undo.outcome === 'answered' || now() < Date.parse(begun.expiresAt) - 60_000
      ? ('person' as const)
      : ('expiry' as const)
  );
  for (let attempt = 1; attempt <= RELEASE_ATTEMPTS; attempt++) {
    const ended = await step(`release-${attempt}`, async (): Promise<SpendStopResult | Busy> => {
      const writer = await open({});
      if (!writer) return { busy: true };
      try {
        if (writer.interrupted) await finishInterrupted(writer);
        const stop = findStop(writer);
        if (!stop || stop.state !== 'active' || !stop.before) return { outcome: 'released', stopId };
        return await endStop(writer, stop, endedBy);
      } catch (error) {
        if (isBackOffError(error) || isOutcomeUnknown(error)) return busyOf(error);
        throw error;
      } finally {
        await writer.close();
      }
    });
    if (!isBusy(ended)) return ended;
    if (attempt < RELEASE_ATTEMPTS) {
      await wait(`release-busy-${attempt}`, ended.unknown ? UNKNOWN_WAIT_SECONDS : RELEASE_RETRY_SECONDS);
    }
  }
  return {
    outcome: 'release-pending',
    stopId,
    reason: 'The stop could not be ended yet. Its end schedule, or the stage check, ends it later.'
  };

  /** Why AWS does not confirm that the queue is the function's only way in, or `null` when it does. */
  async function automaticDoubt(stop: SpendStop): Promise<string | null> {
    const subject = subjectOf(stop);
    if (stop.lever !== 'disable-trigger' || subject?.meter !== 'lambda')
      return 'only a queue trigger is stopped without a person';
    try {
      const others = await otherWaysIn({
        functionName: subject.functionName,
        mappingUuids: stop.plan.targets.map(({ physicalId }) => physicalId),
        clients: dependencies.leverClients
      });
      return others.length ? `AWS shows other ways the function is invoked (${others.slice(0, 3).join('; ')})` : null;
    } catch (error) {
      return `AWS did not show what else invokes the function (${errorName(error)})`;
    }
  }

  /**
   * Why the stop's plan no longer holds, or `null`. The stage type is the one in effect now: a rollback may have
   * restored settings that say non-production on a stage that was recorded as production since.
   */
  async function planProblem(writer: RuntimeWriter, stop: SpendStop) {
    const subject: SpendSubject | undefined = subjectOf(stop);
    const positivelyNonProduction = isPositivelyNonProduction({ settings: settings!, record: writer.record() });
    const physicalIds = await dependencies.listStackResources(settings!.stack.name);
    const fit = leverFor(subject, positivelyNonProduction);
    return planNoLongerHolds({
      plan: stop.plan,
      settingsRevision: settings!.revision,
      settings: spend!,
      positivelyNonProduction,
      subject,
      targets: subject && 'lever' in fit ? leverTargets(subject, fit.lever, physicalIds) : undefined
    });
  }

  function operation(kind: 'stop' | 'release', at: number): StageOperation {
    return {
      id: `${kind}-${stopId}`.slice(0, 120),
      kind,
      startedAt: new Date(at).toISOString(),
      dueBy: new Date(at + OPERATION_MINUTES * 60_000).toISOString(),
      runId: holderId
    };
  }
};

/** The stop's own note, and what its restore had to do differently, in one line each. */
const withRestoreNote = (before: SpendStopBefore | null, note: string | null) => {
  const fallback = before?.lever === 'zero-concurrency' ? before.fallback : undefined;
  return fallback ? [note, fallback].filter(Boolean).join(' ') : note;
};

const isBusy = (value: unknown): value is { busy: true; unknown?: true } =>
  typeof value === 'object' && value !== null && (value as { busy?: unknown }).busy === true;

const parseAnswer = (result: string): SpendCallbackResult | undefined => {
  try {
    const parsed = JSON.parse(result) as Partial<SpendCallbackResult>;
    return typeof parsed?.planId === 'string' ? { planId: parsed.planId } : undefined;
  } catch {
    return undefined;
  }
};

const maxStopHours = (spend: SpendProtectionSettings) =>
  spend.testMaxStopMinutes ? spend.testMaxStopMinutes / 60 : MAX_STOP_HOURS;
