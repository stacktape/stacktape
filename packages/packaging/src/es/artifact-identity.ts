/**
 * An artifact's identity must not depend on where the project was built (owner decision, 2026-10-09): the same
 * project built from two directories, or on two machines, produces byte-identical functions and layers, so the
 * customer's own bucket can reuse them and no developer path ends up in a deployed artifact. Bun's output depends on
 * the absolute build path in three places, which this module neutralizes after every build:
 *
 * - a chunk's `[hash]` name: Bun salts it with the absolute path, so the same bytes get different names in different
 *   directories and every file importing the chunk changes with it. Split builds normally name chunks by their
 *   project-relative input file sets, keeping entries unchanged for shared-code edits. Content names include the
 *   module graph and are used when an entry change requires both generations to coexist during deployment;
 * - the `debugId` in every bundle's trailing comment and in its map: derived by Bun from the absolute path. It is
 *   replaced with a value derived from the bundle's content, identical in the bundle and in its map, so tooling that
 *   pairs them by ID keeps working;
 * - the `// <path>` module comments of unminified output and a map's `sources`: Bun writes both relative to the
 *   output directory, which lies under the build directory. They
 *   are re-expressed relative to the project root (`src/lib/shared.ts`); a source outside the project keeps only its
 *   `node_modules/...` tail, or its name under `external/`. A runtime resolves them from the map's location, so a
 *   stack frame reads `/var/task/src/lib/shared.ts` for function code and `/opt/nodejs/chunks/src/lib/shared.ts` for
 *   a layered chunk: the original file is always named, and never the build host.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { sha256 } from '../artifact/code-swap';
import type { SourceMapJson } from './source-map-edits';

const DEBUG_ID_COMMENT = /\/\/# debugId=[0-9A-Fa-f]+/;
const SOURCE_MAPPING_URL_COMMENT = /\/\/# sourceMappingURL=\S+/;
/** The chunk names Bun emits (`chunk-[hash].js`): eight base-36 characters; the content-derived names match too. */
const CHUNK_NAME = /chunk-[a-z0-9]{8}/g;

const toPosix = (path: string) => path.replace(/\\/g, '/');
/** A Windows path, by its drive letter; the path functions for it are win32's on every host. */
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const pathsFor = (path: string) => (WINDOWS_DRIVE.test(path) ? win32 : posix);

/**
 * The absolute path Bun means by `path`, written relative to `resolveFrom` (its output or working directory). On
 * Windows, Bun records a file on another drive than its working directory by its own absolute path, such as
 * `C:/app/src/handler.ts`; Bun 1.4 also put `..` segments up to the root in front of it. Resolving that against
 * `resolveFrom` would put it under that directory (`D:/out/C:/app/…`), so any climb is dropped and the absolute path kept.
 */
export const resolveBunOutputPath = (resolveFrom: string, path: string): string => {
  const unix = toPosix(path).replace(/^(?:\.\.\/)+(?=[a-z]:\/)/i, '');
  if (WINDOWS_DRIVE.test(unix)) return win32.normalize(unix);
  if (unix.startsWith('/')) return posix.normalize(unix);
  return pathsFor(resolveFrom).resolve(resolveFrom, path);
};

/**
 * `source`, an absolute path, as a map ships it: relative to the project root with `/` separators. A source outside
 * the root keeps its `node_modules/...` tail (a dependency), or its file name under `external/`, so neither the
 * build host's layout nor a home directory appears.
 */
export const projectRelativeSource = (source: string, projectRoot: string): string => {
  const relativePath = toPosix(pathsFor(source).relative(projectRoot, source));
  if (relativePath !== '' && !relativePath.startsWith('../') && !relativePath.startsWith('/')) return relativePath;
  const unix = toPosix(source);
  const dependencyIndex = unix.lastIndexOf('/node_modules/');
  if (dependencyIndex !== -1) return unix.slice(dependencyIndex + 1);
  return `external/${basename(source)}`;
};

/**
 * The debug ID of a bundle: 32 hexadecimal digits from the SHA-256 of its code with its own debug-ID and map
 * comments left out, so the ID describes the code and the same code gets the same ID everywhere.
 */
export const deterministicDebugId = (code: string): string =>
  sha256(code.replace(DEBUG_ID_COMMENT, '').replace(SOURCE_MAPPING_URL_COMMENT, '')).slice(0, 32).toUpperCase();

/**
 * Bun's unminified output precedes each module with `// <path>` relative to its output directory, which lies under
 * the build directory. Such comments are rewritten relative to the project root. A comment line carries no mapping
 * segments, so the map stays correct.
 */
const PATH_COMMENT_LINE = /^\/\/ (\.{1,2}\/\S+|\S+\/\S+)$/gm;
const rewritePathComments = (code: string, resolveFrom: string, projectRoot: string) =>
  code.replace(PATH_COMMENT_LINE, (line, path: string) =>
    /^[a-z][a-z\d+.-]*:\/\//i.test(path)
      ? line
      : `// ${projectRelativeSource(resolveBunOutputPath(resolveFrom, path), projectRoot)}`
  );

