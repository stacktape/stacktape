import { createHash } from 'node:crypto';
import {
  ALERT_ONLY_METERS,
  KEEP_ENDED_DAYS,
  mayStopWithoutPerson,
  PROPOSAL_HOURS,
  type SpendBaseline,
  type SpendData,
  type SpendEvent,
  type SpendLever,
  type SpendMeter,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendSubject
} from '../../../spendStop/contract';
import { METER_TITLES, WINDOW_SECONDS } from './meters';

/**
 * The decisions of the `spend` check, as pure functions: the normal of a resource, when its spending is far above it,
 * what to stop, and what to say. The check (`spend.ts`) reads the metrics and the stack, calls `decideSpend`, writes
 * the result to the state record, sends the alerts and starts the runs.
 */

/** A resource needs this much history before "times normal" means anything. Before that, only the absolute rule applies. */
export const MIN_HISTORY_HOURS = 24;
/** After each deploy, nothing is stopped for this long: a new version can change what is normal. */
export const DEPLOY_GRACE_MINUTES = 30;
/** How long a computed normal is used before it is computed again. */
export const BASELINE_MAX_AGE_MINUTES = 60;
/** The history the normal is computed from. */
export const BASELINE_DAYS = 7;
const WINDOW_MS = WINDOW_SECONDS * 1000;
const HOUR_MS = 3_600_000;
const MAX_KEPT = 50;

export type WindowRate = { start: number; usdPerHour: number };

/** One subject's complete windows of this tick, oldest first. A window without data has a rate of 0. */
export type SubjectRates = { key: string; resourceName: string; meter: SpendMeter; rates: WindowRate[] };

export type LiveStop = { status: 'in-effect' | 'changed' | 'missing'; messagesWaiting: number | null };

export type SpendAlert = { eventId: string; action: 'raise' | 'resolve'; title: string; message: string };

export type SpendRun = { runId: string; action: 'stop' | 'release'; subjectId: string };

export type SpendDecision = {
  data: SpendData;
  alerts: SpendAlert[];
  runs: SpendRun[];
  /** What the check writes to `Stacktape/Cost` `EstimatedSpendUsdPerHour`. */
  metrics: { stackUsdPerHour: number | null; overThreshold: { resourceName: string; usdPerHour: number }[] };
};

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** USD in plain notation: two decimals, or two significant digits below ten cents. */
export const formatUsd = (value: number) =>
  value >= 0.1 || value === 0 ? `$${value.toFixed(2)}` : `$${Number(value.toPrecision(2))}`;

