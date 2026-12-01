import type { StackPricingEstimate } from './estimator';

/**
 * An estimate in the four parts it is shown in, never as one bare total:
 *
 * 1. `fixed`: what the configuration costs every month whatever the traffic, at list prices.
 * 2. `usage`: what is billed per use, with the unit price.
 * 3. `thirdParty`: charges another company bills (MongoDB Atlas, Upstash).
 * 4. `unpriced`: what could not be priced, by name and reason.
 *
 * Shared by the CLI (deploy, diff, init) and the Console (pull-request comments), so both say the same thing.
 */
export type PriceSummary = {
  region: string;
  /** When the prices were read from AWS (ISO 8601). */
  pricesAsOf: string;
  fixed: {
    monthlyUsd: number;
    /** Resources with a fixed monthly cost, largest first. */
    resources: { resourceName: string; monthlyUsd: number; upToMonthlyUsd?: number }[];
  };
  usage: { resourceName: string; description: string; pricePerUnit?: number; unit?: string }[];
  thirdParty: {
    resourceName: string;
    vendor: string;
    description: string;
    monthlyUsd?: number;
    pricePerUnit?: number;
    unit?: string;
  }[];
  /** `fixedCostUnknown`: the resource's fixed cost is missing or partial, so a comparison cannot include it. */
  unpriced: { resourceName: string; reason: string; fixedCostUnknown: boolean }[];
};

/** The estimator's key for the stack's NAT, shown to people as "NAT". */
const NAT_KEY = 'vpc nat';

export const displayResourceName = (resourceName: string) => (resourceName === NAT_KEY ? 'NAT' : resourceName);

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
    fixed: { monthlyUsd: 0, resources: [] },
    usage: [],
    thirdParty: [],
    unpriced: estimate.unpricedResources.map((resourceName) => ({
      resourceName,
      reason: estimate.unpricedReasons?.[resourceName] ?? 'Stacktape cannot price this resource.',
      fixedCostUnknown: true
    }))
  };
  for (const [resourceName, { priceInfo, customComment }] of Object.entries(estimate.resourcesBreakdown).toSorted(
    ([left], [right]) => left.localeCompare(right)
  )) {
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
      if (product.vendor) {
        summary.thirdParty.push({
          resourceName,
          vendor: product.vendor,
          description: product.description,
          ...(typeof product.pricePerMonth === 'number'
            ? { monthlyUsd: round(product.pricePerMonth) }
            : { pricePerUnit: product.pricePerUnit, unit: product.unit })
        });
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
        unit: product.unit
      });
    }
    // A resource with nothing to price per unit is still billed per use; say so rather than leave it out.
    if (!priceInfo.costBreakdown.length && customComment) {
      summary.usage.push({ resourceName, description: customComment });
    }
    if (missing.length) {
      summary.unpriced.push({
        resourceName,
        reason: `No ${region} price for: ${missing.join(', ')}.`,
        fixedCostUnknown
      });
    }
    if (fixed > 0) {
      summary.fixed.resources.push({
        resourceName,
        monthlyUsd: round(fixed),
        ...(scales && upTo > fixed ? { upToMonthlyUsd: round(upTo) } : {})
      });
    }
  }
  summary.fixed.resources = summary.fixed.resources.toSorted((left, right) => right.monthlyUsd - left.monthlyUsd);
  summary.fixed.monthlyUsd = round(summary.fixed.resources.reduce((sum, { monthlyUsd }) => sum + monthlyUsd, 0));
  summary.unpriced = summary.unpriced.toSorted((left, right) => left.resourceName.localeCompare(right.resourceName));
  return summary;
};

/** How the deploy changes the cost: the same prices applied to the deployed configuration and the new one. */
export type PriceComparison = {
  /** Fixed monthly cost after minus before, in USD. */
  fixedDeltaUsd: number;
  /** Resources whose fixed monthly cost changes, largest change first. */
  changedResources: { resourceName: string; beforeUsd: number; afterUsd: number }[];
  /** Usage-priced lines that are new or no longer there. */
  usageAdded: { resourceName: string; description: string }[];
  usageRemoved: { resourceName: string; description: string }[];
  /** Resources whose fixed cost is unknown on one side, so the difference does not include them. */
  notCompared: string[];
};

