import { BiChevronLeft } from 'react-icons/bi';
import type { CSSProperties } from 'react';

export type PathStepId = 'analyze' | 'review' | 'deploy' | 'live';
export type PathStepStatus = 'pending' | 'current' | 'working' | 'done' | 'failed';
export type PathStep = {
  id: PathStepId;
  title: string;
  /** How far the run has got with it, whichever step the page shows. */
  status: PathStepStatus;
  /** Opens the step: one that was reached and is not the one on the page. Makes the stop a button. */
  onSelect?: (() => void) | undefined;
};

const STATUS_WORDS: Record<PathStepStatus, string> = {
  pending: '',
  current: '',
  working: ', in progress',
  done: ', done',
  failed: ', stopped here'
};

/**
 * The four steps in the header, as a timeline track: one 2 px line through four stops, the label under each.
 *
 * The line is filled in the brand colour up to the stop the run has reached. The stop the page shows is an outlined
 * circle with a dot and a soft ring, also when the run has gone past it; the one the run is on is then outlined alone.
 * Both slide when they move. Done stops are filled with a check, upcoming ones are outlined in the border colour, and
 * every stop that can be opened is a button. Once the app is live every stop is done and the line is filled to its end.
 * On a phone the track is smaller, only the shown stop has its label, and an arrow opens the step before it.
 */
export function StepPath({ steps, shown }: { steps: readonly PathStep[]; shown: number }) {
  const upcoming = steps.findIndex((step) => step.status === 'pending');
  const reached = (upcoming === -1 ? steps.length : upcoming) - 1;
  const track = {
    '--w-track-count': steps.length,
    '--w-track-at': shown,
    '--w-track-reached': reached
  } as CSSProperties;
  const isComplete = steps.every((step) => step.status === 'done');
  const before = steps.slice(0, shown).findLast((step) => step.onSelect !== undefined);

  return (
    <div className="w-path">
      {before !== undefined && (
        <button
          aria-label={`Back to ${before.title}`}
          className="w-path-back"
          onClick={before.onSelect}
          title={`Back to ${before.title}`}
          type="button"
        >
          <BiChevronLeft aria-hidden size={22} />
        </button>
      )}
      <nav
        aria-label="Progress"
        className={`w-track${steps[shown]?.status === 'failed' ? ' is-failed' : ''}${isComplete ? ' is-complete' : ''}`}
        style={track}
      >
        <span aria-hidden className="w-track-rail" />
        <span aria-hidden className="w-track-fill" />
        <span aria-hidden className="w-track-ring" />
        <ol className="w-track-stops">
          {steps.map((step, index) => {
            // A finished step that is looked at again is marked as the one on the page; Live, the last, stays checked.
            const isLookedBackAt = index === shown && step.status === 'done' && index < steps.length - 1;
            const look = isLookedBackAt ? 'current' : step.status;
            const content = (
              <>
                <span aria-hidden className="w-stop-dot">
                  {look === 'done' && (
                    <svg viewBox="0 0 12 12">
                      <path d="M2.5 6.2l2.3 2.3 4.7-5" />
                    </svg>
                  )}
                </span>
                <span className="w-stop-label">{step.title}</span>
                <span className="sr-only">{STATUS_WORDS[step.status]}</span>
              </>
            );
            const className = `w-stop is-${look}${index === shown ? ' is-shown' : ''}`;
            return (
              <li aria-current={index === shown ? 'step' : undefined} key={step.id}>
                {step.onSelect === undefined ? (
                  <span className={className}>{content}</span>
                ) : (
                  <button className={className} onClick={step.onSelect} title={`Open ${step.title}`} type="button">
                    {content}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}
