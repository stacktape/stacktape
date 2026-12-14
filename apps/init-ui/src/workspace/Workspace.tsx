import type { SettingChange } from '@stacktape/config-inference/compose/resource-settings';
import { Button } from '@stacktape/ui-react/button';
import { Tabs } from '@stacktape/ui-react/tabs';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionBar, BarPrice, MonthlyPrice } from '../components/ActionBar';
import { loadDiagram } from '../components/lazy-diagram';
import { ConfigPanel, EditedDot, type ConfigView } from '../editor/ConfigPanel';
import { useConfigDraft } from '../editor/use-config-draft';
import { resourceOrder } from '../part-names';
import type { ConfigTextEdit, RepositoryTree, Session, WizardState } from '../session';
import { ReviewBill, ReviewPicture, ReviewRegion, ReviewTotal, type ReviewFocus } from '../steps/ReviewStep';
import { billOrder } from '../steps/review-costs';
import { filenameFor, monthlySuffix, splitMonthly, summarise } from '../steps/review-model';
import { useNow } from '../steps/run/use-now';
import { buildTree } from './file-tree';
import { revealPlan, storiesOf, type RevealPlan } from './resource-story';
import { isOverdue, scanTime } from './scan-activity';
import { TreeWindow } from './TreeWindow';
import { useMediaQuery } from './use-media-query';
import './workspace.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;
type Phase = 'scan' | 'reveal' | 'review';

