import { collectAllPrices, refreshPricingTable as refreshPricingTableInternal } from './internal/pricing';
import { createPriceSnapshot, type PriceSnapshot } from './snapshot';

/**
 * The Console's daily price loader: refreshes the price table and returns the same prices as a validated snapshot. It
 * exists only after every offer was downloaded and written, and it throws `InvalidPriceSnapshotError` for a partial
 * set of prices. Publish that snapshot; never one from a failed refresh.
 */
export const refreshPricingTable = async (options: {
  dynamoDbTableName: string;
  downloadDirectory: string;
}): Promise<PriceSnapshot> =>
  createPriceSnapshot({ products: await refreshPricingTableInternal(options), createdAt: new Date() });

/** The same snapshot built from AWS's public price files alone, with no table. Used for the copy bundled with the CLI. */
export const buildPriceSnapshot = async ({
  downloadDirectory,
  now = () => new Date()
}: {
  downloadDirectory: string;
  now?: () => Date;
}): Promise<PriceSnapshot> =>
  createPriceSnapshot({ products: await collectAllPrices({ downloadDirectory }), createdAt: now() });
