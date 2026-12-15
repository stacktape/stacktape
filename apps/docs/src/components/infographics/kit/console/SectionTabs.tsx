import type { ReactNode } from 'react';
import './console.css';

type Props = { tabs: ReadonlyArray<string | { text: string; count: number }>; active: string; children?: ReactNode };

/** The tabs under a page's title: plain words, the open one underlined. The content is what stands at the right end. */
export const SectionTabs = ({ tabs, active, children }: Props) => (
  <div className="cs-tabs">
    <p className="cs-tabs__list">
      {tabs
        .map((tab) => (typeof tab === 'string' ? { text: tab, count: undefined } : tab))
        .map(({ text, count }) => (
          <span className={text === active ? 'cs-tabs__on' : undefined} key={text}>
            {text}
            {count !== undefined && <small>{count}</small>}
          </span>
        ))}
    </p>
    {children}
  </div>
);
