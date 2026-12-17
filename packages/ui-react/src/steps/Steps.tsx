import type { ComponentProps, ReactNode } from 'react';
import { Spinner } from '../spinner/Spinner.js';

/** What a step that runs is doing. A step of instructions has no state: it shows its number. */
export type StepState = 'waiting' | 'running' | 'done' | 'failed';

const STATE_TEXT: Record<StepState, string> = {
  waiting: 'Not started',
  running: 'In progress',
  done: 'Done',
  failed: 'Failed'
};

const classes = (...values: Array<string | false | undefined>) => values.filter(Boolean).join(' ');

/**
 * The mark of one step, a piece of tape: its number in a list of instructions, or how far it is in something that
 * runs. In a `Steps` list the stylesheet counts, so `number` is only for a mark that stands elsewhere (a heading).
 * `size="small"` is the sign alone, for rows inside a step. Decorative: the row says its state in words.
 */
export function StepMark({
  state,
  number,
  size = 'medium',
  className
}: {
  state?: StepState;
  number?: number;
  size?: 'small' | 'medium';
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={classes('stp-ui-step-mark', size === 'small' && 'stp-ui-step-mark--small', className)}
      data-state={state}
    >
      {state === 'running' ? (
        <Spinner />
      ) : state === 'done' || state === 'failed' ? (
        <svg fill="none" viewBox="0 0 16 16">
          <path d={state === 'done' ? 'M3.5 8.5 6.5 11.5 12.5 4.5' : 'M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5'} />
        </svg>
      ) : (
        number
      )}
    </span>
  );
}

/** Steps in order, joined by a line: instructions (numbered), or the stages of something that runs (with states). */
export function Steps({ className, ...props }: ComponentProps<'ol'>) {
  return <ol {...props} className={classes('stp-ui-steps', className)} />;
}

/**
 * One step. `title` is its line beside the mark and `children` what there is to say or do. A host whose title line is
 * a control (a button that opens the step) passes it as `head` instead, with its own `StepMark`.
 *
 * The documentation writes the same markup at build time (`apps/docs/src/utils/rehype-lists.ts`).
 */
export function Step({
  title,
  head,
  state,
  children,
  className,
  ...props
}: Omit<ComponentProps<'li'>, 'title'> & { title?: ReactNode; head?: ReactNode; state?: StepState }) {
  return (
    <li {...props} className={classes('stp-ui-step', className)} data-state={state}>
      {head ?? (
        <>
          <StepMark {...(state && { state })} />
          {title !== undefined && (
            <p className="stp-ui-step__title">
              {title}
              {state && <span className="stp-ui-step__state"> ({STATE_TEXT[state]})</span>}
            </p>
          )}
        </>
      )}
      {children !== undefined && children !== null && <div className="stp-ui-step__body">{children}</div>}
    </li>
  );
}
