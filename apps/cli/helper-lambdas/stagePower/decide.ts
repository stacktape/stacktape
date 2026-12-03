import { scheduledWakeLeadMinutes } from '@stacktape/cost/sleep-plan';
import type { FeatureState } from '../stage-runtime/stage-state';
import {
  type AwakeHours,
  type PowerData,
  type PowerPhase,
  type PowerRequest,
  type PowerSource,
  type SleepInterval,
  type StagePowerSettings,
  type WatchedQueue,
  compactTime,
  QUEUE_WAKE_HOLD_MINUTES,
  WAKE_HOLD_MINUTES
} from './contract';
import { type ScheduleNow, nextWindowStart, scheduleAt } from './schedule';

/**
 * Whether a stage should be awake or asleep, and who says so. Pure functions of the settings, the state and a time.
 *
 * Precedence, highest first:
 *
 * 1. A stage that is not positively non-production is awake. Nothing sleeps in production. Callers pass the stage type
 *    in effect (`isPositivelyNonProduction`): the deployed settings' word, unless the state record says the stage is
 *    production since (a rollback to an earlier release on a stage that is production now). Nothing in the feature's
 *    own state can make such a stage sleep.
 * 2. A queue whose oldest message nears its retention keeps the stage awake (`queueDue`), also outside the awake hours
 *    and over a sleep by hand: otherwise SQS deletes work that was accepted.
 * 3. A wake by hand, by a deploy or for a queue keeps the stage awake for a while (`heldAwakeUntil`).
 * 4. A sleep by hand keeps the stage asleep until the schedule's next wake-up, or until someone wakes it.
 *    The newer of 3 and 4 replaces the older.
 * 5. Inside `awakeHours` the stage is awake, from the start of the wake that has it up at `from`: the wake starts
 *    `scheduledWakeLeadMinutes` earlier.
 * 6. With `whenIdle`, outside `awakeHours` or without them, the stage stays where the last request put it: a visit, a
 *    queue message or a wake keeps it awake until the stage check finds it unused (an `idle` request), and a sleep
 *    keeps it asleep until a visit, a message, a wake or the next awake hours. The check does not find a stage unused
 *    when the awake hours wake it within `STAY_AWAKE_BEFORE_WAKE_MINUTES` (`awakeHoursKeepAwake`).
 * 7. Otherwise `awakeHours` decides: outside them the stage sleeps. A stage that is awake or waking stays so when the
 *    awake hours wake it within `STAY_AWAKE_BEFORE_WAKE_MINUTES`.
 * 8. Without `awakeHours` the stage stays where the last request put it.
 *
 * A visit and a queue message under `whenIdle` are requests like a wake by hand, without its hold: the stage check
 * measures from the end of the wake whether anyone uses the stage.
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
const toIsoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));
const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);

export const powerDataOf = (state: FeatureState | undefined): PowerData => (state?.data ?? {}) as PowerData;
export const phaseOf = (state: FeatureState | undefined): PowerPhase => (state?.phase as PowerPhase) ?? 'awake';

/** Whether a sleep stops a database. Its wake then takes minutes longer, so the awake hours start it earlier. */
export const sleepStopsDatabase = ({ targets }: Pick<StagePowerSettings, 'targets'>) =>
  targets.some(({ kind }) => kind === 'cluster' || kind === 'instance');

/** How long before `from` a wake by the awake hours starts, from the stage's last wake (`scheduledWakeLeadMinutes`). */
export const wakeLeadMs = ({ stopsDatabase, data }: { stopsDatabase: boolean; data: PowerData }) =>
  scheduledWakeLeadMinutes({ stopsDatabase, lastWakeSeconds: data.lastWakeSeconds }) * MINUTE_MS;

/**
 * An awake stage does not go to sleep when the awake hours wake it within this many minutes: stopping a database and
 * starting it again takes about a quarter of an hour, so such a sleep saves next to nothing and can make the stage late.
 */
export const STAY_AWAKE_BEFORE_WAKE_MINUTES = 30;

const wakesSoon = (schedule: ScheduleNow, nowMs: number) =>
  !schedule.awake &&
  schedule.nextChangeAt !== null &&
  schedule.nextChangeAt - nowMs <= STAY_AWAKE_BEFORE_WAKE_MINUTES * MINUTE_MS;

