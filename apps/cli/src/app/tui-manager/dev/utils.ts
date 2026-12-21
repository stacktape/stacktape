import type { WorkloadColor } from './types';
import { WORKLOAD_COLORS } from './types';

export const formatDuration = (ms: number): string => {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return `${minutes}m${remainingSeconds}s`;
};

const workloadColorMap = new Map<string, WorkloadColor>();
let colorIndex = 0;

export const getWorkloadColor = (workloadName: string): WorkloadColor => {
  if (!workloadColorMap.has(workloadName)) {
    workloadColorMap.set(workloadName, WORKLOAD_COLORS[colorIndex % WORKLOAD_COLORS.length]);
    colorIndex++;
  }
  return workloadColorMap.get(workloadName)!;
};

export const resetWorkloadColors = () => {
  workloadColorMap.clear();
  colorIndex = 0;
};

const discardCurrentLine = (text: string): string => {
  const lastNewline = text.lastIndexOf('\n');
  return lastNewline === -1 ? '' : text.slice(0, lastNewline + 1);
};

/** The index of a CSI sequence's final byte, or the end of `message` when it has none. */
const csiFinalByte = (message: string, start: number): number => {
  let index = start;
  while (index < message.length) {
    const code = message.charCodeAt(index);
    if (code >= 64 && code <= 126) break;
    index++;
  }
  return index;
};

/**
 * The index of the last character of a string terminator (ESC \), or of a BEL when `endsAtBell`, or the end of
 * `message` when the sequence is not terminated.
 */
const terminatorEnd = (message: string, start: number, { endsAtBell }: { endsAtBell: boolean }): number => {
  let index = start;
  while (index < message.length) {
    if (endsAtBell && message.charCodeAt(index) === 7) break;
    if (message.charCodeAt(index) === 27 && message[index + 1] === '\\') {
      index++;
      break;
    }
    index++;
  }
  return index;
};

/**
 * Normalizes raw process output into clean printable lines: strips ANSI/OSC/DCS
 * escape sequences and control chars, expands tabs, and collapses `\r`-overwrite
 * progress-bar frames into their final state.
 */
export const normalizeLogLines = (message: string): string[] => {
  let clean = '';
  for (let i = 0; i < message.length; i++) {
    const code = message.charCodeAt(i);

    // ESC-initiated sequences
    if (code === 27) {
      const next = message[i + 1];
      if (next === '[') {
        // CSI sequence: ESC [ <params> <final byte>
        i = csiFinalByte(message, i + 2);
        continue;
      }
      if (next === ']') {
        // OSC sequence: ESC ] ... (ST | BEL)
        i = terminatorEnd(message, i + 2, { endsAtBell: true });
        continue;
      }
      if (next === '(' || next === ')' || next === '*' || next === '+') {
        i += 2;
        continue;
      }
      if (next === 'P') {
        // DCS: ESC P ... ST
        i = terminatorEnd(message, i + 2, { endsAtBell: false });
        continue;
      }
      i++;
      continue;
    }

    // 8-bit CSI (0x9B)
    if (code === 0x9b) {
      i = csiFinalByte(message, i + 1);
      continue;
    }

    // Carriage return: trailing \r is stripped; mid-line \r is a progress-bar
    // overwrite — discard the partial line it replaces.
    if (code === 13) {
      const nextIdx = i + 1;
      if (nextIdx >= message.length || message.charCodeAt(nextIdx) === 10) {
        continue;
      }
      clean = discardCurrentLine(clean);
      continue;
    }

    if (code === 9) {
      clean += '  ';
      continue;
    }
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      continue;
    }
    clean += message[i];
  }

  const lines = clean
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? lines : [''];
};
