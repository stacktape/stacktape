import type { RecordStore } from '../stage-runtime/record-store';
import { type FeatureState, updateStageState } from '../stage-runtime/stage-state';
import { EXPECTED_WAKE_SECONDS } from '@stacktape/cost/sleep-plan';
import { type PowerRequest, runIdFor, STAGE_POWER_FEATURE, type StagePowerSettings } from '../stagePower/contract';
import { phaseOf, powerDataOf, sleepStopsDatabase, withAttempt, withRequest } from '../stagePower/decide';
import type { WakingView } from './visit';

/**
 * The waker's one change: a wake request in the stage's state record, and a run of the `stage-power` workflow for it.
 *
 * However many requests arrive, the stage gets one request and one run. The record is written with a conditional
 * write; a waker that finds a wake already asked for keeps it, and every waker starts the run under the same name with
 * the same input, which AWS starts once. A request that arrives while the stage is still going to sleep replaces the
 * sleep: the sleep run stops at its next round, and the wake puts back what it changed.
 *
 * A visit after the wake failed starts the next attempt at once, under the next run name: the first waker to record
 * it wins, and the others start the same run.
 *
 * Waking is allowed in every stage, production included: a wake never stops anything.
 */

export type WakeContext = {
  store: RecordStore;
  backupStore: RecordStore;
  settings: { power: StagePowerSettings; positivelyNonProduction: boolean } | undefined;
  /** Starts a run of the workflow. `accepted` also when AWS already has a run of that name. */
  startRun: (run: {
    runId: string;
    input: { action: 'wake'; subjectId: string; authorizedBy: { generation: number } };
  }) => Promise<unknown>;
  nowMs: number;
};

export type WakeOutcome = {
  /** The run that was started, or that a waker before this one started. */
  runId?: string;
  state: FeatureState | undefined;
};

/** Whether a wake is already asked for or under way: the newest request asks for the stage to be awake. */
const wakeAsked = (state: FeatureState | undefined) => powerDataOf(state).request?.target === 'awake';

/**
 * The wake asked for failed after its last attempt began, and no run works on it now. A failure of the stage check
 * itself is not one: a run would not fix it.
 */
const wakeFailed = (state: FeatureState | undefined) => {
  const failure = state?.failure;
  if (!failure || failure.kind !== 'wake' || failure.operationId === 'stage-check' || state?.operation) return false;
  const attemptAt = Date.parse(powerDataOf(state).attemptAt ?? '');
  return Number.isNaN(attemptAt) || Date.parse(failure.at) >= attemptAt;
};

/** The stage is awake and has nothing to put back: a request reached the waker while the routes were turning back. */
const fullyAwake = (state: FeatureState | undefined) =>
  phaseOf(state) === 'awake' && !state?.operation && !state?.before;

export const recordWake = async ({
  store,
  backupStore,
  settings,
  startRun,
  nowMs
}: WakeContext): Promise<WakeOutcome> => {
  let request: PowerRequest | undefined;
  let attempt = 1;
  let state: FeatureState | undefined;
  const record = await updateStageState({
    store,
    backupStore,
    update: (current) => {
      const feature = current.features[STAGE_POWER_FEATURE];
      state = feature;
      if (fullyAwake(feature)) return undefined;
      if (wakeAsked(feature)) {
        request = powerDataOf(feature).request!;
        attempt = Math.max(1, powerDataOf(feature).attempt ?? 0);
        if (!wakeFailed(feature)) return undefined;
        attempt += 1;
        state = withAttempt(feature, { request, attempt, nowMs }) ?? feature;
        return { ...current, features: { ...current.features, [STAGE_POWER_FEATURE]: state } };
      }
      const asked = withRequest(feature, {
        target: 'awake',
        source: 'visit',
        hold: false,
        awakeHours: settings?.power.awakeHours,
        whenIdle: Boolean(settings?.power.whenIdle),
        stopsDatabase: settings ? sleepStopsDatabase(settings.power) : false,
        // The release's settings, unless the record marks the stage as production since.
        positivelyNonProduction: (settings?.positivelyNonProduction ?? false) && !current.production,
        nowMs
      });
      request = powerDataOf(asked).request!;
      state = withAttempt(asked, { request, attempt: 1, nowMs }) ?? asked;
      return { ...current, features: { ...current.features, [STAGE_POWER_FEATURE]: state } };
    }
  });
  if (!request) return { state };
  const runId = runIdFor(request, attempt);
  await startRun({
    runId,
    input: { action: 'wake', subjectId: request.id, authorizedBy: { generation: record.generation } }
  });
  return { runId, state };
};

/** What the waking page says, from the state record and the settings. */
export const wakingView = ({
  state,
  settings,
  woke,
  nowMs
}: {
  state: FeatureState | undefined;
  settings: { power: StagePowerSettings } | undefined;
  /** This request asked for a wake, or found one asked for. */
  woke: boolean;
  nowMs: number;
}): WakingView => {
  const data = powerDataOf(state);
  const stoppedDatabase = settings ? sleepStopsDatabase(settings.power) : false;
  const waking = woke || wakeAsked(state);
  const askedAt = data.request?.target === 'awake' ? Date.parse(data.request.at) : Number.NaN;
  const usual = stoppedDatabase ? EXPECTED_WAKE_SECONDS.database : EXPECTED_WAKE_SECONDS.containers;
  return {
    waking,
    // The last wake, unless it was quicker than usual: a wake of a stage that had not finished going to sleep takes
    // seconds (24 on AWS), and the next one would then be promised in "about a minute".
    expectedSeconds: Math.max(data.lastWakeSeconds ?? 0, usual),
    stoppedDatabase,
    ...(waking && !Number.isNaN(askedAt) && { elapsedSeconds: Math.max(0, Math.round((nowMs - askedAt) / 1000)) }),
    spotShortage: Boolean(data.spotShortage),
    failed: Boolean(waking && state?.failure && state.failure.kind === 'wake' && !state.operation)
  };
};
