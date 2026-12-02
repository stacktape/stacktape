import type {
  AutoResizeDatabase,
  AutoResizePlan,
  AutoResizeTiming,
  ResizeProposal,
  SizeStep
} from '../../../databaseResize/contract';
import { needsApproval } from '../../../databaseResize/contract';
import type { Sample } from '../../../databaseResize/size-reads';
import { placeInBounds } from '../../../databaseResize/sizes';

/**
 * The decisions of the `database-size` check, as pure functions over what the check read: the deployed settings, the
 * live sizes, and CloudWatch samples. Nothing here reads AWS or the clock.
 *
 * The thresholds are those of the `oversized-database` rule of `@stacktape/cost`, so `stacktape cost` and `autoResize`
 * agree on when a smaller size fits.
 */

export type { Sample };

/** Peak CPU the smaller size may reach, in percent of the smaller size. */
export const DOWN_CPU_LIMIT = 60;
/** Share of the smaller size's memory that must stay free at the lowest point seen. */
export const DOWN_FREE_MEMORY_SHARE = 0.25;
/** Share of the smaller size's default connection limit the peak may use. */
export const DOWN_CONNECTION_SHARE = 0.5;
/** CPU at or above this, in this many periods of the last 3 days, means the database needs more. */
export const UP_CPU_LIMIT = 80;
export const UP_CPU_PERIODS = 3;
/** Free memory below this share of the size's memory means the database needs more. */
export const UP_FREE_MEMORY_SHARE = 0.1;
/** Connections at or above this share of the default limit mean the database needs more. */
export const UP_CONNECTION_SHARE = 0.8;
/** Share of the periods since the start of the look that must have data. Paused or stopped time is not idle time. */
export const MINIMUM_COVERAGE = 0.9;
/** In the watch after a move down: this many periods in a row over a limit means worse. */
export const WATCH_PERIODS_IN_A_ROW = 3;

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The engines' default `max_connections`, which follows the instance's memory: PostgreSQL
 * `LEAST(DBInstanceClassMemory/9531392, 5000)`, MySQL and MariaDB `DBInstanceClassMemory/12582880`.
 */
export const defaultMaxConnections = (engineType: string, memoryGib: number | null) => {
  if (memoryGib === null) return null;
  const bytes = memoryGib * GIB;
  if (engineType.includes('postgres')) return Math.min(Math.floor(bytes / 9_531_392), 5000);
  if (engineType.includes('mysql') || engineType === 'mariadb') return Math.floor(bytes / 12_582_880);
  return null;
};

const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const percent = (value: number) => `${round(value, 0)}%`;
const gib = (bytes: number) => `${round(bytes / GIB, 2)} GB`;

const maxOf = (values: (number | null)[]) =>
  values.reduce<number | null>(
    (max, value) => (value === null ? max : max === null ? value : Math.max(max, value)),
    null
  );
const minOf = (values: (number | null)[]) =>
  values.reduce<number | null>(
    (min, value) => (value === null ? min : min === null ? value : Math.min(min, value)),
    null
  );

export type Evaluation =
  | {
      kind: 'none';
      outcome: 'no-change' | 'not-enough-data' | 'cannot-move';
      note: string;
    }
  | {
      kind: 'propose';
      direction: 'down' | 'up';
      toClass: string;
      reason: string;
      facts: Record<string, number | string>;
    };

const stepOf = (database: AutoResizeDatabase, instanceClass: string): SizeStep | undefined =>
  database.ladder.find((step) => step.instanceClass === instanceClass);

/** Why the database needs a larger size, from the samples of the last 3 days, or `undefined` when it does not. */
export const pressureOf = ({
  samples,
  memoryGib,
  engineType
}: {
  samples: Sample[];
  memoryGib: number | null;
  engineType: string;
}): string | undefined => {
  const busy = samples.filter(({ cpuPercent }) => cpuPercent !== null && cpuPercent >= UP_CPU_LIMIT).length;
  if (busy >= UP_CPU_PERIODS) return `CPU reached ${UP_CPU_LIMIT}% or more in ${busy} periods`;
  const lowestFree = minOf(samples.map(({ freeableBytes }) => freeableBytes));
  if (memoryGib !== null && lowestFree !== null && lowestFree < UP_FREE_MEMORY_SHARE * memoryGib * GIB) {
    return `free memory fell to ${gib(lowestFree)} of ${memoryGib} GB`;
  }
  const limit = defaultMaxConnections(engineType, memoryGib);
  const peakConnections = maxOf(samples.map(({ connections }) => connections));
  if (limit !== null && peakConnections !== null && peakConnections >= UP_CONNECTION_SHARE * limit) {
    return `connections reached ${Math.round(peakConnections)} of the default limit of about ${limit}`;
  }
  return undefined;
};

