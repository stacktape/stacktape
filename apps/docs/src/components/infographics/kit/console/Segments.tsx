import type { StatusTone } from '../types';
import './console.css';

type Item = { text: string; count?: number | string; countTone?: 'warn' | 'error'; dot?: StatusTone };
type Props = { items: ReadonlyArray<string | Item>; active: string };

/**
 * Segmented tabs: pieces of one strip of tape in a dark well, torn where they meet, the chosen one filled. The Console
 * uses them for a small choice (History or Live tail), for filters with counts, and for a project's stages.
 */
export const Segments = ({ items, active }: Props) => (
  <p className="cs-segments">
    {items
      .map((item): Item => (typeof item === 'string' ? { text: item } : item))
      .map(({ text, count, countTone, dot }) => (
        <span className={`cs-segments__tab${text === active ? ' cs-segments__tab--on' : ''}`} key={text}>
          {dot && <i className={`cs-dot cs-dot--${dot} brand-round`} />}
          {text}
          {count !== undefined && <small className={countTone && `cs-tone--${countTone}`}>{count}</small>}
        </span>
      ))}
  </p>
);
