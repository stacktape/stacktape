// A top-level function that repeats one the code already has: the same name and the same body, after leaving out
// whitespace, comments, types and the names of its own variables. It is compared with the other files of its
// workspace package and with the functions that the workspace packages it depends on export.
//
// A second message covers a function that is not a copy but takes the name of a shared one: a module of the same
// package exports a function of that name, and at least three other files of the package import it from there. A
// reader who knows the shared function takes this one for it.
//
// The rule runs in every `bun lint` process, also when the Stop hook lints only the files an agent changed, so it reads
// the other files itself. It first lists each package's top-level names with a regular expression, and parses only the
// files that declare a name the linted file declares too. Both are done once per process, and kept between runs in a
// cache (see `recordOf`).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

// Paths. The rule reads and lists files with the system's own paths: the file being linted is made absolute once,
// where `create` receives it, and every other path is joined from it or from Git's listing. Anything matched against a
// pattern, compared between modules or shown in a message goes through `portablePath` first, so Linux, macOS and
// Windows find the same problems and print the same messages.

/** A path with forward slashes, also when Windows wrote it with backslashes. */
export const portablePath = (file) => file.replaceAll('\\', '/');

const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url));
/** A path relative to the root of the public repository, as the architecture rules and messages use it. */
const display = (file) => portablePath(path.relative(workspaceRoot, file));

const sourceFile = /\.[cm]?[jt]sx?$/;
const declarationFile = /\.d\.[cm]?ts$/;

/**
 * Files whose functions neither count as originals nor get reported. Tests set up their own small helpers, and
 * starter projects, fixtures and test stacks are copies of user projects. Generated files are ignored by the linter.
 */
const excludedFile =
  /(^|\/)(node_modules|dist|generated|@generated|\.astro|starter-projects|_test-stacks|fixtures?|__fixtures__|tests?|__tests__|e2e)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

/** Whether the rule checks a file, given its path relative to the root of its Git repository. */
export const isCheckedPath = (relativePath) => {
  const portable = portablePath(relativePath);
  return sourceFile.test(portable) && !declarationFile.test(portable) && !excludedFile.test(portable);
};

// ----- Function bodies --------------------------------------------------------------------------------------------

// Keys that say nothing about what runs: positions, and what only the type checker reads. `raw` stays, because the raw
// text of a template is what `String.raw` returns; `declare` stays, because a declared class field is not created.
const skippedKeys = new Set([
  'start',
  'end',
  'range',
  'loc',
  'parent',
  'type',
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'definite',
  'accessibility',
  'override',
  'readonly'
]);
// `optional` marks a type (`a?: T`) everywhere except on `a?.b` and `a?.()`, where it decides what runs.
const optionalAtRunTime = new Set(['MemberExpression', 'CallExpression']);
// Expressions that only tell the type checker something: their value is the inner expression.
const transparent = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression'
]);
// TypeScript syntax that becomes code: enums, namespaces with values, parameter properties, `import x = require()`.
const runtimeTypeScript = new Set([
  'TSParameterProperty',
  'TSEnumDeclaration',
  'TSEnumBody',
  'TSEnumMember',
  'TSModuleDeclaration',
  'TSModuleBlock',
  'TSImportEqualsDeclaration',
  'TSExternalModuleReference',
  'TSExportAssignment'
]);
const isTypeOnly = (node) =>
  node.type.startsWith('TS') && !transparent.has(node.type) && !runtimeTypeScript.has(node.type);

/** The child nodes and values of a syntax tree node that say what it does, without positions and types. */
const childKeys = (node) => {
  const keys = [];
  for (const key in node)
    if (!skippedKeys.has(key) && (key !== 'optional' || optionalAtRunTime.has(node.type))) keys.push(key);
  return keys;
};

const functionTypes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'Function']);

/** The names a function declares for itself (parameters, variables, inner functions), each numbered by first use. */
const localNames = (fn) => {
  const names = new Map();
  const declare = (pattern) => {
    for (const id of patternIdentifiers(pattern)) if (!names.has(id.name)) names.set(id.name, `$${names.size}`);
  };
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node !== 'object' || typeof node.type !== 'string' || isTypeOnly(node)) return;
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ClassDeclaration')
      declare(node.id);
    if (functionTypes.has(node.type)) for (const parameter of node.params) declare(parameter);
    if (node.type === 'VariableDeclarator') declare(node.id);
    if (node.type === 'CatchClause') declare(node.param);
    for (const key of childKeys(node)) visit(node[key]);
  };
  visit(fn);
  return names;
};

/** Whether a function uses its own `this`, `arguments`, `super` or `new.target`, which an arrow function does not have. */
const usesOwnContext = (node) => {
  if (Array.isArray(node)) return node.some(usesOwnContext);
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ClassBody')
    return false;
  if (node.type === 'ThisExpression' || node.type === 'Super' || node.type === 'MetaProperty') return true;
  if (node.type === 'Identifier' && node.name === 'arguments') return true;
  return childKeys(node).some((key) => usesOwnContext(node[key]));
};

/**
 * `function f(a) { return a; }`, `const f = function (a) { return a; }` and `const f = (a) => a` behave the same when
 * the body does not use `this` or `arguments`, so they are compared as one kind of function.
 */
const canonicalFunction = (fn) => {
  if (usesOwnContext(fn.body)) return { ...fn, id: null };
  const body =
    fn.body.type === 'BlockStatement'
      ? fn.body
      : { type: 'BlockStatement', body: [{ type: 'ReturnStatement', argument: fn.body }] };
  return { type: 'Function', async: fn.async, generator: fn.generator, params: fn.params, body };
};

/** Whether a child of a node names a property, a JSX attribute or a label rather than a variable. */
const namesProperty = (node, key) =>
  (key === 'property' && !node.computed && (node.type === 'MemberExpression' || node.type === 'JSXMemberExpression')) ||
  (key === 'key' && !node.computed) ||
  (key === 'name' && (node.type === 'JSXAttribute' || node.type === 'JSXNamespacedName')) ||
  key === 'label';

// Globals whose value depends on the file that uses them.
const fileGlobals = new Set(['__dirname', '__filename']);

/** Whether a call loads a module by its specifier, as `require('./x')` and `require.resolve('./x')` do. */
const isRequireCall = (node) =>
  node.type === 'CallExpression' &&
  (node.callee.name === 'require' ||
    (node.callee.type === 'MemberExpression' && node.callee.object.name === 'require'));

/**
 * A text that is equal for two functions exactly when they do the same thing: the syntax tree without positions,
 * types and comments, with the function's own variables numbered and every name from its module (an import, a
 * constant, another function) replaced by what it refers to, as `moduleBinding(name)` says. What depends on the file
 * itself, `import.meta`, `__dirname` or a module specifier that is not a fixed relative path, is equal to nothing in
 * another file; a relative specifier is replaced by the module it names.
 */
