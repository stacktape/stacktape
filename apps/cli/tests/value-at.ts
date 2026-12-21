/**
 * The value at a dot-separated path (`Properties.Origins.0.DomainName`) of a template, response or parsed document, or
 * `undefined` when the path does not exist. Tests read untyped values with it instead of casting them.
 */
export const valueAt = (value: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (current, key) => (typeof current === 'object' && current !== null ? Reflect.get(current, key) : undefined),
      value
    );
