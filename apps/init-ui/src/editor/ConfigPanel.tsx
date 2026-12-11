import { Spinner } from '@stacktape/ui-react/spinner';
import { Tabs, type Tab } from '@stacktape/ui-react/tabs';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BiCheck, BiCheckCircle, BiChevronRight, BiCopy, BiErrorCircle, BiLayer, BiX } from 'react-icons/bi';
import type { Session } from '../session';
import { FileIcon } from '../workspace/FileIcon';
import type { ResourceStory } from '../workspace/resource-story';
import { resourceBlocks } from './config-blocks';
import { CloudFormationView, TemplateGroupSelect, type TemplateStatus, useCloudFormation } from './CloudFormationView';
import { shownProblems, type ShownProblem } from './config-problems';
import type { ConfigEditorHandle, EditorLabel, EditorProblem } from './ConfigFileEditor';
import type { ConfigFormat, useConfigDraft } from './use-config-draft';

const ConfigFileEditor = lazy(() => import('./ConfigFileEditor'));
const ConfigDiff = lazy(() => import('./ConfigDiff'));

type Phase = 'scan' | 'reveal' | 'review';
/** What the panel shows: the file, or the CloudFormation template it compiles to. */
export type ConfigView = 'file' | 'template';

/** A file name longer than this leaves a narrow panel's head no room for the rest (`stacktape.generated.yml`). */
const LONG_FILENAME = 16;

const FORMAT_NAMES: Record<ConfigFormat, string> = { yaml: 'YAML', typescript: 'TypeScript' };

/** YAML and TypeScript. An edited file is rewritten in the other one, which it has to work for. */
const formatTabs = (shown: ConfigFormat, canConvert: boolean): Array<Tab<ConfigFormat>> =>
  (['yaml', 'typescript'] as const).map((value) => {
    const tab: Tab<ConfigFormat> = { value, label: FORMAT_NAMES[value] };
    if (value === 'typescript') tab.compactLabel = 'TS';
    if (value !== shown && !canConvert) {
      tab.disabled = true;
      tab.title = 'Fix errors before switching';
    }
    return tab;
  });

/** The file's tab carries a dot while its text is the user's own, in the error's colour while it has a problem. */
export function EditedDot({ isBroken }: { isBroken: boolean }) {
  return (
    <span
      className="ws-editor-edited-dot"
      data-broken={isBroken ? 'true' : undefined}
      title={isBroken ? 'Has an error' : 'Has your edits'}
    >
      <span className="sr-only">{isBroken ? 'Has an error' : 'Edited'}</span>
    </span>
  );
}

/**
 * The configuration panel of Analyze and Review: the file, its CloudFormation template, and a status line.
 *
 * While the analysis runs the file is written into it and nothing can be changed. On Review it is the file in the
 * format picked here (YAML or TypeScript), editable with that language's own help, each resource's key line ending in
 * a faint name and price; and, in a second tab, the template it compiles to, one resource's part at a time if picked
 * in the head. The status line under it says whether the file is valid, how to reach suggestions and docs, and whether
 * the text is the user's own; the panel has no instructions above the code.
 */
