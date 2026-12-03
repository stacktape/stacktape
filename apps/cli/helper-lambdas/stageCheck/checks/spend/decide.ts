import { createHash } from 'node:crypto';
import {
  ALERT_ONLY_METERS,
  APPROXIMATE_METERS,
  EXPIRY_GRACE_MINUTES,
  KEEP_ENDED_DAYS,
  MAX_ENDED_KEPT,
  mayStopWithoutPerson,
  PROPOSAL_HOURS,
  type SpendBaseline,
  type SpendData,
  type SpendEvent,
  type SpendLever,
  type SpendMeter,
  type SpendPlan,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendSubject
} from '../../../spendStop/contract';
import { METER_TITLES, WINDOW_SECONDS } from './meters';

/**
 * The decisions of the `spend` check, as pure functions: the normal of a resource, when its spending is far above it,
 * what to stop, and what to say. The check (`spend.ts`) reads the metrics and the stack, calls `decideSpend`, writes
 * the result to the state record, sends the alerts and starts the runs.
 *
 * An automatic stop is the most dangerous thing this feature does, so the cases where it may happen are few: a
 * function whose only way in is one queue of this stack, on a stage the settings allow, with 24 hours of history, out
 * of the grace period after a deploy, and not right after an earlier stop of it ended. Everything else asks a person or
 * only alerts.
 */

/** A resource needs this much history before "times normal" means anything. Before that, only the absolute rule applies. */
export const MIN_HISTORY_HOURS = 24;
/** After a deploy finishes, nothing is stopped for this long: a new version can change what is normal. */
export const DEPLOY_GRACE_MINUTES = 30;
/** How long a computed normal is used before it is computed again. */
export const BASELINE_MAX_AGE_MINUTES = 60;
/** The history the normal is computed from. */
export const BASELINE_DAYS = 7;
const WINDOW_MS = WINDOW_SECONDS * 1000;
const HOUR_MS = 3_600_000;

export type WindowRate = { start: number; usdPerHour: number };

/**
 * One subject's complete windows of this tick, oldest first. Only subjects whose metrics were all read: a window
 * without data points has a rate of 0, but a failed read leaves the subject out, so missing data never ends an event.
 */
export type SubjectRates = { key: string; resourceName: string; meter: SpendMeter; rates: WindowRate[] };

/** What each item of an active stop looks like live, in the order of its `before`. */
export type LiveStop = { items: ('in-effect' | 'changed' | 'missing')[]; messagesWaiting: number | null };

/**
 * What the Console needs to present a spend alert beyond its message, sent as `details.spendAlert`: the rate, its
 * normal, the stop a person can answer and the commands that answer it. The message stays complete on its own for
 * channels and Consoles that do not read these.
 */
export type SpendAlertFacts = {
  /** `raise` the first alert, `offer` a stop proposed after it that a person can approve, `resolve` its end. */
  kind: SpendAlert['action'];
  resourceName: string;
  meter: SpendMeter;
  meterTitle: string;
  /** What it spends now while the event lasts, its peak once it is over. USD an hour. */
  usdPerHour: number;
  normalUsdPerHour: number | null;
  alertAtUsdPerHour: number;
  since: string;
  endedAt: string | null;
  stop: {
    stopId: string;
    lever: SpendLever;
    state: SpendStop['state'];
    automatic: boolean;
    expiresAt: string | null;
    /** `cap-tasks` only: the number of tasks the service is limited to. */
    capTo: number | null;
    approveCommand: string;
    rejectCommand: string;
    undoCommand: string;
  } | null;
  noStopReason: string | null;
};

export type SpendAlert = {
  eventId: string;
  action: 'raise' | 'offer' | 'resolve';
  title: string;
  message: string;
  facts: SpendAlertFacts;
  /** `offer` only: the time it is reported with, the proposal's own, so a repeated report is the same event. */
  time?: string;
};

export type SpendRun = { runId: string; action: 'stop' | 'expire'; subjectId: string };

export type SpendDecision = {
  data: SpendData;
  alerts: SpendAlert[];
  runs: SpendRun[];
  /** What the check writes to `Stacktape/Cost` `EstimatedSpendUsdPerHour`, one value per resource. */
  metrics: { stackUsdPerHour: number | null; overThreshold: { resourceName: string; usdPerHour: number }[] };
};

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const iso = (ms: number) => new Date(ms).toISOString();
const keyOf = ({ resourceName, meter }: { resourceName: string; meter: SpendMeter }) => `${resourceName}:${meter}`;

