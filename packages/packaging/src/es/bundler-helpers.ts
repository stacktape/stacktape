import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { readFile } from 'fs-extra';
import json5 from 'json5';
import type { TextEdit } from './source-map-edits';

const isDirectory = (path: string): boolean => {
  try {
    // Follow pnpm's junctions/symlinks: the logical node_modules entry is a package directory to callers.
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export const getTsconfigAliases = async (tsconfigPath: string): Promise<Record<string, string>> => {
  const tsconfig = json5.parse(await readFile(tsconfigPath, 'utf8')) as {
    compilerOptions?: { paths?: Record<string, string[]> } | undefined;
  };
  const aliases: Record<string, string> = {};
  for (const [alias, paths] of Object.entries(tsconfig.compilerOptions?.paths ?? {})) {
    const firstPath = paths[0];
    if (firstPath) {
      aliases[alias.replace('/*', '')] = resolve(process.cwd(), firstPath.replace('/*', '').replace('*', ''));
    }
  }
  return aliases;
};

export const filterDuplicates = <T>(item: T, index: number, items: T[]): boolean => items.indexOf(item) === index;

export const determineIfAlias = ({
  moduleName,
  aliases
}: {
  moduleName: string;
  aliases: Record<string, string>;
}): boolean => Object.keys(aliases).some((aliasName) => moduleName.startsWith(aliasName));

/** Whether an import Bun is resolving came from a `require()` call rather than an `import` statement. */
export const isRequireImportKind = (kind: Bun.ImportKind | undefined): boolean =>
  kind === 'require-call' || kind === 'require-resolve';

/**
 * Export-condition preference for a package entry point, matching what Bun's own resolver would pick
 * for this import kind. `import` stays last for a `require()` call so a package that ships no CJS
 * entry still resolves instead of failing the build.
 */
export const packageEntryConditions = (kind: Bun.ImportKind | undefined): string[] =>
  isRequireImportKind(kind) ? ['require', 'default', 'import'] : ['import', 'require', 'default'];

const pickConditionalTarget = (value: unknown, conditions: string[]): string | undefined => {
  // A target is relative to the package (`./…`); an array skips any other entry, as Node does.
  if (typeof value === 'string') return value.startsWith('./') ? value : undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = pickConditionalTarget(entry, conditions);
      if (target) return target;
    }
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  for (const condition of conditions) {
    const target = pickConditionalTarget((value as Record<string, unknown>)[condition], conditions);
    if (target) return target;
  }
  return undefined;
};

/**
 * The file a package's `exports` field maps an import to, relative to the package directory, or undefined when the
 * field does not name it. `subpath` is `.` for the package itself or `./node` for `better-call/node`. Conditions are
 * tried in the given preference order (see packageEntryConditions), at every nesting level; `*` patterns are expanded.
 */
export const resolvePackageExportsTarget = (
  exportsField: unknown,
  subpath: string,
  conditions: string[]
): string | undefined => {
  if (exportsField === null || exportsField === undefined) return undefined;
  const isSubpathMap =
    typeof exportsField === 'object' &&
    !Array.isArray(exportsField) &&
    Object.keys(exportsField).some((key) => key.startsWith('.'));
  if (!isSubpathMap) return subpath === '.' ? pickConditionalTarget(exportsField, conditions) : undefined;
  const map = exportsField as Record<string, unknown>;
  if (subpath in map) return pickConditionalTarget(map[subpath], conditions);
  // Like Node, the matching pattern with the longest part before `*` wins, then the longer pattern.
  let best: { key: string; prefix: string; suffix: string } | undefined;
  for (const key of Object.keys(map)) {
    const star = key.indexOf('*');
    if (star === -1 || key.indexOf('*', star + 1) !== -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix) || subpath.length < key.length - 1) continue;
    if (
      !best ||
      prefix.length > best.prefix.length ||
      (prefix.length === best.prefix.length && key.length > best.key.length)
    ) {
      best = { key, prefix, suffix };
    }
  }
  if (!best) return undefined;
  const match = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
  return pickConditionalTarget(map[best.key], conditions)?.split('*').join(match);
};

