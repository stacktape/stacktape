import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BiChevronDown, BiChevronRight, BiFolder } from 'react-icons/bi';
import { FileIcon } from './FileIcon';
import { fitTree, moreLabel, rowOf, type TreeDirectory, type TreeRow } from './file-tree';
import { isEnvironmentFile } from './scan-activity';

/** Matches `.ws-tree-row` in `workspace.css`. */
const TREE_ROW = 24;
/** Matches `.ws-tree`: the room above the first row and under the last one. */
const TREE_PADDING = 8;

/**
 * The project as a file tree, under the resources the scan found: it shows that the scan goes through the user's own
 * project, and nothing more.
 *
 * It folds to the rows its room has when it first shows (`fitTree`). The rows then stay, though resources found above
 * take some of that room. While the scan runs a scanner line sweeps down them, and the row of the file being read (its
 * own, or the folded folder it is in) is softly lit and kept in view.
 */
export function TreeWindow({
  title,
  tree,
  reading,
  isScanning,
  isAgentReading,
  coveredRoom,
  reducedMotion
}: {
  /** The window's header: the project's folder name. */
  title: string;
  /** Undefined while the file names load. */
  tree: TreeDirectory | undefined;
  /** The file being read right now. */
  reading: string | undefined;
  isScanning: boolean;
  /** A coding agent reads, not Stacktape's own scan. */
  isAgentReading: boolean;
  /** How much of the window's lower end is under something else. The file being read is kept above it. */
  coveredRoom: number;
  reducedMotion: boolean;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyHeight, setBodyHeight] = useState(0);
  /** The most room the tree has had: less of it later hides rows, and never folds them again. */
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    const measure = () => {
      setBodyHeight(body.clientHeight);
      setRoom((most) => Math.max(most, body.clientHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  const budget = Math.max(6, Math.floor((room - 2 * TREE_PADDING) / TREE_ROW));
  const rows = useMemo(() => (tree === undefined || room <= 0 ? [] : fitTree(tree, { budget })), [tree, budget, room]);
  const readingRow = reading === undefined ? undefined : rowOf(rows, reading)?.key;

  // The file being read comes into view, if the tree is taller than the window.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const row = body?.querySelector<HTMLElement>('.ws-tree-row[data-reading]');
    if (!body || !row) return;
    const top = row.offsetTop;
    // At least the first row, in a window that is hardly taller than what covers it.
    const visible = Math.max(TREE_ROW + 16, body.clientHeight - coveredRoom);
    if (top < body.scrollTop + 8 || top + row.offsetHeight > body.scrollTop + visible - 8) {
      // By whole rows, so none is cut at the top.
      const above = Math.round((visible * 0.35) / TREE_ROW) * TREE_ROW;
      body.scrollTo({ top: Math.max(0, top - above), behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }, [readingRow, rows, coveredRoom, reducedMotion]);

  const sweepHeight =
    Math.max(1, Math.floor((Math.min(rows.length * TREE_ROW, bodyHeight) - TREE_PADDING) / TREE_ROW)) * TREE_ROW;
  // Only a tree that goes on below the window fades out there.
  const isCut = bodyHeight > 0 && rows.length * TREE_ROW + 2 * TREE_PADDING > bodyHeight;

  // So the last row can be scrolled clear of what covers it, and the tree still stops at a whole row.
  const roomBelow = coveredRoom + (Math.max(0, bodyHeight - coveredRoom) % TREE_ROW);

  return (
    <div className="ws-window ws-tree-window">
      <div className="ws-tree-head">
        <span className="ws-tree-title">
          <BiFolder aria-hidden size={15} />
          <span className="ws-tree-title-text">{title}</span>
        </span>
      </div>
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
          <div className="ws-tree" role="tree" aria-label="Project files" style={{ paddingBottom: roomBelow }}>
            {rows.map((row) => (
              <Row isAgentReading={isAgentReading} isReading={row.key === readingRow} key={row.key} row={row} />
            ))}
          </div>
        )}
        {isScanning && !reducedMotion && rows.length > 0 && <div aria-hidden className="ws-beam ws-tree-beam" />}
      </div>
      {isCut && <div aria-hidden className="ws-window-more" />}
    </div>
  );
}

function Row({ row, isReading, isAgentReading }: { row: TreeRow; isReading: boolean; isAgentReading: boolean }) {
  const shared = {
    className: 'ws-tree-row',
    'data-kind': row.kind,
    'data-reading': isReading ? 'true' : undefined,
    role: 'treeitem',
    style: { ['--ws-depth' as string]: row.depth }
  };
  if (row.kind === 'directory') {
    return (
      <div {...shared} aria-expanded={row.open}>
        {row.open ? (
          <BiChevronDown aria-hidden className="ws-tree-chevron" size={14} />
        ) : (
          <BiChevronRight aria-hidden className="ws-tree-chevron" size={14} />
        )}
        <span className="ws-tree-name">{row.label}</span>
      </div>
    );
  }
  if (row.kind === 'more') {
    return (
      <div {...shared}>
        <span className="ws-tree-more">{moreLabel(row)}</span>
      </div>
    );
  }
  return (
    <div
      {...shared}
      data-path={row.path}
      // The agent asks for an environment file and gets the names of its variables, never their values.
      title={isAgentReading && isEnvironmentFile(row.path) ? `${row.path}\nreading names only, no values` : row.path}
    >
      <FileIcon path={row.path} />
      <span className="ws-tree-name">{row.name}</span>
    </div>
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