const fixedOf = (summary: PriceSummary) =>
  new Map(summary.fixed.resources.map(({ resourceName, monthlyUsd }) => [resourceName, monthlyUsd]));

const usageKey = ({ resourceName, description }: { resourceName: string; description: string }) =>
  `${resourceName}\u0000${description}`;

export const comparePriceSummaries = ({ before, after }: { before: PriceSummary; after: PriceSummary }) => {
  const beforeFixed = fixedOf(before);
  const afterFixed = fixedOf(after);
  const unpricedNames = new Set(
    [...before.unpriced, ...after.unpriced]
      .filter(({ fixedCostUnknown }) => fixedCostUnknown)
      .map(({ resourceName }) => resourceName)
  );
  const changedResources = [...new Set([...beforeFixed.keys(), ...afterFixed.keys()])]
    .filter((resourceName) => !unpricedNames.has(resourceName))
    .map((resourceName) => ({
      resourceName,
      beforeUsd: beforeFixed.get(resourceName) ?? 0,
      afterUsd: afterFixed.get(resourceName) ?? 0
    }))
    .filter(({ beforeUsd, afterUsd }) => Math.abs(afterUsd - beforeUsd) >= 0.005)
    .toSorted(
      (left, right) =>
        Math.abs(right.afterUsd - right.beforeUsd) - Math.abs(left.afterUsd - left.beforeUsd) ||
        left.resourceName.localeCompare(right.resourceName)
    );
  const beforeUsage = new Set(before.usage.map(usageKey));
  const afterUsage = new Set(after.usage.map(usageKey));
  return {
    fixedDeltaUsd: round(changedResources.reduce((sum, { beforeUsd, afterUsd }) => sum + afterUsd - beforeUsd, 0)),
    changedResources,
    usageAdded: after.usage
      .filter((line) => !beforeUsage.has(usageKey(line)))
      .map(({ resourceName, description }) => ({ resourceName, description })),
    usageRemoved: before.usage
      .filter((line) => !afterUsage.has(usageKey(line)))
      .map(({ resourceName, description }) => ({ resourceName, description })),
    notCompared: [...unpricedNames].toSorted()
  } satisfies PriceComparison;
};

/** `$23/mo`, or `$4.20/mo` when the cents matter. */
export const formatMonthlyUsd = (amount: number) =>
  Math.abs(amount) >= 10 ? `$${Math.round(amount).toLocaleString('en-US')}/mo` : `$${amount.toFixed(2)}/mo`;

/** `+$12/mo`, `-$4.20/mo`, or `no change`. */
export const formatMonthlyDeltaUsd = (delta: number) =>
  Math.abs(delta) < 0.005 ? 'no change' : `${delta > 0 ? '+' : '-'}${formatMonthlyUsd(Math.abs(delta))}`;

export const formatPricesDate = (isoTime: string) =>
  new Date(isoTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * The cost line of a preview's pull-request comment, in Markdown. One sentence that never states a bare total:
 * the fixed monthly cost, the change from the version deployed before (when known), and that usage is billed on top.
 */
export const formatPullRequestCostLine = ({
  summary,
  comparison
}: {
  summary: PriceSummary;
  comparison?: PriceComparison;
}) => {
  const parts = [`**Estimated cost:** ${formatMonthlyUsd(summary.fixed.monthlyUsd)} fixed`];
  if (comparison) parts[0] += ` (${formatMonthlyDeltaUsd(comparison.fixedDeltaUsd)} from the previous deploy)`;
  const extras = [
    summary.usage.length ? 'usage billed on top' : undefined,
    summary.thirdParty.length
      ? `${summary.thirdParty.length} third-party charge${summary.thirdParty.length === 1 ? '' : 's'}`
      : undefined,
    summary.unpriced.length
      ? `not priced: ${summary.unpriced.map(({ resourceName }) => `\`${displayResourceName(resourceName)}\``).join(', ')}`
      : undefined
  ].filter(Boolean);
  return `${parts[0]}${extras.length ? `, ${extras.join('; ')}` : ''}. AWS list prices in ${summary.region} as of ${formatPricesDate(summary.pricesAsOf)}.`;
};
