import { publicFlag, publicCommandName } from '../../../config/cli/public-names';
import { getRelativePath, transformToUnixPath } from '@utils/fs-utils';
import kleur from 'kleur';
import terminalLink from 'terminal-link';
import { resolveOutputMode } from '../output/mode';

/**
 * Whether text styling (colors, bold, links) is applied. Driven by the resolved
 * output mode — styling is TTY-only. The tuiManager facade updates this whenever
 * the output mode changes; the initial value matches the facade's own default
 * resolution so formatting behaves consistently even before init.
 */
let stylingEnabled = resolveOutputMode({ forceTty: process.env.FORCE_TTY === '1' }) === 'tty';

export const setTextStylingEnabled = (enabled: boolean) => {
  stylingEnabled = enabled;
};

export const isTextStylingEnabled = () => stylingEnabled;

export const colorize = (color: string, text: string): string => {
  if (!stylingEnabled) return text;
  return (kleur[color as keyof typeof kleur] as (text: string) => string)?.(text) ?? text;
};

export const bold = (text: string | number): string => {
  if (!stylingEnabled) return text.toString();
  return kleur.bold(text);
};

const underline = (text: string): string => {
  if (!stylingEnabled) return text;
  return kleur.underline(text);
};

export const styledLink = (url: string, placeholder: string): string =>
  colorize('blue', terminalLink(placeholder, url));

export const namedLink = (url: string, placeholder: string): string => {
  return colorize('cyan', terminalLink(placeholder, url.endsWith('/') ? `${url.slice(0, -1)} ` : url));
};

export const plainFallbackLink = (url: string): string => terminalLink(url, url, { fallback: (text: string) => text });

export const prettyCommand = (command: string): string => {
  const normalizedCommand = command.trim().replace(/^stacktape\s+/, '');
  const commandParts = normalizedCommand.match(/"[^"]*"|'[^']*'|`[^`]*`|\S+/g) || [];
  const [commandName, ...args] = commandParts;

  if (!commandName) {
    return colorize('yellow', 'stacktape');
  }

  const formattedArgs = args.map((arg) => {
    if (!arg.startsWith('-')) return arg;

    if (!arg.includes('=')) {
      return colorize('gray', arg);
    }

    const [option, ...valueParts] = arg.split('=');
    const value = valueParts.join('=');
    const formattedOption = colorize('gray', option);
    return `${formattedOption}=${value}`;
  });

  return [colorize('yellow', 'stacktape'), publicCommandName(commandName), ...formattedArgs].join(' ');
};

export const prettyOption = (option: string): string => bold(colorize('gray', `--${publicFlag(option)}`));

export const prettyResourceName = (resourceName: string): string => bold(resourceName);

export const prettyStackName = (stackName: string): string => bold(stackName);

export const prettyConfigProperty = (property: string): string => bold(colorize('gray', property));

export const prettyResourceType = (type: string): string => bold(colorize('blue', type));

export const prettyFilePath = (filePath: string): string => {
  const relativePath = transformToUnixPath(getRelativePath(filePath));
  const underlined = underline(relativePath);
  return underlined.startsWith('./') ? underlined : `./${underlined}`;
};

export const prettyDuration = (durationInMs: number): string => colorize('yellow', formatDuration(durationInMs));

export const formatDuration = (ms: number): string => {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  if (ms < 60000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
};

/** Fixed-width hh:mm:ss clock (8 cells) — never changes width while ticking. */
export const formatClock = (ms: number): string => {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

/**
 * Every terminal escape sequence, not just SGR colors: CSI with any final byte
 * (cursor movement, erase-line), OSC (hyperlinks, titles) terminated by BEL or
 * ST, and remaining two-character ESC sequences. Tool output routinely carries
 * these, and OpenTUI measures any leftover bytes as visible cells.
 */
// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)?|\x1B[@-Z\\-_]/g;

export const stripAnsi = (str?: string): string => {
  if (!str) return '';
  return str.replace(ANSI_SEQUENCE, '');
};

/**
 * Human label for an event instance id. Instance ids double as artifact job
 * names, which carry addressing suffixes users don't think in (`web-default`
 * is the `web` container workload; `manual-db-migrate` is the db-migrate
 * script). Display surfaces show the workload-level name.
 */
export const displayInstanceLabel = (instanceId: string): string =>
  instanceId.replace(/^manual-/, '').replace(/-default$/, '');

export const visibleWidth = (value: string): number => Bun.stringWidth(value);

/**
 * The width to wrap the CLI's own messages to: one column less than the terminal, so a full line never makes the
 * terminal wrap it itself. Undefined when the stream is not a terminal (pipes, CI, `--agent`), whose output scripts
 * read line by line and which is never wrapped.
 */
export const terminalWrapWidth = (
  stream: { isTTY?: boolean; columns?: number } = process.stdout
): number | undefined => (stream.isTTY && stream.columns ? Math.max(20, stream.columns - 1) : undefined);

/**
 * Where a wrapped line's continuation lines start: under the text after the line's indentation and a leading marker
 * such as `✓`, `→` or `[x]`. A letter is never a marker, so callers whose marker is one (the `i` of info lines) pass
 * the indent themselves.
 */
const hangingIndent = (line: string): number => {
  const match = stripAnsi(line).match(/^( *)(?:(\[[^\]\s]{1,2}\]|[^\p{L}\p{N}\s]{1,2}) (?=\S))?/u);
  if (!match) return 0;
  return match[1].length + (match[2] ? visibleWidth(match[2]) + 1 : 0);
};

/**
 * Breaks one line the CLI wrote at spaces into lines of at most `width` terminal cells. Continuation lines start with
 * `indent` spaces (by default under the text, see `hangingIndent`). A word longer than the line, such as a URL, is never
 * split: it gets a line of its own. Colors and links pass through. Without a width the line is returned unchanged.
 * So is a line that is a `stacktape` command: copied with a line break in it, the command would not run.
 */
export const wrapLine = (line: string, width: number | undefined, indent?: number): string[] => {
  if (!width || visibleWidth(line) <= width || /^ *stacktape [a-z]/.test(stripAnsi(line))) return [line];
  const hang = ' '.repeat(Math.min(indent ?? hangingIndent(line), Math.floor(width / 2)));
  const leading = line.match(/^ */)![0];
  // Words at even indexes, the runs of spaces between them at odd ones.
  const tokens = line.slice(leading.length).split(/( +)/);
  const lines: string[] = [];
  let current = `${leading}${tokens[0]}`;
  let currentWidth = visibleWidth(current);
  for (let index = 1; index < tokens.length; index += 2) {
    const separator = tokens[index];
    const word = tokens[index + 1];
    if (!word) continue;
    const wordWidth = visibleWidth(word);
    if (currentWidth + separator.length + wordWidth > width) {
      lines.push(current);
      current = `${hang}${word}`;
      currentWidth = hang.length + wordWidth;
    } else {
      current += `${separator}${word}`;
      currentWidth += separator.length + wordWidth;
    }
  }
  lines.push(current);
  return lines;
};