const bodyFingerprint = (declared, selfName, moduleBinding, file) => {
  const fn = canonicalFunction(declared);
  const names = localNames(fn);
  if (selfName && !names.has(selfName)) names.set(selfName, '$self');
  const parts = [];
  const thisFile = `{file ${file}}`;
  const identifier = (node, isKey) => {
    if (isKey) return `.${node.name}`;
    const own = names.get(node.name) ?? moduleBinding(node.name);
    if (own) return own;
    return fileGlobals.has(node.name) ? thisFile : `.${node.name}`;
  };
  const specifier = (node) => {
    const value =
      node?.type === 'Literal'
        ? node.value
        : node?.type === 'TemplateLiteral' && !node.expressions.length
          ? node.quasis[0].value.cooked
          : undefined;
    if (typeof value !== 'string') return thisFile;
    return `{module ${file ? importTarget(file, value) : value}}`;
  };
  /** `import.meta`, `import()` and `require()`: what they mean depends on the file. Whether the node was one of them. */
  const emitModuleOperation = (node) => {
    if (node.type === 'MetaProperty' && node.meta.name === 'import') parts.push(thisFile);
    else if (node.type === 'ImportExpression') {
      parts.push('(ImportExpression', specifier(node.source));
      emit(node.options);
      parts.push(')');
    } else if (isRequireCall(node)) {
      parts.push('(require');
      emit(node.callee);
      parts.push(specifier(node.arguments[0]));
      emit(node.arguments.slice(1));
      parts.push(')');
    } else return false;
    return true;
  };
  const emitNode = (node, isKey) => {
    if (transparent.has(node.type)) emit(node.expression);
    else if (typeof node.type === 'string' && isTypeOnly(node)) parts.push('T');
    else if (node.type === 'Identifier' || node.type === 'JSXIdentifier') parts.push(identifier(node, isKey));
    else if (node.type === 'Literal') parts.push(node.raw ?? JSON.stringify(node.value) ?? 'literal');
    else if (!emitModuleOperation(node)) {
      parts.push(`(${node.type ?? ''}`);
      for (const key of childKeys(node)) {
        parts.push(`${key}:`);
        emit(node[key], namesProperty(node, key));
      }
      parts.push(')');
    }
  };
  const emit = (node, isKey = false) => {
    if (node === null || node === undefined) parts.push('_');
    else if (Array.isArray(node)) {
      parts.push('[');
      for (const child of node) emit(child);
      parts.push(']');
    } else if (typeof node === 'object') emitNode(node, isKey);
    else parts.push(JSON.stringify(node) ?? String(node));
  };
  emit(fn);
  return createHash('sha1').update(parts.join(' ')).digest('base64');
};

/** The name every import of a module shares: its portable absolute path without extension and `/index`. */
export const moduleKey = (file) =>
  portablePath(file)
    .replace(/\.[cm]?[jt]sx?$/, '')
    .replace(/\/index$/, '');

/** The module an import names: a package specifier, or the module key of a relative path. */
export const importTarget = (file, specifier) => {
  if (!specifier.startsWith('.')) return specifier;
  return moduleKey(path.posix.join(path.posix.dirname(portablePath(file)), specifier));
};

/** The fingerprint of fixed data, compared as the body of a function that returns it. */
const dataFingerprint = (node) => bodyFingerprint({ params: [], body: node }, undefined, () => undefined);

/** Whether an expression is a primitive value written out: a string, number, boolean or `null`, or a plain template. */
const isPrimitiveLiteral = (node) => {
  if (!node) return false;
  if (transparent.has(node.type)) return isPrimitiveLiteral(node.expression);
  if (node.type === 'Literal') return !node.regex;
  if (node.type === 'TemplateLiteral') return node.expressions.length === 0;
  if (node.type === 'UnaryExpression') return isPrimitiveLiteral(node.argument);
  return false;
};

/** Whether an expression is an array or object literal whose elements and values are literals themselves. */
const isLiteralTree = (node, element) => {
  if (!node) return false;
  if (node.type === 'ArrayExpression') return node.elements.every(element);
  if (node.type === 'ObjectExpression')
    return node.properties.every(
      (property) => property.type === 'Property' && !property.computed && element(property.value)
    );
  return false;
};

const isDeepLiteral = (node) => isPrimitiveLiteral(node) || isLiteralTree(node, isDeepLiteral);
const isAsConst = (node) =>
  node.type === 'TSAsExpression' &&
  node.typeAnnotation?.type === 'TSTypeReference' &&
  node.typeAnnotation.typeName?.name === 'const';
const isFreezeCall = (node) =>
  node.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  node.callee.object.name === 'Object' &&
  node.callee.property.name === 'freeze' &&
  node.arguments.length === 1;

/**
 * Whether a module constant holds data no code can change, so that two modules holding the same data hold the same
 * thing: a primitive, a literal tree marked `as const`, or a frozen array or object of primitives. Any other array or
 * object can be written to, so it is state of its own module.
 */
const isFixedData = (node) => {
  if (!node) return false;
  if (isPrimitiveLiteral(node)) return true;
  if (node.type === 'ParenthesizedExpression' || node.type === 'TSSatisfiesExpression')
    return isFixedData(node.expression);
  if (isAsConst(node)) return isDeepLiteral(node.expression);
  if (isFreezeCall(node)) return isLiteralTree(node.arguments[0], isPrimitiveLiteral);
  return false;
};

const importedName = (specifier) => {
  if (specifier.type === 'ImportDefaultSpecifier') return 'default';
  if (specifier.type === 'ImportNamespaceSpecifier') return '*';
  return specifier.imported.name ?? specifier.imported.value;
};

/** What each name a `var`, `let` or `const` statement declares holds: a function, fixed data, or state of the module. */
const variableDeclarations = (declaration, file, declarations) => {
  for (const declarator of declaration.declarations) {
    const fixed = declaration.kind === 'const' && declarator.id.type === 'Identifier';
    for (const id of patternIdentifiers(declarator.id)) {
      if (fixed && isFunction(declarator.init)) declarations.set(id.name, { fn: declarator.init });
      else if (fixed && isFixedData(declarator.init))
        declarations.set(id.name, { signature: `{data ${dataFingerprint(declarator.init)}}` });
      else declarations.set(id.name, { signature: `{state ${file}#${id.name}}` });
    }
  }
};

const statementDeclarations = (statement, file, declarations) => {
  if (statement.type === 'ImportDeclaration') {
    const target = importTarget(file, statement.source.value);
    for (const specifier of statement.specifiers)
      declarations.set(specifier.local.name, { signature: `{import ${target}#${importedName(specifier)}}` });
    return;
  }
  const declaration =
    statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
      ? statement.declaration
      : statement;
  if (declaration?.type === 'FunctionDeclaration' && declaration.id)
    declarations.set(declaration.id.name, { fn: declaration });
  else if (declaration?.type === 'VariableDeclaration') variableDeclarations(declaration, file, declarations);
  else if (declaration?.id?.type === 'Identifier')
    declarations.set(declaration.id.name, { signature: `{state ${file}#${declaration.id.name}}` });
};

