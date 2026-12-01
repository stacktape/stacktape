import type { FeatureState } from '../stage-runtime/stage-state';
import {
  type AwakeHours,
  type PowerData,
  type PowerPhase,
  type PowerRequest,
  type PowerSource,
  type SleepInterval,
  compactTime,
  WAKE_HOLD_MINUTES
} from './contract';
import { nextWindowStart, scheduleAt } from './schedule';

/**
 * Whether a stage should be awake or asleep, and who says so. Pure functions of the settings, the state and a time.
 *
 * Precedence, highest first:
 *
 * 1. A stage that is not positively non-production is awake. Nothing sleeps in production.
 * 2. A wake by hand or by a deploy keeps the stage awake for `WAKE_HOLD_MINUTES`.
 * 3. A sleep by hand keeps the stage asleep until the schedule's next wake-up, or until someone wakes it.
 *    The newer of 2 and 3 replaces the older.
 * 4. Otherwise `awakeHours` decides.
 * 5. Without `awakeHours` the stage stays where the last request put it.
 */

export type PowerDecision = {
  desired: 'awake' | 'asleep';
  source: PowerSource;
  /**
   * Names this decision: the moment since which it holds. A run ID is built from it, so two checks at once start one
   * run, and a second sleep on the same night (after a wake by hand ran out) gets an ID of its own.
   */
  cycle: string;
  /** The next change the schedule or a hold will make (ISO), or `null`. */
  nextChangeAt: string | null;
};

const MINUTE_MS = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);

export const powerDataOf = (state: FeatureState | undefined): PowerData => (state?.data ?? {}) as PowerData;
export const phaseOf = (state: FeatureState | undefined): PowerPhase => (state?.phase as PowerPhase) ?? 'awake';

export const decidePower = ({
  awakeHours,
  positivelyNonProduction,
  data,
  nowMs
}: {
  awakeHours: AwakeHours | undefined;
  positivelyNonProduction: boolean;
  data: PowerData;
  nowMs: number;
}): PowerDecision => {
  if (!positivelyNonProduction) {
    return { desired: 'awake', source: 'production', cycle: 'production', nextChangeAt: null };
  }
  const schedule = awakeHours && scheduleAt(awakeHours, nowMs);
  const heldAwakeUntil = timeOf(data.heldAwakeUntil);
  const heldAsleepUntil = timeOf(data.heldAsleepUntil);
  const requestAt = data.request ? compactTime(data.request.at) : 'start';

  if (heldAwakeUntil > nowMs) {
    // When the hold runs out the schedule decides again. If it then says awake, its own next change comes later.
    const then = awakeHours && scheduleAt(awakeHours, heldAwakeUntil);
    const nextChangeAt = !then ? null : then.awake ? then.nextChangeAt : heldAwakeUntil;
    return {
      desired: 'awake',
      source: data.request?.target === 'awake' ? data.request.source : 'manual',
      cycle: requestAt,
      nextChangeAt: nextChangeAt === null ? null : iso(nextChangeAt)
    };
  }
  if (heldAsleepUntil > nowMs) {
    return { desired: 'asleep', source: 'manual', cycle: requestAt, nextChangeAt: iso(heldAsleepUntil) };
  }
  if (!schedule) {
    // No schedule: the last request stands. A sleep by hand has no end then, and neither has a wake.
    return {
      desired: data.request?.target ?? 'awake',
      source: data.request?.source ?? 'manual',
      cycle: requestAt,
      nextChangeAt: null
    };
  }
  // A hold that ran out after the schedule last changed starts a decision of its own.
  const since = Math.max(
    schedule.since,
    ...[heldAwakeUntil, heldAsleepUntil].filter((until) => until <= nowMs && until > schedule.since)
  );
  return {
    desired: schedule.awake ? 'awake' : 'asleep',
    source: 'schedule',
    cycle: compactTime(since),
    nextChangeAt: schedule.nextChangeAt === null ? null : iso(schedule.nextChangeAt)
  };
};

/**
 * The state after someone asked for a sleep or a wake outside the schedule: the request, and the hold that keeps the
 * next check from undoing it. Asking again while the stage is already there only moves the hold.
 */
export const withRequest = (
  state: FeatureState | undefined,
  {
    target,
    source,
    awakeHours,
    positivelyNonProduction,
    nowMs,
    id
  }: {
    target: PowerRequest['target'];
    source: Exclude<PowerSource, 'schedule'>;
    awakeHours: AwakeHours | undefined;
    positivelyNonProduction: boolean;
    nowMs: number;
    /** Defaults to an ID built from the target and the time. */
    id?: string;
  }
): FeatureState => {
  const data = powerDataOf(state);
  const request: PowerRequest = {
    id: id ?? `${target}-${source}-${compactTime(nowMs)}`,
    target,
    source,
    at: iso(nowMs)
  };
  const holds: Pick<PowerData, 'heldAwakeUntil' | 'heldAsleepUntil'> =
    target === 'awake'
      ? { heldAwakeUntil: iso(nowMs + WAKE_HOLD_MINUTES * MINUTE_MS), heldAsleepUntil: null }
      : {
          heldAwakeUntil: null,
          // Without a schedule nothing wakes the stage but a wake: the request itself keeps it asleep.
          heldAsleepUntil: awakeHours ? toIsoOrNull(nextWindowStart(awakeHours, nowMs)) : null
        };
  const next: PowerData = { ...data, request, attempt: 0, attemptAt: undefined, ...holds };
  return {
    ...state,
    phase: phaseOf(state),
    data: {
      ...next,
      nextChangeAt: decidePower({ awakeHours, positivelyNonProduction, data: next, nowMs }).nextChangeAt
    }
  };
};

const toIsoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** The state after the check decided that the schedule wants a change. Leaves a request that already says so alone. */
export const withScheduledRequest = (
  state: FeatureState | undefined,
  { decision, nowMs }: { decision: PowerDecision; nowMs: number }
): FeatureState | undefined => {
  const data = powerDataOf(state);
  const id = `${decision.desired}-${decision.source}-${decision.cycle}`;
  if (data.request?.id === id) return undefined;
  return {
    ...state,
    phase: phaseOf(state),
    data: {
      ...data,
      request: { id, target: decision.desired, source: decision.source, at: iso(nowMs) },
      attempt: 0,
      attemptAt: undefined
    }
  };
};

/** A run that has not written for this long is taken for dead. Runs write after every step, at most a minute apart. */
export const RUN_SILENCE_MS = 4 * MINUTE_MS;
/** A run that was started this recently may not have written anything yet. */
const RUN_START_GRACE_MS = 2 * MINUTE_MS;
/** The first retries come with every check; later ones wait, so a stage that cannot change does not start a run every five minutes for ever. */
const QUICK_ATTEMPTS = 3;
const SLOW_RETRY_MS = 30 * MINUTE_MS;

export type CheckAction =
  | { do: 'nothing'; why: 'in-place' | 'run-working' | 'waiting-to-retry' }
  | { do: 'start'; action: 'sleep' | 'wake'; request: PowerRequest; attempt: number; restop?: boolean };

/**
 * What the stage check does with a decision: nothing while the stage is where it should be or a run is working on it,
 * otherwise a run. `databaseRunning` says that a database this sleep stopped is running again (AWS starts a stopped
 * database after seven days), which calls for another sleep run although the phase already says asleep.
 */
export const planCheck = ({
  decision,
  state,
  nowMs,
  databaseRunning = false
}: {
  decision: PowerDecision;
  state: FeatureState | undefined;
  nowMs: number;
  databaseRunning?: boolean;
}): CheckAction => {
  const phase = phaseOf(state);
  const data = powerDataOf(state);
  const inPlace = phase === decision.desired && !state?.operation;
  if (inPlace && !(phase === 'asleep' && databaseRunning)) return { do: 'nothing', why: 'in-place' };

  const working = state?.operation && nowMs - timeOf(data.heartbeatAt ?? state.operation.startedAt) < RUN_SILENCE_MS;
  if (working) return { do: 'nothing', why: 'run-working' };

  const id = `${decision.desired}-${decision.source}-${decision.cycle}`;
  // A request made by hand, by a deploy, or by an earlier check stands while it asks for what the decision wants.
  const request: PowerRequest =
    data.request?.target === decision.desired && (data.request.id === id || decision.source !== 'schedule')
      ? data.request
      : { id, target: decision.desired, source: decision.source, at: iso(nowMs) };
  const sameRequest = data.request?.id === request.id;
  const attempts = sameRequest ? (data.attempt ?? 0) : 0;
  const lastAttemptAt = sameRequest ? timeOf(data.attemptAt) : Number.NaN;
  // A run for this request was started a moment ago (by the CLI, or by the check before this one) and has not got
  // as far as the state record. A tick's time can be a little behind the clock of whoever started it.
  if (attempts > 0 && nowMs - lastAttemptAt < RUN_START_GRACE_MS) return { do: 'nothing', why: 'run-working' };
  if (attempts >= QUICK_ATTEMPTS && nowMs - lastAttemptAt < SLOW_RETRY_MS) {
    return { do: 'nothing', why: 'waiting-to-retry' };
  }
  return {
    do: 'start',
    action: decision.desired === 'asleep' ? 'sleep' : 'wake',
    request,
    attempt: attempts + 1,
    ...(inPlace && { restop: true })
  };
};

/** The state with a started attempt recorded. Unchanged when another check already recorded this attempt or a later one. */
export const withAttempt = (
  state: FeatureState | undefined,
  { request, attempt, nowMs }: { request: PowerRequest; attempt: number; nowMs: number }
): FeatureState | undefined => {
  const data = powerDataOf(state);
  if (data.request?.id === request.id && (data.attempt ?? 0) >= attempt) return undefined;
  return { ...state, phase: phaseOf(state), data: { ...data, request, attempt, attemptAt: iso(nowMs) } };
};

const WEEK_MS = 7 * 24 * 60 * MINUTE_MS;
const MAX_SLEEPS = 40;

/** The sleeps that still count for the last seven days, with the one that just started or ended. */
export const withSleepInterval = (
  sleeps: SleepInterval[] | undefined,
  change: { started: string } | { ended: string },
  nowMs: number
): SleepInterval[] => {
  const kept = (sleeps ?? []).filter(({ to }) => !to || Date.parse(to) > nowMs - WEEK_MS - 24 * 60 * MINUTE_MS);
  const open = kept.findLastIndex(({ to }) => !to);
  if ('started' in change) return open >= 0 ? kept : [...kept, { from: change.started }].slice(-MAX_SLEEPS);
  return kept.map((sleep, index) => (index === open ? { ...sleep, to: change.ended } : sleep));
};

/** Hours asleep in the seven days before `nowMs`. A sleep that has not ended counts up to `nowMs`. */
export const asleepHoursLast7Days = (sleeps: SleepInterval[] | undefined, nowMs: number): number => {
  const windowStart = nowMs - WEEK_MS;
  const ms = (sleeps ?? []).reduce((total, { from, to }) => {
    const start = Math.max(Date.parse(from), windowStart);
    const end = Math.min(to ? Date.parse(to) : nowMs, nowMs);
    return total + Math.max(0, end - start);
  }, 0);
  return Math.round((ms / (60 * MINUTE_MS)) * 10) / 10;
};