const timeOfDay = (ms: number) => `${iso(ms).slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The normal of a resource: the 99th percentile of its five-minute rates over the last 7 days, leaving out the windows
 * of earlier events (an earlier runaway must not become the new normal). Windows without data count as 0.
 *
 * `historyHours` goes back to the oldest data point or to the check's first sight of the resource, whichever is older.
 */
export const computeBaseline = ({
  rates,
  earliestDataAt,
  firstSeenAt,
  excluded,
  now
}: {
  rates: WindowRate[];
  earliestDataAt: number | null;
  firstSeenAt: number | null;
  excluded: [number, number][];
  now: number;
}): SpendBaseline => {
  const known = [earliestDataAt, firstSeenAt].filter((value): value is number => value !== null);
  const since = known.length ? Math.min(...known) : now;
  const historyStart = Math.max(since, now - BASELINE_DAYS * 24 * HOUR_MS);
  const byStart = new Map(rates.map(({ start, usdPerHour }) => [start, usdPerHour]));
  const values: number[] = [];
  for (let start = Math.ceil(historyStart / WINDOW_MS) * WINDOW_MS; start + WINDOW_MS <= now; start += WINDOW_MS) {
    if (excluded.some(([from, to]) => start + WINDOW_MS > from && start < to)) continue;
    values.push(byStart.get(start) ?? 0);
  }
  values.sort((a, b) => a - b);
  const p99 = values.length ? values[Math.min(values.length - 1, Math.floor(values.length * 0.99))]! : 0;
  return { usdPerHour: round(p99), historyHours: round((now - since) / HOUR_MS), computedAt: iso(now) };
};

/** The lever that fits a subject, or why there is none. Levers 1 and 2 before lever 3. */
export const leverFor = (subject: SpendSubject | undefined): { lever: SpendLever } | { reason: string } => {
  if (!subject || (ALERT_ONLY_METERS as SpendMeter[]).includes(subject.meter)) {
    return {
      reason:
        'its spending rarely comes from one cause that can be stopped without losing work, so spend protection only alerts'
    };
  }
  if (subject.meter === 'lambda') {
    if (subject.triggers.length) return { lever: 'disable-trigger' };
    if (subject.provisionedConcurrency) return { reason: 'the function has provisioned concurrency' };
    return { lever: 'zero-concurrency' };
  }
  if (subject.meter === 'fargate') {
    if (subject.scaling && subject.scaling.maxInstances > subject.scaling.minInstances) return { lever: 'cap-tasks' };
    return { reason: 'the service runs a fixed number of tasks, so its spending cannot grow by scaling out' };
  }
  return { reason: 'there is nothing to stop' };
};

export const LEVER_DESCRIPTIONS: Record<SpendLever, string> = {
  'disable-trigger': 'disable its queue and stream triggers, so new messages wait in the queue',
  'cap-tasks': 'lower its maximum number of tasks to its normal; the service keeps running',
  'zero-concurrency':
    'set its reserved concurrency to 0, which throttles every trigger; asynchronous events that arrive meanwhile go to the failure destination or are dropped'
};

const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const minuteStamp = (ms: number) =>
  iso(ms)
    .slice(0, 16)
    .replace(/[^0-9]/g, '');

/** The run ID for one action on one stop in one tick: a second delivery of the tick starts nothing new. */
export const spendRunId = (action: SpendRun['action'], stopId: string, now: number) =>
  `${action}-${shortHash(stopId)}-${minuteStamp(now)}`;

export const decideSpend = ({
  now,
  settings,
  positivelyNonProduction,
  stageName,
  data,
  rates,
  baselineUpdates = {},
  liveStops = {},
  operationInFlight = false
}: {
  now: number;
  settings: SpendProtectionSettings;
  positivelyNonProduction: boolean;
  stageName: string;
  data: SpendData;
  rates: SubjectRates[];
  baselineUpdates?: Record<string, SpendBaseline>;
  liveStops?: Record<string, LiveStop>;
  /** A run is changing a resource right now: live values may be half-way, so they are not compared. */
  operationInFlight?: boolean;
}): SpendDecision => {
  const next: SpendData = structuredClone(data);
  const alerts: SpendAlert[] = [];
  const runs: SpendRun[] = [];
  const overThreshold: { resourceName: string; usdPerHour: number }[] = [];
  const alarm = settings.alarm;
  next.baselines = { ...next.baselines, ...baselineUpdates };
  const subjectsByKey = new Map(
    settings.subjects.map((subject) => [`${subject.resourceName}:${subject.meter}`, subject])
  );
  const lastDeploy = next.deploys[0];
  const recent = (at: string | undefined) => Boolean(at && now - Date.parse(at) < DEPLOY_GRACE_MINUTES * 60_000);
  // The deploy that turns the feature on is not recorded (the stage has no state before it), so a resource the check
  // has only just seen gets the same grace.
  const graceReason = (key: string) =>
    recent(lastDeploy?.at)
      ? `a deploy ran less than ${DEPLOY_GRACE_MINUTES} minutes before, and a new version can change what is normal`
      : recent(data.firstSeen[key]) || !data.firstSeen[key]
        ? `spend protection started watching it less than ${DEPLOY_GRACE_MINUTES} minutes before`
        : undefined;
  const command = (verb: string, stopId?: string) =>
    `\`stacktape spend ${verb}${stopId ? ` ${stopId}` : ''} --stage ${stageName}\``;

  let stackUsdPerHour: number | null = null;
  for (const { key, resourceName, meter, rates: windows } of rates) {
    next.firstSeen[key] ??= iso(now);
    const current = windows.at(-1);
    const previous = windows.at(-2);
    if (!current) continue;
    stackUsdPerHour = (stackUsdPerHour ?? 0) + current.usdPerHour;
    if (!alarm) continue;

    const baseline = next.baselines[key];
    const normal = baseline && baseline.historyHours >= MIN_HISTORY_HOURS ? baseline.usdPerHour : null;
    const alertAt =
      normal === null ? alarm.minimumUsdPerHour : Math.max(alarm.timesNormal * normal, alarm.minimumUsdPerHour);
    const over = (window: WindowRate | undefined) => Boolean(window && window.usdPerHour > alertAt);
    if (over(current)) overThreshold.push({ resourceName, usdPerHour: round(current.usdPerHour) });

    let event = next.events.find(
      (candidate) => candidate.resourceName === resourceName && candidate.meter === meter && !candidate.endedAt
    );
    const activeStop = event?.stopId
      ? next.stops.find(({ stopId, state }) => stopId === event!.stopId && state === 'active')
      : undefined;

    if (!event && over(current) && over(previous)) {
      const since = previous!.start;
      const deployBefore = next.deploys.find(({ at }) => Date.parse(at) <= since) ?? null;
      event = {
        eventId: `${resourceName}.${meter}.${minuteStamp(since)}`,
        resourceName,
        meter,
        since: iso(since),
        usdPerHourNow: round(current.usdPerHour),
        peakUsdPerHour: round(Math.max(current.usdPerHour, previous!.usdPerHour)),
        normalUsdPerHour: normal,
        alertAtUsdPerHour: round(alertAt),
        deployBefore,
        alertedAt: null,
        endAlertedAt: null,
        endedAt: null,
        stopId: null,
        noStopReason: null
      };
      next.events.unshift(event);

      // A stop: only with a normal to compare against, never in the grace period after a deploy.
      const subject = subjectsByKey.get(key);
      const fit = leverFor(subject);
      if (settings.stop === 'never') event.noStopReason = 'the config says `stop: never`';
      else if ('reason' in fit) event.noStopReason = fit.reason;
      else if (normal === null) {
        event.noStopReason = `it has less than ${MIN_HISTORY_HOURS} hours of history, so spend protection does not know its normal yet`;
      } else if (graceReason(key)) {
        event.noStopReason = graceReason(key)!;
      } else {
        const automatic = mayStopWithoutPerson({ lever: fit.lever, stop: settings.stop, positivelyNonProduction });
        const stop: SpendStop = {
          stopId: `${event.eventId}.${fit.lever}`,
          eventId: event.eventId,
          resourceName,
          meter,
          lever: fit.lever,
          state: 'proposed',
          automatic,
          proposedAt: iso(now),
          startedAt: null,
          expiresAt: iso(now + PROPOSAL_HOURS * HOUR_MS),
          estimatedUsdPerHour: round(current.usdPerHour),
          heldBack: null,
          projectedUsdNotSpent: null,
          before: null,
          approvedAt: null,
          endedAt: null,
          endedBy: null,
          note: null,
          ...(fit.lever === 'cap-tasks' && subject?.meter === 'fargate'
            ? { capTo: tasksForRate({ subject, settings, usdPerHour: normal }) }
            : {})
        };
        next.stops.unshift(stop);
        event.stopId = stop.stopId;
      }
    } else if (event) {
      event.usdPerHourNow = round(current.usdPerHour);
      event.peakUsdPerHour = round(Math.max(event.peakUsdPerHour, current.usdPerHour));
      // While a stop holds the cause back, low spending is the stop working, not the end of the event.
      if (!activeStop && !over(current) && !over(previous)) event.endedAt = iso(current.start + WINDOW_MS);
    }
    if (!event) continue;

    // Alerts: once when the event opens, once when it ends. Marked as sent only after they went out (`markAlerted`).
    if (!event.alertedAt) {
      alerts.push({
        eventId: event.eventId,
        action: 'raise',
        title: `Spend protection: ${resourceName}`,
        message: raiseMessage({ event, stop: next.stops.find(({ stopId }) => stopId === event!.stopId), command })
      });
    } else if (event.endedAt && !event.endAlertedAt) {
      alerts.push({
        eventId: event.eventId,
        action: 'resolve',
        title: `Spend protection: ${resourceName}`,
        message: `${resourceName} (${METER_TITLES[meter]}) spends about ${formatUsd(event.usdPerHourNow)} an hour again, under the alert level of ${formatUsd(event.alertAtUsdPerHour)} an hour.`
      });
    }
  }

  // Stops: carry out automatic ones, end expired ones, follow what happened to active ones.
  for (const stop of next.stops) {
    const event = next.events.find(({ eventId }) => eventId === stop.eventId);
    if (stop.state === 'proposed') {
      if (Date.parse(stop.expiresAt ?? '') <= now || event?.endedAt) {
        Object.assign(stop, { state: 'released', endedAt: iso(now), endedBy: 'not-answered' });
        continue;
      }
      // Decided again from the deployed settings: a deploy that made the stage production disarms the proposal.
      const allowed = mayStopWithoutPerson({ lever: stop.lever, stop: settings.stop, positivelyNonProduction });
      if (stop.automatic && allowed)
        runs.push({ runId: spendRunId('stop', stop.stopId, now), action: 'stop', subjectId: stop.stopId });
      else if (stop.automatic) stop.automatic = false;
      continue;
    }
    if (stop.state !== 'active') continue;
    if (Date.parse(stop.expiresAt ?? '') <= now) {
      runs.push({ runId: spendRunId('release', stop.stopId, now), action: 'release', subjectId: stop.stopId });
      continue;
    }
    const live = operationInFlight ? undefined : liveStops[stop.stopId];
    if (live?.status === 'changed' || live?.status === 'missing') {
      Object.assign(stop, {
        state: 'released',
        endedAt: iso(now),
        endedBy: live.status === 'missing' ? 'replaced' : 'deploy',
        note:
          live.status === 'missing'
            ? 'The resource was replaced or removed, which ended the stop.'
            : 'A deploy or a person changed the resource, which ended the stop.'
      });
      continue;
    }
    if (live) {
      stop.heldBack =
        stop.lever === 'disable-trigger'
          ? { messagesWaiting: live.messagesWaiting, description: 'messages wait in the queue' }
          : stop.lever === 'cap-tasks'
            ? { messagesWaiting: null, description: 'the service runs at most its normal number of tasks' }
            : { messagesWaiting: null, description: 'every invocation is throttled' };
    }
    if (stop.startedAt) {
      stop.projectedUsdNotSpent = round(((now - Date.parse(stop.startedAt)) / HOUR_MS) * stop.estimatedUsdPerHour);
    }
  }

  prune(next, now);
  next.stackUsdPerHour = stackUsdPerHour === null ? null : round(stackUsdPerHour);
  const lastWindow = rates.find(({ rates: windows }) => windows.length)?.rates.at(-1);
  if (lastWindow) next.lastWindowEnd = iso(lastWindow.start + WINDOW_MS);
  return { data: next, alerts, runs, metrics: { stackUsdPerHour: next.stackUsdPerHour, overThreshold } };
};

