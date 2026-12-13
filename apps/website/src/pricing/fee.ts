/**
 * What the Console costs for a month's managed AWS spend. The pricing page's plan cards, calculator and worked
 * examples all compute here, on the server and in the browser.
 */

/** The Free plan covers a month's managed AWS spend up to and including this amount. */
export const FREE_LIMIT = 200;

/**
 * Flexible: one rate for the whole month's managed AWS spend, picked by how large that spend is. Each band includes
 * its upper bound. A copy of `FEE_BANDS` in packages/console-api/src/billing.ts, which billing charges by; change both
 * together.
 */
export const FLEXIBLE_BANDS = [
  { label: 'Up to $1,000', upTo: 1_000, rate: 29 },
  { label: 'Over $1,000, up to $2,000', upTo: 2_000, rate: 28 },
  { label: 'Over $2,000, up to $3,000', upTo: 3_000, rate: 27 },
  { label: 'Over $3,000, up to $4,000', upTo: 4_000, rate: 26 },
  { label: 'Over $4,000, up to $5,000', upTo: 5_000, rate: 25 },
  { label: 'Over $5,000, up to $7,500', upTo: 7_500, rate: 24 },
  { label: 'Over $7,500, up to $10,000', upTo: 10_000, rate: 23 },
  { label: 'Over $10,000, up to $15,000', upTo: 15_000, rate: 22 },
  { label: 'Over $15,000, up to $20,000', upTo: 20_000, rate: 21 },
  { label: 'Over $20,000, up to $25,000', upTo: 25_000, rate: 20 },
  { label: 'Over $25,000', upTo: Number.POSITIVE_INFINITY, rate: 19 }
] as const;

/** The index in `FLEXIBLE_BANDS` of the band a month's spend falls in. */
export const bandIndex = (spend: number) => {
  const index = FLEXIBLE_BANDS.findIndex((band) => spend <= band.upTo);
  return index < 0 ? FLEXIBLE_BANDS.length - 1 : index;
};

/** The Flexible fee for a month's managed AWS spend, rounded to cents as billing rounds it. */
export const flexibleFee = (spend: number) => Math.round(spend * FLEXIBLE_BANDS[bandIndex(spend)]!.rate) / 100;

export type Bill = {
  /** The plan the month falls under: Free while the spend is within the Free limit. */
  plan: 'Free' | 'Flexible';
  /** The band of `FLEXIBLE_BANDS` whose rate applies, or -1 on the Free plan. */
  band: number;
  spend: number;
  /** The rate as a percentage; 0 on the Free plan. */
  rate: number;
  fee: number;
  /** The month's AWS spend and the Stacktape fee together. */
  total: number;
};

/** The month's bill at a managed AWS spend: no fee within the Free limit, the Flexible fee above it. */
export const billFor = (spend: number): Bill => {
  if (spend <= FREE_LIMIT) return { plan: 'Free', band: -1, spend, rate: 0, fee: 0, total: spend };
  const band = bandIndex(spend);
  const fee = flexibleFee(spend);
  return {
    plan: 'Flexible',
    band,
    spend,
    rate: FLEXIBLE_BANDS[band]!.rate,
    fee,
    total: Math.round((spend + fee) * 100) / 100
  };
};

/** Dollars with cents only where there are any: $810, $72.50. */
export const dollars = (amount: number) =>
  `$${amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;
