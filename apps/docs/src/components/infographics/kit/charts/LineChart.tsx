import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { textWidth } from '../architecture/measure';
import { amount, percent, roundTicks, type SeriesColor, seriesColor } from './numbers';

export type Series = {
  name: string;
  /** Evenly spaced values, the first at the start of the axis and the last at its end. */
  values?: number[];
  /** Or points as `[x, y]`, for a line over a real scale such as requests a month. */
  points?: Array<[number, number]>;
  /** What the end of the line says under its name. Its last value when left out. */
  text?: string;
  /** Grey for the line the others are compared with. The chart's next colour when left out. */
  color?: SeriesColor;
  /** Changes in steps: instances, prices by tier. */
  step?: boolean;
  dashed?: boolean;
};

export type Mark = { at: number; label: string; tone?: 'teal' | 'quiet' | 'bad' };

export type LineChartProps = {
  /** One plain series, for a small chart beside other parts: `values` alone, with `start` and `end` under it. */
  values?: number[];
  /** With `values`: the index from which the line is teal. */
  from?: number;
  start?: string;
  end?: string;
  series?: Series[];
  /** Fill under the lines. On for one series and for stacked ones. */
  area?: boolean;
  /** Series add up: each one stands on the one before. They need the same number of `values`. */
  stacked?: boolean;
  /** The horizontal axis: where it runs to, and what stands under it. */
  x?: { from?: number; to: number; ticks: Array<{ at: number; label: string }>; title?: string };
  unit?: string;
  /** A dashed level, such as an alarm's threshold. */
  limit?: { value: number; label: string };
  /** Moments on the horizontal axis: a deploy, a crossing. */
  marks?: Mark[];
  max?: number;
  /** The plot's height in pixels. */
  height?: number;
  note?: string;
};

type Line = {
  name: string;
  text: string;
  color: SeriesColor;
  dashed?: boolean;
  points: Array<[number, number]>;
  floor: Array<[number, number]>;
};

const WIDTH = 1000;
const LABEL_HEIGHT = 34;

/** The width of a chart's stage on the narrowest phone the docs are checked on (360 px). */
const PHONE = 290;

/** The ticks whose labels fit beside each other in `width` pixels: the first, the last, and what has room between. */
const ticksThatFit = (ticks: Array<{ share: number; label: string }>, width: number) => {
  const boxes = ticks.map(({ share, label }) => {
    const size = textWidth(label, 12, 'normal');
    return { from: share * width - size * (share === 0 ? 0 : share === 1 ? 1 : 0.5), size };
  });
  const last = boxes.at(-1);
  let right = -Infinity;
  return boxes.map((box, index) => {
    const isLast = index === boxes.length - 1;
    const fits = isLast || (box.from >= right + 8 && box.from + box.size + 8 <= (last?.from ?? Infinity));
    if (fits) right = box.from + box.size;
    return fits;
  });
};

const withSteps = (points: Array<[number, number]>) =>
  points.flatMap((point, index): Array<[number, number]> =>
    index ? [[point[0], points[index - 1]![1]], point] : [point]
  );

/** Labels at the ends of the lines, pushed apart where two lines end close together. */
const spreadLabels = (ends: number[], height: number, gap: number) => {
  const order = ends.map((y, index) => ({ y, index })).toSorted((a, b) => a.y - b.y);
  for (let i = 1; i < order.length; i += 1) order[i]!.y = Math.max(order[i]!.y, order[i - 1]!.y + gap);
  const overflow = order.length ? order.at(-1)!.y - height : 0;
  if (overflow > 0) {
    for (let i = order.length - 1; i >= 0; i -= 1) {
      order[i]!.y = Math.min(order[i]!.y, i === order.length - 1 ? height : order[i + 1]!.y - gap);
    }
  }
  return ends.map((_, index) => order.find((entry) => entry.index === index)!.y);
};

const toLines = (series: Series[], unit: string | undefined, stacked: boolean, span: [number, number]): Line[] => {
  let colored = 0;
  let floor: number[] | undefined;
  return series.map((one) => {
    const raw: Array<[number, number]> =
      one.points ??
      one.values!.map((y, index) => [span[0] + (index / (one.values!.length - 1)) * (span[1] - span[0]), y]);
    const below = floor ?? raw.map(() => 0);
    const points = raw.map(([x, y], index): [number, number] => [x, stacked ? y + below[index]! : y]);
    const under = raw.map(([x], index): [number, number] => [x, below[index]!]);
    if (stacked) floor = points.map(([, y]) => y);
    const color = one.color ?? seriesColor(colored++);
    return {
      name: one.name,
      text: one.text ?? amount(raw.at(-1)![1], unit),
      color,
      dashed: one.dashed,
      points: one.step ? withSteps(points) : points,
      floor: under
    };
  });
};

