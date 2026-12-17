import clsx from 'clsx';
import type { CSSProperties } from 'react';

export type Limit = {
  name: string;
  /** The limit itself, in large type: "15", "10". */
  value: string;
  /** Its unit, beside it: "min", "GB". */
  unit?: string;
  /** What the reader should know about it, in a few words: "Default 20 seconds". */
  detail?: string;
  /** Where the default stands between the smallest and the largest, as a share of one. */
  set?: number;
  on?: boolean;
};

export type LimitsProps = { limits: Limit[]; note?: string };

const TICKS = 20;

export function Limits({ limits, note }: LimitsProps) {
  return (
    <div className="limits">
      <ul className={`limits__list limits__list--${Math.min(limits.length, 4)}`}>
        {limits.map(({ name, value, unit, detail, set, on }) => (
          <li className={clsx(on && 'limits__on')} key={name}>
            <b>{name}</b>
            <p>
              {value}
              {unit && <small>{unit}</small>}
            </p>
            <i aria-hidden="true" className="limits__gauge" style={{ '--set': set ?? 0 } as CSSProperties}>
              {Array.from({ length: TICKS }, (_, tick) => (
                <i className={clsx((tick + 0.5) / TICKS <= (set ?? 0) && 'limits__lit')} key={tick} />
              ))}
            </i>
            {detail && <span>{detail}</span>}
          </li>
        ))}
      </ul>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
