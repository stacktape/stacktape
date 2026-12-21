// A top-level function that repeats one the code already has: the same name and the same body, after leaving out
// whitespace, comments, types and the names of its own variables. It is compared with the other files of its
// workspace package and with the functions that the workspace packages it depends on export.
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

const skippedKeys = new Set([
  'start',
  'end',
  'range',
  'loc',
  'parent',
  'type',
  'raw',
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'optional',
  'definite',
  'declare',
  'accessibility',
  'override',
  'readonly',
  'decorators'
]);
// Expressions that only tell the type checker something: their value is the inner expression.
const transparent = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression'
]);
const isTypeOnly = (node) =>
  node.type.startsWith('TS') && !transparent.has(node.type) && node.type !== 'TSParameterProperty';

/** The child nodes and values of a syntax tree node that say what it does, without positions and types. */
const childKeys = (node) => {
  const keys = [];
  for (const key in node) if (!skippedKeys.has(key)) keys.push(key);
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

/**
 * A text that is equal for two functions exactly when they do the same thing: the syntax tree without positions,
 * types and comments, with the function's own variables numbered and every name from its module (an import, a
 * constant, another function) replaced by what it refers to, as `moduleBinding(name)` says.
 */
const bodyFingerprint = (declared, selfName, moduleBinding) => {
  const fn = canonicalFunction(declared);
  const names = localNames(fn);
  if (selfName && !names.has(selfName)) names.set(selfName, '$self');
  const parts = [];
  const identifier = (node, isKey) => {
    if (isKey) return `.${node.name}`;
    return names.get(node.name) ?? moduleBinding(node.name) ?? `.${node.name}`;
  };
  const emit = (node, isKey = false) => {
    if (node === null || node === undefined) parts.push('_');
    else if (Array.isArray(node)) {
      parts.push('[');
      for (const child of node) emit(child);
      parts.push(']');
    } else if (typeof node !== 'object') parts.push(JSON.stringify(node) ?? String(node));
    else if (transparent.has(node.type)) emit(node.expression);
    else if (typeof node.type === 'string' && isTypeOnly(node)) parts.push('T');
    else if (node.type === 'Identifier' || node.type === 'JSXIdentifier') parts.push(identifier(node, isKey));
    else if (node.type === 'Literal') parts.push(node.raw ?? JSON.stringify(node.value) ?? 'literal');
    else {
      parts.push(`(${node.type ?? ''}`);
      for (const key of childKeys(node)) {
        parts.push(`${key}:`);
        emit(node[key], namesProperty(node, key));
      }
      parts.push(')');
    }
  };
  emit(fn);
  return createHash('sha1').update(parts.join(' ')).digest('base64');
};

/** The module an import names: a package specifier, or a portable absolute path without extension and `/index`. */
export const importTarget = (file, specifier) => {
  if (!specifier.startsWith('.')) return specifier;
  return path.posix
    .join(path.posix.dirname(portablePath(file)), specifier)
    .replace(/\.[cm]?[jt]sx?$/, '')
    .replace(/\/index$/, '');
};

/** The fingerprint of fixed data, compared as the body of a function that returns it. */
const dataFingerprint = (node) => bodyFingerprint({ params: [], body: node }, undefined, () => undefined);

/** Whether an expression is fixed data: literals, and arrays and objects of literals. */
const isFixedData = (node) => {
  if (!node) return false;
  if (transparent.has(node.type)) return isFixedData(node.expression);
  switch (node.type) {
    case 'Literal':
      return !node.regex;
    case 'TemplateLiteral':
      return node.expressions.length === 0;
    case 'UnaryExpression':
      return isFixedData(node.argument);
    case 'ArrayExpression':
      return node.elements.every(isFixedData);
    case 'ObjectExpression':
      return node.properties.every(
        (property) => property.type === 'Property' && !property.computed && isFixedData(property.value)
      );
    default:
      return false;
  }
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
    const signature = `{function ${bodyFingerprint(declaration.fn, name, binding)}}`;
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

// Top-level statements that only declare something. Any other statement, such as a call or a loop, runs when the
// module is imported; an `if`, such as `if (import.meta.main)`, is taken to guard a script's entry code.
const declaringStatement =
  /^(Import|Export(Named|Default|All))Declaration$|^(Function|Class|Variable)Declaration$|^TS|^IfStatement$|^EmptyStatement$/;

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
 * exported), with where each name is, and whether the module runs code when it is imported. `fingerprintOf(index)`
 * computes the fingerprint of the function at that index when it is needed: most functions are never compared.
 */
export const moduleFacts = (text, file) => {
  const { program } = parseSync(file, text);
  const found = [];
  for (const statement of program.body) {
    const exported = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration';
    const declaration = exported ? statement.declaration : statement;
    if (declaration?.type === 'FunctionDeclaration' && declaration.id && declaration.body)
      found.push({ name: declaration.id.name, id: declaration.id, fn: declaration, exported });
    if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const')
      for (const declarator of declaration.declarations)
        if (declarator.id.type === 'Identifier' && isFunction(declarator.init))
          found.push({ name: declarator.id.name, id: declarator.id, fn: declarator.init, exported });
  }
  const runsOnImport = program.body.some(
    (statement) => !declaringStatement.test(statement.type) && !statement.directive
  );
  const lines = linesOf(
    text,
    found.map(({ id }) => id.start)
  );
  let bindings;
  return {
    runsOnImport,
    functions: found.map(({ name, id, exported }, index) => ({
      name,
      exported,
      start: id.start,
      end: id.end,
      line: lines[index]
    })),
    fingerprintOf: (index) => {
      bindings ??= moduleBindingsOf(program, file);
      return bodyFingerprint(found[index].fn, found[index].name, bindings);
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
const exportedName = new RegExp(String.raw`^export\s+(?:default\s+)?${functionStart}`, 'gm');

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

/** The names of the functions a file on disk declares at the top level, as the cheap first pass finds them. */
const namesInFile = (file) => {
  const record = recordOf(file);
  if (!record) return [];
  if (!record.names) {
    record.names = [...declaredNames(readText(file) ?? '')];
    cacheChanged = true;
  }
  return record.names;
};

const noFacts = { runsOnImport: false, functions: [], fingerprintOf: () => undefined };

/**
 * The top-level functions of a file and whether it runs code when imported. `text` is the text of the file being
 * linted, which `bun lint` read from disk; other files are read here. The functions named `name`, and those whose
 * names other files of the package declare too, come with their fingerprints. The syntax tree is not kept: a file is
 * parsed again only when another name is asked for later.
 */
const factsOfFile = (file, text, name) => {
  const record = recordOf(file) ?? {};
  const missing = !record.functions || record.functions.some((fn) => fn.name === name && fn.fingerprint === undefined);
  if (missing) {
    let facts = noFacts;
    try {
      facts = moduleFacts(text ?? readText(file) ?? '', file);
    } catch {
      // A file the parser cannot read has nothing to compare with; `bun lint` reports it itself.
    }
    const index = packageIndexes.get(packageRootOf(file));
    const wanted = (fn) => fn.name === name || (index?.get(fn.name)?.length ?? 0) > 1;
    record.runsOnImport = facts.runsOnImport;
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

/** For each name a workspace package exports from its own modules, the module specifiers and files it comes from. */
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
      const text = readText(file) ?? '';
      for (const match of text.matchAll(exportedName)) {
        const name = match[1] ?? match[2];
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push({ file, specifier });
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

/** Why `file` should not import `original`, if there is a reason. */
const obstacleTo = (file, original) => {
  if (original.specifier) return undefined;
  const rule = forbiddingRule(file, original.file);
  if (rule) return { kind: 'architecture', rule };
  if (scriptFile.test(display(original.file)) && !scriptFile.test(display(file))) return { kind: 'script' };
  if (factsOfFile(original.file).runsOnImport) return { kind: 'entry' };
  return undefined;
};

/**
 * The original to point at: one the file can import, from a dependency's exports, exported, in a helper folder, then
 * the shortest path.
 */
const preferred = (file, candidates) =>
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
const adviceFor = (file, original) => {
  if (original.specifier) return `Import it from ${original.specifier} instead of keeping a copy.`;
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
    default:
      return original.exported
        ? 'Import it from there instead of keeping a copy.'
        : 'Export it there and import it, instead of keeping a copy.';
  }
};

/** The functions of the same name in the package's other files and in the exports of its workspace dependencies. */
export const sameNamedFunctions = (file, fn) => {
  const root = packageRootOf(file);
  const named = (other) =>
    factsOfFile(other, undefined, fn.name)
      .functions.filter((candidate) => candidate.name === fn.name)
      .map((candidate) => ({ ...candidate, file: other }));
  const local = (packageIndex(root).get(fn.name) ?? []).filter((other) => other !== file).flatMap(named);
  const exported = workspaceDependencies(root).flatMap((dependency) =>
    (exportIndex(dependency).get(fn.name) ?? []).flatMap(({ file: other, specifier }) =>
      named(other)
        .filter((candidate) => candidate.exported)
        .map((candidate) => ({ ...candidate, specifier }))
    )
  );
  return [...local, ...exported];
};

/** The functions elsewhere that the given function of `file` repeats. */
export const findOriginals = (file, fn) =>
  sameNamedFunctions(file, fn).filter((candidate) => candidate.fingerprint === fn.fingerprint);

export const noReimplementedHelperRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow a top-level function that repeats one the package or its dependencies have.' },
    messages: {
      copy: '{{name}} repeats {{name}} in {{original}}:{{line}}. {{advice}}'
    },
    schema: []
  },
  create(context) {
    // Absolute, with the system's separators, like every path the rule lists itself.
    const file = path.resolve(context.physicalFilename ?? context.filename);
    // Code that is not a file on disk, such as a script block of an .astro page, is nothing another file imports.
    if (!isCheckedFile(file) || !existsSync(file)) return {};
    const root = packageRootOf(file);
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
          if (!originals.length) continue;
          const original = preferred(file, originals);
          context.report({
            loc: {
              start: context.sourceCode.getLocFromIndex(fn.start),
              end: context.sourceCode.getLocFromIndex(fn.end)
            },
            messageId: 'copy',
            data: {
              name: fn.name,
              original: original.specifier ?? display(original.file),
              line: original.line,
              advice: adviceFor(file, original)
            }
          });
        }
      }
    };
  }
};
