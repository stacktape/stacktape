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
  if (missing !== null) return `Add required property ${missing[1]}.`;
  const unknown = /^Property (\S+) is not allowed\.$/.exec(message);
  if (unknown !== null) return `${unknown[1]} isn't a Stacktape property.`;
  return message.split('\n')[0]!;
};

const byLine = (left: { line?: number }, right: { line?: number }) => (left.line ?? 0) - (right.line ?? 0);

/**
 * What is wrong with the file: what a deploy would refuse, then what the editor's own rules say about other lines.
 * Once the file is known to work, what the editor says is advice. A file that cannot be read at all has that one
 * problem: the rest of what the editor says about it is made of guesses.
 */
export const shownProblems = (
  refused: readonly ConfigProblem[],
  inEditor: ReadonlyArray<{ line: number; message: string; isError: boolean }>,
  { isBlocked, isUnreadable = false }: { isBlocked: boolean; isUnreadable?: boolean }
): ShownProblem[] => {
  const blocking = refused
    .map((problem) => ({
      ...(problem.line === undefined ? {} : { line: problem.line }),
      message: problem.hint === undefined ? problem.message : `${problem.message} ${problem.hint}`,
      isBlocking: true
    }))
    .toSorted(byLine);
  if (isUnreadable) return blocking;
  const lines = new Set(refused.map((problem) => problem.line));
  // "Add required property instanceSize" says again what "instanceSizee … Did you mean instanceSize?" just did.
  const meant = new Set(refused.flatMap((problem) => /^Did you mean (\S+)\?$/.exec(problem.hint ?? '')?.[1] ?? []));
  const others = inEditor
    .filter(
      ({ line, message }) => !lines.has(line) && !meant.has(/^Add required property (\S+)\.$/.exec(message)?.[1] ?? '')
    )
    .map(({ line, message, isError }) => ({ line, message, isBlocking: isBlocked && isError }))
    .toSorted(byLine);
  return [...blocking, ...others];
};
