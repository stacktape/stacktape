/**
 * Edits to emitted JavaScript that keep its source map correct.
 *
 * Packaging rewrites some of what Bun emits (chunk specifiers, asset paths, a default export) and moves files into
 * function and layer folders. Bun's maps describe each file as Bun wrote it, where Bun wrote it. Minified output is
 * essentially one line, so an edit that changes a specifier's length moves every later column on that line: a stack
 * trace then names the wrong column. Each such edit goes through here instead, and the map's segments move with the
 * text they describe. A map's `sources` are relative to the project root (`es/artifact-identity`) and travel
 * unchanged with every copy.
 */
import { decode, encode, type SourceMapSegment } from '@jridgewell/sourcemap-codec';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { withoutSourcesContent } from './packaged-source-map';

/** Replaces `code.slice(start, end)` with `text`. An edit neither spans nor inserts a line break. */
export type TextEdit = { start: number; end: number; text: string };

/** A map as read from disk. A map without `mappings` has nothing to move, and is kept. */
export type SourceMapJson = {
  sources?: (string | null)[] | undefined;
  names?: string[] | undefined;
  mappings?: string | undefined;
  [key: string]: unknown;
};

const sortEdits = (code: string, edits: TextEdit[]) => {
  const sorted = edits.toSorted((left, right) => left.start - right.start);
  sorted.forEach((edit, index) => {
    const previous = sorted[index - 1];
    if (edit.end < edit.start || (previous !== undefined && edit.start < previous.end)) {
      throw new Error(`Emitted-code edits overlap at offset ${edit.start}.`);
    }
    if (edit.text.includes('\n') || code.slice(edit.start, edit.end).includes('\n')) {
      throw new Error(`An emitted-code edit at offset ${edit.start} crosses a line break.`);
    }
  });
  return sorted;
};

