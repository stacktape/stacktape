import type { StacktapeConfig } from '@stacktape/config';
import { estimateWithSleep, sleepingDatabasesMonthlyUsd } from '@stacktape/cost/sleep-plan';
import { getCumulatedPriceInfoForStack, type StackPricingEstimate } from '@stacktape/pricing/estimator';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import { summarizeEstimate, type PriceSummary } from '@stacktape/pricing/summary';
import type { LoadedPriceSnapshot } from './snapshot';

/**
 * `estimate`: the configuration as if it never slept, which `stacktape cost` compares with what is deployed and
 * `stage status` prices what keeps billing from. `summary`: what people see, with the configuration's `sleep`
 * (`estimateWithSleep`). `sleepingDatabases`: what each database the sleep stops costs a month while it runs, which
 * the deploy names next to `sleep.keepAwake`.
 */
export type ConfigPriceEstimate = {
  estimate: StackPricingEstimate;
  summary: PriceSummary;
  sleepingDatabases?: { resourceName: string; monthlyUsd: number }[];
  /** Only when asked for (`suggestSleep`): what the stage would cost with the suggested awake hours. */
  sleepSuggestion?: SleepSuggestion;
};

/**
 * The awake hours a deploy suggests to a non-production stage without `sleep`: the docs' example, 08:00 to 19:00, in
 * UTC because the deploy does not know the team's time zone. Without `days`, Monday to Friday.
 */
export const SUGGESTED_AWAKE_HOURS = { timezone: 'UTC', from: '08:00', to: '19:00' } as const;
/** The deploy suggests sleep only when it would lower the fixed cost by at least this much a month. */
export const SLEEP_SUGGESTION_MINIMUM_SAVING_USD = 10;

/** The fixed monthly cost of a stage as it is and with `SUGGESTED_AWAKE_HOURS`. */
export type SleepSuggestion = { alwaysAwakeMonthlyUsd: number; asleepMonthlyUsd: number };

/**
 * Prices `SUGGESTED_AWAKE_HOURS` on a config without `sleep`, with the same rule as a config that has them
 * (`estimateWithSleep`). Undefined when the config has its own `sleep` (`sleep: false` too), or sleep would save less
 * than `SLEEP_SUGGESTION_MINIMUM_SAVING_USD`.
 */
export const priceSuggestedSleep = ({
  config,
  estimate,
  region,
  pricesAsOf
}: {
  config: StacktapeConfig;
  estimate: StackPricingEstimate;
  region: string;
  pricesAsOf: string;
}): SleepSuggestion | undefined => {
  if (config.stackConfig?.sleep !== undefined) return undefined;
  const asleep = estimateWithSleep({
    config: { ...config, stackConfig: { ...config.stackConfig, sleep: { awakeHours: SUGGESTED_AWAKE_HOURS } } },
    estimate
  });
  if (asleep?.sleep.kind !== 'schedule') return undefined;
  const alwaysAwakeMonthlyUsd = summarizeEstimate({ estimate, region, pricesAsOf }).fixed.monthlyUsd;
  const asleepMonthlyUsd = summarizeEstimate({ estimate: asleep.estimate, region, pricesAsOf }).fixed.monthlyUsd;
  return alwaysAwakeMonthlyUsd - asleepMonthlyUsd >= SLEEP_SUGGESTION_MINIMUM_SAVING_USD
    ? { alwaysAwakeMonthlyUsd, asleepMonthlyUsd }
    : undefined;
};

/** Prices a configuration locally, from the loaded snapshot. Nothing leaves the machine. */
export const estimateConfigPrice = async ({
  config,
  region,
  prices,
  sharedNetwork,
  ioOptimizedDatabases,
  suggestSleep = false
}: {
  config: StacktapeConfig;
  region: string;
  prices: LoadedPriceSnapshot;
  sharedNetwork?: boolean;
  ioOptimizedDatabases?: readonly string[];
  /** Also price `SUGGESTED_AWAKE_HOURS` for a config without `sleep` (`sleepSuggestion`). */
  suggestSleep?: boolean;
}): Promise<ConfigPriceEstimate> => {
  const estimate = await getCumulatedPriceInfoForStack({
    stackConfig: { ...config, resources: config.resources ?? {} },
    region,
    sharedNetwork,
    ioOptimizedDatabases,
    priceSource: createSnapshotPriceSource(prices.snapshot)
  });
  const pricesAsOf = prices.snapshot.createdAt;
  const asleep = estimateWithSleep({ config, estimate });
  const sleepingDatabases = sleepingDatabasesMonthlyUsd({ config, estimate });
  if (!asleep) {
    const sleepSuggestion = suggestSleep ? priceSuggestedSleep({ config, estimate, region, pricesAsOf }) : undefined;
    return {
      estimate,
      summary: summarizeEstimate({ estimate, region, pricesAsOf }),
      sleepingDatabases,
      ...(sleepSuggestion && { sleepSuggestion })
    };
  }
  const summary = summarizeEstimate({ estimate: asleep.estimate, region, pricesAsOf });
  if (asleep.sleep.kind === 'unscheduled') {
    return { estimate, summary: { ...summary, sleep: asleep.sleep }, sleepingDatabases };
  }
  const { asleepHours, per, minimum } = asleep.sleep;
  const alwaysAwakeMonthlyUsd = summarizeEstimate({ estimate, region, pricesAsOf }).fixed.monthlyUsd;
  return {
    estimate,
    summary: { ...summary, sleep: { kind: 'schedule', asleepHours, per, minimum, alwaysAwakeMonthlyUsd } },
    sleepingDatabases
  };
};