/**
 * What a name declared at the top of a module refers to, so that a body can be compared across modules: the module
 * an import comes from, the text of a constant that holds fixed data, the fingerprint of a function. Anything else, such
 * as a `let`, a `new Set()` or the result of a call, is state of its own module and equal to nothing elsewhere.
 */
const moduleBindingsOf = (program, file) => {
  const declarations = new Map();
  for (const statement of program.body) statementDeclarations(statement, file, declarations);
  const resolving = new Set();
  const binding = (name) => {
    const declaration = declarations.get(name);
    if (!declaration) return undefined;
    if (declaration.signature) return declaration.signature;
    // A function that calls back into one being compared: its own fingerprint would never finish.
    if (resolving.has(name)) return `{recursive ${name}}`;
    resolving.add(name);
    const signature = `{function ${bodyFingerprint(declaration.fn, name, binding, file)}}`;
    resolving.delete(name);
    if (resolving.size === 0) declaration.signature = signature;
    return signature;
  };
  return binding;
};

const patternIdentifiers = (pattern) => {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern];
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) =>
        patternIdentifiers(property.type === 'RestElement' ? property.argument : property.value)
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap(patternIdentifiers);
    case 'RestElement':
      return patternIdentifiers(pattern.argument);
    case 'AssignmentPattern':
      return patternIdentifiers(pattern.left);
    default:
      return [];
  }
};

const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

// ----- What a module does when it is imported ----------------------------------------------------------------------

// Calls that only build a value, so that making them at the top of a module is no work: these globals, any function of
// `Math` and `Intl`, and these functions of Node's built-in modules (all of `node:path`). Any other call may do work.
const valueBuilders = new Set([
  'Symbol',
  'Symbol.for',
  'Set',
  'Map',
  'WeakMap',
  'WeakSet',
  'RegExp',
  'URL',
  'URLSearchParams',
  'Error',
  'TextEncoder',
  'TextDecoder',
  'Number',
  'String',
  'Boolean',
  'BigInt',
  'Date',
  'parseInt',
  'parseFloat',
  'encodeURIComponent',
  'decodeURIComponent',
  'Object.freeze',
  'Object.keys',
  'Object.values',
  'Object.entries',
  'Object.fromEntries',
  'Array.from',
  'Array.of',
  'Array.isArray',
  'String.raw',
  'JSON.stringify',
  'JSON.parse',
  'Number.parseInt',
  'Number.parseFloat'
]);
const valueNamespaces = new Set(['Math', 'Intl']);
const valueModules = new Map([
  ['path', undefined],
  ['url', ['fileURLToPath', 'pathToFileURL']],
  ['util', ['promisify', 'format']]
]);
const callTypes = new Set(['CallExpression', 'NewExpression', 'TaggedTemplateExpression']);
const alwaysRuns = new Set(['AwaitExpression', 'ImportExpression', 'Decorator', 'StaticBlock']);

const calleeName = (callee) => {
  if (callee?.type === 'Identifier') return callee.name;
  if (callee?.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier')
    return `${callee.object.name}.${callee.property.name}`;
  return undefined;
};

/** Whether a function a module imports only builds a value: one of `valueModules`. */
const importBuildsValue = (imported, member) => {
  const builtIn = imported.from?.replace(/^node:/, '').replace(/\/(posix|win32)$/, '');
  if (!builtIn || !valueModules.has(builtIn)) return false;
  const functions = valueModules.get(builtIn);
  const name = imported.name === 'default' || imported.name === '*' ? member : imported.name;
  return Boolean(name) && (!functions || functions.includes(name));
};

/** Whether a call only builds a value: a global or built-in function above, which the module does not replace. */
const buildsValue = (node, moduleNames) => {
  const name = calleeName(node.type === 'TaggedTemplateExpression' ? node.tag : node.callee);
  if (!name) return false;
  const [head, member] = name.split('.');
  const imported = moduleNames.get(head);
  if (imported) return importBuildsValue(imported, member);
  if (moduleNames.has(head)) return false;
  return valueBuilders.has(name) || (member !== undefined && valueNamespaces.has(head));
};

/** Whether evaluating a node calls code. Function bodies run only when called, and instance fields when constructed. */
const callsCode = (node, moduleNames) => {
  if (Array.isArray(node)) return node.some((child) => callsCode(child, moduleNames));
  if (!node || typeof node !== 'object') return false;
  if (typeof node.type === 'string') {
    if (functionTypes.has(node.type) || isTypeOnly(node)) return false;
    if (alwaysRuns.has(node.type)) return true;
    if (callTypes.has(node.type) && !buildsValue(node, moduleNames)) return true;
    if (node.type === 'MethodDefinition' || (node.type === 'PropertyDefinition' && !node.static))
      return (node.computed && callsCode(node.key, moduleNames)) || callsCode(node.decorators, moduleNames);
  }
  return childKeys(node).some((key) => callsCode(node[key], moduleNames));
};

const entryChecks = new Set(['import.meta.main', 'require.main', 'process.argv']);
/** Whether an `if` asks whether the module is the program being run: `import.meta.main`, `require.main`, `process.argv`. */
const isEntryGuard = (node) => {
  if (Array.isArray(node)) return node.some(isEntryGuard);
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'MemberExpression' && !node.computed) {
    const owner = node.object.type === 'MetaProperty' ? 'import.meta' : node.object.name;
    if (entryChecks.has(`${owner}.${node.property.name}`)) return true;
  }
  return childKeys(node).some((key) => isEntryGuard(node[key]));
};

/** The names a top-level statement declares, each with the module and name it imports, if it is an import. */
const namesDeclaredBy = (statement) => {
  if (statement.type === 'ImportDeclaration')
    return statement.specifiers.map((specifier) => [
      specifier.local.name,
      { from: statement.source.value, name: importedName(specifier) }
    ]);
  const declaration = statement.declaration ?? statement;
  if (declaration.type === 'VariableDeclaration')
    return declaration.declarations.flatMap((declarator) =>
      patternIdentifiers(declarator.id).map((id) => [id.name, undefined])
    );
  return declaration.id?.name ? [[declaration.id.name, undefined]] : [];
};

const statementRuns = (statement, moduleNames) => {
  if (statement.directive) return false;
  switch (statement.type) {
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
    case 'EmptyStatement':
    case 'FunctionDeclaration':
      return false;
    case 'IfStatement':
      return !isEntryGuard(statement.test);
    case 'ExportNamedDeclaration':
    case 'ExportDefaultDeclaration':
      return callsCode(statement.declaration, moduleNames);
    case 'VariableDeclaration':
    case 'ClassDeclaration':
      return callsCode(statement, moduleNames);
    default:
      return statement.type.startsWith('TS') ? callsCode(statement, moduleNames) : true;
  }
};

