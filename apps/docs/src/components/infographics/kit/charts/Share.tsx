import clsx from 'clsx';
import { amount, seriesColor } from './numbers';

export type SharePart = {
  name: string;
  detail?: string;
  value: number;
  text?: string;
  /** What is left over ("Other"), in grey. */
  rest?: boolean;
};

export type ShareProps = {
  parts: SharePart[];
  unit?: string;
  /** What the parts add up to, in large type: "$832.60 a month". */
  total?: string;
  note?: string;
};

export function Share({ parts, unit, total, note }: ShareProps) {
  const sum = parts.reduce((all, part) => all + part.value, 0);
  const colors = parts.map((part, index) => (part.rest ? 'grey' : seriesColor(index)));
  return (
    <div className="share">
      {total && <p className="share__total">{total}</p>}
      <div aria-hidden="true" className="share__bar">
        {parts.map((part, index) => (
          <i className={`chart-${colors[index]}`} key={part.name} style={{ flexGrow: part.value }} />
        ))}
      </div>
      <ul className={clsx('share__parts', parts.length < 4 && `share__parts--${parts.length}`)}>
        {parts.map((part, index) => (
          <li className={`chart-${colors[index]}`} key={part.name}>
            <i />
            <b>{part.name}</b>
            <strong>{part.text ?? amount(part.value, unit)}</strong>
            <span>
              {Math.round((part.value / sum) * 100)}%{part.detail && ` · ${part.detail}`}
            </span>
          </li>
        ))}
      </ul>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
