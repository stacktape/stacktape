import { STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import type {
  AwakeHours,
  PowerPhase,
  PowerSource,
  StagePowerSettings,
  StillBilling
} from '@helper-lambdas/stagePower/contract';
import {
  asleepHoursLast7Days,
  decidePower,
  phaseOf,
  powerDataOf,
  sleepStopsDatabase
} from '@helper-lambdas/stagePower/decide';
import { describeAwakeHours, nextWindowStart } from '@helper-lambdas/stagePower/schedule';
import {
  beforeOf,
  EVERYTHING_ELSE,
  STOPPED_DATABASE_REASON,
  STOPPED_NAT_REASON
} from '@helper-lambdas/stagePower/transition';
import { notBilledWhileAsleepUsd } from '@stacktape/cost/sleep-plan';
import { type PricedStage, stoppedMonthlyAmount, withAmounts } from './amounts';

/**
 * What `stacktape stage status` prints, and returns as JSON in agent mode. `stage sleep` and `stage wake` return the
 * same shape with `tookSeconds` and `alreadyThere` added. Adding a field does not change the version; removing or
 * renaming one, or a new value of `state`, does. Version 2 added `state: 'unknown'` and `recordProblem`.
 */
export const STAGE_STATUS_CONTRACT_VERSION = 2;

/** The state record cannot be read: then nobody can tell whether the stage sleeps. */
export type RecordProblem = 'missing' | 'unreadable';

export type StageStatus = {
  contractVersion: typeof STAGE_STATUS_CONTRACT_VERSION;
  stage: string;
  /** False for a stage without `sleep`: it is always awake. */
  sleepConfigured: boolean;
  /** `unknown` when the state record is missing or unreadable (`recordProblem`). */
  state: PowerPhase | 'unknown';
  /** Why `state` is `unknown`, or `null`. */
  recordProblem: RecordProblem | null;
  /** Since when the stage is in this state (ISO), when known. */
  since: string | null;
  why: PowerSource | null;
  /** The reason in one plain sentence. */
  whyText: string;
  awakeHours: AwakeHours | null;
  /**
   * The next change the schedule or a hold will make, from `at` on. `upBy`: for a wake by the awake hours, their start,
   * when the stage is meant to be up. The wake starts earlier, at `at`, by about as long as the last wake took.
   */
  nextChange: { at: string; to: 'awake' | 'asleep'; upBy?: string } | null;
  /** A wake by hand or by a deploy holds the stage awake until then. */
  heldAwakeUntil: string | null;
  /** What the sleep stopped and nothing has started again yet. */
  stopped: { resourceName: string; kind: 'containers' | 'database' | 'nat-instance' | 'bastion' }[];
  /** While the stage is going to sleep or waking: the resources that are not there yet. */
  notThereYet: string[];
  /**
   * What keeps billing while the stage sleeps. `monthlyUsd` is the fixed monthly charge at AWS list prices, estimated
   * from the deployed configuration. It is `null` for a charge by use and for whatever could not be priced.
   */
  stillBilling: StillBilling[];
  /**
   * When the prices behind `monthlyUsd` and `notBilledLast7DaysUsd` were read from AWS (ISO). `null` when no amount
   * could be estimated.
   */
  pricesAsOf: string | null;
  asleepHoursLast7Days: number | null;
  /**
   * What those hours did not bill: the hours times the hourly price of what the sleep stops, at the AWS list prices of
   * `pricesAsOf`. A projection, not a measurement. `null` when the hours or the price are unknown.
   */
  notBilledLast7DaysUsd: number | null;
  lastWakeSeconds: number | null;
  /** `sleep.whenIdle`: how long the stage must go unused before it sleeps. `null` without `whenIdle`. */
  whenIdle: { afterMinutes: number } | null;
  /** The last wake of a stage that slept: what asked for it, when it ended, how long it took. */
  lastWake: { by: PowerSource; at: string; seconds: number } | null;
  /** A wake waits for Fargate Spot capacity that AWS does not have right now: since when, and for which services. */
  spotShortage: { since: string; resourceNames: string[] } | null;
  /** The last sleep or wake failed. Stacktape tries again by itself. */
  problem: string | null;
};

/** `Tue 1 Dec 19:00`, in the schedule's time zone, or in UTC without a schedule. */
export const formatTime = (iso: string, timezone = 'UTC') =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
    .format(new Date(iso))
    .replaceAll(',', '');

/** `07:48`, in the schedule's time zone. */
const formatClock = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    new Date(iso)
  );

