import type { SettingWrite } from '@stacktape/config-inference/compose/resource-settings';

type Ts = typeof import('typescript');
type Node = import('typescript').Node;
type Expression = import('typescript').Expression;
type SourceFile = import('typescript').SourceFile;
type ObjectLiteral = import('typescript').ObjectLiteralExpression;
type NewCall = import('typescript').NewExpression;

/** A `stacktape.ts` someone edited, read for its structure. The file is parsed, never run. */
export type TypescriptConfigSource = {
  ts: Ts;
  source: string;
  file: SourceFile;
  /** `{ projectName, region }`, when the file writes them in place. */
  settings?: ObjectLiteral;
  /** The object the configuration function returns. */
  root?: ObjectLiteral;
};

const unwrap = (ts: Ts, expression: Expression): Expression => {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

/** The object a function gives back: its expression body, or its last own `return`. */
const returnedObject = (ts: Ts, fn: Expression): ObjectLiteral | undefined => {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  if (!ts.isBlock(fn.body)) {
    const body = unwrap(ts, fn.body);
    return ts.isObjectLiteralExpression(body) ? body : undefined;
  }
  let found: ObjectLiteral | undefined;
  const visit = (node: Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const value = unwrap(ts, node.expression);
      if (ts.isObjectLiteralExpression(value)) found = value;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
};

export const readTypescriptConfig = async (source: string): Promise<TypescriptConfigSource> => {
  const ts = (await import('typescript')).default as Ts;
  return parse(ts, source);
};

const parse = (ts: Ts, source: string): TypescriptConfigSource => {
  const file = ts.createSourceFile('stacktape.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let settings: ObjectLiteral | undefined;
  let root: ObjectLiteral | undefined;
  const visit = (node: Node) => {
    if (
      root === undefined &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'defineConfig'
    ) {
      const args = node.arguments.map((argument) => unwrap(ts, argument));
      const first = args[0];
      if (args.length > 1 && first !== undefined && ts.isObjectLiteralExpression(first)) settings = first;
      const fn = args.at(-1);
      if (fn !== undefined) root = returnedObject(ts, fn);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { ts, source, file, ...(settings === undefined ? {} : { settings }), ...(root === undefined ? {} : { root }) };
};

/** What a name in the file stands for, when it is declared exactly once as a `const`. */
const constOf = ({ ts, file }: TypescriptConfigSource, name: string): Expression | undefined => {
  const found: (Expression | undefined)[] = [];
  const visit = (node: Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const isConst = ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0;
      found.push(isConst ? node.initializer : undefined);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found.length === 1 ? found[0] : undefined;
};

/** The expression with the names it goes through followed to what they stand for. */
const resolveExpression = (config: TypescriptConfigSource, expression: Expression): Expression => {
  let current = unwrap(config.ts, expression);
  for (let hops = 0; hops < 5 && config.ts.isIdentifier(current); hops += 1) {
    const target = constOf(config, current.text);
    if (target === undefined) break;
    current = unwrap(config.ts, target);
  }
  return current;
};

const keyOf = (ts: Ts, property: import('typescript').ObjectLiteralElementLike): string | undefined => {
  const name = property.name;
  if (name === undefined) return undefined;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)
    ? name.text
    : undefined;
};

type Found =
  | { kind: 'value'; property: Node; value: Expression }
  /** Not written in the object, so it can be added there. */
  | { kind: 'absent' }
  /** Written in a way that says nothing about its value (a spread, a method, a computed name). */
  | { kind: 'unknown' };

const findKey = (config: TypescriptConfigSource, object: ObjectLiteral, key: string): Found => {
  const { ts } = config;
  let isPartial = false;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      isPartial = true;
      continue;
    }
    if (property.name !== undefined && ts.isComputedPropertyName(property.name)) {
      isPartial = true;
      continue;
    }
    if (keyOf(ts, property) !== key) continue;
    if (ts.isPropertyAssignment(property)) return { kind: 'value', property, value: property.initializer };
    if (ts.isShorthandPropertyAssignment(property)) return { kind: 'value', property, value: property.name };
    return { kind: 'unknown' };
  }
  return isPartial ? { kind: 'unknown' } : { kind: 'absent' };
};

/**
 * One step down a configuration path. `new WebService({ ... })` is how TypeScript writes `{ type, properties }`, so its
 * `properties` are its argument.
 */
const step = (config: TypescriptConfigSource, node: ObjectLiteral | NewCall, key: string): Found => {
  const { ts } = config;
  if (ts.isObjectLiteralExpression(node)) return findKey(config, node, key);
  if (key !== 'properties') return { kind: 'unknown' };
  const argument = node.arguments?.[0];
  if (argument === undefined) return { kind: 'unknown' };
  return { kind: 'value', property: argument, value: argument };
};

const indentAt = (source: string, position: number): string => {
  const lineStart = source.lastIndexOf('\n', position - 1) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart))![0];
};

const printKey = (key: string): string => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : `'${key}'`);

