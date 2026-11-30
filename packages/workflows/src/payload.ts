/**
 * When two run payloads are "the same". `start()` and the CLI's `workflow start` use this to tell a repeated start of a
 * run ID from a start of that ID with other input.
 *
 * Both payloads are read as JSON and compared in a canonical form:
 *
 * - whitespace between tokens does not matter;
 * - object keys are sorted (UTF-16 code unit order), so key order does not matter; a repeated key keeps its last value,
 *   as `JSON.parse` and Python's `json.loads` do;
 * - strings compare by their decoded text, so `"A"` equals `"A"`;
 * - numbers compare by their exact text, so `1` and `1.0` differ and `9007199254740993` keeps every digit (a Python
 *   workflow reads such numbers exactly, JavaScript's `JSON.parse` would not).
 *
 * A payload that is not valid JSON compares by its exact text.
 */

const WHITESPACE = new Set([' ', '\t', '\n', '\r']);
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERALS = ['true', 'false', 'null'] as const;

class InvalidJson extends Error {}

const byCodeUnits = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : a > b ? 1 : 0);

/** The canonical text of a JSON document (see above), or `undefined` when the text is not valid JSON. */
export const canonicalJson = (text: string): string | undefined => {
  let index = 0;
  const fail = (): never => {
    throw new InvalidJson();
  };
  const skipWhitespace = () => {
    while (index < text.length && WHITESPACE.has(text[index]!)) index++;
  };
  const expect = (char: string) => {
    skipWhitespace();
    if (text[index] !== char) fail();
    index++;
  };
  /** Decodes the string literal at `index`; `JSON.parse` of the literal validates its escapes. */
  const readString = (): string => {
    const start = index;
    index++;
    while (index < text.length) {
      const char = text[index]!;
      if (char === '"') {
        index++;
        return JSON.parse(text.slice(start, index)) as string;
      }
      index += char === '\\' ? 2 : 1;
    }
    return fail();
  };
  const readValue = (): string => {
    skipWhitespace();
    const char = text[index];
    if (char === '{') {
      index++;
      const members = new Map<string, string>();
      skipWhitespace();
      if (text[index] === '}') {
        index++;
        return '{}';
      }
      for (;;) {
        skipWhitespace();
        if (text[index] !== '"') fail();
        const key = readString();
        expect(':');
        members.delete(key);
        members.set(key, readValue());
        skipWhitespace();
        const next = text[index++];
        if (next === '}') break;
        if (next !== ',') fail();
      }
      const sorted = [...members].toSorted(byCodeUnits);
      return `{${sorted.map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(',')}}`;
    }
    if (char === '[') {
      index++;
      const items: string[] = [];
      skipWhitespace();
      if (text[index] === ']') {
        index++;
        return '[]';
      }
      for (;;) {
        items.push(readValue());
        skipWhitespace();
        const next = text[index++];
        if (next === ']') break;
        if (next !== ',') fail();
      }
      return `[${items.join(',')}]`;
    }
    if (char === '"') return JSON.stringify(readString());
    NUMBER.lastIndex = index;
    const number = NUMBER.exec(text);
    if (number) {
      index += number[0].length;
      return number[0];
    }
    const literal = LITERALS.find((candidate) => text.startsWith(candidate, index));
    if (!literal) return fail();
    index += literal.length;
    return literal;
  };
  try {
    const value = readValue();
    skipWhitespace();
    return index === text.length ? value : undefined;
  } catch {
    // Invalid JSON, or nesting too deep to read.
    return undefined;
  }
};

/**
 * Whether a stored run input and a payload being sent are the same (see the rules above). A run whose input AWS did not
 * return is never the same as anything: it cannot be compared.
 */
export const samePayload = (stored: string | undefined, sent: string): boolean => {
  if (stored === undefined) return false;
  const storedCanonical = canonicalJson(stored);
  const sentCanonical = canonicalJson(sent);
  if (storedCanonical === undefined || sentCanonical === undefined) return stored === sent;
  return storedCanonical === sentCanonical;
};
