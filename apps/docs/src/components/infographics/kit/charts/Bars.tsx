import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { drawingId } from '../id';
import { amount, roundTicks, seriesColor } from './numbers';

export type Bar = {
  label: string;
  /** A quieter line under the label. */
  detail?: string;
  /** The label is a name from the config. */
  mono?: boolean;
  /** A resource type, drawn as the object the diagrams draw. */
  type?: string;
  /** How long the bar is. For a stacked bar, leave it out and give `parts`. */
  value?: number;
  /** What the bar says at its end. The value with the chart's unit when left out. */
  text?: string;
  /** The smallest and the largest of the runs behind a median. */
  range?: [number, number];
  /** One value per name in the chart's `series`. */
  parts?: number[];
  /** The bar the picture is about. */
  on?: boolean;
};

export type BarGroup = { name: string; detail?: string; bars: Bar[] };

export type BarsProps = {
  bars?: Bar[];
  groups?: BarGroup[];
  /** The names of a stacked bar's parts, in the order of `parts`. */
  series?: string[];
  /** `s`, `$`, `GB`, `%`. Goes into the values and the axis. */
  unit?: string;
  /** Draw the axis with its ticks. On by default from four bars up, where reading across gets hard. */
  axis?: boolean;
  note?: string;
};

const total = ({ value, parts }: Bar) => value ?? parts?.reduce((sum, part) => sum + part, 0) ?? 0;
const reach = (bar: Bar) => Math.max(total(bar), bar.range?.[1] ?? 0);
/** A share of the axis, as a plain number: the CSS multiplies the room for bars by it. */
const share = (value: number) => Number(value.toFixed(4));
const size = (value: number) => ({ '--share': share(value) }) as CSSProperties;

const Range = ({ range: [from, to], top }: { range: [number, number]; top: number }) => (
  <i className="bars__range" style={{ '--from': share(from / top), '--to': share(to / top) } as CSSProperties} />
);

const BarRow = ({ bar, top, unit, id }: { bar: Bar; top: number; unit?: string; id: string }) => (
  <div className={clsx('bars__row', bar.on && 'bars__row--on')}>
    <p className="bars__label">
      {bar.type && (
        <ResourceSolid className="bars__solid" id={`${id}-${bar.label}`} resourceType={bar.type} size={40} />
      )}
      <span>
        <b className={clsx(bar.mono && 'bars__mono')}>{bar.label}</b>
        {bar.detail && <small>{bar.detail}</small>}
      </span>
    </p>
    <div className="bars__track">
      <div className="bars__bar" style={size(total(bar) / top)}>
        {bar.parts ? (
          bar.parts.map((part, index) =>
            part > 0 ? (
              <i
                className={`bars__part chart-${seriesColor(index)}`}
                key={seriesColor(index)}
                style={{ flexGrow: part }}
              />
            ) : null
          )
        ) : (
          <i className="bars__part" />
        )}
      </div>
      {bar.range && <Range range={bar.range} top={top} />}
      <b className="bars__value" style={size(reach(bar) / top)}>
        {bar.text ?? amount(total(bar), unit)}
      </b>
    </div>
  </div>
);

export function Bars({ bars, groups, series, unit, axis, note }: BarsProps) {
  const all: BarGroup[] = groups ?? [{ name: '', bars: bars ?? [] }];
  const flat = all.flatMap((group) => group.bars);
  const id = drawingId('bars', all);
  const largest = Math.max(...flat.map(reach));
  const withAxis = axis ?? flat.length > 3;
  const ticks = roundTicks(largest);
  // Without an axis nothing says where the scale ends, so the longest bar may take the whole width.
  const top = withAxis ? Math.max(ticks.at(-1)!, largest) : largest;
  const widest = Math.max(...flat.map((bar) => (bar.text ?? amount(total(bar), unit)).length));
  return (
    <div className="bars" style={{ '--bars-value': `${Math.max(3, widest * 0.56 + 0.8)}rem` } as CSSProperties}>
      {series && (
        <p className="chart-legend">
          {series.map((name, index) => (
            <span key={name}>
              <i className={`chart-${seriesColor(index)}`} />
              {name}
            </span>
          ))}
        </p>
      )}
      <div className="bars__plot">
        {withAxis && (
          <div aria-hidden="true" className="bars__axis">
            {ticks.map((tick) => (
              <span key={tick} style={size(tick / top)}>
                <small>{amount(tick, unit)}</small>
              </span>
            ))}
          </div>
        )}
        {all.map((group) => (
          <div className="bars__group" key={group.name}>
            {group.name && (
              <p className="bars__name">
                <b>{group.name}</b>
                {group.detail && <span>{group.detail}</span>}
              </p>
            )}
            {group.bars.map((bar) => (
              <BarRow bar={bar} id={id} key={bar.label} top={top} unit={unit} />
            ))}
          </div>
        ))}
      </div>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
