/**
 * Reads parsed JSON in tests and scripts, such as a synthesized CloudFormation template or a file the CLI wrote. A step
 * into a value that is not an object or a list throws with the path it was following, the way a plain property read on
 * `undefined` does; only the last step may be missing.
 */
type PathKey = string | number;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const describePath = (path: readonly PathKey[]) => (path.length ? path.join('.') : 'the value');

/** The value at `path` below `value`; `undefined` when only the last step is missing. */
export const at = (value: unknown, ...path: PathKey[]): unknown => {
  let current = value;
  for (const [index, key] of path.entries()) {
    const steps = path.slice(0, index);
    if (typeof key === 'number') {
      if (!Array.isArray(current)) {
        throw new Error(`Expected a list at ${describePath(steps)} to read item ${key}.`);
      }
      current = current[key];
    } else {
      if (!isRecord(current)) {
        throw new Error(`Expected an object at ${describePath(steps)} to read \`${key}\`.`);
      }
      current = current[key];
    }
  }
  return current;
};

/** The list at `path` below `value`. */
export const listAt = (value: unknown, ...path: PathKey[]): unknown[] => {
  const found = at(value, ...path);
  if (!Array.isArray(found)) {
    throw new Error(`Expected a list at ${describePath(path)}.`);
  }
  return found;
};

/** The object at `path` below `value`. */
export const recordAt = (value: unknown, ...path: PathKey[]): Record<string, unknown> => {
  const found = at(value, ...path);
  if (!isRecord(found)) {
    throw new Error(`Expected an object at ${describePath(path)}.`);
  }
  return found;
};

/** The string at `path` below `value`. */
export const textAt = (value: unknown, ...path: PathKey[]): string => {
  const found = at(value, ...path);
  if (typeof found !== 'string') {
    throw new Error(`Expected a string at ${describePath(path)}.`);
  }
  return found;
};

/** The list at `path` below `value`, or an empty list where it is missing. */
export const listOrEmptyAt = (value: unknown, ...path: PathKey[]): unknown[] => {
  const found = at(value, ...path);
  return found === undefined || found === null ? [] : listAt(found);
};

/** The value at `path` below `value`, or `undefined` where any step is missing, the way `?.` reads at every step. */
export const optionalAt = (value: unknown, ...path: PathKey[]): unknown => {
  let current = value;
  for (const key of path) {
    if (typeof key === 'number') {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else {
      if (!isRecord(current)) return undefined;
      current = current[key];
    }
  }
  return current;
};