export function LineChart(props: LineChartProps) {
  const { values, from, start, end, unit, limit, marks = [], note, stacked = false } = props;
  const plain = values !== undefined;
  const { height = plain ? 96 : 200 } = props;
  const series: Series[] = values
    ? [{ name: '', values, color: from === undefined ? 'grey' : 'teal' }]
    : (props.series ?? []);
  const { area = plain || stacked || series.length === 1 } = props;
  const length = values ? values.length - 1 : 1;
  const x = props.x ?? { to: length, ticks: [] };
  const span: [number, number] = [x.from ?? 0, x.to];
  const lines = toLines(series, unit, stacked, span);
  const largest = Math.max(...lines.flatMap((line) => line.points.map(([, y]) => y)), limit?.value ?? 0);
  const ticks = roundTicks(props.max ?? largest);
  const top = props.max ?? (plain ? largest * 1.15 : ticks.at(-1)!);
  const atX = (value: number) => (value - span[0]) / (span[1] - span[0]);
  const atY = (value: number) => 1 - value / top;
  const path = (points: Array<[number, number]>) =>
    points.map(([px, py]) => `${(atX(px) * WIDTH).toFixed(1)} ${(atY(py) * height).toFixed(1)}`).join(' L');
  const labelled = lines.filter((line) => line.name);
  const ends = labelled.map(
    (line) => atY(stacked ? (line.points.at(-1)![1] + line.floor.at(-1)![1]) / 2 : line.points.at(-1)![1]) * height
  );
  const labelsAt = spreadLabels(ends, height, LABEL_HEIGHT);
  const widest = Math.max(0, ...labelled.flatMap((line) => [line.name.length, line.text.length]));
  const plotEnd = labelled.length ? Math.max(4, widest * 0.46 + 1.25) : 0;
  const plotStart = plain ? 0 : Math.max(...ticks.map((tick) => amount(tick, unit).length)) * 0.46 + 0.625;
  const style = {
    '--plot-height': `${height}px`,
    '--plot-end': `${plotEnd}rem`,
    '--plot-start': `${plotStart}rem`
  } as CSSProperties;
  const onPhone = ticksThatFit(
    x.ticks.map(({ at, label }) => ({ share: atX(at), label })),
    PHONE - (plotStart + plotEnd) * 16
  );
  // The part of a plain line before its story starts is grey; the mask is a share of the width.
  const fromShare = from === undefined ? 0 : from / length;

  return (
    <div className={clsx('line', plain && 'line--plain')} style={style}>
      <div className="line__plot">
        {!plain &&
          ticks.map((tick) => (
            <p
              aria-hidden="true"
              className={clsx('line__grid', tick === 0 && 'line__grid--base')}
              key={tick}
              style={{ top: percent(atY(tick)) }}
            >
              <span>{amount(tick, unit)}</span>
            </p>
          ))}
        <svg aria-hidden="true" preserveAspectRatio="none" viewBox={`0 0 ${WIDTH} ${height}`}>
          {lines.map((line) => (
            <g className={`chart-${line.color}`} key={line.name}>
              {area && (
                <path
                  className={clsx('line__area', stacked && 'line__area--stacked')}
                  d={`M${path(line.points)} L${path(line.floor.toReversed())} Z`}
                />
              )}
              {fromShare > 0 ? (
                <>
                  <path className="line__line chart-grey" d={`M${path(line.points.slice(0, from! + 1))}`} />
                  <path className="line__line" d={`M${path(line.points.slice(from))}`} />
                </>
              ) : (
                <path className={clsx('line__line', line.dashed && 'line__line--dashed')} d={`M${path(line.points)}`} />
              )}
            </g>
          ))}
        </svg>
        {limit && (
          <p className="line__limit" style={{ top: percent(atY(limit.value)) }}>
            <span>{limit.label}</span>
          </p>
        )}
        {marks.map((mark) => (
          <p
            className={clsx(
              'line__mark',
              `line__mark--${mark.tone ?? 'quiet'}`,
              atX(mark.at) > 0.6 && 'line__mark--before'
            )}
            key={mark.label}
            style={{ left: percent(atX(mark.at)) }}
          >
            <span>{mark.label}</span>
          </p>
        ))}
        {lines.map((line) => (
          <i
            className={`line__end chart-${line.color}`}
            key={line.name}
            style={{ left: percent(atX(line.points.at(-1)![0])), top: percent(atY(line.points.at(-1)![1])) }}
          />
        ))}
        {labelled.map((line, index) => (
          <p className={`line__name chart-${line.color}`} key={line.name} style={{ top: labelsAt[index] }}>
            <b>{line.name}</b>
            <span>{line.text}</span>
          </p>
        ))}
      </div>
      {(start || end) && (
        <p className="line__ends">
          <span>{start}</span>
          <span>{end}</span>
        </p>
      )}
      {x.ticks.length > 0 && (
        <p className="line__axis">
          {x.ticks.map((tick, index) => (
            <span
              className={clsx(
                atX(tick.at) === 0 && 'line__tick--first',
                atX(tick.at) === 1 && 'line__tick--last',
                !onPhone[index] && 'line__tick--wide'
              )}
              key={tick.label}
              style={{ left: percent(atX(tick.at)) }}
            >
              {tick.label}
            </span>
          ))}
        </p>
      )}
      {x.title && <p className="line__title">{x.title}</p>}
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