const requireResolverCache = new Map<string, ReturnType<typeof createRequire>>();

/**
 * Resolve a specifier the way Node's CommonJS loader would, so the `require` export condition wins.
 *
 * `Bun.resolveSync` always applies the ESM `import` condition. A resolver plugin that answers a
 * `require()` call with that path sends a CommonJS consumer to the package's ESM entry, and the
 * bundled `require()` then hands back a module namespace object instead of `module.exports`. `pg`
 * requires `pg-pool` that way and dies at load with "Class extends value #<Object> is not a
 * constructor or null", because `class BoundPool extends Pool` extends `{ default: Pool }`.
 *
 * Returns `undefined` when CommonJS resolution does not apply, leaving the caller on its normal path.
 */
export const resolveWithRequireCondition = ({
  specifier,
  importer,
  resolveDir
}: {
  specifier: string;
  importer?: string | undefined;
  resolveDir?: string | undefined;
}): string | undefined => {
  const importerFile = importer && isAbsolute(importer) ? importer : undefined;
  // `createRequire` resolves relative to a file, so an importer-less resolution needs a placeholder in its directory.
  const resolveFrom = importerFile ?? (resolveDir ? join(resolveDir, '__stp-resolve-from.js') : undefined);
  if (!resolveFrom) return undefined;
  try {
    let resolver = requireResolverCache.get(resolveFrom);
    if (!resolver) {
      resolver = createRequire(resolveFrom);
      requireResolverCache.set(resolveFrom, resolver);
    }
    const resolved = resolver.resolve(specifier);
    return isAbsolute(resolved) ? resolved : undefined;
  } catch {
    // Node builtins, unresolvable specifiers and ESM-only packages all fall back to the caller's resolution.
    return undefined;
  }
};

export const createModuleResolver = ({ cwd, monorepoRoot }: { cwd: string; monorepoRoot: string | null }) => {
  const modulePathCache = new Map<string, string | null>();
  const projectModulePathCache = new Map<string, string | null>();
  const realPathCache = new Map<string, string>();
  const requireCache = new Map<string, ReturnType<typeof createRequire>>();
  const lookupDirectoryCache = new Map<string, string>();

  const toRealPath = (path: string): string => {
    const cached = realPathCache.get(path);
    if (cached !== undefined) return cached;
    let realPath: string;
    try {
      realPath = realpathSync(path);
    } catch {
      realPath = path;
    }
    realPathCache.set(path, realPath);
    return realPath;
  };

  const requireFrom = (fromFile: string): ReturnType<typeof createRequire> => {
    let fromFileRequire = requireCache.get(fromFile);
    if (!fromFileRequire) {
      fromFileRequire = createRequire(fromFile);
      requireCache.set(fromFile, fromFileRequire);
    }
    return fromFileRequire;
  };

  const walkNodeModules = (moduleName: string, fromDir: string): string | null => {
    let currentDir = fromDir;
    while (true) {
      if (basename(currentDir) !== 'node_modules') {
        const candidate = join(currentDir, 'node_modules', moduleName);
        if (isDirectory(candidate)) return candidate;
      }
      const parentDir = dirname(currentDir);
      if (parentDir === currentDir) return null;
      currentDir = parentDir;
    }
  };

  /**
   * The nearest directory on the way up from `directory` with a `package.json` or a `node_modules`. A package name means
   * the same in every directory in between, so all files of a package share one lookup.
   */
  const getLookupDirectory = (directory: string): string => {
    const cached = lookupDirectoryCache.get(directory);
    if (cached !== undefined) return cached;
    const parent = dirname(directory);
    const result =
      parent === directory ||
      existsSync(join(directory, 'package.json')) ||
      existsSync(join(directory, 'node_modules'))
        ? directory
        : getLookupDirectory(parent);
    lookupDirectoryCache.set(directory, result);
    return result;
  };

  const findModulePathFromDirectory = (moduleName: string, directory: string): string | null => {
    try {
      // `createRequire` resolves relative to a file; the file need not exist.
      const manifestPath = requireFrom(join(directory, '__stp-resolve-from.js')).resolve(`${moduleName}/package.json`);
      if (isAbsolute(manifestPath)) return dirname(manifestPath);
    } catch {
      // The package may hide package.json behind exports, or be unreachable from this importer.
    }
    return walkNodeModules(moduleName, directory);
  };

  const findModulePathFromProject = (moduleName: string): string | null => {
    if (projectModulePathCache.has(moduleName)) {
      return projectModulePathCache.get(moduleName) ?? null;
    }
    const candidates = [join(cwd, 'node_modules', moduleName)];
    if (monorepoRoot && monorepoRoot !== cwd) {
      candidates.push(join(monorepoRoot, 'node_modules', moduleName));
    }
    const found = candidates.find(isDirectory);
    const result = found ? toRealPath(found) : null;
    projectModulePathCache.set(moduleName, result);
    return result;
  };

  const findModulePath = (moduleName: string, importer?: string): string | null => {
    const directory =
      importer && isAbsolute(importer) ? getLookupDirectory(dirname(toRealPath(importer))) : undefined;
    const cacheKey = directory === undefined ? moduleName : `${moduleName}\0${directory}`;
    if (modulePathCache.has(cacheKey)) return modulePathCache.get(cacheKey) ?? null;
    const fromImporter = directory === undefined ? null : findModulePathFromDirectory(moduleName, directory);
    const result = (fromImporter && toRealPath(fromImporter)) || findModulePathFromProject(moduleName);
    modulePathCache.set(cacheKey, result);
    return result;
  };

  return {
    findModulePath,
    isNestedLocation: (modulePath: string, moduleName: string): boolean =>
      modulePath !== findModulePathFromProject(moduleName)
  };
};

