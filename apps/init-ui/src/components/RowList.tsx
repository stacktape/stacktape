import { Button } from '@stacktape/ui-react/button';
import { useId, useState, type ReactNode } from 'react';
import { BiCheck, BiChevronRight } from 'react-icons/bi';
import { Expand } from './Expand';

/**
 * One row of the list under the live app: an icon, what it is and why in one line each, its action at the right, and
 * anything that belongs to it (a sign-in, the secrets a pipeline needs) underneath.
 *
 * The rows sit in one raised panel, separated by hairlines, and all look the same, so the page reads as one short list.
 * A row with a `label` is also a named region, for the steps a test or a screen reader looks for by name.
 */
export function Row({
  icon,
  title,
  description,
  action,
  label,
  isDone = false,
  isNeeded = false,
  children
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** A button or link, aligned to the row's first line. */
  action?: ReactNode;
  label?: string;
  /** It is set up: the icon's square shows a check instead. */
  isDone?: boolean;
  /** The app may not work without it: the icon takes the warning colour. */
  isNeeded?: boolean;
  children?: ReactNode;
}) {
  const content = (
    <>
      <div className="w-next-head">
        <div>
          <h3>{title}</h3>
          {description !== undefined && <p>{description}</p>}
        </div>
        {action}
      </div>
      {children !== undefined && children !== null && children !== false && (
        <div className="w-next-body">{children}</div>
      )}
    </>
  );
  return (
    <li className="w-next-row">
      <span aria-hidden className={`w-next-icon${isDone ? ' is-done' : isNeeded ? ' is-needed' : ''}`}>
        {isDone ? <BiCheck size={18} /> : icon}
      </span>
      {label === undefined ? (
        <div className="min-w-0">{content}</div>
      ) : (
        <section aria-label={label} className="min-w-0">
          {content}
        </section>
      )}
    </li>
  );
}

/** A row whose action opens what to do (commands to run) under it. Closed until it is pressed. */
export function OpeningRow({
  openLabel,
  children,
  ...row
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  isNeeded?: boolean;
  /** What the button opens: "Show commands". */
  openLabel: string;
  children: ReactNode;
}) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  return (
    <Row
      {...row}
      action={
        <Button
          aria-controls={id}
          aria-expanded={isOpen}
          icon={<BiChevronRight aria-hidden className="w-chevron" size={16} />}
          iconPosition="end"
          onClick={() => setOpen(!isOpen)}
          variant="secondary"
        >
          {openLabel}
        </Button>
      }
      label={row.title}
    >
      <Expand id={id} isOpen={isOpen}>
        <div className="w-next-opened">{children}</div>
      </Expand>
    </Row>
  );
}
