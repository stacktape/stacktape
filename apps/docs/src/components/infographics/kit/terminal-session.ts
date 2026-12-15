/**
 * Reads the text of a terminal session and colours it the way the Stacktape CLI does, so a page holds plain output and
 * still shows what the reader will see in their own terminal. The rules below are the CLI's own
 * (`apps/cli/src/app/tui-manager/progress/stream-presenter.ts`, `format/errors.ts`): a green check, a red cross, cyan
 * notes, grey times and rules, bold names. Output of other programs stays in the terminal's default colour.
 *
 * Text that carries ANSI colour codes (captured output) keeps exactly those colours instead. A page can add three
 * things with double brackets, because plain output cannot say them:
 *   `[[mark]]` before a line          the line the text is about
 *   `[[hide: Label]]` … `[[/hide]]`   lines folded behind "Label"
 *   `[[green: text]]`                 a colour the rules do not know (see `TONES`)
 */
export type Span = { text: string; css?: string };
export type Line = {
  kind: 'command' | 'output' | 'rule' | 'blank';
  spans: Span[];
  /** Columns a wrapped line starts at, so the rest of a long line stands under its first word. */
  hang: number;
  /** Aligned columns: the line scrolls on a narrow screen, because wrapping would mix the columns up. */
  table: boolean;
  mark: boolean;
  /** The rest of a command typed over several lines: no prompt in front of it. */
  continued?: boolean;
};
export type Block = { label?: string; lines: Line[] };
export type Session = { blocks: Block[]; commands: string[] };

const TONES = ['green', 'red', 'yellow', 'blue', 'cyan', 'gray', 'bold'] as const;
const tone = (text: string, ...names: Array<(typeof TONES)[number]>): Span => ({
  text,
  css: names.map((name) => `term-${name}`).join(' ')
});