/**
 * Whether importing a module runs code: a top-level statement that is not a declaration, or a declaration that calls
 * something other than a global that only builds a value. Code under `if (import.meta.main)` and the like runs only
 * when the module is the program.
 */
const importRunsCode = (program) => {
  const moduleNames = new Map(program.body.flatMap(namesDeclaredBy));
  return program.body.some((statement) => statementRuns(statement, moduleNames));
};

const exportName = (node) => node.name ?? node.value;

/** Whether an import or export statement names only types, so nothing of it is left at run time. */
const onlyTypes = (statement) =>
  statement.importKind === 'type' ||
  statement.exportKind === 'type' ||
  (statement.type === 'ImportDeclaration' &&
    statement.specifiers.length > 0 &&
    statement.specifiers.every((specifier) => specifier.importKind === 'type'));

/**
 * The modules a module imports or re-exports from at its top level, without type-only ones; the module and name behind
 * each name it imports; and for each name it exports with `export { x }`, `export { x } from` or `export default x`,
 * the local name and the module it comes from.
 */
const linksOf = (program, file) => {
  const imports = new Set();
  const importedNames = Object.create(null);
  const reexports = Object.create(null);
  for (const statement of program.body) {
    const source = typeof statement.source?.value === 'string' ? importTarget(file, statement.source.value) : undefined;
    if (onlyTypes(statement)) continue;
    if (source) imports.add(source);
    if (statement.type === 'ExportDefaultDeclaration' && statement.declaration?.type === 'Identifier')
      reexports.default = { local: statement.declaration.name, from: undefined };
    if (statement.type === 'ImportDeclaration')
      for (const specifier of statement.specifiers)
        if (specifier.importKind !== 'type')
          importedNames[specifier.local.name] = { from: source, name: importedName(specifier) };
    if (statement.type === 'ExportNamedDeclaration')
      for (const specifier of statement.specifiers ?? [])
        if (specifier.exportKind !== 'type')
          reexports[exportName(specifier.exported)] = { local: exportName(specifier.local), from: source };
  }
  return { imports: [...imports], importedNames, reexports };
};

/** `import('./page')` with a fixed specifier, anywhere in a module: the module it loads on demand. */
const dynamicImport = /\bimport\(\s*(['"`])([^'"`$]+)\1\s*[,)]/g;

/** The line (1-based) of each offset in a text; the offsets must be in ascending order. */
const linesOf = (text, offsets) => {
  const lines = [];
  let line = 1;
  let from = 0;
  for (const offset of offsets) {
    for (let index = text.indexOf('\n', from); index !== -1 && index < offset; index = text.indexOf('\n', index + 1))
      line++;
    from = Math.max(from, offset);
    lines.push(line);
  }
  return lines;
};

/**
 * The functions declared at the top level of a module, `function name() {}` and `const name = () => {}` (also
 * exported), with where each name is, whether the module runs code when it is imported, and what it imports and
 * re-exports (see `linksOf`). `fingerprintOf(index)`
 * computes the fingerprint of the function at that index when it is needed: most functions are never compared.
 */
export const moduleFacts = (text, file) => {
  const { program } = parseSync(file, text);
  const found = [];
  for (const statement of program.body) {
    const exported = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration';
    const declaration = exported ? statement.declaration : statement;
    const as = statement.type === 'ExportDefaultDeclaration' ? 'default' : undefined;
    if (declaration?.type === 'FunctionDeclaration' && declaration.id && declaration.body)
      found.push({ name: declaration.id.name, id: declaration.id, fn: declaration, exported, as });
    if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const')
      for (const declarator of declaration.declarations)
        if (declarator.id.type === 'Identifier' && isFunction(declarator.init))
          found.push({ name: declarator.id.name, id: declarator.id, fn: declarator.init, exported });
  }
  const lines = linesOf(
    text,
    found.map(({ id }) => id.start)
  );
  const links = linksOf(program, file);
  // The names other modules import a function by: its own when it is declared exported, or those of `export { x as y }`
  // and `export default x`.
  const exportedAs = (name, exported, as) => [
    ...(exported ? [as ?? name] : []),
    ...Object.entries(links.reexports)
      .filter(([, link]) => !link.from && link.local === name)
      .map(([exportedName]) => exportedName)
  ];
  let bindings;
  return {
    runsOnImport: importRunsCode(program),
    ...links,
    dynamicImports: [...text.matchAll(dynamicImport)].map((match) => importTarget(file, match[2])),
    functions: found.map(({ name, id, exported, as }, index) => {
      const names = exportedAs(name, exported, as);
      return { name, exported: names.length > 0, exportedAs: names, start: id.start, end: id.end, line: lines[index] };
    }),
    fingerprintOf: (index) => {
      bindings ??= moduleBindingsOf(program, file);
      return bodyFingerprint(found[index].fn, found[index].name, bindings, file);
    }
  };
};

/** The top-level functions of a module with the fingerprints of their bodies. */
export const topLevelFunctions = (text, file) => {
  const facts = moduleFacts(text, file);
  return facts.functions.map((fn, index) => ({ ...fn, fingerprint: facts.fingerprintOf(index) }));
};

// The cheap first pass: a top-level `function name` or `const name = (`, `= async (`, `= function`, `= <T>(` or
// `= value =>`, exported or not. Formatted code starts its top-level statements in the first column. The parse that
// follows decides which of them really are functions.
const functionStart =
  String.raw`(?:async\s+)?(?:function\s*\*?\s*(NAME)|const\s+(NAME)\s*(?::(?:[^=\n]|=>)*)?=\s*(?:async\b\s*)?(?:function\b|\(|<|[$A-Z_a-z][$\w]*\s*=>))`.replaceAll(
    'NAME',
    '[$A-Z_a-z][$\\w]*'
  );
const topLevelName = new RegExp(String.raw`^(?:export\s+(?:default\s+)?)?${functionStart}`, 'gm');

export const declaredNames = (text) => {
  const names = new Set();
  for (const match of text.matchAll(topLevelName)) names.add(match[1] ?? match[2]);
  return names;
};

// ----- Packages ---------------------------------------------------------------------------------------------------

const readText = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

const readJson = (file) => {
  const text = readText(file);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The nearest folder with a package.json, without leaving the Git repository the file is in. */
export const packageRootOf = (file) => {
  let directory = path.dirname(file);
  for (;;) {
    if (existsSync(path.join(directory, 'package.json'))) return directory;
    const parent = path.dirname(directory);
    if (existsSync(path.join(directory, '.git')) || parent === directory) return directory;
    directory = parent;
  }
};

/** The root of the Git repository a folder is in, or the folder itself outside one. */
const repositoryRoots = new Map();
const findRepositoryRoot = (directory) => {
  if (!repositoryRoots.has(directory)) {
    const parent = path.dirname(directory);
    if (existsSync(path.join(directory, '.git'))) repositoryRoots.set(directory, directory);
    else repositoryRoots.set(directory, parent === directory ? undefined : findRepositoryRoot(parent));
  }
  return repositoryRoots.get(directory);
};
const repositoryRootOf = (directory) => findRepositoryRoot(directory) ?? directory;

/** Whether the rule checks a file: a source file that is not a test, a fixture or part of a starter project. */
export const isCheckedFile = (file) => isCheckedPath(path.relative(repositoryRootOf(path.dirname(file)), file));

const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) return [];
    const child = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(child) : [child];
  });

/** The files of a repository as Git sees them, tracked and new ones without ignored ones, relative to its root. */
const listRepository = (repositoryRoot) => {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 28
  });
  if (listed.status === 0) return listed.stdout.split('\0').filter(Boolean);
  return walk(repositoryRoot).map((file) => portablePath(path.relative(repositoryRoot, file)));
};