/**
 * Whether the next smaller size would have kept CPU, memory and connections within their limits at the peaks seen.
 * Undefined when it would not, or when the price list did not say how large the sizes are.
 */
export const fitsSmaller = ({
  samples,
  current,
  smaller,
  engineType
}: {
  samples: Sample[];
  current: SizeStep;
  smaller: SizeStep;
  engineType: string;
}): Record<string, number | string> | undefined => {
  if (!current.vcpu || !smaller.vcpu || !current.memoryGib || !smaller.memoryGib) return undefined;
  const peakCpu = maxOf(samples.map(({ cpuPercent }) => cpuPercent));
  const lowestFree = minOf(samples.map(({ freeableBytes }) => freeableBytes));
  const peakConnections = maxOf(samples.map(({ connections }) => connections));
  const connectionLimit = defaultMaxConnections(engineType, smaller.memoryGib);
  if (peakCpu === null || lowestFree === null || peakConnections === null || connectionLimit === null) return undefined;
  const cpuOnSmaller = (peakCpu * current.vcpu) / smaller.vcpu;
  const usedGib = Math.max(0, current.memoryGib - lowestFree / GIB);
  const freeShareOnSmaller = (smaller.memoryGib - usedGib) / smaller.memoryGib;
  const fits =
    cpuOnSmaller <= DOWN_CPU_LIMIT &&
    freeShareOnSmaller >= DOWN_FREE_MEMORY_SHARE &&
    peakConnections <= DOWN_CONNECTION_SHARE * connectionLimit;
  if (!fits) return undefined;
  return {
    peakCpuPercent: round(peakCpu),
    cpuOnSmallerPercent: round(cpuOnSmaller),
    lowestFreeableMemoryGib: round(lowestFree / GIB, 2),
    memoryGib: current.memoryGib,
    smallerMemoryGib: smaller.memoryGib,
    peakConnections: Math.round(peakConnections),
    smallerConnectionLimit: connectionLimit
  };
};

/**
 * The daily evaluation of one database: propose a move one size down or up, or nothing.
 *
 * Only periods after `since` count: the start of the look, or the last move, whichever is later. Too few periods with
 * data, for example while the database was paused or stopped, means no proposal: missing data never counts as idle.
 */
