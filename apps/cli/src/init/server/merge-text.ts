type Hunk = { start: number; end: number; lines: string[] };

/** What turned `base` into `changed`: base lines `start` to `end` became `lines`. */
const hunksOf = (base: string[], changed: string[]): Hunk[] => {
  // The longest common run of lines, filled from the end so it can be read from the start.
  const width = changed.length + 1;
  const common = new Uint32Array((base.length + 1) * width);
  for (let row = base.length - 1; row >= 0; row -= 1) {
    for (let column = changed.length - 1; column >= 0; column -= 1) {
      common[row * width + column] =
        base[row] === changed[column]
          ? common[(row + 1) * width + column + 1]! + 1
          : Math.max(common[(row + 1) * width + column]!, common[row * width + column + 1]!);
    }
  }
  const hunks: Hunk[] = [];
  let row = 0;
  let column = 0;
  while (row < base.length || column < changed.length) {
    if (row < base.length && column < changed.length && base[row] === changed[column]) {
      row += 1;
      column += 1;
      continue;
    }
    const hunk: Hunk = { start: row, end: row, lines: [] };
    while (
      (row < base.length || column < changed.length) &&
      !(row < base.length && column < changed.length && base[row] === changed[column])
    ) {
      if (
        column >= changed.length ||
        (row < base.length && common[(row + 1) * width + column]! >= common[row * width + column + 1]!)
      ) {
        row += 1;
      } else {
        hunk.lines.push(changed[column]!);
        column += 1;
      }
    }
    hunk.end = row;
    hunks.push(hunk);
  }
  return hunks;
};

const isSame = (left: Hunk, right: Hunk): boolean =>
  left.start === right.start && left.end === right.end && left.lines.join('\n') === right.lines.join('\n');

const overlaps = (left: Hunk, right: Hunk): boolean => left.start < right.end && right.start < left.end;

/**
 * The change from `base` to `next` made to `edited`, a text someone else changed from the same `base`. Undefined when
 * both changed the same lines.
 */
export const mergeText = ({
  base,
  next,
  edited
}: {
  base: string;
  next: string;
  edited: string;
}): string | undefined => {
  const lines = base.split('\n');
  const theirs = hunksOf(lines, edited.split('\n'));
  const ours = hunksOf(lines, next.split('\n')).filter((hunk) => !theirs.some((other) => isSame(hunk, other)));
  if (ours.some((hunk) => theirs.some((other) => overlaps(hunk, other)))) return undefined;
  // Two additions at one place are both kept, the edit's first.
  const hunks = [...theirs, ...ours].toSorted((left, right) => left.start - right.start || left.end - right.end);
  const merged: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    merged.push(...lines.slice(at, hunk.start), ...hunk.lines);
    at = Math.max(at, hunk.end);
  }
  return [...merged, ...lines.slice(at)].join('\n');
};

/** Lines of a file that changed: the line of the new file they start at, what stood there, and what does now. */
export type ChangedLines = { line: number; removed: string[]; added: string[] };

/** What changed from one version of a file to the next. */
export const changedLines = (before: string, after: string): ChangedLines[] => {
  const lines = before.split('\n');
  let shift = 0;
  return hunksOf(lines, after.split('\n')).map(({ start, end, lines: added }) => {
    const line = start + shift + 1;
    shift += added.length - (end - start);
    return { line, removed: lines.slice(start, end), added };
  });
};