export const applyTextEdits = (code: string, edits: TextEdit[]): string => {
  let output = '';
  let position = 0;
  for (const edit of sortEdits(code, edits)) {
    output += code.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return output + code.slice(position);
};

const VLQ_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VLQ_VALUES = new Uint8Array(128);
for (let digit = 0; digit < VLQ_DIGITS.length; digit += 1) VLQ_VALUES[VLQ_DIGITS.charCodeAt(digit)] = digit;

const getVlqDigit = (text: string, offset: number) => VLQ_VALUES[text.charCodeAt(offset)] ?? 0;

const encodeVlq = (value: number) => {
  let rest = value < 0 ? -value * 2 + 1 : value * 2;
  let text = '';
  do {
    const digit = rest % 32;
    rest = Math.floor(rest / 32);
    text += VLQ_DIGITS.charAt(rest > 0 ? digit + 32 : digit);
  } while (rest > 0);
  return text;
};

/** The numbers in `text.slice(start, end)`, a part of a map's `mappings` without separators. */
const decodeVlqs = (text: string, start: number, end: number) => {
  const values: number[] = [];
  let value = 0;
  let factor = 1;
  for (let offset = start; offset < end; offset += 1) {
    const digit = getVlqDigit(text, offset);
    value += (digit & 31) * factor;
    if (digit & 32) {
      factor *= 32;
      continue;
    }
    values.push(value % 2 ? -(value - 1) / 2 : value / 2);
    value = 0;
    factor = 1;
  }
  return values;
};

type LineEdit = { start: number; end: number; delta: number };

/** `edits`, sorted, by the line they are on, with columns in place of offsets. */
const groupEditsByLine = (code: string, edits: TextEdit[]) => {
  const editsByLine = new Map<number, LineEdit[]>();
  let line = 0;
  let lineStart = 0;
  let lineEnd = code.indexOf('\n');
  for (const edit of sortEdits(code, edits)) {
    while (lineEnd !== -1 && lineEnd < edit.start) {
      line += 1;
      lineStart = lineEnd + 1;
      lineEnd = code.indexOf('\n', lineStart);
    }
    const lineEdits = editsByLine.get(line) ?? [];
    lineEdits.push({
      start: edit.start - lineStart,
      end: edit.end - lineStart,
      delta: edit.text.length - (edit.end - edit.start)
    });
    editsByLine.set(line, lineEdits);
  }
  return editsByLine;
};

/** Where a line's sorted edits move its columns, which are asked about in ascending order. */
const createColumnShift = (lineEdits: LineEdit[]) => {
  let next = 0;
  let moved = 0;
  return (column: number) => {
    let edit = lineEdits[next];
    // Text inserted at a segment's column goes before it; replaced text starting there begins where it did.
    while (edit !== undefined && column >= (edit.start === edit.end ? edit.start : edit.end)) {
      moved += edit.delta;
      next += 1;
      edit = lineEdits[next];
    }
    const enclosing = edit !== undefined && column > edit.start ? edit : undefined;
    return {
      target: (enclosing?.start ?? column) + moved,
      isInside: enclosing !== undefined,
      /** Every later column moves by as much as this one. */
      isLast: edit === undefined
    };
  };
};

/** The segment of `mappings` that starts at `start`: where its column and the whole segment end, and the column. */
const readSegment = (mappings: string, start: number, lineEnd: number) => {
  const comma = mappings.indexOf(',', start);
  let columnEnd = start + 1;
  while (getVlqDigit(mappings, columnEnd - 1) & 32) columnEnd += 1;
  return {
    end: comma === -1 || comma > lineEnd ? lineEnd : comma,
    columnEnd,
    relativeColumn: decodeVlqs(mappings, start, columnEnd)[0] ?? 0
  };
};

/**
 * `map` for `code` after `edits`. Each segment keeps its original position and moves with the generated text it
 * starts. A segment inside replaced text (which only ever describes the replaced specifier) moves to the start of the
 * replacement, and is dropped there when a segment already starts at that column.
 *
 * Every number in a mapping is relative to the segment before it, so an edit changes one column: that of the first
 * segment behind it. The rest of a map, which can be megabytes long, is copied as text.
 */
const shiftSourceMap = <Map extends SourceMapJson>(map: Map, code: string, edits: TextEdit[]): Map => {
  if (edits.length === 0 || typeof map.mappings !== 'string') return map;
  const { mappings } = map;
  const editsByLine = groupEditsByLine(code, edits);
  const lastEditedLine = Math.max(...editsByLine.keys());
  let output = '';
  /** `mappings` up to here is in `output`. */
  let copied = 0;
  const replace = (start: number, end: number, text: string) => {
    output += mappings.slice(copied, start) + text;
    copied = end;
  };
  /** What dropped segments' source, line, column and name add to the next segment that has them. */
  let dropped = [0, 0, 0, 0];
  const hasDropped = () => dropped.some((value) => value !== 0);

  const shiftLine = (lineStart: number, lineEnd: number, lineEdits: LineEdit[]) => {
    const shiftColumn = createColumnShift(lineEdits);
    let isSettled = lineEdits.length === 0;
    let column = 0;
    let shiftedColumn: number | undefined;
    for (let start = lineStart; start < lineEnd && (!isSettled || hasDropped());) {
      const { end, columnEnd, relativeColumn } = readSegment(mappings, start, lineEnd);
      column += relativeColumn;
      const { target, isInside, isLast } = shiftColumn(column);
      if (isInside && shiftedColumn === target) {
        const fields = decodeVlqs(mappings, columnEnd, end);
        dropped = dropped.map((value, index) => value + (fields[index] ?? 0));
        replace(start - 1, end, '');
      } else {
        const relativeTarget = target - (shiftedColumn ?? 0);
        if (relativeTarget !== relativeColumn) replace(start, columnEnd, encodeVlq(relativeTarget));
        if (end > columnEnd && hasDropped()) {
          const fields = decodeVlqs(mappings, columnEnd, end);
          replace(columnEnd, end, fields.map((value, index) => encodeVlq(value + (dropped[index] ?? 0))).join(''));
          dropped = dropped.map((value, index) => (index < fields.length ? 0 : value));
        }
        shiftedColumn = target;
        isSettled = isLast;
      }
      start = end + 1;
    }
  };

  let lineStart = 0;
  for (let line = 0; line <= lastEditedLine || hasDropped(); line += 1) {
    const lineEnd = mappings.indexOf(';', lineStart);
    shiftLine(lineStart, lineEnd === -1 ? mappings.length : lineEnd, editsByLine.get(line) ?? []);
    if (lineEnd === -1) break;
    lineStart = lineEnd + 1;
  }
  return { ...map, mappings: output + mappings.slice(copied) };
};

/** `code` and its map, both with `edits` applied. */
export const editJavaScript = (
  { code, sourceMap }: { code: string; sourceMap?: SourceMapJson | undefined },
  edits: TextEdit[]
) => ({ code: applyTextEdits(code, edits), sourceMap: sourceMap && shiftSourceMap(sourceMap, code, edits) });

/**
 * The edit that renames the map a file's `sourceMappingURL` comment, its last line, names. A file without a map has no
 * such comment; the same text in it belongs to the project's own code.
 */
export const getSourceMappingUrlEdit = (
  { code, sourceMap }: { code: string; sourceMap?: SourceMapJson | undefined },
  mapName: string
): TextEdit | null => {
  if (!sourceMap) return null;
  const start = code.lastIndexOf('//# sourceMappingURL=');
  const match = start === -1 ? null : /^\/\/# sourceMappingURL=\S+\.js\.map/.exec(code.slice(start));
  return match && { start, end: start + match[0].length, text: `//# sourceMappingURL=${mapName}` };
};

/** Writes `code` to `path` and its source map, when there is one, beside it. */
export const writeJavaScript = async (
  path: string,
  { code, sourceMap }: { code: string; sourceMap?: string | undefined }
) => {
  await Promise.all([writeFile(path, code), sourceMap !== undefined && writeFile(`${path}.map`, sourceMap)]);
};

/**
 * `map` without the mappings of files under `node_modules`, which are most of a map whose bundle carries AWS clients.
 * Stack frames in the project's own code still map to its files. A frame in a dependency keeps its position in the
 * bundle: a segment without a source ends each kept range, so no lookup falls through to the project code before it.
 */
export const withoutDependencyMappings = <Map extends SourceMapJson>(map: Map): Map => {
  if (typeof map.mappings !== 'string') return map;
  const isDependency = map.sources?.map((source) => source?.includes('node_modules/')) ?? [];
  const names: (string | undefined)[] = [];
  const nameIndexes: Record<number, number> = {};
  const keepName = (index: number) => {
    nameIndexes[index] ??= names.push(map.names?.[index]) - 1;
    return nameIndexes[index];
  };
  let mapped = false;
  const lines = decode(map.mappings).map((segments) => {
    const kept: SourceMapSegment[] = [];
    // Node searches all lines together, so a kept range from the line above must end here too.
    if (mapped && segments[0]?.[0] !== 0) {
      kept.push([0]);
      mapped = false;
    }
    for (const segment of segments) {
      if (segment.length !== 1 && !isDependency[segment[1]]) {
        kept.push(
          segment.length === 5 ? [segment[0], segment[1], segment[2], segment[3], keepName(segment[4])] : segment
        );
        mapped = true;
      } else if (mapped) {
        kept.push([segment[0]]);
        mapped = false;
      }
    }
    return kept;
  });
  return { ...map, names, mappings: encode(lines) };
};

/**
 * Writes the JavaScript at `from` to `to` with `edits` applied, and its map, if it has one, to `<to>.map`, shifted to
 * the edited code. The map's `sources` are kept: they are relative to the project root (`es/artifact-identity`), not
 * to the map's folder, so a copy needs no rebase. A `packaged` map omits `sourcesContent`. Returns the edited code.
 */
export const writeEditedJavaScript = async ({
  from,
  to,
  edits,
  packaged
}: {
  from: string;
  to: string;
  /** The edits, or how to compute them from the code. */
  edits: TextEdit[] | ((code: string) => TextEdit[]);
  packaged: boolean;
}): Promise<string> => {
  const code = await readFile(from, 'utf8');
  const textEdits = typeof edits === 'function' ? edits(code) : edits;
  const output = applyTextEdits(code, textEdits);
  if (from !== to || textEdits.length > 0) {
    await writeFile(to, output);
  }
  const mapPath = `${from}.map`;
  if ((from !== to || textEdits.length > 0 || packaged) && existsSync(mapPath)) {
    const map = shiftSourceMap(JSON.parse(await readFile(mapPath, 'utf8')) as SourceMapJson, code, textEdits);
    await writeFile(`${to}.map`, JSON.stringify(packaged ? withoutSourcesContent(map) : map));
  }
  return output;
};