/**
 * The checked source files of each package in a repository, by package root; a file belongs to the nearest folder
 * above it with a package.json. Listed once per process and repository.
 */
const repositoryPackages = new Map();
const packagesOfRepository = (repositoryRoot) => {
  if (!repositoryPackages.has(repositoryRoot)) {
    const files = listRepository(repositoryRoot);
    const roots = new Set(
      files.filter((file) => path.posix.basename(file) === 'package.json').map((file) => path.posix.dirname(file))
    );
    const byPackage = new Map();
    for (const file of files) {
      if (!isCheckedPath(file)) continue;
      let directory = path.posix.dirname(file);
      while (directory !== '.' && !roots.has(directory)) directory = path.posix.dirname(directory);
      const root = path.join(repositoryRoot, directory);
      if (!byPackage.has(root)) byPackage.set(root, []);
      byPackage.get(root).push(path.join(repositoryRoot, file));
    }
    repositoryPackages.set(repositoryRoot, byPackage);
  }
  return repositoryPackages.get(repositoryRoot);
};

/** The checked source files of a package, without the packages nested in it. */
const packageFiles = (root) => packagesOfRepository(repositoryRootOf(root)).get(root) ?? [];

// What the rule learns about a file is kept in node_modules/.cache between runs, keyed by the file's size and
// modification time, so a run reads and parses only the files that changed since the last one. The record is
// discarded when this rule or the parser changes. Each working directory keeps its own, because `pnpm lint` lints the
// public repository and the Console at the same time.
const cacheVersion = createHash('sha1')
  .update(readFileSync(fileURLToPath(import.meta.url)))
  .update(createRequire(import.meta.url)('oxc-parser/package.json').version)
  .digest('hex');
/** The cache file: in the nearest node_modules above the working directory, one per working directory. */
const cacheFile = (() => {
  for (let directory = process.cwd(); ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, 'node_modules')))
      return path.join(
        directory,
        'node_modules',
        '.cache',
        'stacktape-lint',
        `no-reimplemented-helper-${createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12)}.json`
      );
    if (path.dirname(directory) === directory) return undefined;
  }
})();
let cache;
let cacheChanged = false;

const saveCache = () => {
  if (!cacheChanged || !cacheFile) return;
  try {
    mkdirSync(path.dirname(cacheFile), { recursive: true });
    const temporary = `${cacheFile}.${process.pid}`;
    writeFileSync(temporary, JSON.stringify({ version: cacheVersion, files: Object.fromEntries(cache) }));
    renameSync(temporary, cacheFile);
  } catch {
    // Without the cache the next run reads every file again.
  }
};

const loadedCache = () => {
  if (!cache) {
    cache = new Map();
    try {
      const saved = JSON.parse(readFileSync(cacheFile ?? '', 'utf8'));
      if (saved.version === cacheVersion) cache = new Map(Object.entries(saved.files));
    } catch {
      // No cache yet.
    }
    process.once('exit', saveCache);
  }
  return cache;
};

/** The cached record of a file on disk, emptied when the file changed. Undefined when the file is not on disk. */
const recordOf = (file) => {
  const stats = statSync(file, { throwIfNoEntry: false });
  if (!stats?.isFile()) return undefined;
  const key = `${stats.size}:${stats.mtimeMs}`;
  const records = loadedCache();
  let record = records.get(file);
  if (record?.key !== key) {
    record = { key };
    records.set(file, record);
    cacheChanged = true;
  }
  return record;
};

const contentHash = (text) => createHash('sha1').update(text).digest('base64');

/** The names of the functions a file on disk declares at the top level, as the cheap first pass finds them. */
const namesInFile = (file) => {
  const record = recordOf(file);
  if (!record) return [];
  if (!record.names) {
    const text = readText(file) ?? '';
    record.names = [...declaredNames(text)];
    record.hash = contentHash(text);
    cacheChanged = true;
  }
  return record.names;
};

const noFacts = {
  runsOnImport: false,
  imports: [],
  importedNames: {},
  reexports: {},
  dynamicImports: [],
  functions: [],
  fingerprintOf: () => undefined
};

/**
 * The record for the text `bun lint` gives the rule. It is the file on disk, except with `--staged`, which lints the
 * staged text: what the rule learns from that is kept for this process only, keyed by the text.
 */
const stagedRecords = new Map();
const recordOfText = (file, text) => {
  const disk = recordOf(file);
  if (disk) {
    if (disk.hash === undefined) {
      disk.hash = contentHash(readText(file) ?? '');
      cacheChanged = true;
    }
    if (disk.hash === contentHash(text)) return disk;
  }
  const key = `${file}\0${contentHash(text)}`;
  if (!stagedRecords.has(key)) stagedRecords.set(key, {});
  return stagedRecords.get(key);
};

/**
 * The top-level functions of a file and whether it runs code when imported. `text` is the text of the file being
 * linted, which `bun lint` read from disk; other files are read here. The functions named `name`, and those whose
 * names other files of the package declare too, come with their fingerprints. The syntax tree is not kept: a file is
 * parsed again only when another name is asked for later.
 */
const factsOfFile = (file, text, name) => {
  const record = (text === undefined ? recordOf(file) : recordOfText(file, text)) ?? {};
  const missing = !record.functions || record.functions.some((fn) => fn.name === name && fn.fingerprint === undefined);
  if (missing) {
    let facts = noFacts;
    const source = text ?? readText(file) ?? '';
    try {
      facts = moduleFacts(source, file);
    } catch {
      // A file the parser cannot read has nothing to compare with; `bun lint` reports it itself.
    }
    const index = packageIndexes.get(packageRootOf(file));
    const wanted = (fn) => fn.name === name || (index?.get(fn.name)?.length ?? 0) > 1;
    record.hash ??= contentHash(source);
    record.runsOnImport = facts.runsOnImport;
    record.imports = facts.imports;
    record.importedNames = facts.importedNames;
    record.reexports = facts.reexports;
    record.dynamicImports = facts.dynamicImports;
    record.functions = facts.functions.map((fn, position) =>
      wanted(fn) ? { ...fn, fingerprint: facts.fingerprintOf(position) } : fn
    );
    cacheChanged = true;
  }
  return record;
};