/** A chunk's content-derived name: its code with chunk references and the debug ID masked. */
const contentChunkName = (code: string) =>
  `chunk-${sha256(code.replace(CHUNK_NAME, 'chunk-xxxxxxxx').replace(DEBUG_ID_COMMENT, '')).slice(0, 8)}`;

/** A JavaScript file of a split build, held in memory until it is written into the packages that need it. */
export type EmittedJavaScript = {
  code: string;
  /** Its source map without `sourcesContent`, which no package ships. */
  sourceMap?: SourceMapJson | undefined;
  /** The map's size with `sourcesContent`; layer assignment weighs a chunk by its code and its complete map. */
  sourceMapBytes: number;
};

const parseSourceMap = (text: string) => JSON.parse(text) as SourceMapJson;

const CONTENT_FIELD = '"sourcesContent": [\n    ';
const FIELD_AFTER_CONTENT = '\n  ],\n  "mappings":';

/**
 * A map Bun wrote, without `sourcesContent`, and the bytes that field takes in compact JSON. The sources are most of a
 * map's size, so the field is cut from Bun's text instead of parsed. A quote inside a JSON string is escaped, so
 * neither marker can appear in a source. A map in any other layout is parsed whole.
 */
const parseWithoutSourcesContent = (text: string): { map: SourceMapJson; contentBytes: number } => {
  const start = text.indexOf(CONTENT_FIELD);
  const end = text.lastIndexOf(FIELD_AFTER_CONTENT);
  if (start !== -1 && end > start) {
    const map = parseSourceMap(text.slice(0, start) + text.slice(end + '\n  ],\n  '.length));
    // Bun puts each source on its own line, indented by four spaces; compact JSON only separates them by commas.
    const separators = ((map.sources?.length ?? 1) - 1) * '\n    '.length;
    const contents = Buffer.byteLength(text.slice(start + CONTENT_FIELD.length, end)) - separators;
    return { map, contentBytes: '"sourcesContent":[],'.length + contents };
  }
  const { sourcesContent, ...map } = parseSourceMap(text);
  return {
    map,
    contentBytes:
      sourcesContent === undefined ? 0 : Buffer.byteLength(`"sourcesContent":${JSON.stringify(sourcesContent)},`)
  };
};

/** The JavaScript Bun wrote to `path`, and its source map if it has one beside it. */
export const readEmittedJavaScript = async (path: string, { withSourcesContent }: { withSourcesContent: boolean }) => {
  const [code, map] = await Promise.all([
    readFile(path, 'utf8'),
    existsSync(`${path}.map`) ? readFile(`${path}.map`, 'utf8') : undefined
  ]);
  if (map === undefined) return { code };
  return {
    code,
    sourceMap: withSourcesContent ? parseSourceMap(map) : parseWithoutSourcesContent(map).map
  };
};

/** `map` with `sources` relative to the project root instead of `resolveFrom`, and the bundle's own debug ID. */
const normalizeSourceMap = <Map extends SourceMapJson>(
  { sourceRoot, ...map }: Map,
  { projectRoot, resolveFrom, debugId }: { projectRoot: string; resolveFrom: string; debugId: string | undefined }
) => {
  const root = typeof sourceRoot === 'string' && sourceRoot ? `${sourceRoot}/` : '';
  return {
    ...map,
    ...(debugId && typeof map.debugId === 'string' && { debugId }),
    ...(Array.isArray(map.sources) && {
      sources: map.sources.map((source) =>
        typeof source === 'string' && !/^[a-z][a-z\d+.-]*:\/\//i.test(source)
          ? projectRelativeSource(resolveBunOutputPath(resolveFrom, root + source), projectRoot)
          : source
      )
    })
  };
};

/** `code` with its debug-ID comment, if it has one, naming the ID derived from the code itself. */
const stampDebugId = (code: string) => {
  const debugId = DEBUG_ID_COMMENT.test(code) ? deterministicDebugId(code) : undefined;
  return { debugId, code: debugId ? code.replace(DEBUG_ID_COMMENT, `//# debugId=${debugId}`) : code };
};

/**
 * Reads `javascriptFiles` and gives every chunk among them its input-set or graph/content name: every reference in the
 * JavaScript files and in the maps' `file` fields is rewritten, and each bundle is then stamped with its debug ID.
 * Returns the files by their new paths and the renames (old base name to new base name, without extension). The files
 * on disk are left as Bun wrote them.
 */
