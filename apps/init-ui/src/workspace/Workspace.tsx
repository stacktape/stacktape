import type { SettingChange } from '@stacktape/config-inference/compose/resource-settings';
import { Button } from '@stacktape/ui-react/button';
import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import { Tabs } from '@stacktape/ui-react/tabs';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BiErrorCircle, BiInfoCircle, BiKey } from 'react-icons/bi';
import { ActionBar, MonthlyPrice } from '../components/ActionBar';
import { AnimatedPrice } from '../components/AnimatedPrice';
import { loadDiagram } from '../components/lazy-diagram';
import { Sheet, SheetScrim } from '../components/Sheet';
import type { ConfigEditorHandle } from '../editor/ConfigFileEditor';
import { ConfigPanel, EditedDot, type ConfigView } from '../editor/ConfigPanel';
import { useConfigDraft } from '../editor/use-config-draft';
import type { ConfigTextEdit, FileView, RepositoryTree, Session, WizardState } from '../session';
import { ReviewPane } from '../steps/ReviewStep';
import { estimateOf } from '../steps/review-costs';
import { filenameFor, monthlySuffix, summarise } from '../steps/review-model';
import { useNow } from '../steps/run/use-now';
import { buildTree, fileCountLabel } from './file-tree';
import {
  allChips,
  citationOf,
  quoteLabel,
  resourcePrice,
  revealPlan,
  runningPrice,
  storiesOf,
  type Chip,
  type Citation,
  type RevealPlan,
  type ResourceStory
} from './resource-story';
import { EvidenceLine } from './EvidenceLine';
import { FileIcon } from './FileIcon';
import { isOverdue, scanActivity, scanTime } from './scan-activity';
import { tokenizeFile, type Token } from './syntax';
import { EXCERPT_HEIGHT, TREE_PADDING, TREE_ROW, TreeWindow, type TreeFocus, type TreeMark } from './TreeWindow';
import { useMediaQuery } from './use-media-query';
import './workspace.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;
type Phase = 'scan' | 'reveal' | 'review';

/** The width at which the two panes stack (`.ws` in `workspace.css`). */
const STACKED = '(max-width: 1020px)';
/** Matches the editor's line height (`monaco-setup.ts`). */
const LINE_HEIGHT = 20;

/** The reveal's pace: lining a block up with its code, and the pause after it is written (`stepDuration` holds both). */
const ALIGN_MS = 260;
const SETTLE_MS = 180;

/** How long the analysis takes to fade out before Review fades in where it belongs (`ws-leave` in `workspace.css`). */
const LEAVE_MS = 240;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const lineCount = (text: string) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
const easeOut = (progress: number) => 1 - (1 - progress) ** 3;

/** The first lines of stacktape.yml, known before anything is found: what the scan shows above the waiting rows. */
const fileHeader = (state: WizardState) =>
  `projectName: ${state.projectName}\n${state.region === undefined ? '' : `region: ${state.region}\n`}resources:\n`;

