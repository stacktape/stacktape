import type { ConfigProblem } from '../session';

/** One problem as the panel says it. `isBlocking`: a deploy would refuse the file. */
export type ShownProblem = { line?: number; message: string; isBlocking: boolean };

/** How many single-letter changes turn `left` into `right`. */
const distance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current.push(
        Math.min(
          current[column - 1]! + 1,
          previous[column]! + 1,
          previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1)
        )
      );
    }
    previous = current;
  }
  return previous[right.length]!;
};

/** The one of `options` that `written` was probably meant to be. */
export const closest = (written: string, options: readonly string[]): string | undefined => {
  const [best] = options
    .map((option) => ({ option, changes: distance(written.toLowerCase(), option.toLowerCase()) }))
    .filter(({ changes }) => changes <= Math.max(2, Math.floor(written.length / 3)))
    .toSorted((left, right) => left.changes - right.changes);
  return best?.option;
};

const unquoted = (text: string) => text.trim().replace(/^['"]|['"]$/g, '');

/** An editor's own message, as a sentence: a list of everything that would be allowed becomes the one meant. */
export const plainMessage = (message: string, written: string): string => {
  const allowed = /^Value is not accepted\. Valid values: (.+?)\.?$/s.exec(message);
  if (allowed !== null) {
    const options = allowed[1]!.split(/,\s*/).map(unquoted);
    const value = unquoted(written);
    const meant = closest(value, options);
    if (meant !== undefined) return `${value} is not allowed here. Did you mean ${meant}?`;
    return options.length <= 6
      ? `${value === '' ? 'This' : value} is not allowed here. Use ${options.join(', ')}.`
      : `${value === '' ? 'This' : value} is not allowed here. Ctrl+Space lists what is.`;
  }
  const missing = /^Missing property "([^"]+)"\.$/.exec(message);
  if (missing !== null) return `${missing[1]} is missing.`;
  const unknown = /^Property (\S+) is not allowed\.$/.exec(message);
  if (unknown !== null) return `${unknown[1]} is not a property Stacktape knows.`;
  return message.split('\n')[0]!;
};

/**
 * What is wrong with the file, the first line first: what a deploy would refuse, and what the editor's own rules say
 * about other lines. Once the file is known to work, what the editor says is advice.
 */
export const shownProblems = (
  refused: readonly ConfigProblem[],
  inEditor: ReadonlyArray<{ line: number; message: string; isError: boolean }>,
  isBlocked: boolean
): ShownProblem[] => {
  const lines = new Set(refused.map((problem) => problem.line));
  return [
    ...refused.map((problem) => ({
      ...(problem.line === undefined ? {} : { line: problem.line }),
      message: problem.hint === undefined ? problem.message : `${problem.message} ${problem.hint}`,
      isBlocking: true
    })),
    ...inEditor
      .filter((problem) => !lines.has(problem.line))
      .map((problem) => ({ line: problem.line, message: problem.message, isBlocking: isBlocked && problem.isError }))
  ].toSorted((left, right) => (left.line ?? 0) - (right.line ?? 0));
};
