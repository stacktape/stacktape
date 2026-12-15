import type { Cell, Title } from './types';

/**
 * A page's copy is one JSON file that maps slot ids to text, so a correction is a change to one value. This returns
 * the reader a data file uses to place those slots; a slot that is missing stops the build.
 */
export const slots = (copy: Record<string, string>) => (id: string) => {
  const text = copy[id];
  if (text === undefined) throw new Error(`Comparison copy has no slot "${id}".`);
  return text;
};

/** A headline as the site's section head takes it: the words before the tape, on it and after it. */
export const titleParts = ({ text, tape }: Title) => {
  const at = tape ? text.indexOf(tape) : -1;
  if (!tape || at < 0) return { before: text, taped: '', after: '' };
  return { before: text.slice(0, at), taped: tape, after: text.slice(at + tape.length) };
};

/** A paragraph's last sentence apart from the ones before it. A paragraph of one sentence has no lead. */
export const lastSentence = (text: string) => {
  const at = text.slice(0, -1).lastIndexOf('. ');
  return at < 0 ? { lead: '', last: text } : { lead: text.slice(0, at + 1), last: text.slice(at + 2) };
};

/** A paragraph's first sentence apart from the rest. */
export const firstSentence = (text: string) => {
  const at = text.indexOf('. ');
  return at < 0 ? { first: text, rest: '' } : { first: text.slice(0, at + 1), rest: text.slice(at + 2) };
};

/** A table value: "Yes" and "No" become a drawn mark, and what follows them ("No, one user only") the value's text. */
export const cell = (text: string): Cell => {
  const answer = /^(Yes|No)(?:, (.+))?$/.exec(text);
  if (!answer) return { text };
  const [, word, rest = ''] = answer;
  return { mark: word === 'Yes' ? 'yes' : 'no', text: rest.charAt(0).toUpperCase() + rest.slice(1) };
};
