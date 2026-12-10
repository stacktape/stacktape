import type { ReactNode } from 'react';
import { Expand } from '../../components/Expand';
import { StatusIcon, type CheckStatus } from '../../components/StatusIcon';

/**
 * Where a part of the Deploy step stands: done, waiting for the customer, being checked, stopped, or waiting for an
 * earlier part. The mark says it; only a stopped or waiting part says it in words too.
 */
export type SectionState = 'ready' | 'todo' | 'waiting' | 'checking' | 'blocked' | 'note';

const ICON: Record<SectionState, CheckStatus> = {
  ready: 'ok',
  todo: 'todo',
  waiting: 'locked',
  checking: 'busy',
  blocked: 'error',
  note: 'warn'
};

/**
 * One part of the Deploy step: its mark and title, then a line that sums it up or its controls. One that opens and
 * closes does it from a "Change" beside the title; the whole title row works too.
 */
export function Section({
  id,
  title,
  label,
  state,
  stateWords,
  summary,
  isOpen,
  onToggle,
  children
}: {
  id: string;
  title: ReactNode;
  /** The title in plain words, for the name of the "Change" button. */
  label: string;
  state: SectionState;
  /** Beside the title, for a part that is stopped or waiting. */
  stateWords?: string | undefined;
  /** One line for a closed part: what it is set to. */
  summary?: ReactNode;
  isOpen: boolean;
  /** Absent: the part cannot be closed or opened from here. */
  onToggle?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <li className={`w-check is-${state}${isOpen ? ' is-open' : ''}`} id={`deploy-${id}`}>
      <div className="w-check-head">
        <StatusIcon status={ICON[state]} />
        <h2 className="w-check-title">
          {title}
          {stateWords !== undefined && <span className={`w-state is-${state}`}>{stateWords}</span>}
        </h2>
        {onToggle !== undefined && (
          <span className="w-check-aside">
            <button
              aria-controls={`deploy-${id}-content`}
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Close' : 'Change'}: ${label}`}
              className="w-link w-small w-check-change"
              onClick={onToggle}
              type="button"
            >
              {isOpen ? 'Close' : 'Change'}
            </button>
          </span>
        )}
      </div>
      <div className="w-check-body">
        {summary !== undefined && <Expand isOpen={!isOpen}>{summary}</Expand>}
        {children !== undefined && (
          <Expand id={`deploy-${id}-content`} isOpen={isOpen}>
            <div className="w-check-content">{children}</div>
          </Expand>
        )}
      </div>
    </li>
  );
}
