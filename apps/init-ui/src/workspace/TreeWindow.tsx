import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { BiCheck, BiChevronDown, BiChevronRight, BiFolder } from 'react-icons/bi';
import { FileIcon } from './FileIcon';
import { fitTree, isEnvironmentFile, moreLabel, rowOf, type TreeDirectory, type TreeRow } from './file-tree';
import type { Token } from './syntax';

/** Matches `.ws-tree-row` in `workspace.css`. */
export const TREE_ROW = 24;
/** The room a focused file's lines take under its row: `.ws-tree-excerpt`, two 20 px lines with padding and margin. */
export const EXCERPT_HEIGHT = 3 * TREE_ROW;
/** Matches `.ws-tree`: the room above the first row and under the last one. */
export const TREE_PADDING = 8;

/** What the analysis did with a file: reading it now, read it, or (in the reveal) cited it for a resource. */
export type TreeMark = 'reading' | 'read' | 'cited';

/** The lines under the file in focus: the ones that called for the resource being written, as the file has them. */
export type TreeFocus = {
  path: string;
  lines: ReadonlyArray<{ number: number; tokens: readonly Token[]; lit: boolean }>;
};

/**
 * The project as a file tree, in an editor-like window: the scan's left pane.
 *
 * It fits the rows the window has (`fitTree`): at most two files a folder. While the analysis reads, the rows stay
 * where they are: a scanner line sweeps down them, the file being read is lit and files read keep a check, on their
 * own row or on the folder they are counted in. In the reveal, the file a resource came from is lit, with the lines that called for it right
 * under its row; the host scrolls those lines level with the block written beside them (through `bodyRef`).
 */