export function ConfigPanel({
  phase,
  session,
  filename,
  draft,
  view,
  onViewChange,
  hasOuterTabs,
  jump,
  onFormatChange,
  isLocked,
  isDeployed,
  isTouch,
  stories,
  selected,
  writingHead,
  bodyOverlay,
  onEditorReady,
  onClose
}: {
  phase: Phase;
  session: Session;
  filename: string;
  draft: ReturnType<typeof useConfigDraft>;
  view: ConfigView;
  onViewChange: (view: ConfigView) => void;
  /** The page's own tabs choose between the file and its template (a window that shows one pane at a time). */
  hasOuterTabs: boolean;
  /** Brings a line of the file into view; a new object does it again. */
  jump: { line: number | undefined } | undefined;
  onFormatChange: (format: ConfigFormat) => void;
  /** Disconnected from the CLI, or a deploy is running: nothing can be changed. */
  isLocked: boolean;
  /** Locked because this is what runs on AWS now. */
  isDeployed: boolean;
  /** Nothing to hover with: a tap on a key opens its docs. */
  isTouch: boolean;
  stories: Readonly<Record<string, ResourceStory>>;
  /** The resource picked on the diagram. */
  selected: string | undefined;
  /** The head's right side while the file is written (the estimate so far). */
  writingHead?: ReactNode;
  /** Drawn over the editor while the analysis runs (the rows waiting for findings). */
  bodyOverlay?: ReactNode;
  onEditorReady: (handle: ConfigEditorHandle) => void;
  /** Closes the sheet the panel is in, when it is in one. */
  onClose?: (() => void) | undefined;
}) {
  const isReview = phase === 'review';
  /** The edit next to the generated file, instead of the editor. */
  const [isComparing, setComparing] = useState(false);
  useEffect(() => {
    if (!draft.isEdited) setComparing(false);
  }, [draft.isEdited]);
  const [inEditor, setInEditor] = useState<readonly EditorProblem[]>([]);
  const [handle, setHandle] = useState<ConfigEditorHandle | undefined>(undefined);

  const language = draft.shown;
  const text = draft.text;
  const blocks = useMemo(() => (text === undefined ? {} : resourceBlocks(text, language)), [text, language]);
  const keyLines = useMemo(
    () => Object.fromEntries(Object.entries(blocks).map(([name, range]) => [name, range.from])),
    [blocks]
  );
  // A faint name and price after each resource's key line.
  const labels = useMemo((): EditorLabel[] => {
    if (!isReview) return [];
    return Object.entries(blocks).flatMap(([name, range]) => {
      const story = stories[name];
      if (story === undefined) return [];
      return [
        {
          line: range.from,
          text: `${story.plainName}${story.priceLabel === undefined ? '' : ` · ${story.priceLabel}`}`
        }
      ];
    });
  }, [isReview, blocks, stories]);
  const highlight = selected === undefined ? undefined : blocks[selected];

  const ready = useCallback(
    (next: ConfigEditorHandle) => {
      setHandle(next);
      onEditorReady(next);
    },
    [onEditorReady]
  );
  // A format switch brings a new editor and its own problems.
  useEffect(() => {
    setInEditor([]);
  }, [language]);

  const isBlocked = draft.gate === 'blocked';
  const problems = useHeld(
    useMemo(
      () => shownProblems(draft.problems, inEditor, { isBlocked, isUnreadable: draft.isUnreadable }),
      [draft.problems, inEditor, isBlocked, draft.isUnreadable]
    ),
    draft.gate !== 'checking'
  );

  const showsTemplate = isReview && view === 'template';
  const comparing = isReview && isComparing && draft.isEdited && !showsTemplate;
  const goToLine = (line: number | undefined) => {
    setComparing(false);
    onViewChange('file');
    // The editor has its place back by then.
    setTimeout(() => handle?.goToLine(line ?? 1), 60);
  };
  const goToLineRef = useRef(goToLine);
  goToLineRef.current = goToLine;
  const jumped = useRef<typeof jump>(undefined);
  useEffect(() => {
    // Asked for before the editor is up (Review opened at a line), it waits for it.
    if (jump === undefined || jumped.current === jump || handle === undefined) return;
    jumped.current = jump;
    goToLineRef.current(jump.line);
  }, [jump, handle]);

  // Compiled while it is shown, from a file that works; a broken one leaves the last template, out of date.
  const cf = useCloudFormation({
    session,
    source: showsTemplate && draft.gate === 'open' ? draft.sourceYaml : undefined,
    isBlocked,
    focus: selected
  });
  const changeFormat = (next: ConfigFormat) => {
    onFormatChange(next);
    if (draft.isEdited && next !== language) draft.convert(next);
  };

  const fileEditor =
    language === 'typescript' && isReview && text === undefined ? (
      <EditorLoading text={`Generating ${filename}…`} />
    ) : (
      <ConfigFileEditor
        docsOnTap={isTouch}
        highlight={highlight}
        key={language}
        labels={labels}
        language={language}
        onChange={draft.change}
        // While the file is being written, half of it is in the editor: what is wrong with that half says nothing.
        {...(isReview ? { onProblems: setInEditor } : {})}
        onReady={ready}
        problems={draft.problems}
        readOnly={!isReview || isLocked}
        readOnlyMessage={
          isReview
            ? isDeployed
              ? `This stack is deployed. Edit ${filename} in your project and deploy again.`
              : "You can't edit the file during a deploy or while disconnected from stacktape init."
            : 'You can edit the file once it finishes generating.'
        }
        resourceNames={keyLines}
        // The reveal lines a block up with its code, which can need the last lines higher than the bottom.
        scrollBeyondLastLine={phase === 'reveal'}
        value={isReview ? (text ?? '') : undefined}
      />
    );

  return (
    <>
      <header
        className="ws-editor-head"
        data-long={isReview && !hasOuterTabs && filename.length > LONG_FILENAME ? 'true' : undefined}
      >
        {!isReview ? (
          <span className="ws-editor-file">
            <FileIcon path={filename} />
            {filename}
          </span>
        ) : hasOuterTabs ? null : (
          <Tabs
            appearance="underline"
            ariaLabel="Configuration view"
            className="ws-editor-tabs"
            onValueChange={onViewChange}
            tabs={[
              {
                value: 'file' as const,
                label: filename,
                icon: <FileIcon path={filename} />,
                ...(draft.isEdited ? { suffix: <EditedDot isBroken={isBlocked} /> } : {})
              },
              {
                value: 'template' as const,
                label: 'CloudFormation',
                icon: <BiLayer size={15} />,
                title: 'The file compiles to this read-only CloudFormation template. Only a deploy changes AWS.'
              }
            ]}
            value={view}
            width="fit"
          />
        )}
        {!isReview ? (
          <span className="ws-editor-head-end">{writingHead}</span>
        ) : (
          <span className="ws-editor-head-end" data-fills={hasOuterTabs ? 'true' : undefined}>
            {showsTemplate ? (
              <TemplateGroupSelect cf={cf} opensTowards={hasOuterTabs ? 'right' : 'left'} stories={stories} />
            ) : (
              <Tabs
                appearance="segmented"
                ariaLabel="File format"
                className="ws-editor-format"
                onValueChange={changeFormat}
                size="small"
                tabs={formatTabs(language, !draft.isEdited || draft.gate === 'open')}
                value={language}
                width="fit"
              />
            )}
            <CopyButton text={showsTemplate ? cf.ready?.text : text} what={showsTemplate ? 'template' : 'file'} />
            {onClose !== undefined && (
              <button
                aria-label="Close"
                className="ws-editor-icon-button ws-editor-close"
                onClick={onClose}
                type="button"
              >
                <BiX aria-hidden size={20} />
              </button>
            )}
          </span>
        )}
      </header>
      <div className="ws-editor-body">
        {bodyOverlay}
        <div className="ws-editor-pane" hidden={showsTemplate || comparing}>
          <Suspense fallback={<EditorLoading />}>{fileEditor}</Suspense>
        </div>
        {comparing && (
          <div className="ws-editor-pane">
            <Suspense fallback={<EditorLoading />}>
              <ConfigDiff language={language} modified={text ?? ''} original={draft.generatedText ?? ''} />
            </Suspense>
          </div>
        )}
        {showsTemplate && (
          <div className="ws-editor-pane">
            <CloudFormationView
              cf={cf}
              fix={
                isBlocked
                  ? {
                      message: problems[0]?.message,
                      label: goToLabel(problems[0]?.line),
                      go: () => goToLine(problems[0]?.line)
                    }
                  : undefined
              }
              stories={stories}
            />
          </div>
        )}
      </div>
      {isReview ? (
        <footer className="ws-editor-status">
          {showsTemplate ? (
            <TemplateStatusRow status={cf.status} />
          ) : (
            <>
              {draft.refused !== undefined ? (
                <p className="ws-problem" data-tone="warn">
                  <BiErrorCircle aria-hidden size={15} />
                  <span className="ws-problem-text">{draft.refused}</span>
                </p>
              ) : (
                problems.length > 0 && (
                  <ProblemRow isChecking={draft.gate === 'checking'} onGoTo={goToLine} problems={problems} />
                )
              )}
              <FileStatusRow
                comparing={comparing}
                draft={draft}
                hasProblems={problems.length > 0}
                isTouch={isTouch}
                onCompare={() => setComparing((current) => !current)}
              />
            </>
          )}
        </footer>
      ) : null}
    </>
  );
}