const whyTextOf = ({
  state,
  why,
  awakeHours,
  heldAwakeUntil,
  timezone,
  afterMinutes
}: {
  state: PowerPhase;
  why: PowerSource | null;
  awakeHours: AwakeHours | null;
  heldAwakeUntil: string | null;
  timezone: string;
  /** `whenIdle.afterMinutes`, when the stage uses `whenIdle`. */
  afterMinutes?: number;
}) => {
  if (state === 'going-to-sleep') return 'It is going to sleep right now.';
  if (state === 'waking') return 'It is waking up right now.';
  const hold = heldAwakeUntil ? ` It stays awake until at least ${formatTime(heldAwakeUntil, timezone)}.` : '';
  const untilIdle =
    afterMinutes === undefined ? '' : ` It goes to sleep once nobody has used it for ${afterMinutes} minutes.`;
  if (state === 'awake') {
    if (why === 'manual') return `Someone woke it by hand.${hold}`;
    if (why === 'deploy') return `A deploy woke it.${hold}`;
    if (why === 'visit') return `Someone opened its address while it slept.${untilIdle}`;
    if (why === 'work') return `A message arrived in a worker's queue while it slept.${untilIdle}`;
    if (why === 'production') return 'The stage counts as production, and production never sleeps.';
    if (why === 'queue') return `A queue has a message close to its retention, so the workers run.${hold}`;
    if (awakeHours) return `It is inside the awake hours (${describeAwakeHours(awakeHours)}).`;
    return afterMinutes === undefined ? 'Nobody put it to sleep.' : `It is in use.${untilIdle}`;
  }
  if (why === 'manual') return 'Someone put it to sleep by hand.';
  if (why === 'idle') {
    return `Nobody used it for ${afterMinutes ?? 'some'} minutes. Opening its address or a message in a worker's queue wakes it.`;
  }
  return awakeHours ? `It is outside the awake hours (${describeAwakeHours(awakeHours)}).` : 'Someone put it to sleep.';
};