export const evaluateSize = ({
  database,
  currentClass,
  samples,
  since,
  now,
  timing
}: {
  database: AutoResizeDatabase;
  currentClass: string;
  samples: Sample[];
  since: number;
  now: number;
  timing: AutoResizeTiming;
}): Evaluation => {
  const place = placeInBounds(currentClass, database);
  if (place === 'other-family') {
    return {
      kind: 'none',
      outcome: 'cannot-move',
      note: `It runs on ${currentClass}, which is not a size of the ${database.smallest} to ${database.largest} family. Stacktape moves a database only within one family.`
    };
  }
  if (place === 'above') {
    // Moving a busy database down would slow it further: it stays until it is quieter or `largest` is raised. The
    // workflow checks the same before the move.
    const pressure = pressureOf({
      samples: samples.filter(({ at }) => at >= now - Math.min(DAY, timing.windowMinutes * MINUTE)),
      memoryGib: null,
      engineType: database.engineType
    });
    if (pressure) {
      return {
        kind: 'none',
        outcome: 'cannot-move',
        note: `It runs on ${currentClass}, above the largest size autoResize allows (${database.largest}), but it is busy: ${pressure}. Moving it down now would slow it further, so it stays until it is quieter. Raise largest to keep it on ${currentClass}.`
      };
    }
  }
  if (place === 'below' || place === 'above') {
    const toClass = place === 'below' ? database.smallest : database.largest;
    return {
      kind: 'propose',
      direction: place === 'below' ? 'up' : 'down',
      toClass,
      reason: `${database.resourceName} runs on ${currentClass}, outside the sizes autoResize allows (${database.smallest} to ${database.largest}).`,
      facts: { currentClass, smallest: database.smallest, largest: database.largest }
    };
  }
  const periodMs = timing.periodSeconds * 1000;
  // A database younger than the look counts from its first metric. After it, every period without data is missing.
  const first = samples.find(({ at, cpuPercent }) => at >= since && cpuPercent !== null)?.at;
  const from = Math.max(since, first ?? now);
  const inWindow = samples.filter(({ at }) => at >= from && at + periodMs <= now);
  const expected = Math.floor((now - from) / periodMs);
  const covered = inWindow.filter(
    ({ cpuPercent, freeableBytes, connections }) =>
      cpuPercent !== null && freeableBytes !== null && connections !== null
  );
  const coveredMinutes = (covered.length * periodMs) / MINUTE;
  if (expected <= 0 || coveredMinutes < timing.minimumDataMinutes || covered.length / expected < MINIMUM_COVERAGE) {
    return {
      kind: 'none',
      outcome: 'not-enough-data',
      note: `Only ${round(coveredMinutes / 60)} hours of metrics since ${new Date(from).toISOString().slice(0, 16)}Z (${Math.round((covered.length / Math.max(1, expected)) * 100)}% of the time); at least ${round(timing.minimumDataMinutes / 60)} hours and ${MINIMUM_COVERAGE * 100}% are needed. Hours without data, such as while the database is paused or stopped, never count as idle.`
    };
  }
  const index = database.ladder.findIndex(({ instanceClass }) => instanceClass === currentClass);
  const current = stepOf(database, currentClass) ?? {
    instanceClass: currentClass,
    vcpu: null,
    memoryGib: null,
    usdPerHour: null
  };
  const recent = covered.filter(({ at }) => at >= now - 3 * 24 * HOUR);
  const pressure = pressureOf({ samples: recent, memoryGib: current.memoryGib, engineType: database.engineType });
  if (pressure) {
    const larger = index >= 0 ? database.ladder[index + 1] : undefined;
    if (!larger) {
      return {
        kind: 'none',
        outcome: 'cannot-move',
        note: `${database.resourceName} needs more (${pressure}), but it already runs on ${currentClass}, the largest size autoResize allows.`
      };
    }
    return {
      kind: 'propose',
      direction: 'up',
      toClass: larger.instanceClass,
      reason: `${database.resourceName} needs more than ${currentClass}: ${pressure} in the last 3 days.`,
      facts: { currentClass, targetClass: larger.instanceClass }
    };
  }
  const smaller = index > 0 ? database.ladder[index - 1] : undefined;
  if (!smaller) {
    return {
      kind: 'none',
      outcome: 'no-change',
      note: `It runs on ${currentClass}, the smallest size autoResize allows.`
    };
  }
  const fit = fitsSmaller({ samples: covered, current, smaller, engineType: database.engineType });
  if (!fit) {
    return {
      kind: 'none',
      outcome: 'no-change',
      note: `${currentClass} is the right size: ${smaller.instanceClass} would not keep CPU under ${DOWN_CPU_LIMIT}%, a quarter of its memory free and connections under half its default limit at the peaks seen.`
    };
  }
  const days = round(coveredMinutes / 60 / 24);
  return {
    kind: 'propose',
    direction: 'down',
    toClass: smaller.instanceClass,
    reason: `In ${days} days ${database.resourceName} peaked at ${percent(Number(fit.peakCpuPercent))} CPU and ${fit.peakConnections} connections, and kept at least ${fit.lowestFreeableMemoryGib} of its ${fit.memoryGib} GB memory free. On ${smaller.instanceClass} (${fit.smallerMemoryGib} GB) that is ${percent(Number(fit.cpuOnSmallerPercent))} CPU at the peak.`,
    facts: { currentClass, targetClass: smaller.instanceClass, days, ...fit }
  };
};

/**
 * Whether the database got worse after a move down: CPU, free memory or connections past their limits on the new
 * size, for `WATCH_PERIODS_IN_A_ROW` periods in a row (connections: once). Missing data is not worse.
 */
export const watchVerdict = ({
  samples,
  memoryGib,
  engineType
}: {
  samples: Sample[];
  memoryGib: number | null;
  engineType: string;
}): string | undefined => {
  const limit = defaultMaxConnections(engineType, memoryGib);
  let cpuRun = 0;
  let memoryRun = 0;
  for (const { cpuPercent, freeableBytes, connections } of samples.toSorted((a, b) => a.at - b.at)) {
    cpuRun = cpuPercent !== null && cpuPercent >= UP_CPU_LIMIT ? cpuRun + 1 : 0;
    memoryRun =
      memoryGib !== null && freeableBytes !== null && freeableBytes < UP_FREE_MEMORY_SHARE * memoryGib * GIB
        ? memoryRun + 1
        : 0;
    if (cpuRun >= WATCH_PERIODS_IN_A_ROW) return `CPU stayed at ${UP_CPU_LIMIT}% or more`;
    if (memoryRun >= WATCH_PERIODS_IN_A_ROW) return `free memory stayed under a tenth of ${memoryGib} GB`;
    if (limit !== null && connections !== null && connections >= UP_CONNECTION_SHARE * limit) {
      return `connections reached ${Math.round(connections)} of the default limit of about ${limit}`;
    }
  }
  return undefined;
};

/**
 * When a move is due: the start of the quietest hour, by the CPU seen at that hour of the week (a move down) or of the
 * day (a move up), no sooner than `earliest`. Hours without data are never taken as quiet.
 */
