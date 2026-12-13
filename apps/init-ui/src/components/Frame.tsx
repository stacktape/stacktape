import { IconButton } from '@stacktape/ui-react/icon-button';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import type { ReactNode } from 'react';
import { BiX } from 'react-icons/bi';
import icon from '../assets/logo-icon.svg';
import logo from '../assets/logo.svg';
import { cli } from '../deploy-commands';
import type { ConnectionState } from '../session';
import { StepBoundary } from './StepBoundary';
import { StepPath, type PathStep } from './StepPath';

export type Layout = 'start' | 'form' | 'workspace';

const CONNECTION_WORDS: Record<ConnectionState, string> = {
  connected: 'Running in your terminal',
  reconnecting: 'Reconnecting…',
  stopped: 'stacktape init stopped'
};

/** What is the same on every step: the header with the step track, the page under it, and what lies over both. */
export function Frame({
  path,
  projectName,
  stage,
  repositoryPath,
  connection,
  isStopSaid = false,
  isFrozen = false,
  layout,
  page,
  notice,
  bar,
  children
}: {
  path?: { stops: PathStep[]; shown: number } | undefined;
  projectName?: string;
  /** The stage being deployed, or that was: which of the app's copies this page is about. */
  stage?: string | undefined;
  repositoryPath?: string | undefined;
  connection?: ConnectionState | undefined;
  /** The page says itself that the CLI has stopped, so the header does not say it again. */
  isStopSaid?: boolean;
  /** The CLI has stopped: what the page shows can be read and nothing on it works or moves. */
  isFrozen?: boolean;
  layout: Layout;
  /** Names what is on the page, so a page that failed to draw is tried again when another one opens. */
  page?: string;
  /** Something the last click could not do. */
  notice?: { text: string; onDismiss: () => void } | undefined;
  /** Takes the place of the page's own bottom bar. */
  bar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <header className={`w-top${connection === 'stopped' ? ' is-stopped' : ''}`}>
        <div className="w-top-inner">
          <div className="w-brand">
            <img alt="Stacktape" className="w-brand-logo" src={logo} />
            <img alt="Stacktape" className="w-brand-icon" src={icon} />
            {projectName !== undefined && (
              <span className="w-brand-place">
                <span className="w-brand-project" title={repositoryPath ?? projectName}>
                  {projectName}
                </span>
                {stage !== undefined && <span className="w-brand-stage">{stage}</span>}
              </span>
            )}
          </div>
          {path !== undefined ? <StepPath shown={path.shown} steps={path.stops} /> : <span />}
          {connection === undefined || (connection === 'stopped' && isStopSaid) ? (
            <span />
          ) : (
            <Tooltip
              content={
                <>
                  This page is served by <code>{cli('init')}</code> in your terminal. Keep it running until you&apos;re
                  done.
                </>
              }
              disabled={connection !== 'connected'}
              placement="bottom"
            >
              <span className={`w-top-side is-${connection}`}>
                <span aria-hidden className="w-top-dot" />
                {CONNECTION_WORDS[connection]}
              </span>
            </Tooltip>
          )}
        </div>
      </header>
      {/* One element per layout: a step that changes the layout replaces the page rather than moving it. */}
      <main className={`w-main is-${layout}${isFrozen ? ' is-frozen' : ''}`} inert={isFrozen} key={layout}>
        <StepBoundary key={page}>{children}</StepBoundary>
      </main>
      {notice !== undefined && (
        <div className="w-notice" role="alert">
          <p>{notice.text}</p>
          <IconButton
            icon={<BiX aria-hidden size={18} />}
            label="Dismiss"
            onClick={notice.onDismiss}
            size={28}
            variant="plain"
          />
        </div>
      )}
      {bar}
      {/* Where the help of `InfoTip` opens. */}
      <div className="w-help" />
    </>
  );
}

/**
 * The bottom bar once the CLI has stopped: what that means for the step on the page, and the way to go on. It lies over
 * the step's own bar, whose button no longer works.
 */
export function StoppedBar({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <div className="w-bar w-stopped" aria-live="polite">
      <div className="w-bar-inner">
        <p className="w-stopped-text">
          <strong>stacktape init has stopped.</strong> {text}
        </p>
        <div className="w-stopped-action">{children}</div>
      </div>
    </div>
  );
}