/** The last value there was an answer for: what is on screen while the next one is worked out. */
const useHeld = <T,>(value: T, isSettled: boolean): T => {
  const held = useRef(value);
  if (isSettled) held.current = value;
  return held.current;
};

const goToLabel = (line: number | undefined) => (line === undefined ? 'Go to the file' : `Go to line ${line}`);

/** What is wrong with the file, whole, with its line first. A click goes to the line. */
function ProblemRow({
  problems,
  isChecking,
  onGoTo
}: {
  problems: readonly ShownProblem[];
  /** The text has changed since: this is what it said before. */
  isChecking: boolean;
  onGoTo: (line: number | undefined) => void;
}) {
  const [index, setIndex] = useState(0);
  const at = Math.min(index, problems.length - 1);
  const problem = problems[at]!;
  return (
    <div
      className="ws-problem"
      data-checking={isChecking ? 'true' : undefined}
      data-tone={problem.isBlocking ? 'error' : 'warn'}
    >
      <button className="ws-problem-go" onClick={() => onGoTo(problem.line)} type="button">
        <BiErrorCircle aria-hidden size={15} />
        <span className="ws-problem-text">
          {problem.line !== undefined && <strong>Line {problem.line}</strong>} {problem.message}
        </span>
      </button>
      {problems.length > 1 && (
        <button
          aria-label="Next problem"
          className="ws-problem-next"
          onClick={() => {
            const next = (at + 1) % problems.length;
            setIndex(next);
            onGoTo(problems[next]!.line);
          }}
          type="button"
        >
          {at + 1} of {problems.length}
          <BiChevronRight aria-hidden size={16} />
        </button>
      )}
    </div>
  );
}