/** The width at which the two panes stack (`.ws` in `workspace.css`). */
const STACKED = '(max-width: 1020px)';
/** Between two resources the scan found at once, so each is seen to arrive. */
const FOUND_MS = 320;
/** How long the resources wait for the prices that order them. */
const READY_MS = 800;
/** The last resource found, before the files give way to the rest of the bill. */
const REST_MS = 260;
/** How long that takes (`.rv-files` and `.rv-bill[data-scan='leaving']` in `review.css`). */
const LEAVE_MS = 420;
/** The bill's lower edge, or the picture's place, as it comes to rest after that: slow at both ends. */
const SETTLE = { duration: 560, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' };

const NO_RESOURCES: Resources = {};
const NO_PRICES: Record<string, number> = {};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Analyze and Review as one screen, so the page never jumps between them.
 *
 * The analysis happens in Review's own frame, so the page never changes when it ends. One head row spans both panes:
 * the project is being read and for how long, then what the app is. On the left is the bill (`ReviewBill`): each
 * resource joins it when it is found, with its price, over the project's file tree (`TreeWindow`), which shows that the
 * project is being read. On the right is the picture (`ReviewPicture`): each resource is drawn when it is found, where
 * it will stay. When the analysis is over, the resources it added join one at a time, lit in the list and in the
 * picture, over the tree standing still. Then the tree fades out, and the region, the choices and the total come in.
 *
 * The reveal plays once, for the page that watched the analysis: a reload lands on Review directly, and so does
 * anyone who prefers reduced motion.
 */
export function Workspace({
  state,
  session,
  busy,
  isLocked,
  isStopped,
  format,
  openAtLine,
  onFormatChange,
  onSetting,
  onDecision,
  onRegion,
  onConfigText,
  onContinue,
  onReturn,
  onRevealing,
  onStop,
  onWithoutAgent
}: {
  state: WizardState;
  session: Session;
  busy: string | undefined;
  /** Disconnected from the CLI, or deployed: nothing can be changed. */
  isLocked: boolean;
  /** The CLI has stopped: the analysis is not going on. */
  isStopped: boolean;
  format: 'yaml' | 'typescript';
  /** Review opens on the file, at this line: where a failed deploy says to look. */
  openAtLine: number | undefined;
  onFormatChange: (format: 'yaml' | 'typescript') => void;
  onSetting: (change: SettingChange) => void;
  onDecision: (id: string, value: string) => void;
  onRegion: (region: string) => void;
  /** Resolves once the CLI has the text. */
  onConfigText: (edit: ConfigTextEdit) => Promise<unknown>;
  onContinue: () => void;
  /** Back to the deploy that runs or has finished, when this is a look back at what was deployed. */
  onReturn?: (() => void) | undefined;
  /** The reveal is playing: the step navigation still says Analyze. */
  onRevealing: (isRevealing: boolean) => void;
  /** Stop the analysis that runs. */
  onStop: () => void;
  /** Stop waiting for the coding agent, and analyze without it. */
  onWithoutAgent: () => void;
}) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const stacked = useMediaQuery(STACKED);
  const stackedRef = useRef(stacked);
  stackedRef.current = stacked;
  // Nothing to hover with: a tap on a key opens its docs.
  const isTouch = useMediaQuery('(hover: none), (max-width: 760px)');

  // ── Phase ───────────────────────────────────────────────────────────────────────────────────────
  const watchedAnalysis = useRef(state.phase === 'analysing');
  if (state.phase === 'analysing') watchedAnalysis.current = true;
  const [revealDone, setRevealDone] = useState(false);
  const plan = useRef<RevealPlan | undefined>(undefined);
  /** Stopped by the user: what comes back is the proposal the project already had, which was told before. */
  const wasStopped = useRef(false);
  if (
    state.phase === 'reviewing' &&
    watchedAnalysis.current &&
    !wasStopped.current &&
    plan.current === undefined &&
    !revealDone
  ) {
    plan.current = revealPlan(state);
  }
  const phase: Phase =
    state.phase === 'analysing'
      ? 'scan'
      : watchedAnalysis.current && !revealDone && !reducedMotion && plan.current !== undefined
        ? 'reveal'
        : 'review';
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  /** The review arrived through the reveal, so it enters with motion rather than just being there. */
  const [arrived, setArrived] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    onRevealing(phase === 'reveal');
  }, [phase, onRevealing]);
  useEffect(() => {
    void loadDiagram();
  }, []);

  // ── The project's file tree, while it is read ───────────────────────────────────────────────────
  const [listing, setListing] = useState<RepositoryTree | undefined>(undefined);
  /** Read once, for the scan and the reveal that follows it; a page that opens on Review never draws the tree. */
  const needsTree = useRef(phase !== 'review');
  useEffect(() => {
    if (!needsTree.current) return;
    let isCurrent = true;
    void (async () => {
      // Without the listing the tree still has the files the analysis opened.
      const tree = await session.readTree().catch((): RepositoryTree => ({ files: [], truncated: false }));
      if (isCurrent) setListing(tree);
    })();
    return () => {
      isCurrent = false;
    };
  }, [session]);
  const opened = useMemo(
    () =>
      listing?.files.length === 0
        ? state.timeline.flatMap((entry) =>
            entry.kind === 'tool' && entry.label.startsWith('read_file ')
              ? [entry.label.slice('read_file '.length)]
              : []
          )
        : [],
    [listing, state.timeline]
  );
  const tree = useMemo(
    () => (listing === undefined ? undefined : buildTree([...listing.files, ...opened])),
    [listing, opened]
  );

  // ── The file, as the user edits it ──────────────────────────────────────────────────────────────
  const draft = useConfigDraft({
    state,
    format,
    // The file is out of reach until the analysis is over.
    isTyping: () => phaseRef.current === 'review',
    onConfigText
  });
  const isEdited = draft.isEdited;
  // While the agent reads on, the resources are the ones the scan found by itself.
  const drafted = useStable(phase === 'scan' ? (state.draft?.resources ?? NO_RESOURCES) : NO_RESOURCES);
  const draftedFlat = useStable(state.draft?.price?.resourceFlat ?? NO_PRICES);
  const resources: Resources = phase === 'scan' ? drafted : draft.resources;
  const stories = useMemo(() => {
    if (phase !== 'scan' || state.draft === undefined) return storiesOf(state, resources);
    const { composition: _last, ...scanned } = state;
    const facts = { services: state.draft.services, dependencies: [], existingDeployments: [], decisions: [] };
    return storiesOf({ ...scanned, facts }, resources);
  }, [phase, state, resources]);
  // ── What the scan found, one resource at a time ─────────────────────────────────────────────────
  const [found, setFound] = useState<ReadonlySet<string>>(() => new Set());
  const find = useCallback(
    (names: readonly string[]) =>
      setFound((current) => (names.every((name) => current.has(name)) ? current : new Set([...current, ...names]))),
    []
  );
  useEffect(() => {
    // Down the bill, so no line pushes another one down. Its prices are a moment behind the resources.
    const names = billOrder(
      resourceOrder(drafted).map(([name]) => name),
      (name) => draftedFlat[name],
      []
    ).order;
    if (reducedMotion) {
      find(names);
      return;
    }
    const wait = Object.keys(draftedFlat).length === 0 ? READY_MS : 0;
    const timers = names.map((name, index) => setTimeout(() => find([name]), wait + index * FOUND_MS));
    return () => timers.forEach(clearTimeout);
  }, [drafted, draftedFlat, find, reducedMotion]);
  const isFound = (name: string) => phase === 'review' || found.has(name);
  const foundRef = useRef(found);
  foundRef.current = found;

  // ── The reveal ──────────────────────────────────────────────────────────────────────────────────
  const [step, setStep] = useState(-1);
  const finishReveal = useCallback(() => {
    if (phaseRef.current !== 'reveal') return;
    setLeaving(true);
    setArrived(true);
    setRevealDone(true);
    setTimeout(() => setLeaving(false), LEAVE_MS);
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (phase !== 'reveal') return;
    const run = { cancelled: false };
    const isReady = () => {
      const { composition } = stateRef.current;
      return composition?.price !== undefined || composition?.priceUnavailable === true;
    };
    void (async () => {
      // The reveal is a sequence in time: each step waits for the one before it.
      /* oxlint-disable no-await-in-loop */
      const deadline = performance.now() + READY_MS;
      while (performance.now() < deadline && !isReady()) await sleep(40);
      // In the order of the bill, which its prices decide.
      plan.current = revealPlan(stateRef.current) ?? plan.current!;
      for (const [index, story] of plan.current.steps.entries()) {
        if (run.cancelled) return;
        // What the scan showed already stays as it is; what the analysis added joins, lit, one after another.
        if (foundRef.current.has(story.name)) continue;
        setStep(index);
        find([story.name]);
        await sleep(FOUND_MS);
      }
      /* oxlint-enable no-await-in-loop */
      await sleep(REST_MS);
      if (!run.cancelled) finishReveal();
    })();
    return () => {
      run.cancelled = true;
    };
    // The reveal plays once: a new state while it plays (the price arriving) must not start it over.
  }, [phase, find, finishReveal]);

  // What changes size when the files are gone glides there. Side by side, that is the bill's lower edge, which moves
  // to make room for the region's other lines and the choices; stacked, the page makes room for Review's lines and tabs
  // over the picture.
  const leftRef = useRef<HTMLDivElement>(null);
  const topBefore = useRef(0);
  const heightBefore = useRef(0);
  useLayoutEffect(() => {
    if (phase === 'review' || leftRef.current === null) return;
    topBefore.current = leftRef.current.offsetTop;
    heightBefore.current = leftRef.current.querySelector<HTMLElement>('.rv-bill')?.offsetHeight ?? 0;
  });
  useLayoutEffect(() => {
    const left = leftRef.current;
    const bill = left?.querySelector<HTMLElement>('.rv-bill');
    if (!arrived || !left || !bill || typeof bill.animate !== 'function') return;
    if (stackedRef.current) {
      left.animate(
        [{ transform: `translateY(${topBefore.current - left.offsetTop}px)` }, { transform: 'none' }],
        SETTLE
      );
    } else if (heightBefore.current > 0 && bill.offsetHeight !== heightBefore.current) {
      bill.animate(
        [
          { height: `${heightBefore.current}px`, overflow: 'hidden' },
          { height: `${bill.offsetHeight}px`, overflow: 'hidden' }
        ],
        SETTLE
      );
    }
  }, [arrived]);

  // Esc skips the reveal, like the "Go to Review" button.
  useEffect(() => {
    if (phase !== 'reveal') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishReveal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, finishReveal]);

  // ── Review: selection ───────────────────────────────────────────────────────────────────────────
  const [selected, setSelected] = useState<string | undefined>(undefined);
  /** The picture, the file or its template: beside the bill, or (the picture with the bill) alone on a stacked screen. */
  const [view, setView] = useState<ConfigView>(openAtLine === undefined ? 'diagram' : 'file');
  const [jump, setJump] = useState<{ line: number | undefined } | undefined>(
    openAtLine === undefined ? undefined : { line: openAtLine }
  );
  const select = useCallback(
    (name: string) => setSelected((current) => (current === name || resources[name] === undefined ? undefined : name)),
    [resources]
  );
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  const [marked, setMarked] = useState<ReviewFocus['marked']>(undefined);
  const focusedStory = phase === 'scan' ? undefined : plan.current?.steps[step];
  const focus: ReviewFocus =
    phase === 'review'
      ? {
          selected: selected !== undefined && resources[selected] === undefined ? undefined : selected,
          select: (name) => {
            setMarked(undefined);
            select(name);
          },
          hovered,
          hover: setHovered,
          marked,
          mark: (setting) => {
            setMarked(setting);
            setSelected(setting.resource);
          }
        }
      : {
          // The resource being told is lit on both sides; nothing opens yet.
          selected: undefined,
          select: () => {},
          hovered: phase === 'reveal' ? focusedStory?.name : hovered,
          hover: phase === 'scan' ? setHovered : () => {},
          marked: undefined,
          mark: () => {}
        };

  // ── Layout ──────────────────────────────────────────────────────────────────────────────────────
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const usesAgent = agent !== undefined && agent.id !== 'none';
  const lastTool = state.timeline.findLast((entry) => entry.kind === 'tool');
  // The file the agent is reading this moment: the last thing it did was open it.
  const readingFile =
    phase === 'scan' && lastTool?.label.startsWith('read_file ') === true
      ? lastTool.label.slice('read_file '.length)
      : undefined;
  const treeTitle = state.repositoryPath?.split(/[/\\]/).findLast((segment) => segment !== '') ?? state.projectName;
  const hasExisting = state.existingConfig !== undefined;
  const filename = filenameFor(phase === 'review' ? draft.shown : 'yaml', hasExisting);
  const isBlocked = phase === 'review' && draft.gate === 'blocked';
  const brokenLine = draft.problems[0]?.line;
  // Pressed while the file is being checked, Continue waits for the answer.
  const [isContinuing, setContinuing] = useState(false);
  const onContinueRef = useRef(onContinue);
  onContinueRef.current = onContinue;
  useEffect(() => {
    if (!isContinuing || draft.gate === 'checking') return;
    setContinuing(false);
    if (draft.gate === 'open') onContinueRef.current();
  }, [isContinuing, draft.gate]);
  // What happened before this screen: the project was analyzed, by an agent or by Stacktape's own scan, which needs no
  // agent when it finds everything itself.
  const wasSkipped = state.timeline.some((entry) => entry.kind === 'note');
  const receipt = !usesAgent
    ? 'Analyzed without AI'
    : wasSkipped
      ? `Analyzed without AI. ${agent.label} didn't run.`
      : `Analyzed by ${agent.label}`;
  const goToProblem = () => {
    setView('file');
    setJump({ line: brokenLine });
  };
  const fixLabel = brokenLine === undefined ? `Fix ${filename}` : `Go to line ${brokenLine}`;
  const fix = (
    <button className="ws-fix" onClick={goToProblem} type="button">
      {brokenLine === undefined ? `${fixLabel} to continue` : `Go to error on line ${brokenLine}`}
    </button>
  );
  const barNote = isBlocked
    ? fix
    : draft.shown === 'typescript' && state.hasPackageJson === true
      ? `Saves ${filename} and updates package.json.`
      : `This saves ${filename} without deploying.`;
  const shownView: ConfigView = phase === 'review' ? view : 'diagram';
  const showFile = !stacked || shownView !== 'diagram';
  const showLeft = !stacked || shownView === 'diagram';
  const picture = (
    <ReviewPicture
      focus={focus}
      isBroken={isBlocked}
      // The last ones fade in too, when the reveal is skipped.
      isFound={phase === 'review' && !leaving ? undefined : isFound}
      resources={resources}
      state={state}
      stories={stories}
    />
  );

  // While the agent reads, the bar adds up what the scan found so far.
  const scanned = phase === 'scan' && state.composition?.price === undefined ? state.draft?.price : undefined;
  const scannedMonthly = scanned === undefined ? undefined : splitMonthly(scanned.monthly);
  const total =
    scanned !== undefined && scannedMonthly !== undefined ? (
      <BarPrice
        amount={scannedMonthly.amount ?? scanned.monthly}
        suffix={scannedMonthly.amount === undefined ? undefined : monthlySuffix(scannedMonthly.usage)}
      />
    ) : (
      <MonthlyPrice
        details={phase === 'review' ? <ReviewTotal resources={resources} state={state} stories={stories} /> : undefined}
        state={state}
        suffix={monthlySuffix}
      />
    );

  const stop = () => {
    wasStopped.current = true;
    onStop();
  };
  // Until the agent has something to do, the scan reads by itself.
  const isAgentReading = usesAgent && (lastTool !== undefined || state.draft !== undefined);
  const actions =
    phase === 'scan' ? (
      <ScanActions
        busy={busy}
        isStopped={isStopped}
        onStop={stop}
        onWithoutAgent={onWithoutAgent}
        startedAt={state.analysisStartedAt}
        usesAgent={usesAgent}
      />
    ) : phase === 'reveal' ? (
      <Button onClick={finishReveal} variant="plain">
        Go to Review {!stacked && <kbd>Esc</kbd>}
      </Button>
    ) : null;

  // Where the app runs, a choice for the whole page: in the head, beside the title (under it, stacked), so it stays
  // whichever view is shown.
  const region =
    phase === 'review' ? (
      <ReviewRegion
        isBroken={isBlocked}
        isLocked={isLocked}
        onRegion={(next) => {
          draft.flush();
          onRegion(next);
        }}
        state={state}
      />
    ) : null;

  return (
    <>
      <div
        className="ws"
        data-arrived={arrived ? 'true' : undefined}
        data-phase={phase}
        data-reduced-motion={reducedMotion ? 'true' : undefined}
        data-stacked={stacked ? 'true' : undefined}
      >
        <header className="ws-head" data-phase={phase}>
          {phase === 'review' ? (
            <>
              <h1 className="ws-title">{state.projectName} on AWS</h1>
              <p className="ws-head-line ws-summary" title={summarise(state, { external: false, resources })}>
                {summarise(state, { external: false, resources })}
              </p>
              <p className="ws-head-side ws-receipt">{receipt}</p>
              {region}
            </>
          ) : (
            // The reveal keeps the scan's head, its clock stopped: the resources the analysis added are joining the list.
            <>
              <h1 className="ws-title">Reading {state.projectName}</h1>
              <ScanStatus
                agentLabel={isAgentReading ? agent.label : undefined}
                isStopped={isStopped || phase === 'reveal'}
                startedAt={state.analysisStartedAt}
                usesAgent={usesAgent}
              />
            </>
          )}
          {!stacked && actions !== null && <div className="ws-head-actions">{actions}</div>}
        </header>

        {stacked && phase === 'review' && (
          <Tabs
            appearance="segmented"
            ariaLabel="Review views"
            className="ws-switch"
            onValueChange={setView}
            tabs={[
              { value: 'diagram' as const, label: 'Diagram' },
              {
                value: 'file' as const,
                // `stacktape.generated.yml` does not fit beside two more names; the line under the tabs says it whole.
                label: hasExisting ? 'Configuration' : filename,
                ...(isEdited ? { suffix: <EditedDot isBroken={isBlocked} /> } : {})
              },
              { value: 'template' as const, label: 'CloudFormation' }
            ]}
            value={view}
            width="fill"
          />
        )}

        <div className="ws-left" hidden={!showLeft} ref={leftRef}>
          {stacked && picture}
          <ReviewBill
            busy={busy}
            focus={focus}
            isBroken={isBlocked}
            isFound={isFound}
            isLocked={isLocked}
            onDecision={(id, value) => {
              draft.flush();
              onDecision(id, value);
            }}
            onSetting={(change) => {
              draft.flush();
              onSetting(change);
            }}
            resources={resources}
            scan={
              phase === 'review' && !leaving
                ? undefined
                : {
                    status: phase === 'review' ? 'leaving' : 'running',
                    files: (
                      <TreeWindow
                        isScanning={phase === 'scan'}
                        reading={readingFile}
                        reducedMotion={reducedMotion}
                        title={treeTitle}
                        tree={tree}
                      />
                    )
                  }
            }
            state={state}
            stories={stories}
          />
        </div>

        <section
          aria-label={phase === 'review' ? filename : 'Diagram'}
          className="ws-panel ws-editor"
          data-view={stacked ? undefined : shownView}
          hidden={!showFile}
          id="config-file"
        >
          <ConfigPanel
            draft={draft}
            filename={filename}
            hasOuterTabs={stacked}
            isDeployed={state.deployment?.status === 'succeeded'}
            isLocked={isLocked}
            isTouch={isTouch}
            jump={jump}
            onFormatChange={onFormatChange}
            onViewChange={setView}
            phase={phase}
            selected={focus.selected}
            session={session}
            stories={stories}
            view={view}
          />
          {!stacked && (
            <div className="ws-picture" inert={shownView !== 'diagram'}>
              {picture}
            </div>
          )}
        </section>
      </div>

      {stacked && actions !== null ? (
        <div className="ws-bar-slot">
          <ActionBar className="is-ready" price={total}>
            {actions}
          </ActionBar>
        </div>
      ) : (
        <div className="ws-bar-slot" data-stale={isBlocked ? 'true' : undefined}>
          {onReturn === undefined ? (
            <ActionBar
              // Stacked, the way to the problem is the bar's button.
              note={phase !== 'review' || (isBlocked && stacked) ? undefined : barNote}
              price={total}
            >
              {phase !== 'review' ? null : isBlocked && stacked ? (
                // A phone's bar has room for one thing: the way to the line that holds the deploy back.
                <Button onClick={goToProblem} variant="secondary">
                  {fixLabel}
                </Button>
              ) : (
                <Button
                  disabled={isLocked || isBlocked || (busy !== undefined && busy !== 'config-text')}
                  isLoading={busy === 'write' || isContinuing}
                  onClick={() => (draft.gate === 'checking' ? setContinuing(true) : onContinue())}
                  variant="primary"
                >
                  Save and continue
                </Button>
              )}
            </ActionBar>
          ) : (
            <ActionBar price={total}>
              <Button onClick={onReturn} variant="primary">
                {state.deployment?.status === 'succeeded' ? 'Back to your live app' : 'Back to deploy'}
              </Button>
            </ActionBar>
          )}
        </div>
      )}
    </>
  );
}

