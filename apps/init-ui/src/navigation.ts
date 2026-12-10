import { useCallback, useEffect, useRef, useState } from 'react';
import type { PathStep, PathStepStatus } from './components/StepPath';
import type { WizardState } from './session';

/**
 * The steps a person can be on. Each is an entry in the browser's history, named in the address's hash, so Back,
 * Forward and a reload behave as on any site. `run` is the deploy's progress and what came of it.
 */
export type Step = 'analyze' | 'review' | 'deploy' | 'run';

const STEPS: readonly Step[] = ['analyze', 'review', 'deploy', 'run'];

const hasProposal = (state: WizardState): boolean =>
  state.phase !== 'analysing' && Object.keys(state.composition?.resources ?? {}).length > 0;

const isDeploying = (state: WizardState): boolean =>
  state.deployment?.status === 'running' || state.deployment?.status === 'repairing';

/** The furthest step this session has reached: where a page opens when its address names none. */
export const furthestStep = (state: WizardState): Step =>
  !hasProposal(state)
    ? 'analyze'
    : state.deployment !== undefined
      ? 'run'
      : state.configFile !== undefined
        ? 'deploy'
        : 'review';

/** The step that can be shown when `wanted` is asked for. */
export const allowedStep = (state: WizardState, wanted: Step): Step => {
  if (!hasProposal(state)) return 'analyze';
  switch (wanted) {
    // Another analysis replaces the proposal, which is not possible once something was deployed from it.
    case 'analyze':
      return state.deployment === undefined ? 'analyze' : 'review';
    case 'deploy':
      return isDeploying(state) || state.deployment?.status === 'succeeded' ? 'run' : 'deploy';
    case 'run':
      return state.deployment === undefined ? furthestStep(state) : 'run';
    default:
      return 'review';
  }
};

/**
 * The step an address asks for, as a reload or Back and Forward see it. Deploy opens only with a saved file: saving
 * is a click on Continue, never a side effect of going forward.
 */
export const stepFromAddress = (state: WizardState, hash: string): Step => {
  const named = STEPS.find((step) => hash === `#${step}`) ?? furthestStep(state);
  const step = allowedStep(state, named);
  return step === 'deploy' && state.configFile === undefined ? 'review' : step;
};

export type Screen =
  | 'start'
  | 'analyze'
  | 'analyze-failed'
  | 'empty'
  | 'review'
  | 'deploy'
  | 'deploying'
  | 'live'
  | 'failed';

/** What a step shows: the analysis step alone is a screen of its own for each thing that can happen on it. */
export const screenFor = (state: WizardState, step: Step): Screen => {
  if (state.phase === 'analysing') return 'analyze';
  if (step === 'review' || step === 'deploy') return step;
  if (step === 'run') {
    const status = state.deployment?.status;
    return status === 'succeeded' ? 'live' : status === 'failed' ? 'failed' : 'deploying';
  }
  if (state.phase === 'failed') return 'analyze-failed';
  return state.phase === 'reviewing' && Object.keys(state.composition?.resources ?? {}).length === 0
    ? 'empty'
    : 'start';
};

/** The header's stop a step belongs to: Analyze, Review, Deploy, Live. */
const stopOf = (state: WizardState, step: Step): number =>
  step === 'run' ? (state.deployment?.status === 'succeeded' ? 3 : 2) : STEPS.indexOf(step);

/**
 * The header's four stops. The line is filled up to where the run is, the ring is on the step the page shows, and every
 * step that can be opened is a button. `onSelect` absent: the CLI has stopped, so there is nothing to open.
 */