/** The number of tasks that spends `usdPerHour`, within the service's configured range. */
const tasksForRate = ({
  subject,
  settings,
  usdPerHour
}: {
  subject: Extract<SpendSubject, { meter: 'fargate' }>;
  settings: SpendProtectionSettings;
  usdPerHour: number;
}) => {
  const { prices } = settings;
  const vcpuHour = subject.arm ? prices.fargateVcpuHour.arm : prices.fargateVcpuHour.x86;
  const gbHour = subject.arm ? prices.fargateGbHour.arm : prices.fargateGbHour.x86;
  const taskHour = (vcpuHour ?? 0) * subject.vcpu + (gbHour ?? 0) * subject.memoryGb;
  const minimum = Math.max(1, subject.scaling?.minInstances ?? 1);
  const maximum = subject.scaling?.maxInstances ?? minimum;
  return taskHour > 0 ? Math.min(maximum, Math.max(minimum, Math.ceil(usdPerHour / taskHour))) : minimum;
};

const raiseMessage = ({
  event,
  stop,
  command
}: {
  event: SpendEvent;
  stop: SpendStop | undefined;
  command: (verb: string, stopId?: string) => string;
}) => {
  const { resourceName, meter, usdPerHourNow, normalUsdPerHour, alertAtUsdPerHour, deployBefore } = event;
  const compared =
    normalUsdPerHour && normalUsdPerHour > 0
      ? `about ${Math.round(usdPerHourNow / normalUsdPerHour)} times its normal of ${formatUsd(normalUsdPerHour)} an hour`
      : normalUsdPerHour === 0
        ? `its normal is close to nothing; the alert level is ${formatUsd(alertAtUsdPerHour)} an hour`
        : `it has too little history for a normal, and spends more than the alert level of ${formatUsd(alertAtUsdPerHour)} an hour`;
  const lines = [
    `${resourceName} (${METER_TITLES[meter]}) spends about ${formatUsd(usdPerHourNow)} an hour since ${timeOfDay(Date.parse(event.since))}: ${compared}. This is an estimate from CloudWatch metrics and list prices.`,
    deployBefore
      ? `The last deploy before it started at ${timeOfDay(Date.parse(deployBefore.at))} (${deployBefore.operation}).`
      : 'No deploy was recorded before it.'
  ];
  if (stop?.automatic) {
    lines.push(
      `Spend protection will ${LEVER_DESCRIPTIONS[stop.lever]}. The stop ends by itself; undo it earlier with ${command('undo', stop.stopId)}.`
    );
  } else if (stop) {
    lines.push(
      `A stop waits for approval: ${LEVER_DESCRIPTIONS[stop.lever]}. Approve it with ${command('approve', stop.stopId)} or refuse it with ${command('reject', stop.stopId)}. It is offered until ${timeOfDay(Date.parse(stop.expiresAt!))}.`
    );
  } else if (event.noStopReason) {
    lines.push(`Spend protection does not stop it: ${event.noStopReason}.`);
  }
  return lines.join(' ');
};

