import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { drawingId } from '../id';
import { percent } from './numbers';

export type Span = {
  from: number;
  to: number;
  /** What the span says. It stands inside when there is room, after it when there is not. */
  text?: string;
  /**
   * `on` is what the picture is about, `off` everything else, `wait` time in which nothing runs, `bad` a failure,
   * `event` a short moment.
   */
  tone?: 'on' | 'off' | 'wait' | 'bad' | 'event';
};

export type TimelineRow = {
  label: string;
  detail?: string;
  mono?: boolean;
  /** A resource type, drawn as the object the diagrams draw. */
  type?: string;
  spans: Span[];
};

export type TimelineProps = {
  rows: TimelineRow[];
  /** The length of the scale, in its own unit: 24 for a day's hours. */
  scale: number;
  ticks?: Array<{ at: number; label: string }>;
  /** Vertical lines across every row: a deploy, the moment traffic moves. */
  marks?: Array<{ at: number; label: string; tone?: 'teal' | 'quiet' }>;
  note?: string;
};

/** The narrowest plot a timeline has in the reading column, to decide whether a text fits in its span. */
const PLOT = 560;
/** The same on a phone, where a text without room is left out: the row's label has to be enough. */
const PHONE_PLOT = 300;
const textWidth = (text: string) => text.length * 6.6 + 18;

const SpanBox = ({ span, scale, next }: { span: Span; scale: number; next: number }) => {
  const { from, to, text, tone = 'on' } = span;
  const share = (to - from) / scale;
  const inside = !text || textWidth(text) <= share * PLOT;
  const before = !inside && ((next - to) / scale) * PLOT < textWidth(text!);
  const room = inside ? share : Math.max(next - to, from) / scale;
  const tight = textWidth(text ?? '') > room * PHONE_PLOT;
  return (
    <i
      className={clsx('time__span', `time__span--${tone}`)}
      style={{ left: percent(from / scale), width: percent(share) }}
    >
      {text && (
        <span className={clsx(!inside && 'time__out', before && 'time__out--before', tight && 'time__tight')}>
          {text}
        </span>
      )}
    </i>
  );
};

const NONE: never[] = [];

export function Timeline({ rows, scale, ticks = NONE, marks = NONE, note }: TimelineProps) {
  const id = drawingId('time', rows);
  const longest = Math.max(
    ...rows.map((row) => Math.max(row.label.length * (row.mono ? 1.1 : 1), (row.detail?.length ?? 0) * 0.92))
  );
  const withSolid = rows.some((row) => row.type);
  const style = {
    '--time-name': `${Math.min(13, Math.max(2.25, longest * 0.47 + 0.25)) + (withSolid ? 3 : 0)}rem`
  } as CSSProperties;
  return (
    <div className={clsx('time', withSolid && 'time--tall')} style={style}>
      <div className={clsx('time__body', marks.length > 0 && 'time__body--marks')}>
        <div aria-hidden="true" className="time__over">
          {ticks.map((tick) => (
            <span
              className={clsx(
                'time__tick',
                tick.at === 0 && 'time__tick--first',
                tick.at === scale && 'time__tick--last'
              )}
              key={tick.at}
              style={{ left: percent(tick.at / scale) }}
            >
              <small>{tick.label}</small>
            </span>
          ))}
        </div>
        {rows.map((row) => (
          <div className="time__row" key={row.label}>
            <p className="time__label">
              {row.type && <ResourceSolid id={`${id}-${row.label}`} resourceType={row.type} size={40} />}
              <span>
                <b className={clsx(row.mono && 'time__mono')}>{row.label}</b>
                {row.detail && <small>{row.detail}</small>}
              </span>
            </p>
            <div className="time__track">
              {row.spans.map((span, index) => (
                <SpanBox key={span.from} next={row.spans[index + 1]?.from ?? scale} scale={scale} span={span} />
              ))}
            </div>
          </div>
        ))}
        <div className="time__over time__over--front">
          {marks.map((mark) => (
            <p
              className={clsx(
                'time__mark',
                `time__mark--${mark.tone ?? 'teal'}`,
                mark.at / scale > 0.6 && 'time__mark--before'
              )}
              key={mark.label}
              style={{ left: percent(mark.at / scale) }}
            >
              <span>{mark.label}</span>
            </p>
          ))}
        </div>
      </div>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