export const normalizeSplitBuildIdentity = async ({
  javascriptFiles,
  projectRoot,
  sourcesResolveFrom,
  chunkKeys = new Map(),
  chunkNaming = 'content'
}: {
  javascriptFiles: string[];
  projectRoot: string;
  /** The folder the maps' `sources` are relative to as Bun wrote them (its output directory). */
  sourcesResolveFrom: string;
  /** Project-relative input-set identities from the metafile, independent of Bun's path-salted filenames. */
  chunkKeys?: Map<string, string>;
  chunkNaming?: 'input-set' | 'content';
}): Promise<{ files: Map<string, EmittedJavaScript>; renames: Map<string, string> }> => {
  const codes = new Map(
    await Promise.all(
      javascriptFiles.map(
        async (path) =>
          [path, rewritePathComments(await readFile(path, 'utf8'), sourcesResolveFrom, projectRoot)] as const
      )
    )
  );
  // A chunk's imports are part of its content. Masking them without including the graph gave two different module
  // graphs the same filenames, making a two-generation Lambda layer impossible. Name the graph without Bun's
  // path-salted hashes. Hash each chunk's reachable graph so unrelated edits do not rename it; visited nodes bound cycles.
  const keys = new Map(
    [...codes]
      .filter(([path]) => /^chunk-[a-z0-9]{8}\.js$/.test(basename(path)))
      .map(([path, code]) => {
        const name = basename(path, '.js');
        return [name, chunkKeys.get(name) ?? contentChunkName(code)];
      })
  );
  const canonical = (code: string) =>
    code.replace(DEBUG_ID_COMMENT, '').replace(CHUNK_NAME, (name) => keys.get(name) ?? name);
  const chunks = new Map(
    [...codes].filter(([path]) => keys.has(basename(path, '.js'))).map(([path, code]) => [basename(path, '.js'), code])
  );
  const graphIdentity = (root: string) => {
    const reachable = new Set<string>();
    const pending = [root];
    while (pending.length) {
      const name = pending.pop()!;
      if (reachable.has(name)) continue;
      reachable.add(name);
      for (const match of chunks.get(name)!.matchAll(CHUNK_NAME)) if (chunks.has(match[0])) pending.push(match[0]);
    }
    return sha256(
      JSON.stringify(
        [...reachable]
          .map((name) => [keys.get(name)!, canonical(chunks.get(name)!)] as const)
          .toSorted(([leftKey, leftCode], [rightKey, rightCode]) => {
            const left = leftKey === rightKey ? leftCode : leftKey;
            const right = leftKey === rightKey ? rightCode : rightKey;
            return left < right ? -1 : left > right ? 1 : 0;
          })
      )
    );
  };
  const renames = new Map<string, string>();
  // Bun can split one input set into several chunks. Only those ambiguous chunks need content names;
  // disabling stable names for the entire build makes an unrelated shared edit replace every function ZIP.
  const inputSetCounts = new Map<string, number>();
  for (const name of keys.keys()) {
    const key = chunkKeys.get(name);
    if (key !== undefined) inputSetCounts.set(key, (inputSetCounts.get(key) ?? 0) + 1);
  }
  const targets = new Set<string>();
  for (const [path, code] of codes) {
    const name = basename(path, '.js');
    if (!/^chunk-[a-z0-9]{8}$/.test(name)) continue;
    const inputSet = chunkKeys.get(name);
    const stable = chunkNaming === 'input-set' && inputSet !== undefined && inputSetCounts.get(inputSet) === 1;
    const identity = stable ? `inputs:${inputSet}` : `${graphIdentity(name)}\0${keys.get(name)}\0${canonical(code)}`;
    const next = `chunk-${sha256(identity).slice(0, 8)}`;
    if (targets.has(next)) throw new Error('Two split chunks have the same normalized filename.');
    targets.add(next);
    if (next !== name) renames.set(name, next);
  }
  const rewrite = (text: string) => text.replace(CHUNK_NAME, (name) => renames.get(name) ?? name);
  const files = await Promise.all(
    [...codes].map(async ([path, original]): Promise<[string, EmittedJavaScript]> => {
      const nextName = renames.get(basename(path, '.js'));
      const { code, debugId } = stampDebugId(rewrite(original));
      const finalPath = nextName ? join(dirname(path), `${nextName}.js`) : path;
      if (!existsSync(`${path}.map`)) return [finalPath, { code, sourceMapBytes: 0 }];
      const { map, contentBytes } = parseWithoutSourcesContent(await readFile(`${path}.map`, 'utf8'));
      const sourceMap = normalizeSourceMap(map, { projectRoot, resolveFrom: sourcesResolveFrom, debugId });
      if (typeof sourceMap.file === 'string') sourceMap.file = rewrite(sourceMap.file);
      return [
        finalPath,
        { code, sourceMap, sourceMapBytes: Buffer.byteLength(JSON.stringify(sourceMap)) + contentBytes }
      ];
    })
  );
  return { files: new Map(files), renames };
};

/** The identity normalization of one bundle built on its own: project-relative `sources`, then the debug ID. */
export const normalizeBundleIdentity = ({
  code: original,
  appendedCode = '',
  sourceMap,
  projectRoot,
  sourcesResolveFrom
}: {
  code: string;
  /** Code to put behind the bundle, which the debug ID covers. */
  appendedCode?: string | undefined;
  sourceMap?: SourceMapJson | undefined;
  projectRoot: string;
  /** Bun's output directory, which its path comments and map `sources` are relative to. */
  sourcesResolveFrom: string;
}) => {
  const { code, debugId } = stampDebugId(rewritePathComments(original + appendedCode, sourcesResolveFrom, projectRoot));
  return {
    code,
    sourceMap: sourceMap && normalizeSourceMap(sourceMap, { projectRoot, resolveFrom: sourcesResolveFrom, debugId })
  };
};
