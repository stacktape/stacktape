import type { StackPricingEstimate } from './estimator';

/**
 * An estimate in the four parts it is shown in, never as one bare total:
 *
 * 1. `fixed`: what the configuration costs every month whatever the traffic, at list prices, with what the scaling
 *    maximum would cost on top.
 * 2. `usage`: what is billed per use, with the unit price.
 * 3. `thirdParty`: charges another company bills (MongoDB Atlas, Upstash). Stacktape cannot check their price lists, so
 *    no rate is given.
 * 4. `unpriced`: what could not be priced, by name and reason.
 *
 * Shared by the CLI (deploy, diff, init) and the Console (pull-request comments), so both say the same thing.
 */
export type PriceSummary = {
  region: string;
  /** When the prices were read from AWS (ISO 8601). */
  pricesAsOf: string;
  fixed: {
    /** Sum of the minimums. A lower bound when `incomplete`. */
    monthlyUsd: number;
    /** Some charge that bills whatever the traffic is not priced (see `unpriced` with `alwaysBills`). */
    incomplete: boolean;
    /** Resources with a fixed cost or a scaling maximum, largest first. `upToMonthlyUsd`: at the configured maximum. */
    resources: { resourceName: string; monthlyUsd: number; upToMonthlyUsd?: number }[];
  };
  /**
   * `multiplier`: units of `unit` one use bills (1,024 MB of memory is 1 GB per second of run time). `basis`: what one
   * use is and what the multiplier stands for, as people read it.
   */
  usage: {
    resourceName: string;
    description: string;
    pricePerUnit?: number;
    unit?: string;
    multiplier?: number;
    basis?: { per: string; amount: string };
  }[];
  thirdParty: { resourceName: string; vendor: string; description: string }[];
  /**
   * `fixedCostUnknown`: the resource's own fixed cost could not be computed, so a comparison leaves it out.
   * `alwaysBills`: the missing charge bills whatever the traffic, so the fixed total is a lower bound.
   */
  unpriced: { resourceName: string; reason: string; fixedCostUnknown: boolean; alwaysBills: boolean }[];
  /** Context that is not a charge. */
  notes: { resourceName: string; note: string }[];
  /** What `fixed` assumes about the stage's `sleep`. Absent when the stage does not sleep or sleep stops nothing priced. */
  sleep?: SleepAssumption;
};

/**
 * How the fixed amount counts the stage's `sleep`:
 *
 * - `schedule`: what sleep stops is priced for the awake hours only. `asleepHours` per day when the stage is awake on
 *   every day, else per week. `minimum`: with `whenIdle` too, the stage can stay awake longer than its awake hours
 *   (after them it sleeps only once unused, and a visit wakes it), so the amount is the lowest the bill can be and
 *   `asleepHours` the most the stage can sleep.
 * - `unscheduled`: it sleeps only when unused or by hand, and nobody can tell for how long, so the amount is the price
 *   of a stage that never sleeps.
 */
export type SleepAssumption =
  | {
      kind: 'schedule';
      asleepHours: number;
      per: 'day' | 'week';
      minimum: boolean;
      /** The fixed amount if the stage never slept. */
      alwaysAwakeMonthlyUsd: number;
    }
  | { kind: 'unscheduled' };

/** The estimator's key for the stack's NAT, shown to people as "NAT". */
const NAT_KEY = 'vpc nat';

export const displayResourceName = (resourceName: string) =>
  resourceName === NAT_KEY ? 'NAT' : resourceName === 'service discovery' ? 'Service discovery' : resourceName;

const round = (value: number) => Math.round(value * 100) / 100;

