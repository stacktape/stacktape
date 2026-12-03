import { collectAllPrices, refreshPricingTable as refreshPricingTableInternal } from './internal/pricing';
import { createPriceSnapshot, type PriceSnapshot } from './snapshot';

/**
 * The Console's daily price loader: refreshes the price table and returns the same prices as a validated snapshot.
 * The prices are validated before anything is written: a partial set throws `InvalidPriceSnapshotError` and leaves the
 * table and the published file as they were. Publish the returned snapshot; never one from a failed refresh.
 */
export const refreshPricingTable = async (
  options: { dynamoDbTableName: string },
  dependencies?: Parameters<typeof refreshPricingTableInternal>[0]['dependencies']
): Promise<PriceSnapshot> => {
  const createdAt = new Date();
  return refreshPricingTableInternal({
    ...options,
    ...(dependencies ? { dependencies } : {}),
    validate: (products) => createPriceSnapshot({ products, createdAt })
  });
};

/** The same snapshot built from AWS's public price files alone, with no table. Used for the copy bundled with the CLI. */
export const buildPriceSnapshot = async ({
  now = () => new Date()
}: { now?: () => Date } = {}): Promise<PriceSnapshot> =>
  createPriceSnapshot({ products: await collectAllPrices(), createdAt: now() });
