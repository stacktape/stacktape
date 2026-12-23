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
import type { SourceMapSegment } from '@jridgewell/sourcemap-codec';
import { decode, encode } from '@jridgewell/sourcemap-codec';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { withoutSourcesContent } from './packaged-source-map';

/** Replaces `code.slice(start, end)` with `text`. An edit neither spans nor inserts a line break. */
export type TextEdit = { start: number; end: number; text: string };

/** A map as read from disk. A map without `mappings` has nothing to move, and is kept. */
export type SourceMapJson = {
  sources?: (string | null)[] | undefined;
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

/**
 * The offset in `mappings` behind the first segment of generated line `line` that starts at or after `column`, or -1
 * when the line has none. Every position in a mapping is relative to the segment before it, so text inserted before
 * that segment changes only its own numbers and the ones before it: everything behind it can be kept as text.
 */
const findSettledOffset = (mappings: string, line: number, column: number) => {
  let offset = 0;
  for (let current = 0; current < line; current += 1) {
    offset = mappings.indexOf(';', offset) + 1;
    if (offset === 0) return -1;
  }
  const lineEnd = mappings.indexOf(';', offset);
  const end = lineEnd === -1 ? mappings.length : lineEnd;
  let segmentColumn = 0;
  while (offset < end) {
    let value = 0;
    let shift = 0;
    let digit: number;
    do {
      digit = VLQ_VALUES[mappings.charCodeAt(offset)]!;
      offset += 1;
      value += (digit & 31) * 2 ** shift;
      shift += 5;
    } while (digit & 32);
    segmentColumn += value % 2 ? -(value - 1) / 2 : value / 2;
    const comma = mappings.indexOf(',', offset);
    const segmentEnd = comma === -1 || comma > end ? end : comma;
    if (segmentColumn >= column) return segmentEnd;
    offset = segmentEnd + 1;
  }
  return -1;
};

type LineEdits = Map<number, { start: number; end: number; delta: number }[]>;

/** Whether a segment starts inside replaced text, so that shifting may drop it. */
const hasCollapsingSegment = (lines: SourceMapSegment[][], editsByLine: LineEdits) =>
  [...editsByLine].some(([line, edits]) =>
    lines[line]?.some(([column]) => edits.some(({ start, end }) => column > start && column < end))
  );

/**
 * `map` for `code` after `edits`. Each segment keeps its original position and moves with the generated text it
 * starts. A segment inside replaced text (which only ever describes the replaced specifier) moves to the start of the
 * replacement, and is dropped there when a segment already starts at that column.
 */
const shiftSourceMap = <Map extends SourceMapJson>(map: Map, code: string, edits: TextEdit[]): Map => {
  if (edits.length === 0 || typeof map.mappings !== 'string') return map;
  const editsByLine: LineEdits = new Map();
  let line = 0;
  let lineStart = 0;
  let scanned = 0;
  for (const edit of sortEdits(code, edits)) {
    for (; scanned < edit.start; scanned += 1) {
      if (code.charCodeAt(scanned) === 10) {
        line += 1;
        lineStart = scanned + 1;
      }
    }
    const lineEdits = editsByLine.get(line) ?? [];
    lineEdits.push({
      start: edit.start - lineStart,
      end: edit.end - lineStart,
      delta: edit.text.length - (edit.end - edit.start)
    });
    editsByLine.set(line, lineEdits);
  }
  // Chunk specifiers are at the top of a file whose map can be megabytes long: read only the part the edits move.
  const { mappings } = map;
  const settledOffset = findSettledOffset(mappings, line, editsByLine.get(line)!.at(-1)!.end);
  let lines = decode(settledOffset === -1 ? mappings : mappings.slice(0, settledOffset));
  // The text behind the last segment read continues from its source, line, column and name, so it must have them all or
  // every segment before it must be kept.
  let rest = settledOffset === -1 ? '' : mappings.slice(settledOffset);
  if (rest && lines.at(-1)!.at(-1)!.length < 5 && hasCollapsingSegment(lines, editsByLine)) {
    lines = decode(mappings);
    rest = '';
  }
  for (const [lineIndex, lineEdits] of editsByLine) {
    const segments = lines[lineIndex];
    if (!segments) continue;
    // Segments come sorted by column, and the edits before a segment only grow with its column: one pass over both.
    const shifted: SourceMapSegment[] = [];
    let next = 0;
    let offset = 0;
    for (const segment of segments) {
      const column = segment[0];
      for (; next < lineEdits.length; next += 1) {
        const { start, end, delta } = lineEdits[next]!;
        // Text inserted at a segment's column goes before it; replaced text starting there begins where it did.
        if (start === end ? column < start : column < end) break;
        offset += delta;
      }
      const enclosing = lineEdits[next];
      const collapsedTo = enclosing && column > enclosing.start ? enclosing.start + offset : undefined;
      if (collapsedTo !== undefined && shifted.at(-1)?.[0] === collapsedTo) continue;
      shifted.push([collapsedTo ?? column + offset, ...segment.slice(1)] as SourceMapSegment);
    }
    lines[lineIndex] = shifted;
  }
  return { ...map, mappings: encode(lines) + rest };
};

/** `code` and its map, both with `edits` applied. */
export const editJavaScript = (
  { code, sourceMap }: { code: string; sourceMap?: SourceMapJson | undefined },
  edits: TextEdit[]
) => ({ code: applyTextEdits(code, edits), sourceMap: sourceMap && shiftSourceMap(sourceMap, code, edits) });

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