export const summarizeEstimate = ({
  estimate,
  region,
  pricesAsOf
}: {
  estimate: StackPricingEstimate;
  region: string;
  pricesAsOf: string;
}): PriceSummary => {
  const summary: PriceSummary = {
    region,
    pricesAsOf,
    fixed: { monthlyUsd: 0, incomplete: false, resources: [] },
    usage: [],
    thirdParty: [],
    unpriced: estimate.unpricedResources.map((resourceName) => ({
      resourceName,
      reason: estimate.unpricedReasons?.[resourceName] ?? 'Stacktape cannot price this resource.',
      fixedCostUnknown: true,
      alwaysBills: true
    })),
    notes: []
  };
  // Resources are shown in cents; the total adds their exact amounts and rounds once, so two charges of $100.004
  // are $200.01, not $200.00.
  let exactFixedTotal = 0;
  for (const [resourceName, resource] of Object.entries(estimate.resourcesBreakdown).toSorted(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const { priceInfo } = resource;
    let fixed = 0;
    let upTo = 0;
    let scales = false;
    const missing: string[] = [];
    let fixedCostUnknown = false;
    for (const product of priceInfo.costBreakdown) {
      if (product.unsupportedProduct) {
        missing.push(product.description);
        fixedCostUnknown ||= product.priceModel === 'flat';
        continue;
      }
      if (product.priceModel === 'flat' && typeof product.pricePerMonth === 'number') {
        fixed += product.pricePerMonth;
        if (typeof product.pricePerMonthUpper === 'number') {
          scales = true;
          upTo += product.pricePerMonthUpper;
        } else {
          upTo += product.pricePerMonth;
        }
        continue;
      }
      summary.usage.push({
        resourceName,
        description: product.description,
        pricePerUnit: product.pricePerUnit,
        unit: product.unit,
        ...(product.multiplier !== undefined && product.multiplier !== 1 ? { multiplier: product.multiplier } : {}),
        ...(product.usageBasis ? { basis: product.usageBasis } : {})
      });
    }
    for (const { vendor, description } of resource.thirdParty ?? []) {
      summary.thirdParty.push({ resourceName, vendor, description });
    }
    for (const note of resource.notes ?? []) summary.notes.push({ resourceName, note });
    if (missing.length) {
      summary.unpriced.push({
        resourceName,
        reason: `No ${region} price for: ${missing.join(', ')}.`,
        fixedCostUnknown,
        alwaysBills: fixedCostUnknown
      });
    }
    for (const { description, fixed: billsAlways } of resource.notPriced ?? []) {
      summary.unpriced.push({ resourceName, reason: description, fixedCostUnknown: false, alwaysBills: billsAlways });
    }
    // A resource that costs nothing at its minimum but scales (tasks from 0, capacity that pauses) is listed too.
    if (fixed > 0 || (scales && upTo > 0)) {
      exactFixedTotal += fixed;
      summary.fixed.resources.push({
        resourceName,
        monthlyUsd: round(fixed),
        ...(scales && upTo > fixed ? { upToMonthlyUsd: round(upTo) } : {})
      });
    }
  }
  summary.fixed.resources = summary.fixed.resources.toSorted(
    (left, right) =>
      right.monthlyUsd - left.monthlyUsd ||
      (right.upToMonthlyUsd ?? 0) - (left.upToMonthlyUsd ?? 0) ||
      left.resourceName.localeCompare(right.resourceName)
  );
  summary.fixed.monthlyUsd = round(exactFixedTotal);
  summary.fixed.incomplete = summary.unpriced.some(({ alwaysBills }) => alwaysBills);
  summary.unpriced = summary.unpriced.toSorted((left, right) => left.resourceName.localeCompare(right.resourceName));
  return summary;
};

type UsageLine = PriceSummary['usage'][number];
type VendorLine = PriceSummary['thirdParty'][number];

/** How the deploy changes the cost: the same prices applied to the deployed configuration and the new one. */
export type PriceComparison = {
  /** Fixed monthly cost after minus before, in USD, over the resources both sides could price. */
  fixedDeltaUsd: number;
  /** Resources whose fixed cost or scaling maximum changes, largest fixed change first. */
  changedResources: {
    resourceName: string;
    beforeUsd: number;
    afterUsd: number;
    beforeUpToUsd?: number;
    afterUpToUsd?: number;
  }[];
  /** Usage-priced lines that are new or gone; a changed rate or unit (for example x86 to arm64) is both. */
  usageAdded: UsageLine[];
  usageRemoved: UsageLine[];
  /**
   * The same meter at the same rate, with a different quantity per use: a function with more memory pays `factor`
   * times as much for each second of run time. No monthly amount, because the usage is unknown.
   */
  usageChanged: {
    resourceName: string;
    description: string;
    factor: number;
    before?: { per: string; amount: string };
    after?: { per: string; amount: string };
  }[];
  /** Charges another company bills that are new or gone. */
  thirdPartyAdded: VendorLine[];
  thirdPartyRemoved: VendorLine[];
  /** Resources whose fixed cost is unknown on one side, so the difference does not include them. */
  notCompared: string[];
};

const usageKey = ({ resourceName, description, pricePerUnit, unit }: UsageLine) =>
  [resourceName, description, pricePerUnit ?? '', unit ?? ''].join('\u0000');
const vendorKey = ({ resourceName, vendor, description }: VendorLine) =>
  [resourceName, vendor, description].join('\u0000');

const added = <Line>(from: Line[], to: Line[], key: (line: Line) => string) => {
  const present = new Set(from.map(key));
  return to.filter((line) => !present.has(key(line)));
};

const fixedOf = (summary: PriceSummary) => new Map(summary.fixed.resources.map((line) => [line.resourceName, line]));

export const comparePriceSummaries = ({
  before,
  after
}: {
  before: PriceSummary;
  after: PriceSummary;
}): PriceComparison => {
  const beforeFixed = fixedOf(before);
  const afterFixed = fixedOf(after);
  const unpricedNames = new Set(
    [...before.unpriced, ...after.unpriced]
      .filter(({ fixedCostUnknown }) => fixedCostUnknown)
      .map(({ resourceName }) => resourceName)
  );
  const changedResources = [...new Set([...beforeFixed.keys(), ...afterFixed.keys()])]
    .filter((resourceName) => !unpricedNames.has(resourceName))
    .map((resourceName) => {
      const old = beforeFixed.get(resourceName);
      const current = afterFixed.get(resourceName);
      const line: PriceComparison['changedResources'][number] = {
        resourceName,
        beforeUsd: old?.monthlyUsd ?? 0,
        afterUsd: current?.monthlyUsd ?? 0
      };
      if (old?.upToMonthlyUsd !== undefined) line.beforeUpToUsd = old.upToMonthlyUsd;
      if (current?.upToMonthlyUsd !== undefined) line.afterUpToUsd = current.upToMonthlyUsd;
      return line;
    })
    .filter(
      (line) =>
        Math.abs(line.afterUsd - line.beforeUsd) >= 0.005 ||
        Math.abs((line.afterUpToUsd ?? line.afterUsd) - (line.beforeUpToUsd ?? line.beforeUsd)) >= 0.005
    )
    .toSorted(
      (left, right) =>
        Math.abs(right.afterUsd - right.beforeUsd) - Math.abs(left.afterUsd - left.beforeUsd) ||
        left.resourceName.localeCompare(right.resourceName)
    );
  const beforeUsage = new Map(before.usage.map((line) => [usageKey(line), line]));
  const usageChanged = after.usage.flatMap((line) => {
    const old = beforeUsage.get(usageKey(line));
    const factor = old ? (line.multiplier ?? 1) / (old.multiplier ?? 1) : 1;
    if (!old || !Number.isFinite(factor) || Math.abs(factor - 1) < 0.005) return [];
    return [
      {
        resourceName: line.resourceName,
        description: line.description,
        factor,
        ...(old.basis ? { before: old.basis } : {}),
        ...(line.basis ? { after: line.basis } : {})
      }
    ];
  });
  return {
    fixedDeltaUsd: round(changedResources.reduce((sum, { beforeUsd, afterUsd }) => sum + afterUsd - beforeUsd, 0)),
    changedResources,
    usageAdded: added(before.usage, after.usage, usageKey),
    usageRemoved: added(after.usage, before.usage, usageKey),
    usageChanged,
    thirdPartyAdded: added(before.thirdParty, after.thirdParty, vendorKey),
    thirdPartyRemoved: added(after.thirdParty, before.thirdParty, vendorKey),
    notCompared: [...unpricedNames].toSorted()
  };
};

/** Whether anything other than the fixed amounts changed. */
export const hasNonFixedChanges = (change: PriceComparison) =>
  change.usageAdded.length +
    change.usageRemoved.length +
    change.usageChanged.length +
    change.thirdPartyAdded.length +
    change.thirdPartyRemoved.length >
  0;

/** `8×`, `2.7×`. */
const times = (value: number) => `${Number(value.toPrecision(2)).toLocaleString('en-US')}×`;

/**
 * `resizeImage: each second of run time costs 8× more (1,024 MB instead of 128 MB)`. One sentence per resource and kind
 * of use, so a function's on-demand and provisioned compute say it once.
 */
export const describeUsageChanges = (change: PriceComparison): string[] => [
  ...new Set(
    change.usageChanged.map(({ resourceName, description, factor, before, after }) => {
      const how = factor > 1 ? `${times(factor)} more` : `${times(1 / factor)} less`;
      const what = after?.per ?? before?.per;
      const detail = before && after ? ` (${after.amount} instead of ${before.amount})` : '';
      return what
        ? `${displayResourceName(resourceName)}: ${what} costs ${how}${detail}`
        : `${displayResourceName(resourceName)}: ${description} costs ${how} for the same use`;
    })
  )
];

/** `$23/mo`, or `$4.20/mo` when the cents matter. */
export const formatMonthlyUsd = (amount: number) =>
  Math.abs(amount) >= 10 ? `$${Math.round(amount).toLocaleString('en-US')}/mo` : `$${amount.toFixed(2)}/mo`;

/** `+$12/mo`, `-$4.20/mo`, or `no change`. */
export const formatMonthlyDeltaUsd = (delta: number) =>
  Math.abs(delta) < 0.005 ? 'no change' : `${delta > 0 ? '+' : '-'}${formatMonthlyUsd(Math.abs(delta))}`;

export const formatPricesDate = (isoTime: string) =>
  new Date(isoTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** `6 h 15 min a day` (to 5 minutes), `112 h a week`. */
export const formatAsleepHours = ({ asleepHours, per }: { asleepHours: number; per: 'day' | 'week' }) => {
  if (per === 'week') return `${Math.round(asleepHours)} h a week`;
  const minutes = Math.round(asleepHours * 12) * 5;
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''} a day`;
};

/**
 * `asleep 6 h 15 min a day; $86/mo if always awake`, `asleep at most 5 h 45 min a day; …` when the amount is the
 * lowest the bill can be, `less while asleep`, or undefined when the stage does not sleep.
 */
const describeSleepAssumption = (summary: Pick<PriceSummary, 'sleep'>) => {
  const { sleep } = summary;
  if (!sleep) return undefined;
  if (sleep.kind === 'unscheduled') return 'less while asleep';
  return `asleep ${sleep.minimum ? 'at most ' : ''}${formatAsleepHours(sleep)}; ${formatMonthlyUsd(sleep.alwaysAwakeMonthlyUsd)} if always awake`;
};

/** `$21/mo`; `at least $21/mo` when a charge that always bills is not priced; `from $21/mo` when sleep may cost more. */
const formatFixedAmount = (summary: PriceSummary) =>
  `${summary.fixed.incomplete ? 'at least ' : summary.sleep?.kind === 'schedule' && summary.sleep.minimum ? 'from ' : ''}${formatMonthlyUsd(summary.fixed.monthlyUsd)}`;

/**
 * The fixed amount and, for a stage that sleeps, what it assumes: `$63/mo (asleep 6 h 15 min a day; $86/mo if always
 * awake)`, `from $63/mo (asleep at most 5 h 45 min a day; $86/mo if always awake)` or `$86/mo (less while asleep)`.
 */
export const formatFixedTotal = (summary: PriceSummary) => {
  const sleep = describeSleepAssumption(summary);
  return `${formatFixedAmount(summary)}${sleep ? ` (${sleep})` : ''}`;
};

/**
 * The cost line of a preview's pull-request comment, in Markdown. One sentence that never states a bare total:
 * the fixed monthly cost, the change from the version deployed before (when known), and what comes on top.
 */
export const formatPullRequestCostLine = ({
  summary,
  comparison
}: {
  summary: PriceSummary;
  comparison?: PriceComparison;
}) => {
  const notes = [
    comparison ? `${formatMonthlyDeltaUsd(comparison.fixedDeltaUsd)} from the previous deploy` : undefined,
    describeSleepAssumption(summary)
  ].filter(Boolean);
  const parts = [
    `**Estimated cost:** ${formatFixedAmount(summary)} fixed${notes.length ? ` (${notes.join('; ')})` : ''}`
  ];
  const vendors = [...new Set(summary.thirdParty.map(({ vendor }) => vendor))];
  const unpricedNames = [...new Set(summary.unpriced.map(({ resourceName }) => displayResourceName(resourceName)))];
  const extras = [
    summary.usage.length ? 'usage billed on top' : undefined,
    vendors.length ? `billed by ${vendors.join(' and ')}` : undefined,
    unpricedNames.length ? `not priced: ${unpricedNames.map((name) => `\`${name}\``).join(', ')}` : undefined
  ].filter(Boolean);
  return `${parts[0]}${extras.length ? `, ${extras.join('; ')}` : ''}. AWS list prices in ${summary.region} as of ${formatPricesDate(summary.pricesAsOf)}.`;
};
