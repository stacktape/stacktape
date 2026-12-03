import {
  readSpendData,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendStopBefore,
  spendScheduleName
} from '@helper-lambdas/spendStop/contract';
import {
  type ChangeGuard,
  createLeverClients,
  directMutate,
  deleteExpirySchedule,
  type LeverClients,
  restoreStop,
  scheduledMapping,
  sleepingServices
} from '@helper-lambdas/spendStop/levers';
import { CliError } from '@utils/errors';
import { type StageStateRecord, withOperationFinished } from '@helper-lambdas/stage-runtime/stage-state';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { createFetchHandler } from 'src/aws/fetch-handler';
import type { StageReconciler, StageReconcilerContext } from '../reconcile';
import { releaseCanRestore } from './feature';

/**
 * Spend protection's reconciler. Before a deploy, a rollback or a `dev` update it ends everything the feature has
 * going, because every stop and proposal belongs to the release that is being replaced:
 *
 * - A proposed stop is void. Nothing is stopped for it, also when someone answers its callback later.
 * - A stop in effect ends, and exactly what was there is restored, item by item. Its end schedule is removed.
 * - The run that carries either is stopped, so it cannot act for the old release.
 * - An open event is closed, so a runaway that goes on after the operation is judged anew against the new release,
 *   after the deploy's grace period, with a new alert.
 *
 * It records the operation, so alerts can name it.
 *
 * Before a delete, a stop in effect stays in effect: CloudFormation deletes the function, mapping or service together
 * with its stop, and the end schedules with the stack's schedule group. Only its run is stopped. A delete can still
 * stop before CloudFormation accepts it (a hook, Ctrl+C, a lost lock), and then the stage keeps the stop as it was:
 * it ends at its end time. A restored runaway would run on with nothing watching it. The exception is a resource
 * CloudFormation keeps when it deletes the stack (`DeletionPolicy: Retain`): it outlives the stage check and the stop's
 * record, so nothing would ever end its stop. Its stop ends before the delete, as before a deploy.
 *
 * A stop that cannot be restored yet (a throttled call, a trigger still changing its state) does not hold up the
 * operation while the feature stays (`onFailure`): spend protection is meant for production, where the operation may be
 * the fix. Before it changes anything, the reconciler records that the operation ends each stop now: no run waits on
 * the stop any more, and its end time is now. Whatever stops it after that (a failed restore, an error, its time
 * limit), the stage check of the release in effect starts the run that ends the stop on its first tick after the
 * command.
 */

const MAX_DEPLOYS_KEPT = 5;

const leverClients = (): LeverClients =>
  createLeverClients({
    region: awsSdkManager.region,
    credentials: awsSdkManager.credentialsProvider,
    requestHandler: createFetchHandler(),
    // One attempt per change, so a throttle is a refusal and a retried request can never land late.
    maxAttempts: 1
  } as Parameters<typeof createLeverClients>[0]);

const stopRun = async (runArn: string, reason: string) => {
  try {
    await awsSdkManager.durableExecutions.stop({ runArn, reason });
  } catch {
    // Already ended. A run that is still waiting can no longer act: its stop is no longer proposed or in effect.
  }
};

/** Why a stop ends before this operation, in plain words. */
export const reasonToEndStop = ({
  operation,
  removingFeature
}: {
  operation: StageReconcilerContext['operation'];
  removingFeature: boolean;
}): { reason: string; endedBy: NonNullable<SpendStop['endedBy']> } =>
  removingFeature
    ? { reason: 'spend protection is turned off for this stage', endedBy: 'feature-off' }
    : { reason: `a ${operation} replaces the release it was taken under`, endedBy: 'deploy' };

/**
 * The resources of the stack that hold what a stop changed, by logical ID. `undefined` when the settings no longer
 * name the resource.
 */
const stopLogicalIds = ({
  resourceName,
  before,
  spend
}: {
  resourceName: string;
  before: SpendStopBefore;
  spend: SpendProtectionSettings | undefined;
}): string[] | undefined => {
  const subject = spend?.subjects.find((candidate) => candidate.resourceName === resourceName);
  if (before.lever === 'disable-trigger') return before.mappings.map(({ logicalId }) => logicalId).filter(Boolean);
  if (before.lever === 'zero-concurrency') return subject?.meter === 'lambda' ? [subject.functionLogicalId] : undefined;
  if (subject?.meter !== 'fargate') return undefined;
  return [subject.serviceLogicalId, ...(subject.scaling ? [subject.scaling.scalableTargetLogicalId] : [])];
};

