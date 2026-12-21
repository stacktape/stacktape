/** Returns `value`, or fails the test with a message that names what is missing. */
export const defined = <T>(value: T | null | undefined, description: string): T => {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${description}, but it is missing.`);
  }
  return value;
};
