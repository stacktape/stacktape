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
};

/** Prices a configuration locally, from the loaded snapshot. Nothing leaves the machine. */
export const estimateConfigPrice = async ({
  config,
  region,
  prices,
  sharedNetwork,
  ioOptimizedDatabases
}: {
  config: StacktapeConfig;
  region: string;
  prices: LoadedPriceSnapshot;
  sharedNetwork?: boolean;
  ioOptimizedDatabases?: readonly string[];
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
  if (!asleep) return { estimate, summary: summarizeEstimate({ estimate, region, pricesAsOf }), sleepingDatabases };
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
