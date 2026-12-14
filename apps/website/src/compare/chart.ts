import { billFor, FLEXIBLE_BANDS, FREE_LIMIT } from '../pricing/fee.ts';

/**
 * The cost chart's numbers: the Console's fee along a month's AWS bill as a step line, and where it meets a
 * competitor's flat fee. The fee comes from `billFor`, the function the pricing page and billing use, so the chart can
 * never disagree with them.
 */

/** The corners of the Console's fee line from $0 to `maxSpend`: flat at $0, then one straight piece per rate band. */
export const feeLine = (maxSpend: number) => {
  const corners: { spend: number; fee: number }[] = [
    { spend: 0, fee: 0 },
    { spend: FREE_LIMIT, fee: 0 }
  ];
  let from = FREE_LIMIT;
  for (const { upTo } of FLEXIBLE_BANDS) {
    if (from >= maxSpend) break;
    const to = Math.min(upTo, maxSpend);
    // A band starts a cent above the bound before it, which belongs to the band below.
    corners.push({ spend: from, fee: billFor(from + 0.01).fee }, { spend: to, fee: billFor(to).fee });
    from = to;
  }
  return corners;
};

/**
 * The AWS bill at which the Console's fee first reaches a flat fee: below it the Console costs less. `null` when the
 * flat fee is never reached within `maxSpend`.
 */
export const crossover = (flatFee: number, maxSpend: number) => {
  const corners = feeLine(maxSpend);
  for (let index = 1; index < corners.length; index += 1) {
    const [a, b] = [corners[index - 1]!, corners[index]!];
    if (a.fee < flatFee && b.fee >= flatFee) {
      return a.spend === b.spend ? a.spend : a.spend + ((flatFee - a.fee) / (b.fee - a.fee)) * (b.spend - a.spend);
    }
  }
  return null;
};