/** USD in plain notation: two decimals, or two significant digits below ten cents. */
export const formatUsd = (value: number) =>
  value >= 0.1 || value === 0 ? `$${value.toFixed(2)}` : `$${Number(value.toPrecision(2))}`;

export const timeOfDay = (ms: number) => `${iso(ms).slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The normal of a resource: the 99th percentile of its five-minute rates over the last 7 days, leaving out the windows
 * of earlier events (an earlier runaway must not become the new normal). Windows without data count as 0.
 *
 * History starts at `historyFrom`, when the check first saw this physical resource at this shape: data of a replaced
 * resource, or of a version with another memory size, is not priced at today's shape.
 */
export const computeBaseline = ({
  rates,
  historyFrom,
  excluded,
  now
}: {
  rates: WindowRate[];
  historyFrom: number;
  excluded: [number, number][];
  now: number;
}): SpendBaseline => {
  const historyStart = Math.max(historyFrom, now - BASELINE_DAYS * 24 * HOUR_MS);
  const byStart = new Map(rates.map(({ start, usdPerHour }) => [start, usdPerHour]));
  const values: number[] = [];
  for (let start = Math.ceil(historyStart / WINDOW_MS) * WINDOW_MS; start + WINDOW_MS <= now; start += WINDOW_MS) {
    if (excluded.some(([from, to]) => start + WINDOW_MS > from && start < to)) continue;
    values.push(byStart.get(start) ?? 0);
  }
  values.sort((a, b) => a - b);
  const p99 = values.length ? values[Math.min(values.length - 1, Math.floor(values.length * 0.99))]! : 0;
  return {
    usdPerHour: round(p99),
    historyHours: round(Math.max(0, now - historyFrom) / HOUR_MS),
    computedAt: iso(now)
  };
};

/**
 * The lever that fits a subject, or why there is none.
 *
 * - Lever 1 only for a function whose one and only way in is one queue of this stack: pausing that mapping stops the
 *   spending and nothing else, and the messages wait in a queue whose retention this stack can read.
 * - Lever 3 (always asks) for any other function, but never for a function with provisioned concurrency, and never
 *   for one that answers public requests on a stage that is not known to be non-production.
 * - Lever 2 (always asks) for a container service that scales.
 */
export const leverFor = (
  subject: SpendSubject | undefined,
  positivelyNonProduction: boolean
): { lever: SpendLever } | { reason: string } => {
  if (!subject || (ALERT_ONLY_METERS as SpendMeter[]).includes(subject.meter)) {
    return {
      reason:
        'its spending rarely comes from one cause that can be stopped without losing work, so spend protection only alerts'
    };
  }
  if (subject.meter === 'lambda') {
    const [trigger, ...others] = subject.triggers;
    if (
      trigger &&
      !others.length &&
      !subject.otherIngress.length &&
      trigger.source === 'sqs' &&
      trigger.sourceLogicalId
    ) {
      return { lever: 'disable-trigger' };
    }
    if (subject.provisionedConcurrency) return { reason: 'the function has provisioned concurrency' };
    if (subject.publicIngress && !positivelyNonProduction) {
      return {
        reason:
          'it answers public requests on a stage that is not known to be non-production, so spend protection never takes it offline'
      };
    }
    return { lever: 'zero-concurrency' };
  }
  if (subject.meter === 'fargate') {
    if (subject.scaling && subject.scaling.maxInstances > subject.scaling.minInstances) return { lever: 'cap-tasks' };
    return { reason: 'the service runs a fixed number of tasks, so its spending cannot grow by scaling out' };
  }
  return { reason: 'there is nothing to stop' };
};

const LEVER_DESCRIPTIONS: Record<SpendLever, string> = {
  'disable-trigger': 'disable its only trigger, a queue of this stack, so new messages wait in the queue',
  'cap-tasks':
    'lower its maximum number of tasks to its normal; if more tasks run, ECS stops the extra ones, and requests may slow down',
  'zero-concurrency':
    'set its reserved concurrency to 0, which throttles every trigger: callers get an error, and asynchronous events that arrive meanwhile go straight to its failure destination or dead-letter queue, and are lost without one'
};

const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const minuteStamp = (ms: number) =>
  iso(ms)
    .slice(0, 16)
    .replace(/[^0-9]/g, '');

/** The run of a stop: one per stop, so a second delivery or a repeated tick starts nothing new. */
export const stopRunId = (stopId: string) => `stop-${shortHash(stopId)}`;

/** A run that ends an expired stop, one per tick at most. */
export const expireRunId = (stopId: string, now: number) => `expire-${shortHash(stopId)}-${minuteStamp(now)}`;

export const buildPlan = (plan: Omit<SpendPlan, 'planId'> & { stopId: string }): SpendPlan => {
  const { stopId, ...rest } = plan;
  const planId = createHash('sha256')
    .update(JSON.stringify({ stopId, ...rest }))
    .digest('hex')
    .slice(0, 24);
  return { planId, ...rest };
};

/**
 * Why a plan no longer holds, or `undefined` when it does: the release, the resource, the stage type or the `stop`
 * setting changed since it was proposed. The workflow asks this again right before it acts.
 */
export const planNoLongerHolds = ({
  plan,
  settingsRevision,
  settings,
  positivelyNonProduction,
  subject,
  targets
}: {
  plan: SpendPlan;
  settingsRevision: string;
  settings: SpendProtectionSettings;
  positivelyNonProduction: boolean;
  subject: SpendSubject | undefined;
  targets: { logicalId: string; physicalId: string }[] | undefined;
}): string | undefined => {
  if (plan.settingsRevision !== settingsRevision) return 'the stage was deployed or rolled back since it was proposed';
  if (settings.stop === 'never') return 'the config says `stop: never`';
  if (plan.stop !== settings.stop || plan.positivelyNonProduction !== positivelyNonProduction) {
    return 'the stage type or the `stop` setting changed since it was proposed';
  }
  const fit = leverFor(subject, positivelyNonProduction);
  if (!('lever' in fit) || fit.lever !== plan.lever) return 'the deployed settings no longer allow this stop';
  const automatic = mayStopWithoutPerson({ lever: plan.lever, stop: settings.stop, positivelyNonProduction });
  if (plan.automatic && !automatic) return 'the deployed settings no longer allow this stop without a person';
  const same =
    targets?.length === plan.targets.length &&
    plan.targets.every(({ logicalId, physicalId }) =>
      targets.some((target) => target.logicalId === logicalId && target.physicalId === physicalId)
    );
  if (!same) return 'the resource was replaced since it was proposed';
  return undefined;
};

export const decideSpend = ({
  now,
  settings,
  settingsRevision,
  generation,
  positivelyNonProduction,
  stageName,
  data,
  rates,
  identities = {},
  targets = {},
  deployFinishedAt = null,
  baselineUpdates = {},
  liveStops = {},
  operationInFlight = false,
  paused
}: {
  now: number;
  settings: SpendProtectionSettings;
  settingsRevision: string;
  generation: number;
  positivelyNonProduction: boolean;
  stageName: string;
  data: SpendData;
  rates: SubjectRates[];
  /** Each subject's physical identity and shape now. A change restarts its history. */
  identities?: Record<string, string>;
  /** What each subject's lever would act on now (logical and physical IDs). */
  targets?: Record<string, { logicalId: string; physicalId: string }[]>;
  /** When CloudFormation last finished updating the stack. */
  deployFinishedAt?: number | null;
  baselineUpdates?: Record<string, SpendBaseline>;
  liveStops?: Record<string, LiveStop>;
  /** A run is changing a resource right now: live values may be half-way, so they are not compared. */
  operationInFlight?: boolean;
  /**
   * Nothing may act in the stage (a CLI command left its lock): why, in words that follow "does not stop it:". Alerts
   * go on; no stop is proposed and no run is started.
   */
  paused?: string;
}): SpendDecision => {
  const next: SpendData = structuredClone(data);
  next.identities ??= {};
  const runs: SpendRun[] = [];
  const alarm = settings.alarm;
  const subjectsByKey = new Map(settings.subjects.map((subject) => [keyOf(subject), subject]));
  const lastDeploy = next.deploys[0];
  const plainCommand = (verb: string, stopId?: string) =>
    `stacktape spend ${verb}${stopId ? ` ${stopId}` : ''} --stage ${stageName}`;
  const command = (verb: string, stopId?: string) => `\`${plainCommand(verb, stopId)}\``;
  const deployGraceEnds =
    Math.max(lastDeploy ? Date.parse(lastDeploy.at) : 0, deployFinishedAt ?? 0) + DEPLOY_GRACE_MINUTES * 60_000;

  // A replaced resource, or one with another memory size or task shape, starts a new history.
  const restarted = new Set<string>();
  for (const { key } of rates) {
    const identity = identities[key];
    if (identity !== undefined && next.identities[key] !== identity) {
      if (next.identities[key] !== undefined) {
        next.firstSeen[key] = iso(now);
        delete next.baselines[key];
        restarted.add(key);
      }
      next.identities[key] = identity;
    }
    next.firstSeen[key] ??= iso(now);
  }
  for (const [key, baseline] of Object.entries(baselineUpdates)) {
    if (!restarted.has(key)) next.baselines[key] = baseline;
  }

  let stackUsdPerHour: number | null = null;
  const perResource = new Map<string, { usdPerHour: number; over: boolean }>();

  for (const { key, resourceName, meter, rates: windows } of rates) {
    const current = windows.at(-1);
    if (!current) continue;
    stackUsdPerHour = (stackUsdPerHour ?? 0) + current.usdPerHour;
    if (!alarm) continue;

    const baseline = next.baselines[key];
    const normal = baseline && baseline.historyHours >= MIN_HISTORY_HOURS ? baseline.usdPerHour : null;
    const alertAt =
      normal === null ? alarm.minimumUsdPerHour : Math.max(alarm.timesNormal * normal, alarm.minimumUsdPerHour);
    const over = (window: WindowRate | undefined) => Boolean(window && window.usdPerHour > alertAt);
    const resource = perResource.get(resourceName) ?? { usdPerHour: 0, over: false };
    perResource.set(resourceName, {
      usdPerHour: resource.usdPerHour + current.usdPerHour,
      over: resource.over || over(current)
    });

    const stopsOfKey = next.stops.filter((stop) => keyOf(stop) === key);
    // After a stop ends, its backlog drains: no new automatic stop until two windows after its end were under the level.
    for (const stop of stopsOfKey) {
      if (stop.state !== 'released' || stop.recovered || !stop.endedAt) continue;
      const after = windows.filter(({ start }) => start >= Date.parse(stop.endedAt!));
      if (after.some((window, index) => index > 0 && !over(window) && !over(after[index - 1]))) stop.recovered = true;
    }
    const onHold = stopsOfKey.some(
      ({ state, recovered, startedAt }) => state === 'released' && startedAt && !recovered
    );

    let event = next.events.find((candidate) => keyOf(candidate) === key && !candidate.endedAt);
    if (!event) {
      // The first pair of windows above the level that no earlier event covers, also when its data arrived late.
      const lastEnd = Math.max(
        0,
        ...next.events.filter((candidate) => keyOf(candidate) === key).map(({ endedAt }) => Date.parse(endedAt!))
      );
      const index = windows.findIndex(
        (window, position) =>
          position > 0 && over(window) && over(windows[position - 1]) && windows[position - 1]!.start >= lastEnd
      );
      if (index > 0) {
        const since = windows[index - 1]!.start;
        const highs = windows.slice(index - 1).filter(over);
        event = {
          eventId: `${resourceName}.${meter}.${minuteStamp(since)}`,
          resourceName,
          meter,
          since: iso(since),
          usdPerHourNow: round(current.usdPerHour),
          peakUsdPerHour: round(Math.max(...highs.map(({ usdPerHour }) => usdPerHour))),
          normalUsdPerHour: normal,
          alertAtUsdPerHour: round(alertAt),
          deployBefore: next.deploys.find(({ at }) => Date.parse(at) <= since) ?? null,
          alertedAt: null,
          endAlertedAt: null,
          endedAt: null,
          stopId: null,
          noStopReason: null,
          note: null
        };
        next.events.unshift(event);
        // Late data can show a runaway that is already over: report it, and stop nothing.
        const later = windows.slice(index + 1);
        const back = later.findIndex((window, position) => position > 0 && !over(window) && !over(later[position - 1]));
        if (back > 0) {
          event.endedAt = iso(later[back]!.start + WINDOW_MS);
          event.noStopReason = 'its data arrived late, and the spending was already back under the level';
          event.note = 'Found in data that arrived late.';
        }
      }
    } else {
      event.usdPerHourNow = round(current.usdPerHour);
      event.peakUsdPerHour = round(Math.max(event.peakUsdPerHour, current.usdPerHour));
      const stop = event.stopId ? next.stops.find(({ stopId }) => stopId === event!.stopId) : undefined;
      // While a stop holds the cause back, low spending is the stop working. After it ends, only later windows count.
      const countFrom = Math.max(Date.parse(event.since), stop?.endedAt ? Date.parse(stop.endedAt) : 0);
      const counted = windows.filter(({ start }) => start >= countFrom);
      const lastTwo = counted.slice(-2);
      if (stop?.state !== 'active' && lastTwo.length === 2 && lastTwo.every((window) => !over(window))) {
        event.endedAt = iso(lastTwo[1]!.start + WINDOW_MS);
      }
    }
    if (!event || event.endedAt) continue;

    // A stop, when none was proposed for this event yet: decided again every tick, so an event first seen during the
    // grace period or before the normal was known gets its stop once those have passed, if it still lasts.
    if (event.stopId || !over(current) || !over(windows.at(-2))) continue;
    const subject = subjectsByKey.get(key);
    const fit = leverFor(subject, positivelyNonProduction);
    const firstSeen = Date.parse(next.firstSeen[key] ?? iso(now));
    const reason =
      settings.stop === 'never'
        ? 'the config says `stop: never`'
        : 'reason' in fit
          ? fit.reason
          : normal === null
            ? `it has less than ${MIN_HISTORY_HOURS} hours of history, so spend protection does not know its normal yet`
            : now < deployGraceEnds
              ? `a deploy finished less than ${DEPLOY_GRACE_MINUTES} minutes before, and a new version can change what is normal`
              : now < firstSeen + DEPLOY_GRACE_MINUTES * 60_000
                ? `spend protection started watching it less than ${DEPLOY_GRACE_MINUTES} minutes before`
                : onHold
                  ? 'a stop of it ended a short while ago, and the work it held back is still being processed'
                  : !targets[key]?.length
                    ? 'its resource was not found in the stack'
                    : paused;
    if (reason || !('lever' in fit)) {
      event.noStopReason = reason ?? null;
      continue;
    }
    const stopId = `${event.eventId}.${fit.lever}`;
    const automatic = mayStopWithoutPerson({ lever: fit.lever, stop: settings.stop, positivelyNonProduction });
    const capTo =
      fit.lever === 'cap-tasks' && subject?.meter === 'fargate'
        ? tasksForRate({ subject, settings, usdPerHour: normal! })
        : undefined;
    const stop: SpendStop = {
      stopId,
      eventId: event.eventId,
      resourceName,
      meter,
      lever: fit.lever,
      state: 'proposed',
      automatic,
      plan: buildPlan({
        stopId,
        settingsRevision,
        generation,
        lever: fit.lever,
        targets: targets[key]!,
        stop: settings.stop,
        positivelyNonProduction,
        automatic,
        ...(capTo !== undefined ? { capTo } : {})
      }),
      runArn: null,
      awaiting: null,
      proposedAt: iso(now),
      startedAt: null,
      expiresAt: iso(now + PROPOSAL_HOURS * HOUR_MS),
      scheduleName: null,
      estimatedUsdPerHour: round(current.usdPerHour),
      heldBack: null,
      projectedUsdNotSpent: null,
      before: null,
      approvedAt: null,
      endedAt: null,
      endedBy: null,
      note: null
    };
    next.stops.unshift(stop);
    event.stopId = stopId;
    event.noStopReason = null;
  }

  // Stops: void what no longer holds, start each proposal's run, end expired ones, follow what happened to active ones.
  for (const stop of next.stops) {
    const event = next.events.find(({ eventId }) => eventId === stop.eventId);
    const expire = () => runs.push({ runId: expireRunId(stop.stopId, now), action: 'expire', subjectId: stop.stopId });
    // An end schedule outlives a stop that ended without its run (a deploy or a person turned the trigger back on):
    // a run removes it, so it cannot turn the trigger on again later.
    if (stop.state === 'released') {
      if (stop.scheduleName) expire();
      continue;
    }
    // Its run recorded what it was about to change: it may have changed it. It is never voided here; its run, the next
    // writer or the next deploy restores it. Past its end time a run is started to do so.
    if (stop.state === 'proposed' && stop.before) {
      if (Date.parse(stop.expiresAt ?? '') + EXPIRY_GRACE_MINUTES * 60_000 <= now) expire();
      continue;
    }
    if (stop.state === 'proposed') {
      const holds = planNoLongerHolds({
        plan: stop.plan,
        settingsRevision,
        settings,
        positivelyNonProduction,
        subject: subjectsByKey.get(keyOf(stop)),
        targets: targets[keyOf(stop)]
      });
      const end = (endedBy: SpendStop['endedBy'], note: string) =>
        Object.assign(stop, { state: 'released', endedAt: iso(now), endedBy, note, awaiting: null });
      if (event?.endedAt) end('void', 'The spending went back under the level before the stop was carried out.');
      else if (holds) end('void', `Not carried out: ${holds}.`);
      else if (Date.parse(stop.expiresAt ?? '') + EXPIRY_GRACE_MINUTES * 60_000 <= now)
        end('not-answered', 'Nobody answered it in time.');
      else if (!stop.runArn) runs.push({ runId: stopRunId(stop.stopId), action: 'stop', subjectId: stop.stopId });
      continue;
    }
    if (stop.state !== 'active') continue;
    const live = operationInFlight ? undefined : liveStops[stop.stopId];
    if (live && live.items.length && live.items.every((item) => item !== 'in-effect')) {
      const expired = Date.parse(stop.expiresAt ?? '') <= now;
      Object.assign(stop, {
        state: 'released',
        endedAt: iso(now),
        awaiting: null,
        endedBy: expired ? 'expiry' : live.items.includes('missing') ? 'replaced' : 'deploy',
        note: expired
          ? 'It ended at its end time.'
          : live.items.includes('missing')
            ? 'The resource was replaced or removed, which ended the stop.'
            : 'A deploy or a person changed the resource, which ended the stop.'
      });
      continue;
    }
    if (live && live.items.some((item) => item !== 'in-effect')) {
      stop.note = `${live.items.filter((item) => item !== 'in-effect').length} of ${live.items.length} changes were undone outside spend protection; the rest stays stopped.`;
    }
    // A run that waits for an undo ends its stop itself at the end time, and gets a few minutes for it. Without one (a
    // deploy or a delete stopped it, and the deploy moved the end time to now), nothing else would: no grace then.
    const grace = stop.awaiting ? EXPIRY_GRACE_MINUTES * 60_000 : 0;
    if (Date.parse(stop.expiresAt ?? '') + grace <= now) expire();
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

  // Alerts: every event raised once and resolved once, retried until they went out, whatever this tick could read.
  // A proposal made after the first alert went out (during the grace period after a deploy, for example) gets one
  // follow-up: whoever read the first alert would otherwise not learn that there is something to answer.
  const alerts: SpendAlert[] = [];
  for (const event of next.events) {
    const title = `Spend protection: ${event.resourceName}`;
    const stop = next.stops.find(({ stopId }) => stopId === event.stopId);
    const facts = (kind: SpendAlert['action']) => alertFacts({ kind, event, stop, plainCommand });
    if (!event.alertedAt) {
      alerts.push({
        eventId: event.eventId,
        action: 'raise',
        title,
        facts: facts('raise'),
        message: raiseMessage({ event, stop, subject: subjectsByKey.get(keyOf(event)), command })
      });
    } else if (event.endedAt && !event.endAlertedAt) {
      alerts.push({
        eventId: event.eventId,
        action: 'resolve',
        title,
        facts: facts('resolve'),
        message: event.note?.startsWith('Closed')
          ? `${event.resourceName} (${METER_TITLES[event.meter]}): ${event.note}`
          : `${event.resourceName} (${METER_TITLES[event.meter]}) spends about ${formatUsd(event.usdPerHourNow)} an hour again, under the alert level of ${formatUsd(event.alertAtUsdPerHour)} an hour.`
      });
    } else if (
      !event.endedAt &&
      stop?.state === 'proposed' &&
      !stop.automatic &&
      !stop.offerAlertedAt &&
      Date.parse(stop.proposedAt) > Date.parse(event.alertedAt)
    ) {
      alerts.push({
        eventId: event.eventId,
        action: 'offer',
        title,
        facts: facts('offer'),
        message: offerMessage({ event, stop, command }),
        time: stop.proposedAt
      });
    }
  }

  prune(next, now);
  next.stackUsdPerHour = stackUsdPerHour === null ? null : round(stackUsdPerHour);
  const lastWindow = rates.find(({ rates: windows }) => windows.length)?.rates.at(-1);
  if (lastWindow) next.lastWindowEnd = iso(lastWindow.start + WINDOW_MS);
  const overThreshold = [...perResource.entries()]
    .filter(([, { over }]) => over)
    .map(([resourceName, { usdPerHour }]) => ({ resourceName, usdPerHour: round(usdPerHour) }));
  return {
    data: next,
    alerts,
    runs: paused ? [] : runs,
    metrics: { stackUsdPerHour: next.stackUsdPerHour, overThreshold }
  };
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

/** What a stop does, with the number of tasks a container service is limited to when the plan has it. */
export const leverDescription = (stop: Pick<SpendStop, 'lever' | 'plan'>) =>
  stop.lever === 'cap-tasks' && stop.plan.capTo !== undefined
    ? `limit it to ${stop.plan.capTo} running ${stop.plan.capTo === 1 ? 'task' : 'tasks'}: its maximum number of tasks goes down to ${stop.plan.capTo}, ECS stops the tasks above that, and requests may slow down`
    : LEVER_DESCRIPTIONS[stop.lever];

const alertFacts = ({
  kind,
  event,
  stop,
  plainCommand
}: {
  kind: SpendAlert['action'];
  event: SpendEvent;
  stop: SpendStop | undefined;
  plainCommand: (verb: string, stopId?: string) => string;
}): SpendAlertFacts => ({
  kind,
  resourceName: event.resourceName,
  meter: event.meter,
  meterTitle: METER_TITLES[event.meter],
  usdPerHour: event.endedAt ? event.peakUsdPerHour : event.usdPerHourNow,
  normalUsdPerHour: event.normalUsdPerHour,
  alertAtUsdPerHour: event.alertAtUsdPerHour,
  since: event.since,
  endedAt: event.endedAt,
  stop: stop
    ? {
        stopId: stop.stopId,
        lever: stop.lever,
        state: stop.state,
        automatic: stop.automatic,
        expiresAt: stop.expiresAt,
        capTo: stop.plan.capTo ?? null,
        approveCommand: plainCommand('approve', stop.stopId),
        rejectCommand: plainCommand('reject', stop.stopId),
        undoCommand: plainCommand('undo', stop.stopId)
      }
    : null,
  noStopReason: event.noStopReason
});

/** The follow-up when a stop that a person can approve is proposed after the first alert. */
const offerMessage = ({
  event,
  stop,
  command
}: {
  event: SpendEvent;
  stop: SpendStop;
  command: (verb: string, stopId?: string) => string;
}) =>
  [
    `${event.resourceName} (${METER_TITLES[event.meter]}) still spends about ${formatUsd(event.usdPerHourNow)} an hour, since ${timeOfDay(Date.parse(event.since))}.`,
    `A stop now waits for a person: ${leverDescription(stop)}. Approve it with ${command('approve', stop.stopId)} or refuse it with ${command('reject', stop.stopId)}.`,
    `It is offered until ${timeOfDay(Date.parse(stop.expiresAt!))}. Nothing is stopped unless someone approves it.`
  ].join(' ');

const raiseMessage = ({
  event,
  stop,
  subject,
  command
}: {
  event: SpendEvent;
  stop: SpendStop | undefined;
  subject: SpendSubject | undefined;
  command: (verb: string, stopId?: string) => string;
}) => {
  const { resourceName, meter, usdPerHourNow, peakUsdPerHour, normalUsdPerHour, alertAtUsdPerHour, deployBefore } =
    event;
  const amount = event.endedAt ? peakUsdPerHour : usdPerHourNow;
  const compared =
    normalUsdPerHour && normalUsdPerHour > 0
      ? `about ${Math.round(amount / normalUsdPerHour)} times its normal of ${formatUsd(normalUsdPerHour)} an hour`
      : normalUsdPerHour === 0
        ? `its normal is close to nothing; the alert level is ${formatUsd(alertAtUsdPerHour)} an hour`
        : `it has too little history for a normal, and spends more than the alert level of ${formatUsd(alertAtUsdPerHour)} an hour`;
  const approximate = (APPROXIMATE_METERS as SpendMeter[]).includes(meter)
    ? ' The task count behind it is approximate: CloudWatch has no exact running-task metric without Container Insights.'
    : subject?.meter === 'lambda' && subject.provisionedConcurrency
      ? ' It is approximate: provisioned concurrency is priced at the on-demand rate.'
      : '';
  const lines = [
    `${resourceName} (${METER_TITLES[meter]}) ${event.endedAt ? 'spent' : 'spends'} about ${formatUsd(amount)} an hour since ${timeOfDay(Date.parse(event.since))}: ${compared}. This is an estimate from CloudWatch metrics and list prices.${approximate}`,
    deployBefore
      ? `The last deploy before it started at ${timeOfDay(Date.parse(deployBefore.at))} (${deployBefore.operation}).`
      : 'No deploy was recorded before it.'
  ];
  if (event.endedAt)
    lines.push(
      `Its data arrived late; the spending was back under the level by ${timeOfDay(Date.parse(event.endedAt))}.`
    );
  if (stop?.automatic) {
    lines.push(
      `Spend protection will ${leverDescription(stop)}. The stop ends by itself; undo it earlier with ${command('undo', stop.stopId)}.`
    );
  } else if (stop) {
    lines.push(
      `A stop waits for a person: ${leverDescription(stop)}. Approve it with ${command('approve', stop.stopId)} or refuse it with ${command('reject', stop.stopId)}. It is offered until ${timeOfDay(Date.parse(stop.expiresAt!))}.`
    );
  } else if (event.noStopReason) {
    lines.push(`Spend protection does not stop it: ${event.noStopReason}.`);
  }
  return lines.join(' ');
};

/**
 * Ended events and ended stops are kept a week, and at most `MAX_ENDED_KEPT` of each. Live ones are never dropped: an
 * open event, a proposed or active stop, the event of a live stop, an event whose alerts have not gone out, and the
 * last ended stop of a resource whose backlog is still draining.
 */
const prune = (data: SpendData, now: number) => {
  const recent = (endedAt: string | null) => !endedAt || now - Date.parse(endedAt) < KEEP_ENDED_DAYS * 24 * HOUR_MS;
  const liveStop = (stop: SpendStop) => stop.state !== 'released' || (Boolean(stop.startedAt) && !stop.recovered);
  const liveEventIds = new Set(data.stops.filter(liveStop).map(({ eventId }) => eventId));
  const liveEvent = (event: SpendEvent) =>
    !event.endedAt || !event.alertedAt || !event.endAlertedAt || liveEventIds.has(event.eventId);
  const keep = <Item>(items: Item[], live: (item: Item) => boolean, endedAt: (item: Item) => string | null) => {
    let ended = 0;
    return items.filter((item) => live(item) || (recent(endedAt(item)) && ++ended <= MAX_ENDED_KEPT));
  };
  data.events = keep(data.events, liveEvent, ({ endedAt }) => endedAt);
  data.stops = keep(data.stops, liveStop, ({ endedAt }) => endedAt);
  const watched = new Set(Object.keys(data.firstSeen));
  data.baselines = Object.fromEntries(Object.entries(data.baselines).filter(([key]) => watched.has(key)));
  data.deploys = data.deploys.slice(0, 5);
};

/** Marks alerts as sent, after they went out. */
export const markAlerted = (data: SpendData, sent: SpendAlert[], at: string): SpendData => {
  for (const alert of sent) {
    const event = data.events.find(({ eventId }) => eventId === alert.eventId);
    if (!event) continue;
    if (alert.action === 'raise') event.alertedAt ??= at;
    else if (alert.action === 'resolve') event.endAlertedAt ??= at;
    else {
      const stop = data.stops.find(({ stopId }) => stopId === alert.facts.stop?.stopId);
      if (stop) stop.offerAlertedAt ??= at;
    }
  }
  return data;
};

/** The intervals of earlier events, which the normal leaves out. */
export const eventIntervals = (data: SpendData, key: string, now: number): [number, number][] =>
  data.events
    .filter((event) => keyOf(event) === key)
    .map(({ since, endedAt }) => [Date.parse(since), endedAt ? Date.parse(endedAt) : now]);
