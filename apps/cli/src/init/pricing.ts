/**
 * What the composed configuration would cost per month.
 *
 * Cost is the third thing a developer worries about, after "will this break what I have" and "will
 * I lose my data", and it is one we can estimate when regional prices are available. The configuration is priced on
 * this machine from AWS's public list prices (downloaded once, or the copy bundled with the CLI), so `init` works for
 * someone who has never signed up and nothing about their project leaves the machine.
 *
 * Three rules, because the first price download can be a network call in the middle of an offline-first flow:
 *
 * - **It never blocks.** The price arrives after the review screen has already rendered.
 * - **It never fails the run.** No network, unreadable prices: the price is absent and
 *   nothing else changes. An estimate is worth having and not worth stopping for.
 * - **It is recomputed when the configuration changes.** Changing a decision changes the resources,
 *   and a stale price next to a new resource list is worse than no price.
 */

import type { StacktapeConfig } from '@stacktape/config';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { estimateConfigPrice } from '@domain-services/price-estimate/estimate';
import { loadPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import { parseYaml } from '@utils/yaml';

/**
 * A priced configuration, ready to display.
 *
 * Formatted here rather than in the browser on purpose. The terminal presentation needs the same
 * strings, and a currency formatter copied into two apps is a currency formatter that will disagree
 * with itself. Nothing downstream does arithmetic on these.
 */
export type PriceEstimate = {
  /** Fixed monthly base plus a usage-cost label, or an incomplete-estimate label. */
  monthly: string;
  /** Per-resource monthly cost, keyed by the name in the configuration. */
  byResource: Record<string, string>;
  /** The region it was priced for, since prices differ and the user has not chosen one yet. */
  region: string;
  /** The fixed monthly part as a number, for comparing two estimates. Absent when incomplete. */
  flatMonthly?: number;
  /**
   * What each other answer to an infrastructure choice would change, keyed by choice and then
   * by answer: `+$15/mo`, `-$4/mo`, or `Same price`. Only for answers that could be priced.
   */
  options?: Record<string, Record<string, string>>;
};

/**
 * The region a price is quoted for before the user picks one.
 *
 * Prices differ by region, so quoting a number without saying where it applies would be the same
 * class of mistake as the invented figures this replaced. This one is stated in the interface.
 */
export const DEFAULT_PRICING_REGION = 'eu-west-1';

/** The per-resource label for a resource the estimator has no price for. */
export const PRICE_UNAVAILABLE = 'Price unavailable';

/**
 * The estimator's breakdown of a rendered configuration, priced locally, or nothing when it cannot be priced.
 *
 * Takes the rendered YAML rather than the composition, so the price describes the file the user is about to write,
 * not an in-memory object that might serialise differently.
 */
export const estimateConfigYaml = async (
  configYaml: string,
  region: string = DEFAULT_PRICING_REGION
): Promise<StackPricingEstimate | undefined> => {
  try {
    const config = parseYaml(configYaml.trim()) as StacktapeConfig | null;
    if (!config || typeof config !== 'object') return undefined;
    return (await estimateConfigPrice({ config, region, prices: await loadPriceSnapshot() })).estimate;
  } catch {
    // Unparsable YAML or unreadable prices. All the same answer here.
    return undefined;
  }
};

/** Price a configuration for display, or return nothing. */
export const estimateMonthlyCost = async (
  configYaml: string,
  region: string = DEFAULT_PRICING_REGION,
  estimate: (configYaml: string, region: string) => Promise<StackPricingEstimate | undefined> = estimateConfigYaml
): Promise<PriceEstimate | undefined> => {
  const costs: StackPricingEstimate | undefined = await estimate(configYaml, region).catch(() => undefined);
  if (!costs) return undefined;

  const byResource: Record<string, string> = {};
  for (const [name, info] of Object.entries(costs.resourcesBreakdown)) {
    const total = info.priceInfo.totalMonthlyFlat;
    const hasUsageCosts = info.priceInfo.costBreakdown.some(({ priceModel }) => priceModel === 'pay-per-use');
    byResource[name] =
      info.priceInfo.incomplete !== false
        ? PRICE_UNAVAILABLE
        : total === 0 && hasUsageCosts
          ? 'pay-per-use'
          : formatMonthly(total ?? 0);
  }
  // Resources the estimator cannot price (a CDK construct, a type it does not know) are named, not left out.
  for (const name of costs.unpricedResources) byResource[name] = PRICE_UNAVAILABLE;

  const hasUsageCosts = Object.values(costs.resourcesBreakdown).some(({ priceInfo }) =>
    priceInfo.costBreakdown.some(({ priceModel }) => priceModel === 'pay-per-use')
  );
  return {
    monthly:
      costs.incomplete !== false
        ? 'Estimate incomplete'
        : `${formatMonthly(costs.flatMonthlyCost)}${hasUsageCosts ? ' + pay-per-use costs' : ''}`,
    byResource,
    region,
    ...(costs.incomplete !== false ? {} : { flatMonthly: costs.flatMonthlyCost })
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
