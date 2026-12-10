/**
 * The calculator's scale: the Free limit and the eleven Flexible bands as twelve cells of one width, and the slider's
 * stops, five to a cell. The slider's handle therefore always stands over the cell whose rate applies. The page renders
 * from this file on the server and the calculator's script reads it in the browser.
 */
import { billFor, dollars, FLEXIBLE_BANDS, FREE_LIMIT } from './fee';

export const STOPS_PER_CELL = 5;

const fifths = (from: number, to: number) => [1, 2, 3, 4, 5].map((step) => from + ((to - from) * step) / 5);

/** The spends the slider stops at, a row to a cell. The first two cells and the last have their own round stops. */
export const STOPS = [
  [0, 50, 100, 150, 200],
  [300, 400, 500, 750, 1_000],
  ...FLEXIBLE_BANDS.slice(1, -1).map((band, index) => fifths(FLEXIBLE_BANDS[index]!.upTo, band.upTo)),
  [30_000, 35_000, 40_000, 45_000, 50_000]
].flat();

/** A bound in the room a cell has: $200, $1k, $7.5k. */
const short = (amount: number) => (amount < 1_000 ? dollars(amount) : `$${amount / 1_000}k`);

/**
 * The cells of the scale, in order: what each charges and the spend it reaches up to. `label` says the same in full,
 * for assistive technology.
 */
export const CELLS = [
  { rate: 'Free', bound: `≤ ${short(FREE_LIMIT)}`, label: `Up to ${dollars(FREE_LIMIT)}: the Free plan, no fee` },
  ...FLEXIBLE_BANDS.map((band, index) => ({
    rate: `${band.rate}%`,
    bound: Number.isFinite(band.upTo) ? `≤ ${short(band.upTo)}` : `> ${short(FLEXIBLE_BANDS[index - 1]!.upTo)}`,
    label: `${band.label}: ${band.rate}%`
  }))
];

/** The cell a month's spend falls in: 0 is the Free plan, then the bands. */
export const cellIndex = (spend: number) => billFor(spend).band + 1;

/** The stop nearest to a spend among the stops of the spend's own cell. */
export const stopIndex = (spend: number) => {
  const first = cellIndex(spend) * STOPS_PER_CELL;
  let nearest = first;
  for (let stop = first; stop < first + STOPS_PER_CELL; stop++) {
    if (Math.abs(STOPS[stop]! - spend) < Math.abs(STOPS[nearest]! - spend)) nearest = stop;
  }
  return nearest;
};

/** The words of the bill at a month's spend. `freeRate` names the Free plan in the rate's place. */
export const billWords = (spend: number, freeRate: string) => {
  const bill = billFor(spend);
  const band = FLEXIBLE_BANDS[bill.band];
  return {
    plan: bill.plan,
    spend: dollars(bill.spend),
    band: band ? band.label.replace(/^./, (letter) => letter.toLowerCase()) : freeRate,
    rate: `${bill.rate}%`,
    fee: dollars(bill.fee),
    total: dollars(bill.total)
  };
};
