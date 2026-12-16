const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const cents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** `12`, `$12`, `12 s`, `12%`: a number with its unit the way the docs write it. */
export const amount = (value: number, unit = '') => {
  const text = number.format(value);
  if (unit === '$') return `$${Number.isInteger(value) ? text : cents.format(value)}`;
  return unit === '%' || !unit ? `${text}${unit}` : `${text} ${unit}`;
};

/** A position on the page as a share of its track. */
export const percent = (share: number) => `${Number((share * 100).toFixed(3))}%`;

/** Round steps from zero that cover `largest`: 0, 20, 40, 60, 80. The last one ends the axis. */
export const roundTicks = (largest: number, count = 4): number[] => {
  const rough = largest / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  // 2.5 would count half containers; from 25 up it is round enough.
  // Counts stay whole: 2.5 is a round step for money or seconds in tens, not for containers.
  const step = (power === 1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10])
    .map((factor) => factor * power)
    .find((candidate) => candidate >= rough * 0.999)!;
  const steps = Math.ceil(largest / step - 0.001);
  return Array.from({ length: steps + 1 }, (_, index) => Number((index * step).toPrecision(12)));
};

/** The colours of a chart's series, in this order. Checked for colour-blind readers on the kit's panels. */
export const SERIES = ['teal', 'orange', 'blue', 'pink'] as const;

export type SeriesColor = (typeof SERIES)[number] | 'grey';

export const seriesColor = (index: number): SeriesColor => {
  const color = SERIES[index];
  if (!color) throw new Error('A chart takes up to four series: put the smallest together as "Other".');
  return color;
};