export const buildStageStatus = ({
  stage,
  settings,
  positivelyNonProduction,
  state,
  recordProblem,
  priced,
  nowMs
}: {
  stage: string;
  /** `undefined` for a stage that does not use `sleep`. */
  settings: StagePowerSettings | undefined;
  positivelyNonProduction: boolean;
  /** The feature's entry. `undefined` both for a record without one (an awake stage) and for no record at all. */
  state: FeatureState | undefined;
  /** Set when there is no readable record. Then `state` says nothing. */
  recordProblem?: RecordProblem;
  /** The price estimate of the deployed configuration, when there is one. */
  priced?: PricedStage;
  nowMs: number;
}): StageStatus => {
  if (!settings) {
    return {
      contractVersion: STAGE_STATUS_CONTRACT_VERSION,
      stage,
      sleepConfigured: false,
      state: 'awake',
      recordProblem: null,
      since: null,
      why: null,
      whyText: 'This stage does not use `sleep`, so it is always awake.',
      awakeHours: null,
      nextChange: null,
      heldAwakeUntil: null,
      stopped: [],
      notThereYet: [],
      stillBilling: [],
      pricesAsOf: null,
      asleepHoursLast7Days: null,
      notBilledLast7DaysUsd: null,
      lastWakeSeconds: null,
      whenIdle: null,
      lastWake: null,
      spotShortage: null,
      problem: null
    };
  }
  if (recordProblem) {
    return {
      contractVersion: STAGE_STATUS_CONTRACT_VERSION,
      stage,
      sleepConfigured: true,
      state: 'unknown',
      recordProblem,
      since: null,
      why: null,
      whyText: `The record of what Stacktape changed in this stage (${STAGE_STATE_S3_KEY} in the deployment bucket) is ${recordProblem}. The stage may be asleep, and nothing wakes or puts it to sleep by its schedule until the record is back.`,
      awakeHours: settings.awakeHours ?? null,
      nextChange: null,
      heldAwakeUntil: null,
      stopped: [],
      notThereYet: [],
      stillBilling: [],
      pricesAsOf: null,
      asleepHoursLast7Days: null,
      notBilledLast7DaysUsd: null,
      lastWakeSeconds: null,
      whenIdle: settings.whenIdle ? { afterMinutes: settings.whenIdle.afterMinutes } : null,
      lastWake: null,
      spotShortage: null,
      problem:
        'Run `stacktape deploy` for this stage: it restores the record from its copy and wakes what the sleep stopped, or says what to do when the copy is gone too.'
    };
  }
  const data = powerDataOf(state);
  const phase = phaseOf(state);
  const awakeHours = settings.awakeHours ?? null;
  const decision = decidePower({
    awakeHours: settings.awakeHours,
    whenIdle: Boolean(settings.whenIdle),
    stopsDatabase: sleepStopsDatabase(settings),
    positivelyNonProduction,
    phase,
    data,
    nowMs
  });
  const nextTo = decision.desired === 'awake' ? 'asleep' : 'awake';
  // A wake by the awake hours starts before them, so the stage is up when they start.
  const wakeAt = decision.nextChangeAt && nextTo === 'awake' ? Date.parse(decision.nextChangeAt) : null;
  const hoursStart = wakeAt !== null && settings.awakeHours ? nextWindowStart(settings.awakeHours, wakeAt - 1) : null;
  const upBy = wakeAt !== null && hoursStart !== null && hoursStart > wakeAt ? hoursStart : null;
  const heldAwakeUntil = data.heldAwakeUntil && Date.parse(data.heldAwakeUntil) > nowMs ? data.heldAwakeUntil : null;
  const before = beforeOf(state);
  const stopped: StageStatus['stopped'] = [
    ...before.services.map(({ resourceName }) => ({ resourceName, kind: 'containers' as const })),
    ...[...before.clusters, ...before.instances].map(({ resourceName }) => ({
      resourceName,
      kind: 'database' as const
    })),
    ...before.groups.map(({ resourceName, use }) => ({
      resourceName,
      kind: use === 'nat' ? ('nat-instance' as const) : ('bastion' as const)
    }))
  ];
  // Awake: what would keep billing in a sleep, as far as the config tells.
  const hasNatInstance = settings.targets.some((target) => target.kind === 'group' && target.use === 'nat');
  const wouldStillBill: StillBilling[] = [
    ...settings.targets.flatMap(({ kind, resourceName }) =>
      kind === 'cluster' || kind === 'instance'
        ? [{ resourceName, reason: STOPPED_DATABASE_REASON, monthlyUsd: null }]
        : []
    ),
    ...(hasNatInstance ? [{ resourceName: 'NAT instance', reason: STOPPED_NAT_REASON, monthlyUsd: null }] : []),
    ...settings.stillBilling,
    EVERYTHING_ELSE
  ];
  const stillBilling = withAmounts(phase === 'awake' ? wouldStillBill : (data.stillBilling ?? wouldStillBill), priced);
  const asleepHours = data.sleeps ? asleepHoursLast7Days(data.sleeps, nowMs) : null;
  const stoppedMonthlyUsd = priced && stoppedMonthlyAmount({ ...priced, targets: settings.targets });
  const notBilledLast7DaysUsd =
    asleepHours && stoppedMonthlyUsd
      ? Math.round(notBilledWhileAsleepUsd({ asleepHours, stoppedMonthlyUsd }) * 100) / 100
      : null;
  const why = !positivelyNonProduction
    ? 'production'
    : phase === 'awake' && !data.why
      ? heldAwakeUntil
        ? decision.source
        : null
      : (data.why ?? null);
  return {
    contractVersion: STAGE_STATUS_CONTRACT_VERSION,
    stage,
    sleepConfigured: true,
    state: phase,
    recordProblem: null,
    since: data.since ?? null,
    why,
    whyText: whyTextOf({
      state: phase,
      why,
      awakeHours,
      heldAwakeUntil,
      timezone: awakeHours?.timezone ?? 'UTC',
      ...(settings.whenIdle && { afterMinutes: settings.whenIdle.afterMinutes })
    }),
    awakeHours,
    nextChange: decision.nextChangeAt
      ? { at: decision.nextChangeAt, to: nextTo, ...(upBy !== null && { upBy: new Date(upBy).toISOString() }) }
      : null,
    heldAwakeUntil,
    stopped,
    notThereYet:
      phase === 'going-to-sleep' || phase === 'waking' ? stopped.map(({ resourceName }) => resourceName) : [],
    stillBilling,
    pricesAsOf:
      notBilledLast7DaysUsd !== null || stillBilling.some(({ monthlyUsd }) => monthlyUsd !== null)
        ? (priced?.pricesAsOf ?? null)
        : null,
    asleepHoursLast7Days: asleepHours,
    notBilledLast7DaysUsd,
    lastWakeSeconds: data.lastWakeSeconds ?? null,
    whenIdle: settings.whenIdle ? { afterMinutes: settings.whenIdle.afterMinutes } : null,
    lastWake: data.lastWake ?? null,
    spotShortage:
      phase === 'waking' && data.spotShortage
        ? { since: data.spotShortage.at, resourceNames: data.spotShortage.resourceNames }
        : null,
    problem: state?.failure?.message ?? null
  };
};

const WOKEN_BY: Partial<Record<PowerSource, string>> = {
  manual: 'by hand',
  deploy: 'by a deploy',
  schedule: 'by the awake hours',
  queue: 'for a queue near its retention',
  visit: 'by a visit to its address',
  work: "by a message in a worker's queue"
};

const STATE_WORDS: Record<StageStatus['state'], string> = {
  unknown: 'in an unknown state',
  awake: 'awake',
  asleep: 'asleep',
  'going-to-sleep': 'going to sleep',
  waking: 'waking up'
};

