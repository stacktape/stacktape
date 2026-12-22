/**
 * What the page says while the project is read: what for, who reads it, which file, how long it takes and how many tokens
 * it costs. Pure functions, so the words can be tested without a browser.
 *
 * Everything here happened in this run. The scan is often done in under a second, so the page tells it afterwards at a
 * pace that can be read (`READING_MS`): the files it walks through are the ones the scan opened, and it says
 * "scanned", not "is scanning".
 */
import { isEnvironmentFile, isOverdue, USUAL_TIME } from './scan-activity';

/**
 * How long the scan stays on the page at least: what the scan did, then what came out of it. The words of each half take about
 * that long to read. Nothing waits for it but the page: "Go to Review" is there from the moment the result is.
 */
const READING_MS = { scan: 3000, done: 2500 };

declare global {
  interface Window {
    /** Set by browser tests, which have nobody reading along. */
    stacktapeSkipsReadingTime?: boolean;
  }
}

export const readingTime = (): { scan: number; done: number } =>
  window.stacktapeSkipsReadingTime === true ? { scan: 0, done: 0 } : READING_MS;

/** Stacktape's own scan, then the coding agent when there is something left for it, then the result. */
export type ScanStage = 'scan' | 'agent' | 'done';

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/** The page's title. */
export const scanTitle = (stage: ScanStage): string =>
  stage === 'done' ? 'Found what your app needs on AWS' : 'Finding what your app needs on AWS';

/** Who reads the code, and what came of it. An agent is named as reading only once it runs. */
export const panelReader = ({
  stage,
  agentLabel,
  hasAgentRun,
  scannedFiles,
  agentFiles
}: {
  stage: ScanStage;
  /** The chosen agent. Undefined when working without one was chosen. */
  agentLabel: string | undefined;
  hasAgentRun: boolean;
  /** How many files the scan opened. Undefined while it runs. */
  scannedFiles: number | undefined;
  /** How many files the agent opened. */
  agentFiles: number;
}): string => {
  if (stage === 'agent') return `${agentLabel} is reading your code`;
  if (stage === 'scan') {
    return scannedFiles === undefined ? 'Stacktape is scanning your code' : `Stacktape scanned ${files(scannedFiles)}`;
  }
  if (agentLabel === undefined) {
    return scannedFiles === undefined
      ? 'Stacktape scanned your code without AI'
      : `Stacktape scanned ${files(scannedFiles)} without AI`;
  }
  if (!hasAgentRun) return `${agentLabel} wasn't needed`;
  return agentFiles === 0 ? `${agentLabel} filled the gaps` : `${agentLabel} read ${files(agentFiles)}`;
};

/** Beyond this, reading without an agent does not take "a few seconds". */
const SCAN_SECONDS = 15;

/** Under the title: how long it takes, for as long as it does, and what it leaves alone. */
export const scanLine = (seconds: number, { usesAgent, isOver }: { usesAgent: boolean; isOver: boolean }): string => {
  const unchanged = 'Your files and AWS account stay unchanged.';
  if (isOver) return unchanged;
  if (usesAgent ? isOverdue(seconds) : seconds > SCAN_SECONDS) return `This is taking longer than usual. ${unchanged}`;
  return `${usesAgent ? `This usually takes ${USUAL_TIME}` : 'This takes a few seconds'}. ${unchanged}`;
};

/** What is being read or looked for: a path, shown as one, or words. */
export type PanelActivity = { path: string; note?: string } | { text: string };

const toFile = (path: string): PanelActivity =>
  isEnvironmentFile(path) ? { path, note: 'variable names only' } : { path };

/** The agent's last tool call (`<tool> <path or pattern>`), in the few words the line has room for. */
export const agentActivity = (label: string | undefined, agentLabel: string): PanelActivity => {
  if (label === undefined) return { text: `Starting ${agentLabel}…` };
  const space = label.indexOf(' ');
  const tool = space < 0 ? label : label.slice(0, space);
  const subject = space < 0 ? '' : label.slice(space + 1);
  switch (tool) {
    case 'read_file':
      return toFile(subject);
    case 'list_dir':
      return {
        text: subject === '.' || subject === '' ? 'Looking through the project folder' : `Looking in ${subject}/`
      };
    case 'glob':
      return { text: `Looking for ${subject}` };
    case 'grep':
      return { text: `Searching for ${subject}` };
    case 'submit_facts':
      return { text: 'Finishing the analysis' };
    default:
      return { text: 'Looking at the project layout' };
  }
};

/** Short enough to be seen, long enough that the eye can follow from one to the next. */
const FILE_MS = { least: 170, most: 420 };

/**
 * The files the scan opened, as many as can be followed in the time there is: evenly from the whole list, so a long one
 * is walked through from its first file to its last.
 */
export const filesToShow = (
  opened: readonly string[],
  availableMs: number
): { files: readonly string[]; eachMs: number } => {
  const most = Math.max(1, Math.floor(availableMs / FILE_MS.least));
  const shown =
    opened.length <= most
      ? opened
      : most === 1
        ? opened.slice(-1)
        : Array.from(
            { length: most },
            (_, index) => opened[Math.round((index * (opened.length - 1)) / (most - 1))]
          ).filter((file) => file !== undefined);
  const eachMs = Math.min(FILE_MS.most, Math.max(FILE_MS.least, availableMs / Math.max(1, shown.length)));
  return { files: shown, eachMs };
};

export const scannedFile = (path: string): PanelActivity => ({ path });

const threeDigits = (value: number): number => (value < 100 ? Math.round(value * 10) / 10 : Math.round(value));

/** "850 tokens", "12.4k tokens", "124k tokens", "1.2M tokens". */
export const tokenLabel = (tokens: number): string =>
  tokens < 1000
    ? `${tokens} tokens`
    : tokens < 999_500
      ? `${threeDigits(tokens / 1000)}k tokens`
      : `${threeDigits(tokens / 1_000_000)}M tokens`;

/** The files an agent opened, each once, from the tool calls it made. */
export const agentFileCount = (timeline: ReadonlyArray<{ kind: string; label: string }>): number =>
  new Set(
    timeline.filter(({ kind, label }) => kind === 'tool' && label.startsWith('read_file ')).map(({ label }) => label)
  ).size;
