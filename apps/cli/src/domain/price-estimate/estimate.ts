import type { StacktapeConfig } from '@stacktape/config';
import { getCumulatedPriceInfoForStack, type StackPricingEstimate } from '@stacktape/pricing/estimator';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import { summarizeEstimate, type PriceSummary } from '@stacktape/pricing/summary';
import type { LoadedPriceSnapshot } from './snapshot';

export type ConfigPriceEstimate = { estimate: StackPricingEstimate; summary: PriceSummary };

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
  return { estimate, summary: summarizeEstimate({ estimate, region, pricesAsOf: prices.snapshot.createdAt }) };
};