export const pathFor = (
  state: WizardState,
  step: Step,
  onSelect: ((step: Step) => void) | undefined,
  /** The analysis's result is still being told: the page is on Analyze until it ends. */
  isRevealing = false
): { stops: PathStep[]; shown: number } => {
  const shown = isRevealing ? 0 : stopOf(state, step);
  const reached = isRevealing ? 0 : Math.max(shown, stopOf(state, furthestStep(state)));
  const deployed = state.deployment?.status;
  const status: PathStepStatus =
    isRevealing || state.phase === 'analysing' || (reached === 2 && isDeploying(state))
      ? 'working'
      : (reached === 0 && state.phase === 'failed') || (reached === 2 && deployed === 'failed')
        ? 'failed'
        : deployed === 'succeeded'
          ? 'done'
          : 'current';
  // Deploy's stop opens its progress once it has started, and nothing once the app is live (Live says what it did).
  const targets: ReadonlyArray<Step | undefined> = [
    deployed === undefined ? 'analyze' : undefined,
    'review',
    deployed === undefined ? 'deploy' : deployed === 'succeeded' ? undefined : 'run',
    'run'
  ];
  const stops = (['analyze', 'review', 'deploy', 'live'] as const).map((id, index): PathStep => {
    const target = targets[index];
    const canOpen = onSelect !== undefined && index !== shown && index <= reached && target !== undefined;
    return {
      id,
      title: { analyze: 'Analyze', review: 'Review', deploy: 'Deploy', live: 'Live' }[id],
      status: index < reached ? 'done' : index === reached ? status : 'pending',
      onSelect: canOpen ? () => onSelect(target) : undefined
    };
  });
  return { stops, shown };
};

/**
 * How the address follows the page: a step reached by going on is a new entry in the history, so Back returns from it.
 * A deploy's progress takes the place of the Deploy step, and a step that stopped being possible leaves no entry.
 */
export const addressChange = (hash: string, step: Step): 'none' | 'push' | 'replace' => {
  const from = STEPS.findIndex((candidate) => hash === `#${candidate}`);
  const to = STEPS.indexOf(step);
  if (from === to) return 'none';
  return from !== -1 && to > from && !(STEPS[from] === 'deploy' && step === 'run') ? 'push' : 'replace';
};

export type Navigation = {
  step: Step | undefined;
  /** Opens a step as a new entry in the browser's history. */
  go: (step: Step) => void;
  /** The session has answered: the page opens on the step its address names, or on the furthest one. */
  open: (state: WizardState) => void;
};

/** The step on the page, kept in step with the browser's history and with what the session allows. */
export function useNavigation(state: WizardState | undefined): Navigation {
  const [wanted, setWanted] = useState<Step>('analyze');
  const current = useRef(state);
  current.current = state;

  // What the session does moves the page too: an analysis that ends opens Review, a deploy that starts its progress.
  // While rendering, not after: the scan becomes Review in place, with no other screen in between.
  const phase = state?.phase;
  const status = state?.deployment?.status;
  const [last, setLast] = useState({ phase, status });
  if (last.phase !== phase || last.status !== status) {
    setLast({ phase, status });
    if (last.phase === 'analysing' && phase === 'reviewing') setWanted('review');
    if (last.phase !== undefined && status === 'running') setWanted('run');
  }

  const step = state === undefined ? undefined : allowedStep(state, wanted);
  useEffect(() => {
    if (step === undefined) return;
    const change = addressChange(window.location.hash, step);
    if (change === 'push') window.history.pushState(null, '', `#${step}`);
    else if (change === 'replace') window.history.replaceState(null, '', `#${step}`);
  }, [step]);

  const go = useCallback((next: Step) => {
    setWanted(next);
    if (window.location.hash !== `#${next}`) window.history.pushState(null, '', `#${next}`);
  }, []);
  const open = useCallback((opened: WizardState) => setWanted(stepFromAddress(opened, window.location.hash)), []);

  useEffect(() => {
    // Every step starts at its top (`App`), which the browser's own memory of scroll positions would fight.
    window.history.scrollRestoration = 'manual';
    const onAddress = () => {
      const now = current.current;
      if (now === undefined) return;
      const next = stepFromAddress(now, window.location.hash);
      setWanted(next);
      // Also how the one-time token of a link opened twice in this tab leaves the address.
      if (window.location.hash !== `#${next}`) window.history.replaceState(null, '', `#${next}`);
    };
    window.addEventListener('popstate', onAddress);
    return () => window.removeEventListener('popstate', onAddress);
  }, []);

  return { step, go, open };
}
