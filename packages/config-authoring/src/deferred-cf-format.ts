import { isDirectiveExpression } from './directive-expressions.js';

const resourceParamRefSymbol = Symbol.for('stacktape:isResourceParamRef');
const resolveCfFormatSymbol = Symbol.for('stacktape:resolveCfFormat');

/** Turns a reference such as `database.host`, or another deferred `$CfFormat`, into its directive string. */
type ResolveReference = (reference: unknown) => unknown;

const isDeferred = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && (resourceParamRefSymbol in value || resolveCfFormatSymbol in value);

const cfFormatDirective = (interpolatedString: string, values: unknown[]): string => {
  const params = [
    JSON.stringify(interpolatedString),
    ...values.map((value, index) => {
      const serialized = typeof value === 'string' && isDirectiveExpression(value) ? value : JSON.stringify(value);
      if (serialized === undefined) {
        throw new TypeError(
          `$CfFormat argument ${index + 1} cannot be serialized; provide a defined JSON value or a directive.`
        );
      }
      return serialized;
    })
  ];
  return `$CfFormat(${params.join(',')})`;
};

/**
 * A `$CfFormat` call with a resource parameter (`database.host`) among its arguments. The resource gets its name from
 * the returned `resources` object, so the directive string exists only once the config compiles.
 */
class DeferredCfFormat {
  readonly #interpolatedString: string;
  readonly #values: unknown[];

  constructor(interpolatedString: string, values: unknown[]) {
    this.#interpolatedString = interpolatedString;
    this.#values = values;
  }

  [resolveCfFormatSymbol](resolve: ResolveReference): string {
    return cfFormatDirective(
      this.#interpolatedString,
      this.#values.map((value) => (isDeferred(value) ? resolve(value) : value))
    );
  }

  toString(): never {
    throw new TypeError(
      'A `$CfFormat` with a resource parameter cannot be converted to a string while the config is being authored. Pass it directly as a configuration value or as an argument of another `$CfFormat`.'
    );
  }

  toJSON(): never {
    return this.toString();
  }

  valueOf(): never {
    return this.toString();
  }
}

/** The directive string, or a stand-in for it that the config compiler resolves. */
export const createCfFormat = (interpolatedString: string, values: unknown[]): string =>
  values.some(isDeferred)
    ? // Typed as the string it becomes, like `database.host` itself.
      (new DeferredCfFormat(interpolatedString, values) as unknown as string)
    : cfFormatDirective(interpolatedString, values);

export const isDeferredCfFormat = (value: unknown): value is DeferredCfFormat =>
  value !== null && typeof value === 'object' && resolveCfFormatSymbol in value;

export const resolveDeferredCfFormat = (value: DeferredCfFormat, resolve: ResolveReference): string =>
  value[resolveCfFormatSymbol](resolve);