export function TreeWindow({
  title,
  meta,
  tree,
  pinned,
  marks,
  notes,
  focus,
  isScanning,
  reducedMotion,
  budget: fixedBudget,
  onBudget,
  compact = false,
  reserve = EXCERPT_HEIGHT,
  hasRunway = false,
  footer,
  bodyRef: hostBodyRef
}: {
  /** The window's header: the project's folder name. */
  title: ReactNode;
  /** The header's end: "55 files". */
  meta?: ReactNode;
  /** Undefined while the file names load. */
  tree: TreeDirectory | undefined;
  /** Files that must be on screen. */
  pinned: ReadonlySet<string>;
  marks: ReadonlyMap<string, TreeMark>;
  /** What a cited file became, at the end of its row: "Next.js site, Postgres database". */
  notes?: ReadonlyMap<string, string>;
  focus?: TreeFocus | undefined;
  isScanning: boolean;
  reducedMotion: boolean;
  /** Rows to fit, instead of as many as the window's height has room for. */
  budget?: number;
  /** The rows the window's height has room for. */
  onBudget?: (rows: number) => void;
  compact?: boolean;
  /**
   * Pixels kept free of rows: for a focused file's lines, and for whatever arrives under the window later, so the tree
   * does not refold when the reveal begins.
   */
  reserve?: number;
  /** Room under the tree, so the host can scroll any file up level with the block it is writing beside it. */
  hasRunway?: boolean;
  /** One line under the tree. */
  footer?: ReactNode;
  bodyRef?: RefObject<HTMLDivElement | null> | undefined;
}) {
  const ownBodyRef = useRef<HTMLDivElement>(null);
  const bodyRef = hostBodyRef ?? ownBodyRef;
  const [bodyHeight, setBodyHeight] = useState(0);
  const measured = Math.floor((bodyHeight - 2 * TREE_PADDING - reserve) / TREE_ROW);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (fixedBudget !== undefined || body === null) return;
    const measure = () => setBodyHeight(body.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [bodyRef, fixedBudget]);
  const budget = Math.max(6, fixedBudget === undefined ? measured : fixedBudget - Math.ceil(reserve / TREE_ROW));
  useLayoutEffect(() => {
    if (fixedBudget === undefined && measured > 0) onBudget?.(budget);
  }, [fixedBudget, measured, budget, onBudget]);
  const rows = useMemo(
    () => (tree === undefined || (fixedBudget === undefined && measured <= 0) ? [] : fitTree(tree, { pinned, budget })),
    [tree, pinned, budget, fixedBudget, measured]
  );

  /** What each row says of the files it stands for. */
  const rowMarks = useMemo(() => {
    const all = new Map<string, RowMark>();
    for (const [path, mark] of marks) {
      const row = rowOf(rows, path);
      if (row === undefined) continue;
      const known = all.get(row.key) ?? { read: 0 };
      all.set(
        row.key,
        mark === 'reading'
          ? { ...known, reading: path }
          : { ...known, read: known.read + 1, ...(mark === 'cited' ? { isCited: true } : {}) }
      );
    }
    return all;
  }, [rows, marks]);

  // A file the analysis opens comes into view, if the tree is taller than the window; so does a focused file, unless
  // the host lines it up itself.
  const reading = [...marks].find(([, mark]) => mark === 'reading')?.[0];
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const target = focus === undefined ? (reading === undefined ? undefined : 'reading') : 'focus';
    if (body === null || target === undefined || (target === 'focus' && hostBodyRef !== undefined)) return;
    const row = body.querySelector<HTMLElement>(target === 'reading' ? '[data-mark="reading"]' : '.ws-tree-excerpt');
    if (row === null) return;
    const top = row.offsetTop;
    if (top < body.scrollTop + 8 || top + row.offsetHeight > body.scrollTop + body.clientHeight - 8) {
      body.scrollTo({ top: Math.max(0, top - body.clientHeight * 0.35), behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }, [reading, focus, rows, bodyRef, hostBodyRef, reducedMotion]);

  const contentHeight = rows.length * TREE_ROW + (focus === undefined ? 0 : EXCERPT_HEIGHT);
  const sweepHeight =
    Math.max(1, Math.floor((Math.min(contentHeight, bodyHeight) - TREE_PADDING) / TREE_ROW)) * TREE_ROW;
  // Only a tree that goes on below the window fades out there.
  const isCut = focus === undefined && bodyHeight > 0 && rows.length * TREE_ROW + 2 * TREE_PADDING > bodyHeight;

  return (
    <div
      className="ws-window ws-tree-window"
      data-compact={compact ? 'true' : undefined}
      data-focus={focus === undefined ? undefined : 'true'}
    >
      <div className="ws-tree-head">
        <span className="ws-tree-title">
          <BiFolder aria-hidden size={15} />
          <span className="ws-tree-title-text">{title}</span>
        </span>
        {meta !== undefined && <span className="ws-window-meta">{meta}</span>}
      </div>
      <div aria-hidden className="ws-window-fade" />
      <div
        className="ws-window-body ws-tree-body"
        ref={bodyRef}
        style={{
          // Down the rows the window shows, not past its bottom edge.
          ['--ws-sweep-h' as string]: `${sweepHeight}px`,
          // About 50 ms a row: a quick pass over a short tree, never a crawl over a long one.
          ['--ws-sweep-ms' as string]: `${Math.min(2400, Math.max(1100, rows.length * 50))}ms`
        }}
      >
        {tree === undefined ? (
          <GhostRows />
        ) : tree.fileCount === 0 ? (
          <p className="ws-tree-empty">No files in this folder</p>
        ) : (
          <div className="ws-tree" role="tree" aria-label="Project files">
            {rows.map((row) => (
              <Row
                focus={focus}
                key={row.key}
                mark={rowMarks.get(row.key)}
                note={row.kind === 'file' ? notes?.get(row.path) : undefined}
                row={row}
              />
            ))}
            {hasRunway && <div aria-hidden className="ws-window-runway" />}
          </div>
        )}
        {isScanning && !reducedMotion && rows.length > 0 && <div aria-hidden className="ws-beam ws-tree-beam" />}
        {isCut && <div aria-hidden className="ws-window-more" />}
      </div>
      {footer}
    </div>
  );
}

/** The files a row stands for that the analysis read or is reading. */
type RowMark = { reading?: string; read: number; isCited?: boolean };

function Row({
  row,
  mark,
  note,
  focus
}: {
  row: TreeRow;
  mark: RowMark | undefined;
  note: string | undefined;
  focus: TreeFocus | undefined;
}) {
  const style = { ['--ws-depth' as string]: row.depth };
  if (row.kind === 'directory') {
    return (
      <div
        aria-expanded={row.open}
        className="ws-tree-row"
        data-kind="directory"
        data-mark={mark?.reading === undefined ? undefined : 'reading'}
        role="treeitem"
        style={style}
      >
        {row.open ? (
          <BiChevronDown aria-hidden className="ws-tree-chevron" size={14} />
        ) : (
          <BiChevronRight aria-hidden className="ws-tree-chevron" size={14} />
        )}
        <span className="ws-tree-name">{row.label}</span>
        {!row.open && (
          <span className="ws-tree-count">
            {row.fileCount} {row.fileCount === 1 ? 'file' : 'files'}
          </span>
        )}
        <CountedMark mark={mark} path={row.path} />
      </div>
    );
  }
  if (row.kind === 'more') {
    return (
      <div
        className="ws-tree-row"
        data-kind="more"
        data-mark={mark?.reading === undefined ? undefined : 'reading'}
        role="treeitem"
        style={style}
      >
        <span className="ws-tree-more">{moreLabel(row)}</span>
        <CountedMark mark={mark} path={row.path} />
      </div>
    );
  }
  const isFocus = focus?.path === row.path;
  const state: TreeMark | undefined =
    mark === undefined ? undefined : mark.reading !== undefined ? 'reading' : mark.isCited === true ? 'cited' : 'read';
  // The agent asks for an environment file and gets the names of its variables, never their values.
  const namesOnly = isEnvironmentFile(row.path);
  return (
    <>
      <div
        className="ws-tree-row"
        data-focus={isFocus ? 'true' : undefined}
        data-kind="file"
        data-mark={state}
        data-path={row.path}
        role="treeitem"
        style={style}
        title={row.path}
      >
        <FileIcon path={row.path} />
        <span className="ws-tree-name">{row.name}</span>
        {(state === 'read' || state === 'cited') && (
          <BiCheck aria-label={state === 'cited' ? 'Used in config' : 'Read'} className="ws-tree-check" size={15} />
        )}
        {note !== undefined ? (
          <span className="ws-tree-note">
            <span aria-hidden>→</span> {note}
          </span>
        ) : state === 'reading' ? (
          <span className="ws-tree-state">{namesOnly ? 'reading names only, no values' : 'reading'}</span>
        ) : (
          namesOnly && state !== undefined && <span className="ws-tree-note">names only, no values</span>
        )}
      </div>
      {isFocus && focus.lines.length > 0 && (
        <div className="ws-tree-excerpt" style={style}>
          {focus.lines.map((line) => (
            <div className="ws-tree-excerpt-row" data-focus={line.lit ? 'true' : undefined} key={line.number}>
              <span className="ws-tree-excerpt-number">{line.number}</span>
              <span className="ws-tree-excerpt-text">
                {line.tokens.length === 0
                  ? ' '
                  : line.tokens.map((token, index) =>
                      token.kind === 'plain' ? (
                        token.text
                      ) : (
                        // oxlint-disable-next-line react/no-array-index-key -- runs of one line; position is identity.
                        <span className={`ws-tok-${token.kind}`} key={index}>
                          {token.text}
                        </span>
                      )
                    )}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The same for a folder or "+N more": the files in it have no row of their own. `path` is the folder's. */
function CountedMark({ mark, path }: { mark: RowMark | undefined; path: string }) {
  if (mark === undefined) return null;
  return mark.reading === undefined ? (
    <span className="ws-tree-note">{mark.read} read</span>
  ) : (
    <span className="ws-tree-state">
      reading {path === '' ? mark.reading : mark.reading.slice(path.length + 1)}
      {isEnvironmentFile(mark.reading) && ', names only'}
    </span>
  );
}

/** Before the file names arrive (a moment): faint rows where the tree will be. */
function GhostRows() {
  return (
    <div aria-hidden className="ws-tree">
      {[
        [0, 9],
        [1, 14],
        [1, 11],
        [0, 7],
        [1, 16],
        [0, 12],
        [0, 10]
      ].map(([depth, width], index) => (
        <div
          className="ws-tree-row"
          // oxlint-disable-next-line react/no-array-index-key -- a fixed set of placeholder rows.
          key={index}
          style={{ ['--ws-depth' as string]: depth }}
        >
          <span className="ws-ghost-row" style={{ width: `${width}ch`, animationDelay: `${index * 90}ms` }} />
        </div>
      ))}
    </div>
  );
}
