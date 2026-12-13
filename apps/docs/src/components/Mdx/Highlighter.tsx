import type { ReactNode } from 'react';

type Callout = { children?: ReactNode };
type Kind = 'info' | 'tip' | 'warning' | 'error';

const TITLES: Record<Kind, string> = { info: 'Note', tip: 'Tip', warning: 'Warning', error: 'Error' };

/**
 * The callout behind `<Info>`, `<Tip>`, `<Warning>` and `<Error>`: one shape for all four, a sheet under a hairline
 * with a small square in the kind's colour before its name.
 */
function Highlighter({ type, children }: Callout & { type: Kind }) {
  return (
    <aside className={`stp-callout stp-callout--${type}`}>
      <p className="stp-callout__title">{TITLES[type]}</p>
      <div className="stp-callout__body">{children}</div>
    </aside>
  );
}

export const Warning = (props: Callout) => <Highlighter type="warning" {...props} />;
export const Info = (props: Callout) => <Highlighter type="info" {...props} />;
export const Tip = (props: Callout) => <Highlighter type="tip" {...props} />;
export const ErrorCallout = (props: Callout) => <Highlighter type="error" {...props} />;