const printValue = (value: unknown, indent: string): string => {
  if (typeof value === 'string') return JSON.stringify(value).replace(/^"([^'\\]*)"$/, "'$1'");
  if (value === null || typeof value !== 'object') return String(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((entry) => entry === null || typeof entry !== 'object'))
      return `[${value.map((entry) => printValue(entry, indent)).join(', ')}]`;
    return `[\n${value.map((entry) => `${inner}${printValue(entry, inner)},\n`).join('')}${indent}]`;
  }
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
  if (entries.length === 0) return '{}';
  return `{\n${entries.map(([key, entry]) => `${inner}${printKey(key)}: ${printValue(entry, inner)},\n`).join('')}${indent}}`;
};

const nested = (path: readonly string[], value: unknown): unknown =>
  path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);

const splice = (source: string, start: number, end: number, text: string) =>
  source.slice(0, start) + text + source.slice(end);

const addProperty = (config: TypescriptConfigSource, object: ObjectLiteral, key: string, value: unknown): string => {
  const { source, file } = config;
  const start = object.getStart(file);
  const end = object.getEnd();
  const last = object.properties.at(-1);
  const isOnOneLine = !source.slice(start, end).includes('\n');
  if (last === undefined) {
    const outer = indentAt(source, start);
    return splice(source, start, end, printValue({ [key]: value }, outer));
  }
  if (isOnOneLine && (value === null || typeof value !== 'object')) {
    return splice(source, last.getEnd(), last.getEnd(), `, ${printKey(key)}: ${printValue(value, '')}`);
  }
  const indent = indentAt(source, last.getStart(file));
  // After the last property's comma, and after a comment that follows it on its line.
  const tail = /^,?[ \t]*(\/\/[^\n]*)?/.exec(source.slice(last.getEnd(), end))![0];
  const comment = tail.replace(/^,/, '');
  return splice(
    source,
    last.getEnd(),
    last.getEnd() + tail.length,
    `,${comment.trimEnd()}\n${indent}${printKey(key)}: ${printValue(value, indent)},`
  );
};

const removeProperty = (config: TypescriptConfigSource, object: ObjectLiteral, property: Node): string => {
  const { source, file } = config;
  if (object.properties.length === 1) {
    const start = object.getStart(file);
    return splice(source, start, object.getEnd(), '{}');
  }
  let start = property.getStart(file);
  let end = property.getEnd();
  const after = /^[ \t]*,?[ \t]*(\/\/[^\n]*)?/.exec(source.slice(end))![0];
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  if (source.slice(lineStart, start).trim() === '' && source[end + after.length] === '\n') {
    start = lineStart;
    end += after.length + 1;
  } else {
    end += /^[ \t]*,?[ \t]*/.exec(source.slice(end))![0].length;
  }
  return splice(source, start, end, '');
};

/** The file with one value written at `path` below `start`, or undefined when the text has no one place for it. */
const writeAt = (
  config: TypescriptConfigSource,
  start: ObjectLiteral | NewCall,
  path: readonly string[],
  value: unknown
): string | undefined => {
  const { ts, file } = config;
  let node: ObjectLiteral | NewCall = start;
  for (const [index, key] of path.entries()) {
    const found = step(config, node, key);
    if (found.kind === 'unknown') return undefined;
    const rest = path.slice(index + 1);
    if (found.kind === 'absent') {
      if (value === undefined) return config.source;
      return ts.isObjectLiteralExpression(node) ? addProperty(config, node, key, nested(rest, value)) : undefined;
    }
    if (rest.length === 0) {
      if (value === undefined) {
        return ts.isObjectLiteralExpression(node) ? removeProperty(config, node, found.property) : undefined;
      }
      // A name or an expression is the user's own code: replaced only where the file writes the value itself.
      const literal = unwrap(ts, found.value);
      if (ts.isShorthandPropertyAssignment(found.property)) return undefined;
      if (
        !ts.isLiteralExpression(literal) &&
        !ts.isObjectLiteralExpression(literal) &&
        !ts.isArrayLiteralExpression(literal) &&
        !ts.isPrefixUnaryExpression(literal) &&
        literal.kind !== ts.SyntaxKind.TrueKeyword &&
        literal.kind !== ts.SyntaxKind.FalseKeyword
      ) {
        return undefined;
      }
      return splice(
        config.source,
        found.value.getStart(file),
        found.value.getEnd(),
        printValue(value, indentAt(config.source, found.value.getStart(file)))
      );
    }
    const next = resolveExpression(config, found.value);
    if (!ts.isObjectLiteralExpression(next) && !ts.isNewExpression(next)) return undefined;
    node = next;
  }
  return undefined;
};