export const quietestStart = ({
  samples,
  earliest,
  horizonMs,
  slotOf
}: {
  samples: Sample[];
  earliest: number;
  horizonMs: number;
  /** The hour of the week or of the day an epoch time falls in. */
  slotOf: (at: number) => number;
}): number => {
  const activity = new Map<number, { sum: number; count: number }>();
  for (const { at, cpuPercent } of samples) {
    if (cpuPercent === null) continue;
    const slot = slotOf(at);
    const entry = activity.get(slot) ?? { sum: 0, count: 0 };
    activity.set(slot, { sum: entry.sum + cpuPercent, count: entry.count + 1 });
  }
  const first = Math.ceil(earliest / HOUR) * HOUR;
  let best: { at: number; mean: number } | undefined;
  for (let at = first; at < first + horizonMs; at += HOUR) {
    const entry = activity.get(slotOf(at));
    if (!entry) continue;
    const mean = entry.sum / entry.count;
    if (!best || mean < best.mean) best = { at, mean };
  }
  return best?.at ?? first;
};

export const hourOfWeek = (at: number) => {
  const date = new Date(at);
  return date.getUTCDay() * 24 + date.getUTCHours();
};
export const hourOfDay = (at: number) => new Date(at).getUTCHours();

/** When a proposal is due and until when it may start. */
export const scheduleMove = ({
  direction,
  samples,
  now,
  timing,
  approvalNeeded
}: {
  direction: 'down' | 'up';
  samples: Sample[];
  now: number;
  timing: AutoResizeTiming;
  approvalNeeded: boolean;
}) => {
  const earliest = now + (approvalNeeded ? timing.approvalLeadMinutes * MINUTE : 15 * MINUTE);
  const dueAt =
    timing.dueInMinutes !== undefined
      ? now + timing.dueInMinutes * MINUTE
      : direction === 'down'
        ? quietestStart({ samples, earliest, horizonMs: 7 * 24 * HOUR, slotOf: hourOfWeek })
        : quietestStart({ samples, earliest, horizonMs: 24 * HOUR, slotOf: hourOfDay });
  return { dueAt, expiresAt: dueAt + timing.startWindowMinutes * MINUTE };
};

/**
 * Why a proposal no longer holds, or `undefined` when it does. `liveClasses` are the sizes AWS shows now; a proposal
 * whose move has started (`running`) is not judged by them.
 */
export const planProblem = ({
  proposal,
  database,
  liveClasses,
  positivelyNonProduction
}: {
  proposal: ResizeProposal;
  database: AutoResizeDatabase | undefined;
  liveClasses: Record<string, string> | undefined;
  positivelyNonProduction: boolean;
}): string | undefined => {
  if (!database) return 'autoResize is off for this database now';
  const { plan } = proposal;
  if (database.databaseId !== plan.databaseId) return 'the database was replaced';
  // A move back stays within the bounds too: after a move down from above `largest`, it never returns above it.
  if (!database.ladder.some(({ instanceClass }) => instanceClass === plan.toClass)) {
    return `${plan.toClass} is no longer within the sizes autoResize allows`;
  }
  if (proposal.approval === 'not-needed' && needsApproval(database.approval, positivelyNonProduction)) {
    return 'moves of this database now need a person’s approval';
  }
  if (proposal.state === 'proposed' && liveClasses) {
    const changed = Object.entries(plan.fromClasses).find(([instanceId, before]) => liveClasses[instanceId] !== before);
    if (changed) return `${changed[0]} runs on ${liveClasses[changed[0]] ?? 'nothing'} now, not ${changed[1]}`;
    if (Object.keys(liveClasses).some((instanceId) => !(instanceId in plan.fromClasses))) {
      return 'the database has other instances now';
    }
  }
  return undefined;
};

/** The plan of a new proposal, without its ID. */
export const planOf = ({
  database,
  fromClasses,
  toClass,
  expiresAt,
  direction
}: {
  database: AutoResizeDatabase;
  fromClasses: Record<string, string>;
  toClass: string;
  expiresAt: number;
  direction: ResizeProposal['direction'];
}): Omit<AutoResizePlan, 'planId'> => ({
  resourceName: database.resourceName,
  databaseId: database.databaseId,
  fromClasses,
  toClass,
  expiresAt: new Date(expiresAt).toISOString(),
  coversMoveBack: direction === 'down'
});

/** The monthly list price difference of a move for all instances, or `null` when a price is missing. */
export const monthlyChange = (database: AutoResizeDatabase, fromClass: string, toClass: string) => {
  const from = stepOf(database, fromClass)?.usdPerHour;
  const to = stepOf(database, toClass)?.usdPerHour;
  if (from === null || from === undefined || to === null || to === undefined) return null;
  return round((to - from) * 730 * database.instanceIds.length, 2);
};
