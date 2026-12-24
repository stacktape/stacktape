import {
  getEmbeddedDirectives,
  isDirectiveExpression,
  parseDirectiveLiteral,
  readDirectiveArguments
} from '@stacktape/config-authoring/directive-expressions';

export const startsLikeDirective = (str: string) => {
  return /^\$(.*)\(/.test(str);
};

export const startsLikeGetParamDirective = (str: string) => {
  return str.startsWith('$ResourceParam');
};

export const getIsDirective = (node: unknown): boolean => typeof node === 'string' && isDirectiveExpression(node);

export const getDirectivePathToProp = (rawDirective: string): string[] => {
  const parts = rawDirective.split(')');
  if (parts[parts.length - 1]) {
    return parts[parts.length - 1].split('.').slice(1);
  }
  return [];
};

export const getDirectiveWithoutPath = (rawDirective: string): string => {
  return rawDirective.slice(0, rawDirective.lastIndexOf(')') + 1);
};

export const getDirectiveName = (str: string) => {
  const match = str.match(/(?<=\$)(.*?)(?=\()/);
  if (!match) throw new Error(`\`${str}\` is not a directive.`);
  return match[0];
};

/** The names of all directives in `value`, including the ones used as arguments of another directive. */
export const getDirectiveNames = (value: unknown): string[] => {
  if (typeof value === 'string')
    return getIsDirective(value) ? [...value.matchAll(/\$(\w+)\(/g)].map(([, name]) => name) : [];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(getDirectiveNames) : [];
};

/** A literal argument, or a directive used as an argument, which carries its definition. */
export type DirectiveParam =
  | { name: string; isDirective: true; definition: string; value: null }
  | { name?: string; isDirective?: undefined; definition?: undefined; value: unknown };

const parseParam = (param: string): DirectiveParam => {
  if (!startsLikeDirective(param)) return { value: parseDirectiveLiteral(param) };
  const directive = getEmbeddedDirectives(param)[0];
  if (directive?.startPos !== 0) {
    throw new Error(`Cannot parse the directive used as an argument: ${param.slice(0, 100)}...`);
  }
  return { isDirective: true, definition: directive.definition, name: directive.name, value: null };
};

export const getDirectiveParams = (directiveName: string, str: string): DirectiveParam[] => {
  const prefix = `$${directiveName}(`;
  const startIdx = str.indexOf(prefix);
  if (startIdx === -1) {
    throw new Error(`Cannot find directive $${directiveName} in: ${str.slice(0, 100)}...`);
  }
  const read = readDirectiveArguments(str, startIdx + prefix.length - 1);
  if (!read) {
    throw new Error(
      `Cannot parse directive $${directiveName}: Missing closing parenthesis in: ${str.slice(0, 100)}...`
    );
  }
  return read.args.map(parseParam);
};

/**
 * The literal first arguments of every `$<directiveName>(...)` in a directive expression, including ones nested in
 * another directive's parameters: `$Secret` in `$Format('redis://:{}@host', $Secret('cache.password'))` gives
 * `cache.password`. An argument computed by another directive is not known before resolution and is left out.
 */
export const getNestedDirectiveReferences = (node: unknown, directiveName: string): string[] => {
  if (!getIsDirective(node)) return [];
  const references: string[] = [];
  const visit = (definition: string) => {
    const name = getDirectiveName(definition);
    const params = getDirectiveParams(name, definition);
    if (name === directiveName && typeof params[0]?.value === 'string') references.push(params[0].value);
    for (const param of params) if (param.isDirective) visit(param.definition);
  };
  visit(node as string);
  return references;
};