export const reconcileSpendProtection = async (
  {
    operation,
    removingFeature,
    settings,
    state,
    updateState,
    updateOtherState,
    info,
    canFinishLater,
    cannotFinishLater,
    settingsAfterOperation,
    signal,
    stateWasReset,
    keptByStackDelete
  }: StageReconcilerContext,
  {
    clients = leverClients,
    stopRunOf = stopRun,
    now = Date.now()
  }: { clients?: () => LeverClients; stopRunOf?: (runArn: string, reason: string) => Promise<void>; now?: number } = {}
) => {
  const data = readSpendData(state?.data);
  if (!data) {
    info('Spend protection: the stage records a newer version of its data. Update Stacktape to manage its stops.');
    return;
  }
  const spend = settings?.features['spend-stop'] as SpendProtectionSettings | undefined;
  // The same three outcomes as a workflow's `writer.mutate`. An unknown one stops the command before it records
  // anything; the next command reads every item again.
  const guard: ChangeGuard = { mutate: directMutate(signal), signal: () => signal };
  // The services of a sleeping stage stay asleep: an undone cap goes into what sleep brings back.
  let sleepRecord: Pick<StageStateRecord, 'features'> | undefined;
  const sleeping = sleepingServices({
    read: () => sleepRecord,
    write: async (update) => {
      sleepRecord = { features: { 'stage-power': await updateOtherState('stage-power', update) } };
    }
  });
  const readSleep = async () => {
    sleepRecord = { features: { 'stage-power': await updateOtherState('stage-power', () => undefined) } };
  };
  const at = new Date(now).toISOString();
  type Ending = {
    stopId: string;
    note: string;
    endedBy: NonNullable<SpendStop['endedBy']>;
    before: SpendStopBefore | null;
    done: boolean;
  };
  const endings: Ending[] = [];
  /** Before a delete: stops that stay in effect, whose run was stopped. */
  const keptForDelete = new Set<string>();
  /** Stops whose end schedule is gone now. */
  const schedulesRemoved = new Set<string>();
  /** Before a delete: whether what the stop changed outlives the stack. Unknown counts as outliving it. */
  const outlivesStack = (resourceName: string, before: SpendStopBefore) => {
    if (!keptByStackDelete) return false;
    const logicalIds = stopLogicalIds({ resourceName, before, spend });
    return !logicalIds || logicalIds.some(keptByStackDelete);
  };

  /**
   * Removes an end schedule that no stop needs any more. A failure is left to the stage check: the stop keeps naming
   * the schedule, and the check starts a run that removes it.
   */
  const removeSchedule = async (name: string) => {
    try {
      await deleteExpirySchedule({ clients: clients(), groupName: spend!.scheduleGroupName!, name, guard });
      return true;
    } catch {
      return false;
    }
  };

  if (stateWasReset && spend?.scheduleGroupName && operation !== 'delete') {
    await endStopsFoundOnSchedules({ spend, clients: clients(), guard, info });
  }

  // First the record, then the change: whatever stops this reconcile half-way, the stage check ends these stops after
  // the command. A stop left in effect before a delete is not one of them.
  const ending = data.stops.filter(
    (stop) =>
      stop.state !== 'released' &&
      stop.before &&
      (operation !== 'delete' || outlivesStack(stop.resourceName, stop.before))
  );
  if (ending.length) {
    const endingIds = new Set(ending.map(({ stopId }) => stopId));
    await updateState((current) => {
      const next = readSpendData(current?.data);
      if (!current || !next) return undefined;
      for (const stop of next.stops) {
        if (!endingIds.has(stop.stopId) || stop.state === 'released') continue;
        // Its run is stopped below, so nothing answers an undo; the end time makes the stage check end it.
        stop.awaiting = null;
        if (!(Date.parse(stop.expiresAt ?? '') <= now)) stop.expiresAt = at;
        stop.note = `A ${operation} ended this stop. What it changed and is not restored yet, the stage check restores.`;
      }
      return { ...current, data: next as unknown as Record<string, unknown> };
    });
  }
  // What a failure below leaves, the stage check of the release after the operation restores, if its workflow may.
  const whyNotLater = whyNotRestoredLater({ ending, operation, settingsAfterOperation });
  if (whyNotLater) cannotFinishLater(whyNotLater);
  else canFinishLater();

  for (const stop of data.stops) {
    if (stop.state === 'released') {
      // A stop that ended without its run (someone turned the trigger back on) may have left its end schedule.
      if (stop.scheduleName && spend?.scheduleGroupName && operation !== 'delete') {
        const inUse = data.stops.some(
          (other) =>
            other.state !== 'released' && other.stopId !== stop.stopId && other.scheduleName === stop.scheduleName
        );
        if (inUse || (await removeSchedule(stop.scheduleName))) schedulesRemoved.add(stop.stopId);
      }
      continue;
    }
    // A proposal whose run recorded what it was about to change counts as a stop, below.
    if (!stop.before) {
      // A proposal: nothing was changed for it.
      if (stop.runArn) await stopRunOf(stop.runArn, `A ${operation} made this proposal void.`);
      endings.push({
        stopId: stop.stopId,
        endedBy: 'void',
        note:
          operation === 'delete'
            ? 'Not carried out: the stage was being deleted.'
            : `Not carried out: a ${operation} replaced the release it was proposed for.`,
        before: null,
        done: true
      });
      continue;
    }
    if (operation === 'delete' && !outlivesStack(stop.resourceName, stop.before)) {
      if (stop.runArn) await stopRunOf(stop.runArn, 'A delete removes this stop with the stack.');
      keptForDelete.add(stop.stopId);
      continue;
    }
    const end =
      operation === 'delete'
        ? {
            reason: `CloudFormation keeps ${stop.resourceName} when it deletes the stack, and nothing would end the stop after that`,
            endedBy: 'feature-off' as const
          }
        : reasonToEndStop({ operation, removingFeature });
    if (stop.runArn) await stopRunOf(stop.runArn, `A ${operation} ends this stop.`);
    info(
      `Spend protection: ending the stop of ${stop.resourceName} and restoring what was there, because ${end.reason}.`
    );
    let restored: { before: SpendStopBefore; done: boolean };
    try {
      if (stop.before.lever === 'cap-tasks') await readSleep();
      restored = await restoreStop(stop.before, clients(), guard, sleeping);
    } catch (error) {
      const partial = (error as { before?: SpendStopBefore }).before;
      restored = { before: partial ?? stop.before, done: false };
    }
    if (restored.done && stop.scheduleName && spend?.scheduleGroupName && (await removeSchedule(stop.scheduleName))) {
      schedulesRemoved.add(stop.stopId);
    }
    const fallback = restored.before.lever === 'zero-concurrency' ? restored.before.fallback : undefined;
    if (fallback) info(`Spend protection: ${fallback}`);
    endings.push({
      stopId: stop.stopId,
      note: `Ended before a ${operation} because ${end.reason}.${fallback ? ` ${fallback}` : ''}`,
      endedBy: end.endedBy,
      ...restored
    });
  }

  await updateState((current) => {
    const next = readSpendData(current?.data);
    if (!next) return undefined;
    for (const stop of next.stops) {
      if (schedulesRemoved.has(stop.stopId)) stop.scheduleName = null;
      if (!keptForDelete.has(stop.stopId)) continue;
      // Its run is gone, so nothing answers an undo. The stage check ends it at its end time.
      stop.awaiting = null;
      stop.note = 'A delete stopped its run. If the stage is not deleted, the stop ends at its end time.';
    }
    for (const { stopId, note, endedBy, before, done } of endings) {
      const stop = next.stops.find((candidate) => candidate.stopId === stopId);
      if (!stop) continue;
      if (before) stop.before = before;
      // An item that could not be restored keeps the stop recorded as in effect: the next command finishes it.
      if (!done) continue;
      Object.assign(stop, { state: 'released', endedAt: at, endedBy, note, awaiting: null });
    }
    if (operation !== 'delete') {
      for (const event of next.events) {
        if (event.endedAt) continue;
        event.endedAt = at;
        event.note = `Closed by a ${operation}: if the spending goes on, spend protection alerts again for the new release.`;
      }
      next.deploys = [{ at, operation }, ...next.deploys].slice(0, MAX_DEPLOYS_KEPT);
    } else {
      // An event whose stop the delete made void or ended would get no other stop. If the stage stays, a runaway that
      // goes on is a new event, with a new alert and a new proposal.
      const ended = new Set(endings.filter(({ done }) => done).map(({ stopId }) => stopId));
      for (const event of next.events) {
        if (event.endedAt || !event.stopId || !ended.has(event.stopId)) continue;
        event.endedAt = at;
        event.note = 'Closed by a delete: if the stage stays and the spending goes on, spend protection alerts again.';
      }
    }
    const phase = next.stops.some(({ state: stopState }) => stopState === 'active') ? 'stopped' : 'watching';
    const base = { ...current, phase, data: next as unknown as Record<string, unknown> };
    // A run that died left its operation behind; what it changed is restored above.
    return current?.operation ? withOperationFinished(base, { phase }) : base;
  });

  const unfinished = endings.filter(({ done }) => !done);
  if (unfinished.length) {
    const names = unfinished
      .map(({ stopId }) => data.stops.find((stop) => stop.stopId === stopId)?.resourceName)
      .join(', ');
    throw new CliError({
      category: 'STACK',
      code: 'SPEND_STOP_NOT_RESTORED',
      message: `Spend protection could not yet restore what it stopped on ${names}.`,
      hints: 'Run the command again in a minute: a queue trigger may still be changing its state.'
    });
  }
};

