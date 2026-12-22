/**
 * A field that AWS always returns, although the SDK types every response field as optional. A response without it is
 * malformed; failing here names the field instead of failing later on `undefined`.
 */
export const requireAwsField = <T>(value: T | undefined, field: string): T => {
  if (value === undefined) throw new Error(`AWS returned a response without ${field}.`);
  return value;
};