/** Ended events and stops are kept a week, and at most 50 of each, newest first. */
const prune = (data: SpendData, now: number) => {
  const keep = (endedAt: string | null) => !endedAt || now - Date.parse(endedAt) < KEEP_ENDED_DAYS * 24 * HOUR_MS;
  data.events = data.events.filter(({ endedAt }) => keep(endedAt)).slice(0, MAX_KEPT);
  data.stops = data.stops.filter(({ state, endedAt }) => state !== 'released' || keep(endedAt)).slice(0, MAX_KEPT);
  const watched = new Set([...Object.keys(data.firstSeen)]);
  data.baselines = Object.fromEntries(Object.entries(data.baselines).filter(([key]) => watched.has(key)));
  data.deploys = data.deploys.slice(0, 5);
};

/** Marks alerts as sent, after they went out. */
export const markAlerted = (data: SpendData, sent: SpendAlert[], at: string): SpendData => {
  for (const alert of sent) {
    const event = data.events.find(({ eventId }) => eventId === alert.eventId);
    if (!event) continue;
    if (alert.action === 'raise') event.alertedAt ??= at;
    else event.endAlertedAt ??= at;
  }
  return data;
};

/** The intervals of earlier events, which the normal leaves out. */
export const eventIntervals = (data: SpendData, key: string, now: number): [number, number][] =>
  data.events
    .filter(({ resourceName, meter }) => `${resourceName}:${meter}` === key)
    .map(({ since, endedAt }) => [Date.parse(since), endedAt ? Date.parse(endedAt) : now]);