/**
 * Why the release after the operation could not restore these stops, or `undefined` when it can: with `stop: never`,
 * or for a resource it no longer stops the same way, its workflow's role lacks the lever.
 */
const whyNotRestoredLater = ({
  ending,
  operation,
  settingsAfterOperation
}: {
  ending: SpendStop[];
  operation: StageReconcilerContext['operation'];
  settingsAfterOperation: StageReconcilerContext['settingsAfterOperation'];
}) => {
  if (!ending.length) return undefined;
  const after = settingsAfterOperation?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!settingsAfterOperation || !after) {
    return `Stacktape does not know what spend protection may change after this ${operation}`;
  }
  if (after.stop === 'never')
    return `spend protection may not change resources after this ${operation} (\`stop: never\`)`;
  const { positivelyNonProduction } = settingsAfterOperation.stageType;
  const names = [
    ...new Set(
      ending
        .filter((stop) => !releaseCanRestore({ settings: after, positivelyNonProduction, stop }))
        .map(({ resourceName }) => resourceName)
    )
  ];
  return names.length
    ? `after this ${operation}, spend protection no longer stops ${names.join(', ')} the way it did`
    : undefined;
};

/**
 * After the state record was lost: a lever-1 stop leaves its end schedule behind, which names the trigger. Turns each
 * such trigger back on and removes the schedule.
 */
