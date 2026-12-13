/**
 * What the composed configuration would cost per month.
 *
 * Cost is the third thing a developer worries about, after "will this break what I have" and "will
 * I lose my data", and it is one we can estimate when regional prices are available. The configuration is priced on
 * this machine from AWS's public list prices bundled with the CLI, so `init` works for someone who has never signed up
 * and nothing about their project leaves the machine.
 *
 * Three rules:
 *
 * - **It never blocks.** The price arrives after the review screen has already rendered.
 * - **It never fails the run.** A configuration that cannot be priced has no price and
 *   nothing else changes. An estimate is worth having and not worth stopping for.
 * - **It is recomputed when the configuration changes.** Changing a decision changes the resources,
 *   and a stale price next to a new resource list is worse than no price.
 */

import type { StacktapeConfig } from '@stacktape/config';
import { SLEEP_WHEN_UNUSED, stageSleepChoiceIn } from '@stacktape/config-inference/compose/stage-sleep';
import { planSleepOfConfig, stoppedMonthlyUsdOf, stoppingKeysOf } from '@stacktape/cost/sleep-plan';
import type { PriceSummary } from '@stacktape/pricing/summary';
import { estimateConfigPrice, type ConfigPriceEstimate } from '@domain-services/price-estimate/estimate';
import { loadPriceSnapshot, type LoadedPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import { REGIONS_WITHOUT_DURABLE_FUNCTIONS } from '@domain-services/stacktape-features/names';
import { parseYaml } from '@utils/yaml';

/**
 * A priced configuration, ready to display.
 *
 * Formatted here rather than in the browser on purpose. The terminal presentation needs the same
 * strings, and a currency formatter copied into two apps is a currency formatter that will disagree
 * with itself. Nothing downstream does arithmetic on these.
 */
export type PriceEstimate = {
  /** The fixed AWS part, then what comes on top: usage, other companies' charges, and charges not priced. */
  monthly: string;
  /** Per-resource monthly cost, keyed by the name in the configuration. */
  byResource: Record<string, string>;
  /** The region it was priced for, since prices differ and the user has not chosen one yet. */
  region: string;
  /** The fixed AWS monthly part as a number, for comparing two estimates. A lower bound when `unpricedFixed` is set. */
  flatMonthly?: number;
  /** Charges that bill whatever the traffic but are not priced, so two estimates compare only when these match. */
  unpricedFixed?: string[];
  /**
   * What each other answer to an infrastructure choice would change, keyed by choice and then
   * by answer: `+$15/mo`, `-$4/mo`, or `Same price`. Only for answers that could be priced.
   */
  options?: Record<string, Record<string, string>>;
  /** Each resource's fixed monthly amount, by name, for the share each takes of the total. Absent when unpriced. */
  resourceFlat?: Record<string, number>;
  /** For a resource that scales, its fixed monthly amount at the configured maximum, by name. */
  resourceUpTo?: Record<string, number>;
  /** What each resource's price is made of, as the estimator lists it: the instance, its storage, requests. */
  lines?: Record<string, CostLine[]>;
  /**
   * For each resource's priced settings, what each option would cost: the resource's own fixed monthly amount and
   * the whole stack's, keyed by resource, setting and the option's value as text.
   */
  settings?: Record<string, Record<string, Record<string, { resource?: number; total?: number }>>>;
  /**
   * The configuration as a stage that sleeps when unused, whether or not it does. Absent when a visit could not wake
   * it, or when it has another `sleep` of its own.
   */
  sleep?: StageSleepPrice;
};

export type StageSleepPrice = {
  /** Each resource's fixed monthly amount if the stage slept all month: what keeps billing. */
  resourceFlat: Record<string, number>;
  /** What that month costs less than one the stage is awake for. */
  savesMonthly: number;
  /** How many databases stop with the containers. */
  databases: number;
};

/** One product of a resource's price: "RDS-instance-db.t4g.micro-postgres" at $11.68 a month. */
export type CostLine = {
  /** The estimator's product name, which the page turns into words. */
  name: string;
  priceModel: string;
  /** The fixed monthly amount, for a flat-priced product. */
  monthly?: number;
  /** The rate, for a product billed by use: `0.2` per `1M requests`. */
  rate?: number;
  unit?: string;
  /** How many units the configuration asks for (two instances, 20 GB). */
  quantity?: number;
};

/**
 * The region a price is quoted for before the user picks one.
 *
 * Prices differ by region, so quoting a number without saying where it applies would be the same
 * class of mistake as the invented figures this replaced. This one is stated in the interface.
 */
export const DEFAULT_PRICING_REGION = 'eu-west-1';

/** The per-resource label for a resource the estimator has no price for. */
export const PRICE_UNAVAILABLE = 'Estimate unavailable';

/**
 * The estimate of a rendered configuration, priced locally, or nothing when it cannot be priced.
 *
 * Takes the rendered YAML rather than the composition, so the price describes the file the user is about to write,
 * not an in-memory object that might serialise differently.
 */
export const estimateConfigYaml = async (
  configYaml: string,
  region: string = DEFAULT_PRICING_REGION,
  loadPrices: () => Promise<LoadedPriceSnapshot> = loadPriceSnapshot
): Promise<ConfigPriceEstimate | undefined> => {
  try {
    const config = parseYaml(configYaml.trim()) as StacktapeConfig | null;
    if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined;
    return await estimateConfigPrice({ config, region, prices: await loadPrices() });
  } catch {
    // Unparsable YAML or a configuration the estimator cannot read. All the same answer here.
    return undefined;
  }
};

/**
 * Each resource's label: its fixed AWS cost (and its maximum when it scales), `pay-per-use`, the company that bills it,
 * or `Estimate unavailable`. Resources with nothing to say are left out.
 */
export const resourceCostLabels = (summary: PriceSummary): Record<string, string> => {
  const labels: Record<string, string> = {};
  for (const { resourceName } of summary.usage) labels[resourceName] = 'pay-per-use';
  for (const { resourceName, vendor } of summary.thirdParty) labels[resourceName] = `billed by ${vendor}`;
  for (const { resourceName, monthlyUsd, upToMonthlyUsd } of summary.fixed.resources) {
    labels[resourceName] =
      upToMonthlyUsd === undefined
        ? formatMonthly(monthlyUsd)
        : `${formatMonthly(monthlyUsd)} (up to ${formatMonthly(upToMonthlyUsd)})`;
  }
  // Resources the estimator cannot price (a CDK construct, a type it does not know) are named, not left out.
  for (const { resourceName, fixedCostUnknown } of summary.unpriced) {
    if (fixedCostUnknown) labels[resourceName] = PRICE_UNAVAILABLE;
  }
  return labels;
};

/** `$21/mo + pay-per-use costs + MongoDB Atlas charges`, with `or more` when a charge that always bills is not priced. */
export const monthlyCostLabel = (summary: PriceSummary) => {
  const vendors = [...new Set(summary.thirdParty.map(({ vendor }) => vendor))];
  return [
    `${formatMonthly(summary.fixed.monthlyUsd)}${summary.fixed.incomplete ? ' or more' : ''}`,
    ...(summary.usage.length ? ['pay-per-use costs'] : []),
    ...(vendors.length ? [`${vendors.join(' and ')} charges`] : [])
  ].join(' + ');
};

/** Price a configuration for display, or return nothing. */
export const estimateMonthlyCost = async (
  configYaml: string,
  region: string = DEFAULT_PRICING_REGION,
  estimate: (configYaml: string, region: string) => Promise<ConfigPriceEstimate | undefined> = estimateConfigYaml
): Promise<PriceEstimate | undefined> => {
  const priced = await estimate(configYaml, region).catch(() => undefined);
  if (!priced) return undefined;
  const { summary, estimate: products } = priced;
  const unpricedFixed = summary.unpriced
    .filter(({ alwaysBills }) => alwaysBills)
    .map(({ resourceName, reason }) => `${resourceName}: ${reason}`)
    .toSorted();
  // The page's breakdown of one resource: the amounts are the summary's, so they add up to `flatMonthly`.
  const fixedByResource = new Map<string, number>(
    summary.fixed.resources.map((fixed) => [fixed.resourceName, fixed.monthlyUsd])
  );
  const resourceUpTo: Record<string, number> = {};
  for (const { resourceName, upToMonthlyUsd } of summary.fixed.resources) {
    if (upToMonthlyUsd !== undefined) resourceUpTo[resourceName] = upToMonthlyUsd;
  }
  const fixedUnknown = new Set(
    summary.unpriced.filter(({ fixedCostUnknown }) => fixedCostUnknown).map(({ resourceName }) => resourceName)
  );
  const resourceFlat: Record<string, number> = {};
  const lines: Record<string, CostLine[]> = {};
  for (const name of Object.keys(products.resourcesBreakdown)) {
    const { priceInfo } = products.resourcesBreakdown[name]!;
    if (!fixedUnknown.has(name)) resourceFlat[name] = fixedByResource.get(name) ?? 0;
    lines[name] = priceInfo.costBreakdown.flatMap((item): CostLine[] =>
      item.unsupportedProduct === true
        ? []
        : [
            {
              name: item.name,
              priceModel: item.priceModel,
              ...(typeof item.pricePerMonth === 'number' ? { monthly: item.pricePerMonth } : {}),
              ...(typeof item.pricePerUnit === 'number' ? { rate: item.pricePerUnit } : {}),
              ...(typeof item.unit === 'string' ? { unit: item.unit } : {}),
              ...(typeof item.multiplier === 'number' ? { quantity: item.multiplier } : {})
            }
          ]
    );
  }
  const sleep = REGIONS_WITHOUT_DURABLE_FUNCTIONS.includes(region)
    ? undefined
    : stageSleepPrice({ config: parseYaml(configYaml), estimate: products, resourceFlat });
  return {
    monthly: monthlyCostLabel(summary),
    byResource: resourceCostLabels(summary),
    region,
    resourceFlat,
    ...(Object.keys(resourceUpTo).length ? { resourceUpTo } : {}),
    lines,
    flatMonthly: summary.fixed.monthlyUsd,
    ...(unpricedFixed.length ? { unpricedFixed } : {}),
    ...(sleep === undefined ? {} : { sleep })
  };
};

/**
 * What the configuration would cost asleep, with the plan and the prices a deploy uses. Containers, databases and the
 * rest stop together, so it is one price for the whole stage. A visit wakes only a web service the sleep stopped: a
 * request to a function never reaches the waker, and what that function connects to keeps running.
 */
const stageSleepPrice = ({
  config,
  estimate,
  resourceFlat
}: {
  config: StacktapeConfig;
  estimate: ConfigPriceEstimate['estimate'];
  resourceFlat: Record<string, number>;
}): StageSleepPrice | undefined => {
  if (stageSleepChoiceIn(config) === undefined) return undefined;
  const plan = planSleepOfConfig({ ...config, stackConfig: { ...config.stackConfig, sleep: SLEEP_WHEN_UNUSED } });
  if (plan === undefined || !plan.services.some((name) => config.resources[name]?.type === 'web-service')) {
    return undefined;
  }
  const stopping = stoppingKeysOf(plan);
  return {
    resourceFlat: Object.fromEntries(
      Object.entries(resourceFlat).map(([name, monthly]) => [
        name,
        stopping.has(name) ? Math.max(0, monthly - stoppedMonthlyUsdOf({ estimate, stopping: [name] })) : monthly
      ])
    ),
    savesMonthly: stoppedMonthlyUsdOf({ estimate, stopping }),
    databases: plan.databases.length
  };
};

/** `$23/mo`, or `$23.40/mo` when the cents matter. Rounded the way a person would read it. */
const formatMonthly = (amount: number): string => {
  if (amount >= 10) return `$${Math.round(amount)}/mo`;
  return `$${amount.toFixed(2).replace(/\.00$/, '')}/mo`;
};

/** The difference a choice makes to the fixed monthly cost, as a card would show it. */
export const formatMonthlyDelta = (delta: number): string => {
  if (Math.abs(delta) < 0.5) return 'Same price';
  return `${delta > 0 ? '+' : '-'}${formatMonthly(Math.abs(delta))}`;
};