const resourceNode = (config: TypescriptConfigSource, name: string): ObjectLiteral | NewCall | undefined => {
  if (config.root === undefined) return undefined;
  let node: ObjectLiteral | NewCall = config.root;
  for (const key of ['resources', name]) {
    const found = step(config, node, key);
    if (found.kind !== 'value') return undefined;
    const next = resolveExpression(config, found.value);
    if (!config.ts.isObjectLiteralExpression(next) && !config.ts.isNewExpression(next)) return undefined;
    node = next;
  }
  return node;
};

/**
 * A setting's writes made to a `stacktape.ts` someone edited, in place, so the rest of the file stays as they wrote it.
 * Undefined when the file has no one place for a value: it comes from a variable, a spread or a function call.
 *
 * The caller runs the result and compares what it defines with what the setting asked for: the text of a program says
 * where a value is written, only running it says what it does.
 */
export const writeIntoTypescript = (
  config: TypescriptConfigSource,
  resource: string,
  writes: readonly SettingWrite[]
): string | undefined => writeBelow(config, (current) => resourceNode(current, resource), ['properties'], writes);

/** The same for `stackConfig`, by paths from the configuration's top. */
export const writeStackSettingIntoTypescript = (
  config: TypescriptConfigSource,
  writes: readonly SettingWrite[]
): string | undefined => writeBelow(config, (current) => current.root, [], writes);

type Start = (config: TypescriptConfigSource) => ObjectLiteral | NewCall | undefined;

/** The writes made at `base` below the node `start` finds, again after each one: a write moves what follows it. */
const writeBelow = (
  config: TypescriptConfigSource,
  start: Start,
  base: readonly string[],
  writes: readonly SettingWrite[]
): string | undefined => {
  let current = config;
  for (const write of writes) {
    const node = start(current);
    if (node === undefined) return undefined;
    let source = writeAt(current, node, [...base, ...write.path], write.value);
    if (source === undefined) return undefined;
    current = parse(config.ts, source);
    if (write.value !== undefined) continue;
    // A removal that empties an object removes the object too, as the same write does in YAML.
    for (let depth = write.path.length - 1; depth > 0; depth -= 1) {
      const path = [...base, ...write.path.slice(0, depth)];
      const parent = valueAt(current, start(current), path);
      if (parent === undefined || !config.ts.isObjectLiteralExpression(parent) || parent.properties.length > 0) break;
      source = writeAt(current, start(current)!, path, undefined);
      if (source === undefined) break;
      current = parse(config.ts, source);
    }
  }
  return current.source;
};

const valueAt = (
  config: TypescriptConfigSource,
  start: ObjectLiteral | NewCall | undefined,
  path: readonly string[]
): Expression | undefined => {
  let node = start;
  let value: Expression | undefined = node;
  for (const key of path) {
    if (node === undefined) return undefined;
    const found = step(config, node, key);
    if (found.kind !== 'value') return undefined;
    value = resolveExpression(config, found.value);
    node = config.ts.isObjectLiteralExpression(value) || config.ts.isNewExpression(value) ? value : undefined;
  }
  return value;
};

/** The file with the region it declares changed, or undefined when it declares none in place. */
export const writeRegionIntoTypescript = (config: TypescriptConfigSource, region: string): string | undefined =>
  config.settings === undefined ? undefined : writeAt(config, config.settings, ['region'], region);

/** The line a configuration path is written on, or the deepest part of it the file writes in place. */
export const lineInTypescript = (config: TypescriptConfigSource, path: readonly string[]): number | undefined => {
  const lineOf = (node: Node) => config.file.getLineAndCharacterOfPosition(node.getStart(config.file)).line + 1;
  const first = path[0];
  if (first === 'region' || first === 'projectName') {
    if (config.settings === undefined) return undefined;
    const found = findKey(config, config.settings, first);
    return lineOf(found.kind === 'value' ? found.property : config.settings);
  }
  if (config.root === undefined) return undefined;
  let node: ObjectLiteral | NewCall | undefined = config.root;
  let deepest: Node | undefined;
  for (const key of path) {
    if (node === undefined) break;
    const found: Found = step(config, node, key);
    if (found.kind !== 'value') break;
    const next: Expression = resolveExpression(config, found.value);
    // A resource declared as a `const` is shown where it is declared, not where `resources` names it.
    const isNamed = next !== unwrap(config.ts, found.value);
    deepest = isNamed ? next : found.property;
    node = config.ts.isObjectLiteralExpression(next) || config.ts.isNewExpression(next) ? next : undefined;
  }
  return deepest === undefined ? undefined : lineOf(deepest);
};