const endStopsFoundOnSchedules = async ({
  spend,
  clients,
  guard,
  info
}: {
  spend: SpendProtectionSettings;
  clients: LeverClients;
  guard: ChangeGuard;
  info: (message: string) => void;
}) => {
  for (const subject of spend.subjects) {
    if (subject.meter !== 'lambda') continue;
    const mappingUuid = await scheduledMapping({
      clients,
      groupName: spend.scheduleGroupName!,
      name: spendScheduleName(subject.resourceName)
    });
    if (!mappingUuid) continue;
    info(
      `Spend protection: turning the queue trigger of ${subject.resourceName} back on, as its stop's end schedule says.`
    );
    await restoreStop(
      { lever: 'disable-trigger', mappings: [{ uuid: mappingUuid, logicalId: '', state: 'Enabled', restored: false }] },
      clients,
      guard
    );
    await deleteExpirySchedule({
      clients,
      groupName: spend.scheduleGroupName!,
      name: spendScheduleName(subject.resourceName),
      guard
    });
  }
};

export const spendProtectionReconciler: StageReconciler = {
  feature: 'spend-stop',
  title: 'spend protection',
  onFailure: {
    action: 'warn',
    leftBehind:
      'A stop that is not restored yet stays in effect: its queue trigger stays off, its service keeps the lowered maximum, or its function stays throttled.',
    finishedBy: "Spend protection's stage check restores it within minutes after this command."
  },
  reconcile: (context) => reconcileSpendProtection(context)
};