/** One line under the code: whether the file works, how to get help in it, and what to do with your own edits. */
function FileStatusRow({
  draft,
  hasProblems,
  isTouch,
  comparing,
  onCompare
}: {
  draft: ReturnType<typeof useConfigDraft>;
  /** The row above says what is wrong. */
  hasProblems: boolean;
  isTouch: boolean;
  comparing: boolean;
  onCompare: () => void;
}) {
  return (
    <div className="ws-status-row">
      <span className="ws-status-main">
        {draft.gate === 'checking' ? (
          <span className="ws-statusbar-note">
            <Spinner /> Checking
          </span>
        ) : (
          !hasProblems && (
            <span className="ws-statusbar-ok">
              <BiCheckCircle aria-hidden size={14} />
              Valid
            </span>
          )
        )}
        {draft.undoable !== undefined && (
          <span className="ws-status-edited">
            {draft.undoable === 'discard' ? 'Edits discarded' : `Rewritten as ${FORMAT_NAMES[draft.shown]}`}
          </span>
        )}
      </span>
      {draft.isEdited || draft.undoable !== undefined ? (
        <span className="ws-status-actions">
          {draft.undoable !== undefined && (
            <button className="ws-status-button" onClick={draft.undo} type="button">
              Undo
            </button>
          )}
          {draft.isEdited && (
            <>
              <button aria-pressed={comparing} className="ws-status-button" onClick={onCompare} type="button">
                {comparing ? 'Hide changes' : 'Show changes'}
              </button>
              <button className="ws-status-button" onClick={draft.discard} type="button">
                Discard edits
              </button>
            </>
          )}
        </span>
      ) : (
        // Hints are for finding your way in; once the text is the user's own, the line is about the edit.
        <span className="ws-statusbar-hints">
          {isTouch ? (
            'Tap a key for docs'
          ) : (
            <>
              <span className="ws-statusbar-hint">
                <kbd>Ctrl</kbd>
                <kbd>Space</kbd> suggestions
              </span>
              <span className="ws-statusbar-hint">Hover a key for docs</span>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/** The same line under the template. */
function TemplateStatusRow({ status }: { status: TemplateStatus }) {
  return (
    <div className="ws-status-row">
      <span
        className="ws-statusbar-note"
        title="stacktape init compiles this template on your machine. Nothing is sent to AWS."
      >
        {status === 'compiling' ? (
          <>
            <Spinner /> Compiling locally without AWS
          </>
        ) : status === 'stale' ? (
          'Out of date until you fix the file'
        ) : status === 'failed' ? (
          'Not compiled'
        ) : (
          <>
            Stage {status.stage} in {status.region}
            <span className="ws-status-wide">, compiled locally without AWS</span>
          </>
        )}
      </span>
      {typeof status === 'object' && <span className="ws-statusbar-hints ws-statusbar-readonly">Read-only</span>}
    </div>
  );
}

function CopyButton({ text, what }: { text: string | undefined; what: 'file' | 'template' }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      aria-label={copied ? 'Copied' : `Copy ${what}`}
      className="ws-editor-icon-button"
      disabled={text === undefined}
      onClick={async () => {
        if (text === undefined) return;
        await navigator.clipboard?.writeText(text);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1400);
      }}
      title={copied ? 'Copied' : `Copy ${what}`}
      type="button"
    >
      {copied ? <BiCheck aria-hidden size={16} /> : <BiCopy aria-hidden size={15} />}
    </button>
  );
}

function EditorLoading({ text = 'Loading editor…' }: { text?: ReactNode }) {
  return (
    <div className="ws-editor-loading">
      <Spinner /> {text}
    </div>
  );
}
