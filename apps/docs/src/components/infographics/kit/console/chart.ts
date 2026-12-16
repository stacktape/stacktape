/** An area chart's line and fill in a box of `width` by `height`, with room for the line's own thickness. */
export const areaPaths = (
  values: number[],
  {
    width,
    height,
    max = Math.max(...values),
    min = 0
  }: {
    width: number;
    height: number;
    max?: number;
    min?: number;
  }
) => {
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = height - 1 - ((value - min) / (max - min || 1)) * (height - 3);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const line = `M${points.join('L')}`;
  return { line, area: `${line}V${height}H0Z` };
};