/**
 * Whether `awakeHours` keep an awake stage awake now: inside them, counted from the start of their wake, or when their
 * wake starts within `STAY_AWAKE_BEFORE_WAKE_MINUTES`. `whenIdle` does not put the stage to sleep then.
 */
export const awakeHoursKeepAwake = ({
  awakeHours,
  stopsDatabase,
  data,
  nowMs
}: {
  awakeHours: AwakeHours | undefined;
  stopsDatabase: boolean;
  data: PowerData;
  nowMs: number;
}) => {
  if (!awakeHours) return false;
  const schedule = scheduleAt(awakeHours, nowMs, wakeLeadMs({ stopsDatabase, data }));
  return schedule.awake || wakesSoon(schedule, nowMs);
};

export const decidePower = ({
  awakeHours,
  whenIdle = false,
  stopsDatabase,
  positivelyNonProduction,
  phase,
  data,
  nowMs,
  queueDue = false
}: {
  awakeHours: AwakeHours | undefined;
  /** Whether the stage uses `sleep.whenIdle`. */
  whenIdle?: boolean;
  /** Whether the sleep stops a database (`sleepStopsDatabase`): the awake hours then start the wake earlier. */
  stopsDatabase: boolean;
  positivelyNonProduction: boolean;
  /** Where the stage is: an awake stage stays awake shortly before the awake hours wake it. */
  phase: PowerPhase;
  data: PowerData;
  nowMs: number;
  /** A queue that a stopped service reads from has a message close to its retention (`queueNeedsWorkers`). */
  queueDue?: boolean;
}): PowerDecision => {
  if (!positivelyNonProduction) {
    return { desired: 'awake', source: 'production', cycle: 'production', nextChangeAt: null };
  }
  if (queueDue) {
    // Named by the minute it was found, so the wake it asks for gets a run ID of its own.
    return {
      desired: 'awake',
      source: 'queue',
      cycle: compactTime(Math.floor(nowMs / MINUTE_MS) * MINUTE_MS),
      nextChangeAt: null
    };
  }
  const leadMs = wakeLeadMs({ stopsDatabase, data });
  const schedule = awakeHours && scheduleAt(awakeHours, nowMs, leadMs);
  const heldAwakeUntil = timeOf(data.heldAwakeUntil);
  const heldAsleepUntil = timeOf(data.heldAsleepUntil);
  const requestAt = data.request ? compactTime(data.request.at) : 'start';

  if (heldAwakeUntil > nowMs) {
    // When the hold runs out the schedule decides again. If it then says awake, its own next change comes later.
    const then = awakeHours && scheduleAt(awakeHours, heldAwakeUntil, leadMs);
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
  if (whenIdle && !schedule?.awake) {
    // The last request stands until the check finds the stage unused, or a visit, a message or the hours wake it.
    const desired = data.request?.target ?? 'awake';
    const wakesAt = desired === 'asleep' && awakeHours ? nextWindowStart(awakeHours, nowMs, leadMs) : null;
    return {
      desired,
      source: data.request?.source ?? 'manual',
      cycle: requestAt,
      nextChangeAt: wakesAt === null ? null : iso(wakesAt)
    };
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
  if ((phase === 'awake' || phase === 'waking') && wakesSoon(schedule, nowMs)) {
    // Named like the wake it saves, which would start the same awake period.
    const wakeAt = schedule.nextChangeAt!;
    const end = scheduleAt(awakeHours, wakeAt, leadMs).nextChangeAt;
    return { desired: 'awake', source: 'schedule', cycle: compactTime(wakeAt), nextChangeAt: toIsoOrNull(end) };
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
    whenIdle = false,
    stopsDatabase,
    positivelyNonProduction,
    nowMs,
    id,
    hold = true,
    holdMinutes
  }: {
    target: PowerRequest['target'];
    source: Exclude<PowerSource, 'schedule' | 'production'>;
    awakeHours: AwakeHours | undefined;
    whenIdle?: boolean;
    /** `sleepStopsDatabase` of the settings. */
    stopsDatabase: boolean;
    positivelyNonProduction: boolean;
    nowMs: number;
    /** Defaults to an ID built from the target and the time. */
    id?: string;
    /**
     * `false` for the requests of `whenIdle` (a visit, a queue message, an unused stage): they hold nothing, and they
     * end any hold that is running. The stage check decides from the traffic how long the stage stays.
     */
    hold?: boolean;
    /**
     * A shorter hold for a wake: a deploy of a stage with `whenIdle` holds it only as long as `whenIdle` waits, and
     * never cuts short a longer hold that is running (someone woke the stage by hand).
     */
    holdMinutes?: number;
  }
): FeatureState => {
  const data = powerDataOf(state);
  const request: PowerRequest = {
    id: id ?? `${target}-${source}-${compactTime(nowMs)}`,
    target,
    source,
    at: iso(nowMs)
  };
  const minutes = holdMinutes ?? (source === 'queue' ? QUEUE_WAKE_HOLD_MINUTES : WAKE_HOLD_MINUTES);
  const runningHold = holdMinutes !== undefined && data.heldAwakeUntil ? Date.parse(data.heldAwakeUntil) || 0 : 0;
  const holds: Pick<PowerData, 'heldAwakeUntil' | 'heldAsleepUntil'> = !hold
    ? { heldAwakeUntil: null, heldAsleepUntil: null }
    : target === 'awake'
      ? { heldAwakeUntil: iso(Math.max(nowMs + minutes * MINUTE_MS, runningHold)), heldAsleepUntil: null }
      : {
          heldAwakeUntil: null,
          // Without a schedule nothing wakes the stage but a wake: the request itself keeps it asleep. With one, the
          // stage starts waking in time to be up when the awake hours start.
          heldAsleepUntil: awakeHours
            ? toIsoOrNull(nextWindowStart(awakeHours, nowMs, wakeLeadMs({ stopsDatabase, data })))
            : null
        };
  const next: PowerData = { ...data, request, attempt: 0, attemptAt: undefined, ...holds };
  const phase = phaseOf(state);
  return {
    ...state,
    phase,
    data: {
      ...next,
      nextChangeAt: decidePower({
        awakeHours,
        whenIdle,
        stopsDatabase,
        positivelyNonProduction,
        phase,
        data: next,
        nowMs
      }).nextChangeAt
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
  | { do: 'start'; action: 'sleep' | 'wake'; request: PowerRequest; attempt: number };

/**
 * What the stage check does with a decision: nothing while the stage is where it should be or a run is working on it,
 * otherwise a run. `databaseRunning` says that a database this sleep stopped is running again (AWS starts a stopped
 * database after seven days). That calls for a run of its own (`scope: 'databases'`), which stops those databases
 * again and leaves everything else as it is now: someone may have started a service by hand meanwhile.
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
  // `whenIdle`: queued work (or a visit whose waker could not start its run) during a sleep. Its wake starts now and
  // takes the sleep over, as the waker's does: the sleep's run stops at its next round, and the wake puts back what it
  // changed. Once, for the request's first attempt.
  const overtakesSleep =
    state?.operation?.kind === 'sleep' &&
    decision.desired === 'awake' &&
    (data.request?.source === 'work' || data.request?.source === 'visit') &&
    data.request.target === 'awake' &&
    !data.attempt;
  if (working && !overtakesSleep) return { do: 'nothing', why: 'run-working' };

  const restop = inPlace;
  const id = `${decision.desired}-${decision.source}-${decision.cycle}`;
  const current = data.request;
  // A request made by hand, by a deploy, or by an earlier check stands while it asks for what the decision wants. A
  // re-stop of databases stands only for another re-stop, and is replaced by any other request.
  const request: PowerRequest = restop
    ? current?.scope === 'databases'
      ? current
      : {
          id: `asleep-restop-${compactTime(nowMs)}`,
          target: 'asleep',
          source: decision.source,
          at: iso(nowMs),
          scope: 'databases'
        }
    : current?.target === decision.desired &&
        !current.scope &&
        (current.id === id ||
          (decision.source === 'queue' ? current.source === 'queue' : decision.source !== 'schedule'))
      ? current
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
  return { do: 'start', action: decision.desired === 'asleep' ? 'sleep' : 'wake', request, attempt: attempts + 1 };
};

/**
 * The state with a started attempt recorded, or `undefined` when another check already recorded this attempt or a
 * later one. The stage check calls it only while the record still holds the request it decided on
 * (`isCurrentRequest`).
 */
export const withAttempt = (
  state: FeatureState | undefined,
  { request, attempt, nowMs }: { request: PowerRequest; attempt: number; nowMs: number }
): FeatureState | undefined => {
  const data = powerDataOf(state);
  if (data.request?.id === request.id && (data.attempt ?? 0) >= attempt) return undefined;
  // A wake for a queue holds the stage awake while its workers work through the queue. The run checks the decision
  // again at every round, and the hold is what tells it that the wake is still wanted.
  const queueHold =
    request.source === 'queue'
      ? { heldAwakeUntil: iso(nowMs + QUEUE_WAKE_HOLD_MINUTES * MINUTE_MS), heldAsleepUntil: null }
      : {};
  return { ...state, phase: phaseOf(state), data: { ...data, ...queueHold, request, attempt, attemptAt: iso(nowMs) } };
};

/**
 * Whether the record still holds the request the caller decided on (`observed`, `undefined` when there was none), or
 * the one it is about to record over it. Another one means someone asked for something in between (a wake by hand, a
 * deploy): the caller's decision is out of date and it must not start its run.
 */
export const isCurrentRequest = (
  state: FeatureState | undefined,
  { request, observed }: { request: PowerRequest; observed: string | undefined }
) => {
  const recorded = powerDataOf(state).request?.id;
  return recorded === request.id || recorded === observed;
};

/**
 * Whether a run for `target` is still wanted, decided again from the state as it is now. A request can outlive its
 * reason: a sleep that could not run in the evening must not run in the morning, and a sleep must not run once the
 * stage counts as production or someone woke it by hand.
 */
export const isStillWanted = ({
  target,
  awakeHours,
  whenIdle = false,
  stopsDatabase,
  positivelyNonProduction,
  state,
  nowMs
}: {
  target: PowerRequest['target'];
  awakeHours: AwakeHours | undefined;
  /** Whether the stage uses `sleep.whenIdle`: a visit outside the awake hours is then still wanted. */
  whenIdle?: boolean;
  /** `sleepStopsDatabase` of the settings: a wake by the awake hours is wanted from the start of their lead. */
  stopsDatabase: boolean;
  positivelyNonProduction: boolean;
  state: FeatureState | undefined;
  nowMs: number;
}) => {
  const data = powerDataOf(state);
  // A re-stop of databases is wanted while the stage is meant to be asleep.
  return (
    decidePower({ awakeHours, whenIdle, stopsDatabase, positivelyNonProduction, phase: phaseOf(state), data, nowMs })
      .desired === target
  );
};

/** The wake time assumed for a stage that has not woken yet. Long enough for a stopped database. */
export const ASSUMED_WAKE_SECONDS = 20 * 60;
/** How often the stage check looks. */
const CHECK_INTERVAL_SECONDS = 5 * 60;

/**
 * How long before SQS deletes a message the stage must start waking, in seconds:
 *
 * - two wake times, measured (`lastWakeSeconds`) or assumed: one to wake, one in reserve for a slow start;
 * - three check intervals: the metric arrives late, the check runs every five minutes, the worker needs to pick up;
 * - 5 % of the retention, so that a long retention leaves a larger reserve.
 *
 * A retention shorter than this wakes the stage as soon as a message waits.
 */
export const queueWakeMarginSeconds = ({
  retentionSeconds,
  lastWakeSeconds
}: {
  retentionSeconds: number;
  lastWakeSeconds: number | undefined;
}) => Math.round(2 * (lastWakeSeconds ?? ASSUMED_WAKE_SECONDS) + 3 * CHECK_INTERVAL_SECONDS + 0.05 * retentionSeconds);

/**
 * The queues whose oldest message is within the margin of its retention. `ages` in seconds and `waiting` (messages
 * visible or delayed), by queue name.
 *
 * Without an age, a queue in which messages wait counts as due: CloudWatch has no datapoint for a queue nobody touched
 * for six hours, and the age of what waits there is unknown. Waking too early costs an hour of a stage; waking too late
 * loses the messages.
 */
export const queuesNearRetention = ({
  queues,
  ages,
  waiting = {},
  lastWakeSeconds
}: {
  queues: WatchedQueue[];
  ages: Record<string, number>;
  waiting?: Record<string, number>;
  lastWakeSeconds: number | undefined;
}) =>
  queues.filter(({ queueName, retentionSeconds }) => {
    const age = ages[queueName];
    if (age === undefined) return (waiting[queueName] ?? 0) > 0;
    // An empty queue reports an age of 0 for a few hours after it was last used.
    return age > 0 && age >= retentionSeconds - queueWakeMarginSeconds({ retentionSeconds, lastWakeSeconds });
  });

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
