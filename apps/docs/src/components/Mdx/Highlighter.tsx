import type { ReactNode } from 'react';
import { Alert, type AlertTone } from '@stacktape/ui-react/alert';
import { BiBulb, BiError, BiErrorCircle, BiInfoCircle } from 'react-icons/bi';

type Callout = { children?: ReactNode };
type Kind = 'info' | 'tip' | 'warning' | 'error';

const KINDS: Record<Kind, { title: string; tone: AlertTone; icon: ReactNode }> = {
  info: { title: 'Note', tone: 'info', icon: <BiInfoCircle aria-hidden size={18} /> },
  tip: { title: 'Tip', tone: 'success', icon: <BiBulb aria-hidden size={18} /> },
  warning: { title: 'Warning', tone: 'warning', icon: <BiError aria-hidden size={18} /> },
  error: { title: 'Error', tone: 'danger', icon: <BiErrorCircle aria-hidden size={18} /> }
};

/**
 * The callout behind `<Info>`, `<Tip>`, `<Warning>` and `<Error>`: the Console's notice (`@stacktape/ui-react`
 * `Alert`), its icon at the size of the text.
 */
function Highlighter({ type, children }: Callout & { type: Kind }) {
  const { title, tone, icon } = KINDS[type];
  return (
    <Alert className="stp-callout" icon={icon} title={title} tone={tone}>
      {children}
    </Alert>
  );
}

export const Warning = (props: Callout) => <Highlighter type="warning" {...props} />;
export const Info = (props: Callout) => <Highlighter type="info" {...props} />;
export const Tip = (props: Callout) => <Highlighter type="tip" {...props} />;
export const ErrorCallout = (props: Callout) => <Highlighter type="error" {...props} />;