const SGR: Record<string, string> = {
  1: 'term-bold',
  2: 'term-gray',
  31: 'term-red',
  32: 'term-green',
  33: 'term-yellow',
  34: 'term-blue',
  36: 'term-cyan',
  90: 'term-gray',
  91: 'term-red',
  92: 'term-green',
  93: 'term-yellow',
  94: 'term-blue',
  96: 'term-cyan'
};
// oxlint-disable-next-line no-control-regex
const ANSI = /\u001b\[([\d;]*)m/;

/** Spans of a line that carries ANSI colour codes. A colour lasts until its reset, within the line. */
const ansiSpans = (line: string): Span[] => {
  const spans: Span[] = [];
  let colour: string | undefined;
  let bold = false;
  line.split(ANSI).forEach((part, index) => {
    if (index % 2 === 0) {
      if (part) spans.push({ text: part, css: [colour, bold && 'term-bold'].filter(Boolean).join(' ') || undefined });
      return;
    }
    for (const code of part.split(';')) {
      if (code === '1') bold = true;
      else if (code === '22') bold = false;
      else if (code === '' || code === '0') [colour, bold] = [undefined, false];
      else if (code === '39') colour = undefined;
      else if (SGR[code]) colour = SGR[code];
    }
  });
  return spans;
};

/** `[[green: text]]` and the CLI's inline code (`` `name` ``, printed bold cyan without the backticks). */
const inlineSpans = (text: string): Span[] =>
  text
    .split(/(\[\[(?:green|red|yellow|blue|cyan|gray|bold): .+?\]\]|`[^`]+`)/)
    .filter(Boolean)
    .map((part) => {
      const marked = part.match(/^\[\[(\w+): (.+)\]\]$/);
      if (marked) return tone(marked[2], marked[1] as (typeof TONES)[number]);
      if (/^`.+`$/.test(part)) return tone(part.slice(1, -1), 'cyan', 'bold');
      return { text: part };
    });

const GLYPHS: Record<string, (typeof TONES)[number]> = { '✓': 'green', '✗': 'red', '!': 'yellow', i: 'cyan' };

/** What a finished step printed: `label — outcome · 1.2s`. A step of a step, indented, has a bold label. */
const stepSpans = (text: string, boldLabel: boolean): Span[] => {
  const [, body, time = ''] = text.match(/^(.*?)( · (?:\d+(?:\.\d+)?(?:ms|s|m|h) ?)+)?$/)!;
  const dash = body.indexOf(' — ');
  const label = dash === -1 ? body : body.slice(0, dash);
  return [
    ...(boldLabel && dash !== -1 ? [tone(label, 'bold'), ...inlineSpans(body.slice(dash))] : inlineSpans(body)),
    ...(time ? [tone(time, 'gray')] : [])
  ];
};

const outputSpans = (line: string): Span[] => {
  const [, indent, text] = line.match(/^(\s*)(.*)$/)!;
  const start: Span[] = indent ? [{ text: indent }] : [];

  const glyph = text.match(/^([✓✗!i]) (.+)$/);
  if (glyph) {
    const boldLabel = indent !== '' || /^CloudFormation (update|create)/.test(glyph[2]);
    const heading = /^[A-Z][A-Z ]+$/.test(glyph[2]);
    return [
      ...start,
      tone(glyph[1], GLYPHS[glyph[1]]),
      { text: ' ' },
      ...(heading ? [tone(glyph[2], 'bold')] : stepSpans(glyph[2], boldLabel))
    ];
  }
  const milestone = text.match(/^· (\d+\/\d+) (.+)$/);
  if (milestone) return [...start, tone('· ', 'gray'), tone(milestone[1], 'cyan'), { text: ` ${milestone[2]}` }];
  if (text.startsWith('[x] ')) return [...start, tone(text, 'red')];
  if (/^Hints?:$/.test(text)) return [...start, tone(text, 'blue', 'bold')];
  if (text.startsWith('→ ')) return [...start, tone('→ ', 'gray'), ...inlineSpans(text.slice(2))];
  const gutter = text.match(/^([│┌└]\s?)(.*)$/);
  if (gutter) return [...start, tone(gutter[1], 'gray'), ...inlineSpans(gutter[2])];
  const link = text.match(/^([\w .&-]+:) (https?:\/\/\S+)$/);
  if (link && indent) return [...start, tone(`${link[1]} `, 'gray'), { text: link[2] }];
  const command = line.match(/^(stacktape) ([a-z][a-z: -]*)$/);
  if (command) return [tone(`${command[1]} `, 'cyan', 'bold'), tone(command[2], 'bold')];
  const target = line.match(/^(\S+) \/ (\S+)( {2}· .+)$/);
  if (target) return [tone(target[1], 'bold'), tone(' / ', 'gray'), tone(target[2], 'bold'), tone(target[3], 'gray')];
  return [...start, ...inlineSpans(text)];
};

/** A typed command: the program stands out, its flags step back a little. */
const commandSpans = (command: string): Span[] =>
  command.split(/(\s+)/).map((word, index, words) => {
    const isProgram = words.slice(0, index).every((before) => !before.trim() || /^\w+=/.test(before));
    if (/^\w+=/.test(word) && isProgram) return { text: word, css: 'term-env' };
    if (word.trim() && isProgram) return { text: word, css: 'term-program' };
    return { text: word, css: word.trim() ? (/^--?\w/.test(word) ? 'term-flag' : 'term-word') : undefined };
  });

const plain = (spans: Span[]) => spans.map(({ text }) => text).join('');

const toLine = (raw: string): Line => {
  const mark = raw.startsWith('[[mark]]');
  const text = mark ? raw.slice('[[mark]]'.length) : raw;
  const base = { hang: 0, table: false, mark };
  if (!text.trim()) return { ...base, kind: 'blank', spans: [] };
  const spans = ANSI.test(text) ? ansiSpans(text) : undefined;
  const shown = spans ? plain(spans) : text;
  const rule = shown.match(/^(──) (.+?) ─+$/);
  if (rule) return { ...base, kind: 'rule', spans: [tone(rule[1], 'gray'), tone(rule[2], 'bold')] };
  const indent = shown.length - shown.trimStart().length;
  return {
    ...base,
    kind: 'output',
    spans: spans ?? outputSpans(text),
    hang: indent + (/^\s*(?:[✓✗!i·→│┌└]|\[x\]) /.test(shown) ? 2 : indent ? 2 : 0),
    table: (shown.trim().match(/\S {2,}(?=\S)/g)?.length ?? 0) >= 2 || /^[┌├└│╭╰][─┬┼┴ ]/.test(shown)
  };
};

/** Reads a session: lines that start with `$ ` are commands (a trailing `\` continues one), the rest is output. */
export const readSession = (text: string): Session => {
  const blocks: Block[] = [{ lines: [] }];
  const commands: string[] = [];
  let typed: string[] | undefined;
  for (const raw of text.replace(/\n+$/, '').split('\n')) {
    const hide = raw.match(/^\[\[hide: (.+)\]\]$/);
    if (hide) blocks.push({ label: hide[1], lines: [] });
    else if (raw === '[[/hide]]') blocks.push({ lines: [] });
    else if (typed || raw.startsWith('$ ')) {
      const part = typed ? raw : raw.slice(2);
      typed = [...(typed ?? []), part];
      blocks.at(-1)!.lines.push({
        kind: 'command',
        spans: commandSpans(part),
        hang: 2,
        table: false,
        mark: false,
        continued: typed.length > 1
      });
      if (!part.endsWith('\\')) {
        commands.push(typed.join('\n'));
        typed = undefined;
      }
    } else blocks.at(-1)!.lines.push(toLine(raw));
  }
  return { blocks: blocks.filter(({ lines }) => lines.length), commands };
};