const formatDuration = (seconds: number) =>
  seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

const formatDay = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(iso)
  );

/** `$14`, `$4.20`, `under $0.01`. */
const roughUsd = (amount: number) =>
  amount >= 10 ? `$${Math.round(amount)}` : amount >= 0.01 ? `$${amount.toFixed(2)}` : 'under $0.01';

const formatUsd = (amount: number) => `about $${amount < 10 ? amount.toFixed(2) : Math.round(amount)} a month`;

export const formatStageStatus = (status: StageStatus & { tookSeconds?: number; alreadyThere?: boolean }): string => {
  const timezone = status.awakeHours?.timezone ?? 'UTC';
  const zone = ` (${timezone})`;
  if (!status.sleepConfigured) return `Stage ${status.stage} is awake. ${status.whyText}`;
  const lines = [
    `Stage ${status.stage} is ${STATE_WORDS[status.state]}${
      status.since ? ` since ${formatTime(status.since, timezone)}${zone}` : ''
    }.${status.tookSeconds ? ` That took ${formatDuration(status.tookSeconds)}.` : ''}`,
    status.whyText
  ];
  if (status.nextChange) {
    const at = `${formatTime(status.nextChange.at, timezone)}${zone}`;
    const { upBy } = status.nextChange;
    lines.push(
      status.nextChange.to === 'awake'
        ? upBy
          ? `Next: it is up at ${formatTime(upBy, timezone)}${zone}, when its awake hours start. Waking starts at ${formatClock(status.nextChange.at, timezone)}.`
          : `Next: it wakes ${at}.`
        : status.whenIdle
          ? `Next: from ${at} it goes to sleep once nobody has used it for ${status.whenIdle.afterMinutes} minutes.`
          : `Next: it goes to sleep ${at}.`
    );
  } else if (status.state === 'asleep') {
    lines.push(
      status.whenIdle
        ? "It stays asleep until someone opens its address, a message arrives in a worker's queue, or someone wakes it: `stacktape stage wake`, the Console, or a deploy."
        : 'It stays asleep until someone wakes it: `stacktape stage wake`, the Console, or a deploy.'
    );
  }
  if (status.spotShortage) {
    lines.push(
      `AWS has had no Fargate Spot capacity for ${status.spotShortage.resourceNames.join(', ')} since ${formatTime(status.spotShortage.since, timezone)}${zone}. Stacktape keeps trying; the services start as soon as AWS has capacity.`
    );
  }
  if (status.recordProblem) {
    lines.push(`What to do: ${status.problem}`);
    return lines.join('\n');
  }
  if (status.problem) lines.push(`Problem: ${status.problem} Stacktape tries again by itself.`);
  if (status.stopped.length) {
    lines.push(
      '',
      `Stopped: ${status.stopped.map(({ resourceName, kind }) => `${resourceName} (${kind.replace('-', ' ')})`).join(', ')}.`
    );
  }
  lines.push(
    '',
    status.state === 'awake' ? 'What keeps billing when it sleeps:' : 'What keeps billing while it sleeps:'
  );
  for (const { resourceName, reason, monthlyUsd } of status.stillBilling) {
    lines.push(`  ${resourceName}: ${reason}${monthlyUsd === null ? '' : ` (${formatUsd(monthlyUsd)})`}`);
  }
  lines.push(
    status.pricesAsOf && status.stillBilling.some(({ monthlyUsd }) => monthlyUsd !== null)
      ? `  Each amount is an estimate of the charge named, at AWS list prices of ${formatDay(status.pricesAsOf)}. Charges by use come on top.`
      : '  Stacktape could not estimate monthly amounts for these.'
  );
  const lastWake = status.lastWake
    ? `The last wake (${WOKEN_BY[status.lastWake.by] ?? status.lastWake.by}, ${formatTime(status.lastWake.at, timezone)}${zone}) took ${formatDuration(status.lastWake.seconds)}.`
    : status.lastWakeSeconds === null
      ? ''
      : `The last wake took ${formatDuration(status.lastWakeSeconds)}.`;
  const numbers = [
    status.asleepHoursLast7Days === null
      ? ''
      : status.notBilledLast7DaysUsd !== null && status.pricesAsOf
        ? `Asleep ${status.asleepHoursLast7Days} hours in the last 7 days: about ${roughUsd(status.notBilledLast7DaysUsd)} not billed. That is an estimate: the hours times the price of what the sleep stops, at AWS list prices of ${formatDay(status.pricesAsOf)}.`
        : `Asleep ${status.asleepHoursLast7Days} hours in the last 7 days.`,
    lastWake
  ].filter(Boolean);
  if (numbers.length) lines.push('', numbers.join(' '));
  return lines.join('\n');
};
