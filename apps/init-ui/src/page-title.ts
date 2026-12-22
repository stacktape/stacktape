import workingIcon from './assets/logo-icon.svg';
import liveIcon from './assets/logo-icon-live.svg';
import { clock } from './deploy-model';
import type { Screen } from './navigation';
import type { WizardState } from './session';

/**
 * The browser tab's title: where the run is, then the project. It is what someone sees who went elsewhere while the
 * analysis or the deploy works, so it names the state rather than the product.
 */
export const documentTitle = ({
  state,
  screen,
  isStopped,
  now
}: {
  state: WizardState | undefined;
  screen: Screen | undefined;
  isStopped: boolean;
  now: number;
}): string => {
  if (state === undefined || screen === undefined) return 'Stacktape';
  const startedAt = Date.parse(state.deployment?.startedAt ?? '');
  const deploying = Number.isNaN(startedAt) ? 'Deploying' : `Deploying ${clock(Math.max(0, now - startedAt))}`;
  const words: Record<Screen, string> = {
    start: 'Start',
    analyze: 'Analyzing',
    'analyze-failed': 'Analysis failed',
    empty: 'No app found',
    review: 'Review',
    deploy: 'Deploy',
    deploying,
    live: 'Live',
    failed: 'Deploy failed'
  };
  // A finished deploy stays what it is without the CLI; everything else is at a standstill.
  const isOver = screen === 'live' || screen === 'failed';
  return `${isStopped && !isOver ? 'Stopped' : words[screen]} · ${state.projectName}`;
};

/** The tab's icon: the logo while the wizard works, a check once the app is live, so the tab says so from afar. */
export const tabIcon = (screen: Screen | undefined): string => (screen === 'live' ? liveIcon : workingIcon);