/** For each top-level name in the package, the files that declare it. */
const packageIndexes = new Map();
const packageIndex = (root) => {
  if (!packageIndexes.has(root)) {
    const byName = new Map();
    for (const file of packageFiles(root))
      for (const name of namesInFile(file)) {
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(file);
      }
    packageIndexes.set(root, byName);
  }
  return packageIndexes.get(root);
};

/** The module a package export is built from: `./dist/x.js` or `./dist/x.d.ts` is built from `./src/x.ts(x)`. */
const exportSource = (root, target) => {
  const relative = typeof target === 'string' ? target : (target?.types ?? target?.import ?? target?.default);
  if (typeof relative !== 'string' || relative.includes('*')) return undefined;
  const base = path.join(root, relative.replace(/^\.\/dist\//, './src/')).replace(/(\.d)?\.[cm]?[jt]sx?$/, '');
  return ['.ts', '.tsx', '.js', '.mjs', '.jsx'].map((extension) => base + extension).find((file) => existsSync(file));
};

const moduleExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
/** The file of a module key, when it is a file and not a package specifier. */
const fileOfModule = (key) => {
  if (!key?.startsWith('/') && !/^[A-Za-z]:\//.test(key ?? '')) return undefined;
  for (const base of [key, `${key}/index`])
    for (const extension of moduleExtensions) if (existsSync(base + extension)) return path.resolve(base + extension);
  return undefined;
};

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
const maxLinks = 8;

/** Where the function a module exports as `name` is declared, following `export { x } from` and `export { x }`. */
const declarationOfExport = (file, name, depth = 0) => {
  if (depth > maxLinks) return undefined;
  const facts = factsOfFile(file);
  if (facts.functions.some((fn) => fn.name === name && fn.exported)) return { file, local: name };
  const link = own(facts.reexports, name);
  if (!link) return undefined;
  if (!link.from) return declarationOfLocal(file, link.local, depth + 1);
  const target = fileOfModule(link.from);
  return target && declarationOfExport(target, link.local, depth + 1);
};

/** Where the function a module knows as `name` is declared: in the module, or behind the import of that name. */
const declarationOfLocal = (file, name, depth) => {
  if (depth > maxLinks) return undefined;
  const facts = factsOfFile(file);
  if (facts.functions.some((fn) => fn.name === name)) return { file, local: name };
  const link = own(facts.importedNames, name);
  const target = link && fileOfModule(link.from);
  return target && declarationOfExport(target, link.name, depth + 1);
};

/**
 * For each name a workspace package exports, the module specifier to import it from, and the file and name of the
 * function behind it.
 */
const exportIndexes = new Map();
const exportIndex = (root) => {
  if (!exportIndexes.has(root)) {
    const manifest = readJson(path.join(root, 'package.json')) ?? {};
    const exports = typeof manifest.exports === 'string' ? { '.': manifest.exports } : (manifest.exports ?? {});
    const byName = new Map();
    for (const [subpath, target] of Object.entries(exports)) {
      if (subpath.includes('*')) continue;
      const file = exportSource(root, target);
      if (!file) continue;
      const specifier = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.replace(/^\.\//, '')}`;
      const facts = factsOfFile(file);
      const names = new Set([
        ...facts.functions.filter((fn) => fn.exported).map((fn) => fn.name),
        ...Object.keys(facts.reexports ?? {})
      ]);
      for (const name of names) {
        const declaration = declarationOfExport(file, name);
        if (!declaration) continue;
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push({ ...declaration, specifier });
      }
    }
    exportIndexes.set(root, byName);
  }
  return exportIndexes.get(root);
};

/** The folders of the workspace packages a package depends on, found through its node_modules links. */
const dependencyRoots = new Map();
const workspaceDependencies = (root) => {
  if (!dependencyRoots.has(root)) {
    const manifest = readJson(path.join(root, 'package.json')) ?? {};
    const roots = [];
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])
      for (const [name, version] of Object.entries(manifest[field] ?? {})) {
        if (!String(version).startsWith('workspace:')) continue;
        try {
          roots.push(realpathSync(path.join(root, 'node_modules', name)));
        } catch {
          // Not installed: nothing to compare with.
        }
      }
    dependencyRoots.set(root, [...new Set(roots)]);
  }
  return dependencyRoots.get(root);
};

// ----- Architecture -----------------------------------------------------------------------------------------------

let importRules;
/**
 * The path rules of `pnpm check:architecture` (dependency-cruiser.config.cjs) that forbid one file to import
 * another. Rules about cycles, unresolved imports or npm packages say nothing about two given files.
 */
const forbiddenImports = () => {
  if (!importRules) {
    const configFile = path.join(workspaceRoot, 'dependency-cruiser.config.cjs');
    const pathOnly = (side) => side && Object.keys(side).every((key) => key === 'path' || key === 'pathNot');
    importRules = existsSync(configFile)
      ? createRequire(import.meta.url)(configFile)
          .forbidden.filter((rule) => pathOnly(rule.from) && pathOnly(rule.to) && rule.to.path)
          .map((rule) => ({ name: rule.name, from: rule.from, to: rule.to }))
      : [];
  }
  return importRules;
};

const matches = (side, relativePath) =>
  (!side.path || new RegExp(side.path).test(relativePath)) &&
  (!side.pathNot || !new RegExp(side.pathNot).test(relativePath));

/** The architecture rule that forbids `from` to import `to`, if one does. */
export const forbiddingRule = (from, to) => {
  const relativeFrom = display(from);
  const relativeTo = display(to);
  return forbiddenImports().find((rule) => matches(rule.from, relativeFrom) && matches(rule.to, relativeTo))?.name;
};

// ----- The rule ---------------------------------------------------------------------------------------------------

const scriptFile = /(^|\/)scripts\//;
const helperFolder = /(^|\/)(_?utils|support|shared|lib)\//;

/**
 * The modules of a package and how they load each other, with the package's import aliases followed: what each module
 * imports, re-exports or loads with `import()`, which modules import it, and which modules something loads on demand
 * with `import()`, such as a lazy page.
 */
const packageGraphs = new Map();
const packageGraph = (root) => {
  if (!packageGraphs.has(root)) {
    const files = new Map(packageFiles(root).map((file) => [moduleKey(file), file]));
    const loads = new Map();
    const importers = new Map();
    const lazy = new Map();
    const inPackage = (targets) => targets.map((target) => aliasedTarget(root, target)).filter((key) => files.has(key));
    for (const [key, file] of files) {
      const facts = factsOfFile(file);
      const statics = inPackage(facts.imports ?? []);
      const dynamics = inPackage(facts.dynamicImports ?? []);
      loads.set(key, [...statics, ...dynamics]);
      for (const target of statics) {
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target).add(key);
      }
      for (const target of dynamics) {
        if (!lazy.has(target)) lazy.set(target, new Set());
        lazy.get(target).add(key);
      }
    }
    packageGraphs.set(root, {
      loads,
      importers,
      lazy,
      reachable: new Map(),
      loaders: new Map(),
      loadedWith: new Map()
    });
  }
  return packageGraphs.get(root);
};

/**
 * The modules a module loads at run time, directly or through others: imports, re-exports and `import()`, as the
 * `no-cycles` rule of `pnpm check:architecture` counts them.
 */
const reachableFrom = (graph, start) => {
  if (!graph.reachable.has(start)) {
    const seen = new Set();
    const queue = [start];
    while (queue.length)
      for (const next of graph.loads.get(queue.pop()) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    graph.reachable.set(start, seen);
  }
  return graph.reachable.get(start);
};

/**
 * What loads a module: the modules loaded on demand whose imports reach it, and whether anything else does, such as
 * the package's entry, a module nothing in the package imports.
 */
const loadersOf = (graph, key) => {
  if (!graph.loaders.has(key)) {
    const entries = new Set();
    let eager = false;
    const seen = new Set([key]);
    const queue = [key];
    while (queue.length) {
      const current = queue.pop();
      if (graph.lazy.has(current)) entries.add(current);
      const importers = graph.importers.get(current);
      if (!importers?.size && !graph.lazy.has(current)) eager = true;
      for (const importer of importers ?? [])
        if (!seen.has(importer)) {
          seen.add(importer);
          queue.push(importer);
        }
    }
    graph.loaders.set(key, { entries, eager });
  }
  return graph.loaders.get(key);
};

/**
 * Whether a module loaded on demand always comes with `target` loaded: it loads `target` itself, or every module that
 * loads it with `import()` is loaded only with modules that do, as a page is loaded only from the app frame that
 * already holds the shared components.
 */
const loadedWith = (graph, entry, target, visiting = new Set()) => {
  const key = `${entry}\0${target}`;
  if (graph.loadedWith.has(key)) return graph.loadedWith.get(key);
  if (visiting.has(entry)) return false;
  visiting.add(entry);
  const result =
    loadersOf(graph, target).entries.has(entry) ||
    [...graph.lazy.get(entry)].every((importer) => {
      const loaders = loadersOf(graph, importer);
      return !loaders.eager && [...loaders.entries].every((parent) => loadedWith(graph, parent, target, visiting));
    });
  visiting.delete(entry);
  graph.loadedWith.set(key, result);
  return result;
};

/**
 * Whether importing `original` would load it, and what it imports, where it is not loaded now: it is a module the
 * package loads on demand with `import()`, or only modules loaded on demand reach it and `file` can be loaded without
 * it.
 */
const loadsOnDemandOnly = (graph, file, original) => {
  const target = moduleKey(original.file);
  if (graph.lazy.has(target)) return true;
  if (loadersOf(graph, target).eager) return false;
  const mine = loadersOf(graph, moduleKey(file));
  return mine.eager || [...mine.entries].some((entry) => !loadedWith(graph, entry, target));
};

/**
 * Why `file` should not import `original`, if there is a reason: an architecture rule forbids it, product code would
 * import a script, importing it runs code, the original's module already reaches `file` through what it loads, so the
 * import would close a cycle, or the original's module is loaded only on demand and importing it would load it earlier
 * or elsewhere. A workspace package's export is checked against the architecture rules only.
 */
const obstacleTo = (file, original) => {
  const rule = forbiddingRule(file, original.file);
  if (rule) return { kind: 'architecture', rule };
  // A workspace package's declared export is made to be imported; what it runs when imported is its own business.
  if (original.specifier) return undefined;
  if (scriptFile.test(display(original.file)) && !scriptFile.test(display(file))) return { kind: 'script' };
  if (factsOfFile(original.file).runsOnImport) return { kind: 'entry' };
  const graph = packageGraph(packageRootOf(original.file));
  if (reachableFrom(graph, moduleKey(original.file)).has(moduleKey(file))) return { kind: 'cycle' };
  if (loadsOnDemandOnly(graph, file, original)) return { kind: 'lazy' };
  return undefined;
};

/**
 * The original to point at: one the file can import, from a dependency's exports, exported, in a helper folder, then
 * the shortest path.
 */
export const preferred = (file, candidates) =>
  candidates
    .map((candidate) => ({ ...candidate, obstacle: obstacleTo(file, candidate) }))
    .toSorted(
      (a, b) =>
        Number(Boolean(a.obstacle)) - Number(Boolean(b.obstacle)) ||
        Number(!a.specifier) - Number(!b.specifier) ||
        Number(!a.exported) - Number(!b.exported) ||
        Number(!helperFolder.test(display(a.file))) - Number(!helperFolder.test(display(b.file))) ||
        display(a.file).length - display(b.file).length ||
        display(a.file).localeCompare(display(b.file))
    )[0];

/** The deepest folder that holds both files. */
const commonFolder = (a, b) => {
  const left = display(path.dirname(a)).split('/');
  const right = display(path.dirname(b)).split('/');
  const shared = [];
  for (let index = 0; index < Math.min(left.length, right.length) && left[index] === right[index]; index++)
    shared.push(left[index]);
  return shared.join('/') || '.';
};

/** What the message tells the author to do. */
export const adviceFor = (file, original) => {
  const home = commonFolder(file, original.file);
  switch (original.obstacle?.kind) {
    case 'architecture':
      return (
        `This file may not import from there (${original.obstacle.rule}). Keep one copy in a module both files may ` +
        `import, under ${home}, and import it in both.`
      );
    case 'script':
      return 'Code outside scripts does not import scripts: export this one and import it in that script instead.';
    case 'entry':
      return `That file runs code when it is imported. Move the function to a module under ${home} and import it in both.`;
    case 'cycle':
      return (
        'That file imports this one, so importing it back would make a cycle. Move the function to a module under ' +
        `${home} and import it in both.`
      );
    case 'lazy':
      return (
        'That file is loaded on demand, with import(), and importing it here would load it with this file. Move the ' +
        `function to a module under ${home} and import it in both.`
      );
    default:
      if (original.specifier) return `Import it from ${original.specifier} instead of keeping a copy.`;
      return original.exported
        ? 'Import it from there instead of keeping a copy.'
        : 'Export it there and import it, instead of keeping a copy.';
  }
};

/** The functions of the same name in the package's other files and in the exports of its workspace dependencies. */
export const sameNamedFunctions = (file, fn) => {
  const root = packageRootOf(file);
  const named = (other, name) =>
    factsOfFile(other, undefined, name)
      .functions.filter((candidate) => candidate.name === name)
      .map((candidate) => ({ ...candidate, file: other }));
  const local = (packageIndex(root).get(fn.name) ?? [])
    .filter((other) => other !== file)
    .flatMap((other) => named(other, fn.name));
  const exported = workspaceDependencies(root).flatMap((dependency) =>
    (exportIndex(dependency).get(fn.name) ?? []).flatMap(({ file: other, local: name, specifier }) =>
      named(other, name).map((candidate) => ({ ...candidate, specifier }))
    )
  );
  return [...local, ...exported];
};

/** The functions elsewhere that the given function of `file` repeats. */
export const findOriginals = (file, fn) =>
  sameNamedFunctions(file, fn).filter((candidate) => candidate.fingerprint === fn.fingerprint);

// ----- Names of shared functions ----------------------------------------------------------------------------------

/** The text of a JSON file that may have comments and trailing commas, as tsconfig.json may, made plain JSON. */
const plainJson = (text) => {
  let plain = '';
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      const start = index;
      for (index++; index < text.length && text[index] !== '"'; index++) if (text[index] === '\\') index++;
      plain += text.slice(start, index + 1);
    } else if (character === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++;
      plain += '\n';
    } else if (character === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 1;
    } else plain += character;
  }
  return plain.replace(/,(\s*[}\]])/g, '$1');
};

