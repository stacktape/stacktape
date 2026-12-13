/**
 * Reading a repository file for the probes: policy first, then a size ceiling.
 *
 * A probe always gets the whole file. An earlier version returned only the first 150 to 400 lines by default, which
 * was a token budget for an agent that no longer reads through here. For a probe it meant a `pom.xml` whose database
 * driver is declared on line 200 had no database, and a `Program.cs` that ends in `app.Run("http://0.0.0.0:4321")`
 * had no port.
 */

import { open, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { classifyFileAccess, extractEnvironmentVariableNames } from '../policy/file-access';

/** Files above this never land in memory whole; a bounded prefix is read instead. */
const MAX_BYTES_READ = 1_000_000;

/** Ceiling on returned text regardless of type, so one enormous minified line cannot blow the budget. */
const MAX_CHARACTERS_RETURNED = 200_000;

export type SourceRead =
  | {
      kind: 'contents';
      path: string;
      contents: string;
      /** The file is larger than what `contents` holds. */
      truncated: boolean;
    }
  | { kind: 'names-only'; path: string; environmentVariableNames: string[] }
  | { kind: 'blocked'; path: string; reason: string }
  | { kind: 'unreadable'; path: string; reason: string };

const LOCK_FILE_NAMES: ReadonlySet<string> = new Set([
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'package-lock.json',
  'pnpm-lock.yaml',
  'poetry.lock',
  'uv.lock',
  'yarn.lock'
]);

/**
 * Read one repository-relative file under `root`, applying the access policy.
 *
 * Containment is the caller's job — this trusts that `repoRelativePath` has already been resolved
 * and checked against the declared roots. Doing it in both places would let the two drift, and the
 * tool layer is the one holding the filesystem handles needed to catch a symlink escape.
 */
export const readSourceFile = async (root: string, repoRelativePath: string): Promise<SourceRead> => {
  const access = classifyFileAccess(repoRelativePath);
  if (access === 'blocked') {
    return {
      kind: 'blocked',
      path: repoRelativePath,
      reason: 'This file may hold credentials and is never opened.'
    };
  }

  if (LOCK_FILE_NAMES.has(basename(repoRelativePath))) {
    // The manifest already names every direct dependency. A lockfile adds only the transitive
    // closure, which never changes what infrastructure a project needs. Megabytes, so not read at all.
    return { kind: 'contents', path: repoRelativePath, contents: '', truncated: true };
  }

  const absolutePath = join(root, repoRelativePath);

  let sizeInBytes: number;
  try {
    sizeInBytes = (await stat(absolutePath)).size;
  } catch (error) {
    return {
      kind: 'unreadable',
      path: repoRelativePath,
      reason: error instanceof Error ? error.message : 'File could not be opened.'
    };
  }

  let raw: string;
  let prefixOnly = false;
  try {
    if (sizeInBytes > MAX_BYTES_READ) {
      // Stat before read so a multi-gigabyte file never lands in memory whole.
      const handle = await open(absolutePath, 'r');
      try {
        const buffer = Buffer.alloc(MAX_BYTES_READ);
        const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES_READ, 0);
        raw = buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
      prefixOnly = true;
    } else {
      raw = await readFile(absolutePath, 'utf8');
    }
  } catch (error) {
    return {
      kind: 'unreadable',
      path: repoRelativePath,
      reason: error instanceof Error ? error.message : 'File could not be read.'
    };
  }

  if (access === 'names-only') {
    return {
      kind: 'names-only',
      path: repoRelativePath,
      environmentVariableNames: extractEnvironmentVariableNames(raw)
    };
  }

  const clamped = raw.length > MAX_CHARACTERS_RETURNED;
  return {
    kind: 'contents',
    path: repoRelativePath,
    contents: clamped ? raw.slice(0, MAX_CHARACTERS_RETURNED) : raw,
    truncated: prefixOnly || clamped
  };
};