/**
 * Analyze and Review as one screen, so the page never jumps between them.
 *
 * One head row spans both panes and says what is happening: the file being read, then each finding, then what the
 * app is. While the analysis runs, the left pane shows the project's file tree with a scanner line sweeping down it,
 * the file the agent is reading lit and the files it read checked; the right one is stacktape.yml with its first lines
 * and room for what comes. When the result arrives it is told one resource at a time: the head names the finding, the
 * file it came from lights up in the tree with the lines that called for it right under it, level with its block being
 * typed on the right, and the price counts up. Then all of it fades, the file leaving to the right, and Review fades in:
 * the picture with its prices, what it costs and the choices, in one centred page. The file is a sheet from then on,
 * one button away, coming back from the side it left to.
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
  // Nothing to hover with: a tap on a key opens its docs.
  const isTouch = useMediaQuery('(hover: none), (max-width: 760px)');
  const stackedRef = useRef(stacked);
  stackedRef.current = stacked;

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

  // ── Files the analysis read ─────────────────────────────────────────────────────────────────────
  const [files, setFiles] = useState<ReadonlyMap<string, FileView>>(() => new Map());
  const requested = useRef(new Set<string>());
  const load = useCallback(
    (path: string) => {
      if (requested.current.has(path)) return;
      requested.current.add(path);
      session
        .readFile(path)
        .catch((): FileView => ({ path, status: 'not-shown', reason: 'missing' }))
        .then((view) => setFiles((current) => new Map(current).set(path, view)));
    },
    [session]
  );
  const opened = useMemo(
    () => [
      ...new Set(
        state.timeline
          .filter((entry) => entry.kind === 'tool' && entry.label.startsWith('read_file '))
          .map((entry) => entry.label.slice('read_file '.length))
      )
    ],
    [state.timeline]
  );
  useEffect(() => {
    for (const step of plan.current?.steps ?? []) if (step.story.evidence) load(step.story.evidence.file);
  }, [phase, load]);

  // ── The project's file tree, while it is read and told ──────────────────────────────────────────
  const [listing, setListing] = useState<RepositoryTree | undefined>(undefined);
  /** Read once, for the scan and the reveal that follows it; a page that opens on Review never draws the tree. */
  const needsTree = useRef(phase !== 'review');
  useEffect(() => {
    if (!needsTree.current) return;
    let isCurrent = true;
    void (async () => {
      // Without the listing the tree still has the files the analysis opened and cited.
      const tree = await session.readTree().catch((): RepositoryTree => ({ files: [], truncated: false }));
      if (isCurrent) setListing(tree);
    })();
    return () => {
      isCurrent = false;
    };
  }, [session]);
  /** The files a resource came from, in telling order: the reveal lights them in the tree. */
  const evidenceFiles = useMemo(
    () =>
      phase === 'scan'
        ? []
        : [
            ...new Set(
              (plan.current?.steps ?? []).flatMap((entry) =>
                entry.story.evidence === undefined || entry.story.designChoice !== undefined
                  ? []
                  : [entry.story.evidence.file]
              )
            )
          ],
    [phase]
  );
  // The scan's rows are picked once and stay: only the files the findings came from have to be among them.
  const pinned = useMemo(() => new Set(evidenceFiles), [evidenceFiles]);
  // Without a listing, the files the analysis opened are the ones there are to draw.
  const unlisted = listing?.files.length === 0 ? opened : undefined;
  const tree = useMemo(
    () => (listing === undefined ? undefined : buildTree([...listing.files, ...(unlisted ?? []), ...pinned])),
    [listing, unlisted, pinned]
  );
  const tokenized = useRef(new Map<string, Token[][]>());
  const tokensOf = (view: Extract<FileView, { status: 'shown' }>): Token[][] => {
    let lines = tokenized.current.get(view.path);
    if (lines === undefined) {
      lines = tokenizeFile(view.text, view.path);
      tokenized.current.set(view.path, lines);
    }
    return lines;
  };

  // ── The file, as the user edits it ──────────────────────────────────────────────────────────────
  const draft = useConfigDraft({
    state,
    format,
    // The reveal types into the editor itself; only the user's own typing is an edit.
    isTyping: () => phaseRef.current === 'review',
    onConfigText
  });
  const isEdited = draft.isEdited;
  const resources: Resources = draft.resources;
  const stories = useMemo(() => storiesOf(state, resources), [state, resources]);
  const citations = useMemo(() => {
    const all: Record<string, Citation> = {};
    for (const [name, story] of Object.entries(stories)) {
      const citation = story.evidence === undefined ? undefined : citationOf(story, files.get(story.evidence.file));
      if (citation !== undefined) all[name] = citation;
    }
    return all;
  }, [stories, files]);
  const filesRef = useRef(files);
  filesRef.current = files;

  // ── The reveal ──────────────────────────────────────────────────────────────────────────────────
  const [editorHandle, setEditorHandle] = useState<ConfigEditorHandle | undefined>(undefined);
  const [step, setStep] = useState(-1);
  const [written, setWritten] = useState(0);
  const [nodeProgress, setNodeProgress] = useState<Record<string, 'pending' | 'ready'> | undefined>(undefined);
  const cancelTyping = useRef<(() => void) | undefined>(undefined);
  const codeBodyRef = useRef<HTMLDivElement>(null);
  /** The YAML being typed for the current step, as the phone's reveal shows it beside its source lines. */
  const [typedBlock, setTypedBlock] = useState('');

  // While the analysis reads, the file already has the lines it will start with.
  const header = fileHeader(state);
  useEffect(() => {
    if (phase !== 'scan' || editorHandle === undefined) return;
    const model = editorHandle.editor.getModel();
    if (model !== null && model.getValue() !== header) model.setValue(header);
    // The waiting rows start where the text does.
    const node = editorHandle.editor.getDomNode()?.closest<HTMLElement>('.ws-editor-body');
    node?.style.setProperty('--ws-content-left', `${editorHandle.editor.getLayoutInfo().contentLeft}px`);
  }, [phase, editorHandle, header]);

  const isLeaving = useRef(false);
  const finishReveal = useCallback((handle: ConfigEditorHandle | undefined, text: string | undefined) => {
    if (isLeaving.current) return;
    isLeaving.current = true;
    const model = handle?.editor.getModel();
    if (model !== null && model !== undefined && text !== undefined && model.getValue() !== text) {
      model.applyEdits([{ range: model.getFullModelRange(), text }]);
    }
    setWritten(plan.current?.steps.length ?? 0);
    // The two pages are laid out differently: one fades out whole before the other fades in, so nothing is seen to
    // move from one place to another.
    setLeaving(true);
    setTimeout(() => {
      isLeaving.current = false;
      handle?.clearMarks();
      // The file opens at its top, where its first lens is.
      handle?.editor.setScrollTop(0, 0 as Parameters<ConfigEditorHandle['editor']['setScrollTop']>[1]);
      setLeaving(false);
      setArrived(true);
      setRevealDone(true);
      // The diagram's nodes arrive in the order the reveal told them.
      const order = plan.current?.steps.map((entry) => entry.story.name) ?? [];
      setNodeProgress(Object.fromEntries(order.map((name) => [name, 'pending' as const])));
      order.forEach((name, index) =>
        setTimeout(
          () => setNodeProgress((current) => (current === undefined ? current : { ...current, [name]: 'ready' })),
          160 + index * 90
        )
      );
      setTimeout(() => setNodeProgress(undefined), 300 + order.length * 90);
    }, LEAVE_MS);
  }, []);
  const finishRevealRef = useRef(finishReveal);
  finishRevealRef.current = finishReveal;

  useEffect(() => {
    if (phase !== 'reveal' || editorHandle === undefined || plan.current === undefined) return;
    const current = plan.current;
    const editor = editorHandle.editor;
    const model = editor.getModel();
    if (model === null) return;
    const run = { cancelled: false };
    cancelTyping.current = () => {
      run.cancelled = true;
    };
    // The reveal is a sequence in time: each frame and each step waits for the one before it.
    /* oxlint-disable no-await-in-loop */
    const insert = (at: number, text: string) => {
      const position = model.getPositionAt(at);
      model.applyEdits([
        {
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column
          },
          text
        }
      ]);
    };
    /**
     * Brings the cited line under its file in the tree and the block's first line on the right to the same height,
     * together: about a third of the way down, higher when the block would not fit under it, and never lower than
     * either can come.
     */
    const align = async (cites: boolean, blockLine: number, blockLines: number) => {
      const body = codeBodyRef.current;
      const editorNode = editor.getDomNode();
      if (stackedRef.current || editorNode === null) return;
      const editorTop = editorNode.getBoundingClientRect().top;
      const height = editor.getLayoutInfo().height;
      const blockAt = editor.getTopForLineNumber(blockLine);
      const lineNode =
        !cites || body === null ? null : body.querySelector<HTMLElement>('.ws-tree-excerpt-row[data-focus]');
      const bodyTop = body?.getBoundingClientRect().top ?? editorTop;
      // Where the line sits in the tree's content, whatever the tree is scrolled to now.
      const lineAt =
        lineNode === null || body === null
          ? undefined
          : lineNode.getBoundingClientRect().top - bodyTop + body.scrollTop;
      const top = Math.max(editorTop, bodyTop) + 12;
      // A block that fits starts where all of it shows; a longer one a few lines down, the rest typed below the fold.
      const room = Math.max(top + 3 * LINE_HEIGHT, editorTop + height - blockLines * LINE_HEIGHT - 16);
      const wanted = Math.max(
        top,
        Math.min(
          editorTop + height * 0.3,
          room,
          editorTop + blockAt,
          lineAt === undefined ? Number.POSITIVE_INFINITY : bodyTop + lineAt
        )
      );
      // Both panes then run on one 20 px line grid through `y`. It is set so a line starts just under their top edge:
      // the line above it shows no letters, rather than half of them pressed against the header.
      const grid = Math.max(editorTop, bodyTop) + 4;
      const snapped = grid + Math.round((wanted - grid) / LINE_HEIGHT) * LINE_HEIGHT;
      const wantedY = snapped < top ? snapped + LINE_HEIGHT : snapped;
      const fromEditor = editor.getScrollTop();
      // Less than a line is not worth moving the file for: its first lines stay where the scan wrote them.
      const scrolled = blockAt - (wantedY - editorTop);
      const toEditor = scrolled < LINE_HEIGHT ? 0 : scrolled;
      const y = editorTop + blockAt - toEditor;
      const fromCode = body?.scrollTop ?? 0;
      const toCode = lineAt === undefined ? fromCode : Math.max(0, lineAt - (y - bodyTop));
      const started = performance.now();
      const duration = ALIGN_MS;
      for (;;) {
        const now = await nextFrame();
        if (run.cancelled) return;
        const progress = Math.min(1, (now - started) / duration);
        const eased = easeOut(progress);
        editor.setScrollTop(
          fromEditor + (toEditor - fromEditor) * eased,
          1 as Parameters<ConfigEditorHandle['editor']['setScrollTop']>[1]
        );
        if (body !== null) {
          body.scrollTop = fromCode + (toCode - fromCode) * eased;
          // A row cut by the window's top edge is covered, rather than half shown.
          const cut = (TREE_ROW - ((body.scrollTop - TREE_PADDING) % TREE_ROW)) % TREE_ROW;
          body.parentElement?.style.setProperty('--ws-cut', `${body.scrollTop < TREE_PADDING ? 0 : cut}px`);
        }
        if (progress >= 1) return;
      }
    };
    /**
     * Types `text` at `offset` over `duration`, a few characters a frame. A block that ends in a newline gets its own
     * empty line first, so the text below it moves down once and is never pulled onto the line being typed. The view
     * stays where `align` put it, level with the code, so the end of a long block is typed below the fold; on the
     * phone the card shows the block's first lines instead.
     */
    const type = async (
      whole: string,
      offset: number,
      duration: number,
      onLine?: (line: number) => void,
      before?: (firstLine: number) => Promise<void>
    ) => {
      // A skip may have finished the file while this step waited: nothing more goes into it.
      if (run.cancelled) return;
      const text = whole.endsWith('\n') ? whole.slice(0, -1) : whole;
      if (whole.endsWith('\n')) insert(offset, '\n');
      await before?.(model.getPositionAt(offset).lineNumber);
      const started = performance.now();
      let done = 0;
      while (done < text.length && !run.cancelled) {
        const now = await nextFrame();
        if (run.cancelled) return;
        const target = Math.min(text.length, Math.ceil(((now - started) / duration) * text.length));
        if (target <= done) continue;
        insert(offset + done, text.slice(done, target));
        done = target;
        // The line of the last character typed, not the line after a trailing newline (the next block's).
        const line = model.getPositionAt(offset + done - 1).lineNumber;
        onLine?.(line);
        if (stackedRef.current) setTypedBlock(text.slice(0, done));
      }
    };
    void (async () => {
      // The first finding is lined up with its code, so its file is read first (it is local: a moment at most).
      const deadline = performance.now() + 600;
      while (
        performance.now() < deadline &&
        current.steps.some((entry) => entry.story.evidence && !filesRef.current.has(entry.story.evidence.file))
      ) {
        await sleep(40);
      }
      if (run.cancelled) return;
      // The scan already wrote the file's first lines; the reveal starts from them when they match.
      if (model.getValue() !== current.header) {
        if (model.getValueLength() > 0) model.applyEdits([{ range: model.getFullModelRange(), text: '' }]);
        await sleep(120);
        await type(current.header, 0, 300);
      }
      const typed: number[] = [];
      for (const [index, entry] of current.steps.entries()) {
        if (run.cancelled) return;
        setStep(index);
        setTypedBlock('');
        // The left window opens the cited file before anything is lined up with it.
        await nextFrame();
        await nextFrame();
        if (run.cancelled) return;
        const block = current.blocks[entry.blockIndex]!;
        // The block goes where it sits in the file: after the header and the blocks above it typed so far.
        const offset = current.blocks.reduce(
          (sum, text, blockIndex) =>
            sum + (blockIndex < entry.blockIndex && typed.includes(blockIndex) ? text.length : 0),
          current.header.length
        );
        const firstLine = model.getPositionAt(offset).lineNumber;
        await type(
          block,
          offset,
          Math.max(240, entry.durationMs - ALIGN_MS - SETTLE_MS),
          (line) => editorHandle.markWriting(firstLine, Math.max(firstLine, line)),
          async (line) => {
            editorHandle.markWriting(line, line);
            const cites = entry.story.evidence !== undefined && entry.story.designChoice === undefined;
            await align(cites, line, lineCount(block));
          }
        );
        if (run.cancelled) return;
        editorHandle.markWriting(firstLine, firstLine + lineCount(block) - 1);
        editorHandle.markWritten();
        typed.push(entry.blockIndex);
        setWritten(index + 1);
        await sleep(SETTLE_MS);
      }
      if (run.cancelled) return;
      await type(current.trailer, model.getValueLength(), 200);
      if (run.cancelled) return;
      await sleep(260);
      if (!run.cancelled) finishRevealRef.current(editorHandle, current.text);
    })();
    /* oxlint-enable no-await-in-loop */
    return () => {
      run.cancelled = true;
      cancelTyping.current = undefined;
    };
    // The reveal plays once: a new state while it plays (the price arriving) must not start it over.
  }, [phase, editorHandle]);

  const editorHandleRef = useRef(editorHandle);
  editorHandleRef.current = editorHandle;
  const skipReveal = useCallback(() => {
    if (phaseRef.current !== 'reveal') return;
    cancelTyping.current?.();
    finishRevealRef.current(editorHandleRef.current, plan.current?.text);
  }, []);
  // An editor that has not loaded after a few seconds does not hold the review back.
  useEffect(() => {
    if (phase !== 'reveal' || editorHandle !== undefined) return;
    const timer = setTimeout(skipReveal, 4000);
    return () => clearTimeout(timer);
  }, [phase, editorHandle, skipReveal]);

  // Esc skips the reveal, like the "Skip to review" button.
  useEffect(() => {
    if (phase !== 'reveal') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') skipReveal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, skipReveal]);

  // ── Review: selection ───────────────────────────────────────────────────────────────────────────
  const [selected, setSelected] = useState<string | undefined>(undefined);
  /** Stacked screens show the picture, the file or its template, one at a time. */
  const [showsPicture, setShowsPicture] = useState(openAtLine === undefined);
  const [configView, setConfigView] = useState<ConfigView>('file');
  const [jump, setJump] = useState<{ line: number | undefined } | undefined>(
    openAtLine === undefined ? undefined : { line: openAtLine }
  );
  /** The file's sheet. A window that stacks has a tab for the file instead. */
  const [isFileOpen, setFileOpen] = useState(openAtLine !== undefined);
  const fileButton = useRef<HTMLButtonElement>(null);
  const closeFile = useCallback(() => {
    setFileOpen(false);
    // Closed, the page is as it opened: the file opened from a resource does not lead back to its settings.
    setSelected(undefined);
  }, []);
  const select = useCallback(
    (name: string) => setSelected((current) => (current === name || resources[name] === undefined ? undefined : name)),
    [resources]
  );

  // ── Layout ──────────────────────────────────────────────────────────────────────────────────────
  // The tree keeps the last finding's light while it fades out, so it never jumps to another file on the way.
  const plannedStep = phase === 'scan' ? undefined : plan.current?.steps[step];
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const usesAgent = agent !== undefined && agent.id !== 'none';
  const lastTool = state.timeline.findLast((entry) => entry.kind === 'tool');
  // The file the agent is reading this moment: the last thing it did was open it.
  const liveFile =
    phase === 'scan' && lastTool?.label.startsWith('read_file ') === true
      ? lastTool.label.slice('read_file '.length)
      : undefined;
  const focusedStory = plannedStep?.story;
  const focusedCitation = focusedStory === undefined ? undefined : citations[focusedStory.name];
  // A resource Stacktape adds for another points at no code of its own: the last highlight goes out.
  const focusedEvidence = focusedStory?.designChoice === undefined ? focusedStory?.evidence : undefined;
  const focusedView = focusedEvidence === undefined ? undefined : files.get(focusedEvidence.file);
  /** The one or two lines under the file in the tree: the ones that called for the resource, as the file has them. */
  const treeFocus = useMemo((): TreeFocus | undefined => {
    if (focusedEvidence === undefined) return undefined;
    if (focusedView?.status !== 'shown') {
      // Not readable (too large, binary): the cited quote on its line number, as the analysis recorded it.
      return focusedView === undefined
        ? { path: focusedEvidence.file, lines: [] }
        : {
            path: focusedEvidence.file,
            lines: [
              {
                number: focusedEvidence.line,
                tokens: [{ text: quoteLabel(focusedEvidence.quote), kind: 'plain' }],
                lit: true
              }
            ]
          };
    }
    const tokens = tokensOf(focusedView);
    const numbers = (focusedCitation?.lines ?? [focusedEvidence.line]).slice(0, 2);
    const shown = numbers.map((number) => tokens[number - 1] ?? []);
    // The lines start right after their numbers: the indentation they share is the file's, not the finding's.
    const indent = Math.min(
      ...shown.map((line) => /^[ \t]*/.exec(line.map((token) => token.text).join(''))![0].length)
    );
    return {
      path: focusedEvidence.file,
      lines: numbers.map((number, index) => ({ number, tokens: dropLeading(shown[index]!, indent), lit: true }))
    };
    // `tokensOf` reads a cache keyed by the file; the view and citation are what change the lines.
  }, [focusedEvidence, focusedView, focusedCitation]);
  const marks = useMemo(() => {
    const all = new Map<string, TreeMark>();
    for (const path of opened) all.set(path, 'read');
    for (const entry of (plan.current?.steps ?? []).slice(0, phase === 'scan' ? 0 : step + 1)) {
      if (entry.story.evidence !== undefined && entry.story.designChoice === undefined) {
        all.set(entry.story.evidence.file, 'cited');
      }
    }
    if (liveFile !== undefined) all.set(liveFile, 'reading');
    return all;
  }, [opened, phase, step, liveFile]);
  /** What each file cited so far became, in telling order: "Next.js site, Postgres database". */
  const notes = useMemo(() => {
    const all = new Map<string, string[]>();
    for (const entry of (plan.current?.steps ?? []).slice(0, phase === 'scan' ? 0 : step + 1)) {
      const evidence = entry.story.designChoice === undefined ? entry.story.evidence : undefined;
      if (evidence !== undefined) all.set(evidence.file, [...(all.get(evidence.file) ?? []), entry.story.plainName]);
    }
    return new Map([...all].map(([path, names]) => [path, names.join(', ')]));
  }, [phase, step]);
  /** How many rows the scan's tree had, for the phone's reveal to have the same ones. */
  const treeRows = useRef(12);
  const keepTreeRows = useCallback((rows: number) => {
    treeRows.current = rows;
  }, []);
  const treeTitle = state.repositoryPath?.split(/[/\\]/).findLast((segment) => segment !== '') ?? state.projectName;
  const treeCount =
    listing === undefined || listing.files.length === 0
      ? undefined
      : fileCountLabel(listing.files.length, listing.truncated);
  const chips = phase === 'scan' ? [] : allChips(plan.current).slice(0, chipCount(plan.current, step));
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
  // One beat per resource: when its block is written, its own price shows beside it and the estimate takes it in. The
  // last one brings the estimate's own total, the number Review's bar shows.
  const wholePrice = useMemo(() => estimateOf(state), [state]);
  const price = useMemo(() => {
    const steps = plan.current?.steps ?? [];
    const sofar = steps.slice(0, written).map((entry) => stories[entry.story.name] ?? entry.story);
    return runningPrice(sofar, written >= steps.length && steps.length > 0 ? wholePrice : undefined);
  }, [written, stories, wholePrice]);
  const focusedPriced = phase === 'reveal' && written > step;
  const filesRead = new Set(opened).size;
  // What happened before this screen: the project was analyzed, by an agent or by Stacktape's own scan, which needs no
  // agent when it finds everything itself.
  const wasSkipped = state.timeline.some((entry) => entry.kind === 'note');
  const receipt = !usesAgent
    ? 'Analyzed without AI'
    : wasSkipped
      ? `Analyzed without AI. ${agent.label} didn't run.`
      : `Analyzed by ${agent.label}${filesRead > 0 ? `, ${filesRead} ${filesRead === 1 ? 'file' : 'files'} read` : ''}`;
  const goToProblem = () => {
    setShowsPicture(false);
    setFileOpen(true);
    setJump({ line: brokenLine });
  };
  const fixLabel = brokenLine === undefined ? `Fix ${filename}` : `Go to line ${brokenLine}`;
  const barNote = isBlocked ? (
    <button className="ws-fix" onClick={goToProblem} type="button">
      {brokenLine === undefined ? `${fixLabel} to continue` : `Go to error on line ${brokenLine}`}
    </button>
  ) : draft.shown === 'typescript' && state.hasPackageJson === true ? (
    `Saves ${filename} and updates package.json.`
  ) : (
    `This saves ${filename} without deploying.`
  );
  // A phone's bar has room for the price and the button only: what the click does is said above it. Beside a file the
  // project already has, which of the two is written comes first on the page.
  const saveNote = phase === 'review' && stacked && onReturn === undefined && !isBlocked && (
    <p className="ws-save-note">{barNote}</p>
  );
  // On a wide window Review is one centred column, and the bar's content lines up with it.
  const barAlign = stacked ? 'window' : 'column';
  const showFile = !stacked || phase !== 'review' || !showsPicture;
  const showLeft = !stacked || phase !== 'review' || showsPicture;
  const isFileSheet = phase === 'review' && !stacked;
  const isFileSheetOpen = isFileSheet && isFileOpen;
  const isSheetOpen =
    isFileSheetOpen || (phase === 'review' && selected !== undefined && resources[selected] !== undefined);

  /** What the scan found by itself while the agent reads on. */
  const found = useMemo((): ResourceStory[] => {
    if (phase !== 'scan' || state.draft === undefined) return [];
    const { services, resources: drafted } = state.draft;
    const known = { ...state, facts: { services, dependencies: [], existingDeployments: [], decisions: [] } };
    return Object.values(storiesOf(known, drafted));
  }, [phase, state]);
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
      <Button onClick={skipReveal} variant="plain">
        Skip to Review {!stacked && <kbd>Esc</kbd>}
      </Button>
    ) : null;

  return (
    <>
      <div
        className="ws"
        data-arrived={arrived ? 'true' : undefined}
        data-phase={phase}
        data-reduced-motion={reducedMotion ? 'true' : undefined}
        data-reveal-steps={plan.current?.steps.length}
        data-reveal-written={phase === 'reveal' ? written : undefined}
        data-leaving={leaving ? 'true' : undefined}
        data-stacked={stacked ? 'true' : undefined}
      >
        <header className="ws-head" data-phase={phase} inert={isFileSheetOpen}>
          {phase === 'scan' ? (
            <>
              <h1 className="ws-title">Reading {state.projectName}</h1>
              <ScanStatus
                agentLabel={isAgentReading ? agent.label : undefined}
                isStopped={isStopped}
                lastTool={lastTool?.label}
                startedAt={state.analysisStartedAt}
                usesAgent={usesAgent}
              />
            </>
          ) : phase === 'reveal' ? (
            <>
              <h1 className="ws-title">Drafting your configuration</h1>
              {focusedStory !== undefined && (
                <Finding
                  citation={focusedCitation}
                  isPriced={focusedPriced}
                  key={focusedStory.name}
                  story={stories[focusedStory.name] ?? focusedStory}
                />
              )}
            </>
          ) : (
            <>
              <h1 className="ws-title">{state.projectName} on AWS</h1>
              <div className="ws-head-line ws-subline">
                <p className="ws-summary" title={summarise(state, { external: false, resources })}>
                  {summarise(state, { external: false, resources })}
                </p>
                <p className="ws-receipt">{receipt}</p>
              </div>
              {!stacked && (
                <div className="ws-head-file">
                  {isBlocked && (
                    <output className="rv-locked">
                      <BiErrorCircle aria-hidden size={14} />
                      Fix {filename} to edit
                    </output>
                  )}
                  <Button
                    aria-controls="config-file"
                    aria-expanded={isFileOpen}
                    aria-haspopup="dialog"
                    icon={<FileIcon path={filename} />}
                    onClick={() => setFileOpen(true)}
                    ref={fileButton}
                    variant="secondary"
                  >
                    {filename}
                    {isEdited && <EditedDot isBroken={isBlocked} />}
                  </Button>
                </div>
              )}
            </>
          )}
          {!stacked && actions !== null && <div className="ws-head-actions">{actions}</div>}
        </header>

        {stacked && phase === 'review' && (
          <Tabs
            appearance="segmented"
            ariaLabel="Review views"
            className="ws-switch"
            onValueChange={(value) => {
              setShowsPicture(value === 'architecture');
              if (value !== 'architecture') setConfigView(value);
            }}
            tabs={[
              { value: 'architecture' as const, label: 'Architecture' },
              {
                value: 'file' as const,
                // `stacktape.generated.yml` does not fit beside two more names; the line under the tabs says it whole.
                label: hasExisting ? 'Configuration' : filename,
                ...(isEdited ? { suffix: <EditedDot isBroken={isBlocked} /> } : {})
              },
              { value: 'template' as const, label: 'CloudFormation' }
            ]}
            value={showsPicture ? 'architecture' : configView}
            width="fill"
          />
        )}
        {hasExisting && saveNote}

        <div className="ws-left" hidden={!showLeft} inert={isFileSheetOpen}>
          {phase !== 'review' && (
            <div className="ws-scan">
              {stacked && phase === 'reveal' && focusedStory !== undefined ? (
                <PhoneFinding
                  citation={focusedCitation}
                  isPriced={focusedPriced}
                  story={stories[focusedStory.name] ?? focusedStory}
                  tree={
                    <TreeWindow
                      budget={treeRows.current}
                      compact
                      focus={treeFocus}
                      isScanning={false}
                      marks={marks}
                      meta={treeCount}
                      pinned={pinned}
                      reducedMotion={reducedMotion}
                      // The scan's rows, in a shorter window: nothing regroups when the findings begin.
                      reserve={0}
                      title={treeTitle}
                      tree={tree}
                    />
                  }
                  typed={typedBlock}
                />
              ) : (
                <TreeWindow
                  bodyRef={stacked ? undefined : codeBodyRef}
                  compact={stacked}
                  focus={phase === 'reveal' ? treeFocus : undefined}
                  footer={stacked ? undefined : <Chips chips={chips} filesRead={filesRead} />}
                  hasRunway={phase === 'reveal' && !stacked}
                  isScanning={phase === 'scan'}
                  marks={marks}
                  notes={notes}
                  meta={treeCount}
                  onBudget={keepTreeRows}
                  pinned={pinned}
                  reducedMotion={reducedMotion}
                  // The phone's scan tree is never focused: the reveal shows its own, under the finding.
                  reserve={stacked ? 0 : EXCERPT_HEIGHT}
                  title={treeTitle}
                  tree={tree}
                />
              )}
            </div>
          )}
          {phase === 'review' && (
            <ReviewPane
              busy={busy}
              isBroken={isBlocked}
              isFileOpen={isFileSheetOpen}
              isLocked={isLocked}
              onDecision={(id, value) => {
                draft.flush();
                onDecision(id, value);
              }}
              onOpenFile={stacked ? undefined : () => setFileOpen(true)}
              onRegion={(region) => {
                draft.flush();
                onRegion(region);
              }}
              onSetting={(change) => {
                draft.flush();
                onSetting(change);
              }}
              onSelect={select}
              progress={nodeProgress}
              resources={resources}
              selected={selected}
              state={state}
              stories={stories}
            />
          )}
        </div>

        {isFileSheet && <SheetScrim isOpen={isFileOpen} onClose={closeFile} />}
        <Sheet
          className={`ws-panel ws-editor${stacked && phase !== 'review' ? ' is-collapsed' : ''}`}
          id="config-file"
          isDocked={!isFileSheet}
          isHidden={!showFile}
          isOpen={isFileOpen}
          label={filename}
          onClose={closeFile}
          returnFocus={() => fileButton.current}
          size="file"
        >
          <ConfigPanel
            bodyOverlay={
              phase === 'scan' && !stacked ? (
                <Waiting
                  agentLabel={isAgentReading ? agent.label : undefined}
                  found={found}
                  lines={lineCount(header)}
                />
              ) : undefined
            }
            draft={draft}
            filename={filename}
            hasOuterTabs={stacked}
            isDeployed={state.deployment?.status === 'succeeded'}
            isLocked={isLocked}
            isTouch={isTouch}
            jump={jump}
            onClose={isFileSheet ? closeFile : undefined}
            onEditorReady={setEditorHandle}
            onFormatChange={onFormatChange}
            onViewChange={setConfigView}
            phase={phase}
            selected={selected}
            session={session}
            stories={stories}
            view={configView}
            writingHead={
              phase === 'scan' && stacked ? (
                <span className="ws-editor-wait">
                  {found.length === 0 ? 'Nothing found yet' : `${found.length} found so far`}
                </span>
              ) : (
                phase === 'reveal' && (
                  <span
                    className="ws-editor-estimate"
                    title="This estimate is based on AWS list prices for the current draft."
                  >
                    {price.text === 'estimating…' ? (
                      <span className="ws-editor-estimate-label">Estimating…</span>
                    ) : (
                      <>
                        <span className="ws-editor-estimate-label">Estimate so far</span>
                        <AnimatedPrice className="ws-editor-price" countFromZero duration={0} text={price.text} />
                      </>
                    )}
                  </span>
                )
              )
            }
          />
        </Sheet>
        {!hasExisting && saveNote}
      </div>

      {stacked && actions !== null && (
        <div className="ws-bar-slot">
          <ActionBar className="is-ready">{actions}</ActionBar>
        </div>
      )}
      {phase === 'review' && (
        <div
          className="ws-bar-slot"
          data-arrived={arrived ? 'true' : undefined}
          // The page states the estimate; the bar repeats it only where a sheet lies over it, or it is scrolled away.
          data-priceless={stacked || isSheetOpen ? undefined : 'true'}
          data-stale={isBlocked ? 'true' : undefined}
        >
          {onReturn === undefined ? (
            <ActionBar align={barAlign} note={barNote} price={<MonthlyPrice state={state} suffix={monthlySuffix} />}>
              {isBlocked && stacked ? (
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
            <ActionBar align={barAlign} price={<MonthlyPrice state={state} suffix={monthlySuffix} />}>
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

/** A line's tokens without its first `count` characters. */
const dropLeading = (tokens: readonly Token[], count: number): Token[] => {
  let left = count;
  return tokens.flatMap((token) => {
    if (left <= 0) return [token];
    const cut = Math.min(left, token.text.length);
    left -= cut;
    return cut === token.text.length ? [] : [{ ...token, text: token.text.slice(cut) }];
  });
};

/** How many chips the reveal shows at `step`: every chip of the steps told so far. */
const chipCount = (plan: RevealPlan | undefined, step: number): number =>
  plan?.steps.slice(0, step + 1).reduce((sum, entry) => sum + entry.chips.length, 0) ?? 0;

/** Seconds since the analysis began: from when the CLI did, so a page that reloads counts on. */
const useElapsed = (startedAt: string | undefined, isRunning: boolean): number => {
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(isRunning);
  return Math.max(0, Math.round((now - (startedAt === undefined ? mountedAt : Date.parse(startedAt))) / 1000));
};

/** What is being read, by whom, and for how long. */
function ScanStatus({
  agentLabel,
  usesAgent,
  lastTool,
  startedAt,
  isStopped
}: {
  /** Absent while Stacktape reads by itself. */
  agentLabel: string | undefined;
  usesAgent: boolean;
  lastTool: string | undefined;
  startedAt: string | undefined;
  isStopped: boolean;
}) {
  const elapsed = useElapsed(startedAt, !isStopped);
  const activity = lastTool === undefined ? undefined : scanActivity(lastTool);
  return (
    <p className="ws-head-line ws-status">
      <span aria-hidden className="ws-pulse" />
      <span aria-live="polite" className="ws-status-text">
        {agentLabel === undefined ? (
          usesAgent ? (
            'Stacktape is scanning your project'
          ) : (
            'Stacktape is scanning without AI'
          )
        ) : activity === undefined ? (
          `${agentLabel} is analyzing your project`
        ) : (
          <>
            {agentLabel} {activity.text}
            {activity.subject !== undefined && (
              <>
                {' '}
                <code>{activity.subject}</code>
              </>
            )}
          </>
        )}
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

/**
 * The finding the reveal is on, across both panes: the line of code on the left, what it became on the right, with
 * its own price ("$31/mo for this database") once the block is written, in the same beat as the estimate takes it. A
 * resource Stacktape adds for another says so instead of quoting code.
 */
function Finding({
  story,
  citation,
  isPriced
}: {
  story: ResourceStory;
  citation: Citation | undefined;
  isPriced: boolean;
}) {
  const ownPrice = resourcePrice(story);
  return (
    <div className="ws-finding" data-design-choice={story.designChoice === undefined ? undefined : 'true'}>
      <p className="ws-finding-from">
        <EvidenceLine citation={citation} story={story} />
        <span aria-hidden className="ws-finding-leader" />
      </p>
      <p className="ws-finding-to">
        <span className="ws-icon-box">
          <ResourceIcon resourceType={story.type} size={16} />
        </span>
        <strong>{story.plainName}</strong>
        {ownPrice !== undefined && (
          <span className="ws-finding-price" data-shown={isPriced ? 'true' : undefined}>
            {ownPrice}
          </span>
        )}
      </p>
    </div>
  );
}

/** How much of a block the phone's reveal shows. */
const PHONE_YAML_ROWS = 5;

/**
 * The phone's reveal: the finding, the file it came from in the project's tree with its lines under it, and the YAML
 * it became, in one column, where the desktop has two panes side by side.
 */
function PhoneFinding({
  story,
  citation,
  tree,
  typed,
  isPriced
}: {
  story: ResourceStory;
  citation: Citation | undefined;
  tree: ReactNode;
  typed: string;
  isPriced: boolean;
}) {
  const ownPrice = resourcePrice(story);
  // Five rows from the first letter: the block fills its place as it is typed, and nothing under it moves.
  const typedLines = typed.split('\n');
  const yaml = Array.from({ length: PHONE_YAML_ROWS }, (_, index) => typedLines[index] ?? '');
  return (
    <div className="ws-phone-finding">
      <div className="ws-phone-finding-text" key={story.name}>
        <p className="ws-phone-finding-head">
          <ResourceIcon resourceType={story.type} size={16} />
          <strong>{story.plainName}</strong>
          {/* What the block below costs, once it is written: the estimate in the file's header takes it in. */}
          {ownPrice !== undefined && (
            <span className="ws-phone-finding-price" data-shown={isPriced ? 'true' : undefined}>
              {ownPrice}
            </span>
          )}
        </p>
        <p className="ws-phone-finding-why">
          <EvidenceLine citation={citation} story={story} />
        </p>
      </div>
      {tree}
      <div className="ws-excerpt" data-kind="yaml">
        {yaml.map((text, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- consecutive lines being typed; position is identity.
          <div className="ws-excerpt-row" data-focus="true" key={index}>
            <span className="ws-excerpt-text">{text || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** What the analysis is sure of so far, where the file will have it. */
function Waiting({
  found,
  agentLabel,
  lines
}: {
  found: readonly ResourceStory[];
  /** The agent that still reads. */
  agentLabel: string | undefined;
  lines: number;
}) {
  return (
    <div className="ws-waiting" style={{ top: 12 + lines * LINE_HEIGHT }}>
      {found.length > 0 && (
        <ul aria-label="Resources found" className="ws-waiting-found">
          {found.map((story) => (
            <li key={story.name}>
              <span className="ws-icon-box">
                <ResourceIcon resourceType={story.type} size={16} />
              </span>
              {story.plainName}
            </li>
          ))}
        </ul>
      )}
      <p className="ws-waiting-label">
        {found.length === 0
          ? 'Resources will appear here'
          : `${agentLabel ?? 'Stacktape'} is checking the rest of your app`}
      </p>
    </div>
  );
}

/** Under the tree: how many files were read, then what they turned out to be. */
function Chips({ chips, filesRead }: { chips: readonly Chip[]; filesRead: number }) {
  return (
    <div className="ws-found">
      {chips.length === 0 ? (
        filesRead > 0 && `${filesRead} ${filesRead === 1 ? 'file' : 'files'} read`
      ) : (
        <ul aria-label="Resources found" className="ws-found-list">
          {chips.map((chip) => (
            <li data-kind={chip.kind} key={chip.id}>
              <span className="ws-icon-box">
                {chip.kind === 'resource' && chip.type !== undefined ? (
                  <ResourceIcon resourceType={chip.type} size={16} />
                ) : chip.kind === 'secrets' ? (
                  <BiKey aria-hidden size={16} />
                ) : (
                  <BiInfoCircle aria-hidden size={16} />
                )}
              </span>
              {chip.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