/**
 * The import aliases of a package, from `compilerOptions.paths` in its own tsconfig.json: `@utils/*` for
 * `./src/utils/*`. A tsconfig.json the package extends is not read.
 */
const aliasLists = new Map();
const pathAliases = (root) => {
  if (!aliasLists.has(root)) {
    let options = {};
    try {
      options = JSON.parse(plainJson(readText(path.join(root, 'tsconfig.json')) ?? '{}')).compilerOptions ?? {};
    } catch {
      // A tsconfig.json that cannot be read has no aliases to follow.
    }
    const base = path.join(root, typeof options.baseUrl === 'string' ? options.baseUrl : '.');
    const aliases = Object.entries(options.paths ?? {}).flatMap(([pattern, targets]) =>
      Array.isArray(targets) && typeof targets[0] === 'string' ? [{ pattern, target: path.join(base, targets[0]) }] : []
    );
    aliasLists.set(root, aliases);
  }
  return aliasLists.get(root);
};

/** The module an import names, with the package's aliases followed: `@utils/misc` is the module key of the file. */
const aliasedTarget = (root, target) => {
  if (target.startsWith('/') || /^[A-Za-z]:\//.test(target)) return target;
  for (const { pattern, target: aliased } of pathAliases(root)) {
    const prefix = pattern.endsWith('/*') ? pattern.slice(0, -1) : undefined;
    if (prefix ? target.startsWith(prefix) : target === pattern)
      return moduleKey(prefix ? aliased.replace('*', target.slice(prefix.length)) : aliased);
  }
  return target;
};

/** For each module of a package and name it exports, the files of the package that import that name from it. */
const importerIndexes = new Map();
const importerIndex = (root) => {
  if (!importerIndexes.has(root)) {
    const importers = new Map();
    for (const file of packageFiles(root))
      for (const { from, name } of Object.values(factsOfFile(file).importedNames ?? {})) {
        if (!from) continue;
        const key = `${aliasedTarget(root, from)}\0${name}`;
        if (!importers.has(key)) importers.set(key, new Set());
        importers.get(key).add(file);
      }
    importerIndexes.set(root, importers);
  }
  return importerIndexes.get(root);
};

/** How many files must import a function from its module before its name counts as taken. */
const sharedImporters = 3;

/**
 * The exported functions of the package's other files that have the name of the given function, that at least
 * `sharedImporters` other files import from their module, and that the file could import itself, the most imported
 * first. A name shared where the file may not import it, such as by scripts when the file is product code, is no reason
 * to rename a function.
 */
export const sharedNamesakes = (file, fn) => {
  const root = packageRootOf(file);
  const importers = importerIndex(root);
  return (packageIndex(root).get(fn.name) ?? [])
    .filter((other) => other !== file)
    .flatMap((other) =>
      factsOfFile(other, undefined, fn.name)
        .functions.filter((candidate) => candidate.name === fn.name && candidate.exported)
        .map((candidate) => ({
          ...candidate,
          file: other,
          importers: new Set(
            (candidate.exportedAs ?? [candidate.name]).flatMap((name) =>
              [...(importers.get(`${moduleKey(other)}\0${name}`) ?? [])].filter(
                (importer) => importer !== other && importer !== file
              )
            )
          ).size
        }))
    )
    .filter((candidate) => candidate.importers >= sharedImporters && !obstacleTo(file, candidate))
    .toSorted((a, b) => b.importers - a.importers || display(a.file).localeCompare(display(b.file)));
};

export const noReimplementedHelperRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a top-level function that repeats one the package or its dependencies have, or takes the name of one its package shares.'
    },
    messages: {
      copy: '{{name}} repeats {{name}} in {{original}}:{{line}}. {{advice}}',
      takenName:
        '{{name}} has the name of {{name}} in {{original}}:{{line}}, which {{importers}} other files import. ' +
        'If this one does the same job, import that one instead; if not, give this one another name.'
    },
    schema: []
  },
  create(context) {
    // Absolute, with the system's separators, like every path the rule lists itself.
    const file = path.resolve(context.physicalFilename ?? context.filename);
    // Code that is not a file on disk, such as a script block of an .astro page, is nothing another file imports.
    if (!isCheckedFile(file) || !existsSync(file)) return {};
    const root = packageRootOf(file);
    const reportTakenName = (fn) => {
      const [namesake] = sharedNamesakes(file, fn);
      if (!namesake) return;
      context.report({
        loc: {
          start: context.sourceCode.getLocFromIndex(fn.start),
          end: context.sourceCode.getLocFromIndex(fn.end)
        },
        messageId: 'takenName',
        data: {
          name: fn.name,
          original: display(namesake.file),
          line: namesake.line,
          importers: namesake.importers
        }
      });
    };
    return {
      Program() {
        const text = context.sourceCode.text;
        const index = packageIndex(root);
        const dependencies = workspaceDependencies(root);
        // Most files declare no name that another file declares too; they are not parsed again.
        const shared = [...declaredNames(text)].filter(
          (name) =>
            (index.get(name) ?? []).some((other) => other !== file) ||
            dependencies.some((dependency) => exportIndex(dependency).has(name))
        );
        if (!shared.length) return;
        const functions = shared.flatMap((name) =>
          factsOfFile(file, text, name).functions.filter((fn) => fn.name === name)
        );
        for (const fn of functions) {
          const originals = findOriginals(file, fn);
          if (!originals.length) {
            if (!fn.exported) reportTakenName(fn);
            continue;
          }
          const original = preferred(file, originals);
          context.report({
            loc: {
              start: context.sourceCode.getLocFromIndex(fn.start),
              end: context.sourceCode.getLocFromIndex(fn.end)
            },
            messageId: 'copy',
            data: {
              name: fn.name,
              original: display(original.file),
              line: original.line,
              advice: adviceFor(file, original)
            }
          });
        }
      }
    };
  }
};
