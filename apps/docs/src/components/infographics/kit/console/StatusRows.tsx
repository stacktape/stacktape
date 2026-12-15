import type { StatusTone } from '../types';
import './console.css';

type Row = {
  tone: StatusTone;
  /** What it is, in a word or two: `Still failing`, `Likely cause`. */
  title: string;
  text: string;
  /** Quiet text at the right end. */
  aside?: string;
  /** The button at the right end. */
  action?: string;
};

/**
 * The first panel of the Console's detail pages (an incident, an error, a trace, a synthetic test): what state it is in,
 * one answer a row, each with its dot, and the step to take at the right.
 */
export const StatusRows = ({ rows }: { rows: readonly Row[] }) => (
  <div className="cs-answers">
    {rows.map(({ tone, title, text, aside, action }) => (
      <div className="cs-answer" key={title}>
        <i className={`cs-dot cs-dot--${tone} brand-round`} />
        <p>
          <b className={tone === 'error' ? 'cs-tone--error' : undefined}>{title}</b> {text}
        </p>
        {aside && <small>{aside}</small>}
        {action && <span className="cs-answer__action">{action}</span>}
      </div>
    ))}
  </div>
);
