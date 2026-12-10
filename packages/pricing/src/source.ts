import type { PricingInfo } from './catalog';
import type { PriceSnapshot } from './snapshot';

/**
 * Where the estimator and the cost rules get prices from. A product that has no price is absent from the result; the
 * call does not throw for an unknown name.
 */
export type PriceSource = {
  getPrices: (productNames: string[]) => Promise<PricingInfo>;
};

/** Prices from a snapshot already in memory, such as the bundled one (`@stacktape/pricing/bundled`). No I/O. */
export const createSnapshotPriceSource = (snapshot: Pick<PriceSnapshot, 'products'>): PriceSource => ({
  getPrices: async (productNames) =>
    Object.fromEntries(
      Array.from(new Set(productNames)).flatMap((productName) =>
        snapshot.products[productName] ? [[productName, snapshot.products[productName]]] : []
      )
    )
});