/** The same object for as long as it says the same: each update from the CLI brings a new one. */
const useStable = <T,>(value: T): T => {
  const key = JSON.stringify(value);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key is the value.
  return useMemo(() => value, [key]);
};

/** Seconds since the analysis began: from when the CLI did, so a page that reloads counts on. */
const useElapsed = (startedAt: string | undefined, isRunning: boolean): number => {
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(isRunning);
  return Math.max(0, Math.round((now - (startedAt === undefined ? mountedAt : Date.parse(startedAt))) / 1000));
};

/** Who reads the project, and for how long: that it is being read, not what is read. */
function ScanStatus({
  agentLabel,
  usesAgent,
  startedAt,
  isStopped
}: {
  /** Absent while Stacktape reads by itself. */
  agentLabel: string | undefined;
  usesAgent: boolean;
  startedAt: string | undefined;
  isStopped: boolean;
}) {
  const elapsed = useElapsed(startedAt, !isStopped);
  return (
    <p className="ws-head-line ws-status">
      <span aria-hidden className="ws-pulse" />
      <span aria-live="polite" className="ws-status-text">
        {agentLabel !== undefined
          ? `${agentLabel} is analyzing your project`
          : usesAgent
            ? 'Stacktape is scanning your project'
            : 'Stacktape is scanning without AI'}
      </span>
      <span className="ws-elapsed">{scanTime(elapsed, usesAgent)}</span>
    </p>
  );
}

/** The ways out of the wait: stopping it, and once it is longer than promised, going on without the agent. */
function ScanActions({
  usesAgent,
  startedAt,
  isStopped,
  busy,
  onStop,
  onWithoutAgent
}: {
  usesAgent: boolean;
  startedAt: string | undefined;
  isStopped: boolean;
  busy: string | undefined;
  onStop: () => void;
  onWithoutAgent: () => void;
}) {
  const elapsed = useElapsed(startedAt, !isStopped);
  return (
    <>
      <Button disabled={busy !== undefined} isLoading={busy === 'stop-analysis'} onClick={onStop} variant="plain">
        Stop
      </Button>
      {usesAgent && isOverdue(elapsed) && (
        <Button
          disabled={busy !== undefined}
          isLoading={busy === 'start-plain'}
          onClick={onWithoutAgent}
          variant="secondary"
        >
          Analyze without AI instead
        </Button>
      )}
    </>
  );
}