/**
 * Where a module that exports `handler` but no default gets `handler as default`, as an insertion into its export
 * clause; null when it already has a default export or exports no `handler`.
 */
export const getDefaultExportEdit = (content: string): TextEdit | null => {
  if (/export\s*\{[^}]*\bas\s+default\b[^}]*\}/.test(content)) return null;
  for (const match of content.matchAll(/export\s*\{([^}]*)\}/g)) {
    const specifiers = match[1]?.split(',') ?? [];
    for (const specifier of specifiers) {
      const parsed = specifier.trim().match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
      if (!parsed) continue;
      const localName = parsed[1];
      const exportedName = parsed[2] ?? localName;
      if (exportedName !== 'handler' || !localName || match.index === undefined) continue;

      const closeBraceIndex = match.index + match[0].lastIndexOf('}');
      const whitespaceBeforeBrace = match[0].slice(0, match[0].lastIndexOf('}')).match(/\s*$/)?.[0] ?? '';
      const insertionIndex = closeBraceIndex - whitespaceBeforeBrace.length;
      const separator = match[1]?.trim().length ? ', ' : '';
      return { start: insertionIndex, end: insertionIndex, text: `${separator}${localName} as default` };
    }
  }
  return null;
};

/** A CommonJS bundle gets `__dirname` and `__filename` from Node.js; the build redirects both identifiers here. */
export const CJS_PATH_BANNER = 'var __stp_dirname = __dirname, __stp_filename = __filename;';

/**
 * An ES module has no `require`, `__filename` or `__dirname`; the build redirects the last two identifiers to the
 * `__stp_` names. Code that reaches them through `eval`, as Prisma 5 does to find its query engine, sees the plain names,
 * which Bun never gives a bundled module's own declarations.
 */
export const ESM_SOURCE_MAP_BANNER = `import { createRequire as __stp_createRequire } from "node:module";
import { fileURLToPath as __stp_fileURLToPath } from "node:url";
import { dirname as __stp_pathDirname } from "node:path";
const require = __stp_createRequire(import.meta.url);
const __stp_filename = __stp_fileURLToPath(import.meta.url);
const __stp_dirname = __stp_pathDirname(__stp_filename);
const __filename = __stp_filename, __dirname = __stp_dirname;`;
