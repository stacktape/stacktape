import dockerIgnore from '@balena/dockerignore';
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { pathExists } from 'fs-extra';
import { withFileDescriptor } from './archive-entries';

/** How many entries are inspected, and their small files read, at once. They are then hashed in order. */
const BATCH_ENTRIES = 64;
/**
 * Files up to this size are read whole with their batch; larger ones are streamed into the hash at their turn. At most
 * one batch of such files, 16 MiB, is held at once, whatever the size of the context.
 */
const BUFFERED_FILE_BYTES = 256 * 1024;
/** Large files are streamed in chunks of this size. */
const STREAM_CHUNK_BYTES = 1024 * 1024;

const toDockerPath = (path: string) => path.replaceAll('\\', '/').replace(/\/$/, '');

type InspectedEntry = { absolutePath: string; entry: string; mode: number } & (
  | { kind: 'directory' }
  | { kind: 'symlink'; target: string }
  | { kind: 'file'; size: number; contents: Buffer | undefined }
);

const isMissingFileError = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/**
 * Undefined for an entry deleted since the context was listed. Tools write and remove temporary files while the
 * checksum runs (Composer's `vendor/composer/tmp-*.zip~`, editors' swap files), and Docker will not receive a file that
 * is gone either.
 */
const inspectEntry = async (absoluteBuildContextPath: string, entry: string): Promise<InspectedEntry | undefined> => {
  const absolutePath = join(absoluteBuildContextPath, entry);
  try {
    const stats = await lstat(absolutePath);
    const mode = stats.mode & 0o777;
    if (stats.isSymbolicLink()) {
      return { absolutePath, entry, mode, kind: 'symlink', target: await readlink(absolutePath) };
    }
    if (stats.isFile()) {
      const contents =
        stats.size <= BUFFERED_FILE_BYTES ? await withFileDescriptor(() => readFile(absolutePath)) : undefined;
      return { absolutePath, entry, mode, kind: 'file', size: stats.size, contents };
    }
    return { absolutePath, entry, mode, kind: 'directory' };
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
};

/**
 * Streams the whole file into the hash after a frame that already declared its `lstat` size. A file that grew or shrank
 * since then no longer matches its frame, so the checksum fails instead of describing bytes Docker will not receive.
 */
const hashFileBytes = (
  hash: Hash,
  { absolutePath, entry, size }: { absolutePath: string; entry: string; size: number }
) =>
  withFileDescriptor(async () => {
    let hashedBytes = 0;
    for await (const chunk of createReadStream(absolutePath, { highWaterMark: STREAM_CHUNK_BYTES })) {
      hashedBytes += chunk.length;
      hash.update(chunk);
    }
    if (hashedBytes !== size) {
      throw new Error(`${entry} in the Docker build context changed while its checksum was being calculated.`);
    }
  });

/**
 * Stacktape's local state in a project, excluded from every Docker build context Stacktape builds, whatever the
 * project's `.dockerignore` says: `.stacktape` holds the files of local dev databases, dev session records and build
 * output, and `COPY . .` copied them into images that were then deployed (r2bb). The install lock is a transient file
 * of dependency installation. The patterns go after the project's own, so a `!` pattern there cannot bring them back.
 */
export const STACKTAPE_STATE_DOCKER_IGNORE_PATTERNS = [
  '**/.stacktape',
  '**/.stacktape/**',
  '**/.stacktape-install.lock'
];

const isStacktapeStateDirectory = (directoryEntry: string) =>
  directoryEntry.replace(/\/$/, '').split('/').at(-1) === '.stacktape';

const getDockerIgnorePath = async ({
  absoluteBuildContextPath,
  absoluteDockerfilePath
}: {
  absoluteBuildContextPath: string;
  absoluteDockerfilePath: string;
}): Promise<string | undefined> => {
  const dockerfileSpecificIgnorePath = `${absoluteDockerfilePath}.dockerignore`;
  if (await pathExists(dockerfileSpecificIgnorePath)) return dockerfileSpecificIgnorePath;

  const defaultIgnorePath = join(absoluteBuildContextPath, '.dockerignore');
  return (await pathExists(defaultIgnorePath)) ? defaultIgnorePath : undefined;
};

/**
 * The exclusions of a Dockerfile build in `.dockerignore` syntax: the Dockerfile-specific ignore file or the context's
 * `.dockerignore`, as Docker selects them, followed by `STACKTAPE_STATE_DOCKER_IGNORE_PATTERNS`.
 */
export const getDockerIgnoreContents = async ({
  absoluteBuildContextPath,
  absoluteDockerfilePath
}: {
  absoluteBuildContextPath: string;
  absoluteDockerfilePath: string;
}): Promise<string> => {
  const dockerIgnorePath = await getDockerIgnorePath({ absoluteBuildContextPath, absoluteDockerfilePath });
  const projectPatterns = dockerIgnorePath ? await readFile(dockerIgnorePath, 'utf8') : '';
  return [projectPatterns.trimEnd(), ...STACKTAPE_STATE_DOCKER_IGNORE_PATTERNS].filter(Boolean).join('\n') + '\n';
};

/**
 * Hashes the context Docker actually receives. Unlike ordinary Stacktape source hashing, this deliberately does not
 * exclude VCS, editor, dependency, or build-output directories: a custom Dockerfile can consume any of them. The
 * selected Dockerfile-specific ignore file takes precedence over the root `.dockerignore`, matching Docker.
 */
/**
 * Every entry of the build context as Docker paths relative to it, directories with a trailing slash. A directory that
 * `isPruned` accepts is listed but not read. Stacktape's local state in `.stacktape` holds the files of local
 * databases, owned by the database container's user: reading them made the checksum of a batch job image built from
 * the project root fail with EACCES once dev mode had run (r2mm).
 */
const listContextEntries = async (root: string, isPruned: (directoryEntry: string) => boolean) => {
  const entries: string[] = [];
  let directories = [''];
  while (directories.length) {
    const next: string[] = [];
    for (let start = 0; start < directories.length; start += BATCH_ENTRIES) {
      // oxlint-disable-next-line no-await-in-loop -- Batches bound the directories read at once.
      const listings = await Promise.all(
        directories.slice(start, start + BATCH_ENTRIES).map(async (directory) => ({
          directory,
          // A directory deleted since its parent was listed has nothing to send.
          dirents: await readdir(join(root, directory), { withFileTypes: true }).catch((error: unknown) => {
            if (directory && isMissingFileError(error)) return [];
            throw error;
          })
        }))
      );
      const listed = listings.flatMap(({ directory, dirents }) =>
        dirents.map((dirent) => ({ entry: directory ? `${directory}/${dirent.name}` : dirent.name, dirent }))
      );
      for (const { entry, dirent } of listed) {
        // A symbolic link is an entry of its own and is not followed, also when it points at a directory.
        if (!dirent.isDirectory()) {
          entries.push(entry);
          continue;
        }
        entries.push(`${entry}/`);
        if (!isPruned(`${entry}/`)) next.push(entry);
      }
    }
    directories = next;
  }
  return entries;
};

export const getDockerContextChecksum = async ({
  absoluteBuildContextPath,
  dockerfilePath = 'Dockerfile',
  includeDockerfile = true,
  applyDockerIgnore = true,
  ignorePatterns
}: {
  absoluteBuildContextPath: string;
  dockerfilePath?: string | undefined;
  includeDockerfile?: boolean | undefined;
  applyDockerIgnore?: boolean | undefined;
  /**
   * The exclusion list to apply instead of any `.dockerignore` file, in `.dockerignore` syntax and order. A builder
   * that merges its own exclusions with the file's (Railpack) supplies the merged list, so the checksum covers exactly
   * the files that builder's context holds.
   */
  ignorePatterns?: string[] | undefined;
}): Promise<{
  checksum: string;
  absoluteDockerfilePath: string;
  includedFilePaths: string[];
}> => {
  const absoluteDockerfilePath = isAbsolute(dockerfilePath)
    ? dockerfilePath
    : join(absoluteBuildContextPath, dockerfilePath);
  const dockerIgnorePath =
    applyDockerIgnore && ignorePatterns === undefined
      ? await getDockerIgnorePath({ absoluteBuildContextPath, absoluteDockerfilePath })
      : undefined;
  const projectExclusions =
    ignorePatterns?.join('\n') ?? (dockerIgnorePath ? await readFile(dockerIgnorePath, 'utf8') : '');
  const exclusions = [projectExclusions, ...STACKTAPE_STATE_DOCKER_IGNORE_PATTERNS].join('\n');
  const matcher = dockerIgnore();
  matcher.add(exclusions);
  // Docker excludes everything inside an excluded directory unless an exception (`!`) brings something back, so an
  // excluded directory is read only when the exclusions have an exception. The matcher decides what is excluded, as it
  // does for every entry below.
  const hasExceptions = exclusions.split(/\r?\n/).some((line) => line.trim().startsWith('!'));
  // The matcher never matches a path with a trailing slash, so a directory is asked about without it. Docker sends no
  // entry for an excluded directory: counting one made a context with an installed, excluded `node_modules` differ
  // from a clean checkout, and kept such directories from being pruned (r2bm).
  const isExcluded = (entry: string) => matcher.ignores(toDockerPath(entry));
  const contextEntries = await listContextEntries(
    absoluteBuildContextPath,
    // Nothing inside Stacktape's state can come back, so it is never read.
    (directoryEntry) => isStacktapeStateDirectory(directoryEntry) || (!hasExceptions && isExcluded(directoryEntry))
  );
  const includedEntries = contextEntries
    .filter((entry) => !isExcluded(entry))
    .map(toDockerPath)
    .filter(Boolean)
    .toSorted((left, right) => left.localeCompare(right));

  const hash = createHash('sha1');
  const includedFilePaths: string[] = [];
  for (let start = 0; start < includedEntries.length; start += BATCH_ENTRIES) {
    // oxlint-disable-next-line no-await-in-loop -- Batches bound open files and held bytes; the hash takes them in order.
    const batch = await Promise.all(
      includedEntries.slice(start, start + BATCH_ENTRIES).map((entry) => inspectEntry(absoluteBuildContextPath, entry))
    );
    for (const inspected of batch) {
      if (!inspected) continue;
      const identity = `${inspected.kind}:${inspected.mode.toString(8)}:${inspected.entry}`;
      hash.update(`${Buffer.byteLength(identity)}:${identity}`);

      if (inspected.kind === 'symlink') {
        hash.update(`${Buffer.byteLength(inspected.target)}:${inspected.target}`);
        includedFilePaths.push(inspected.absolutePath);
      } else if (inspected.kind === 'file') {
        if (inspected.contents) {
          hash.update(`${inspected.contents.byteLength}:`);
          hash.update(inspected.contents);
        } else {
          hash.update(`${inspected.size}:`);
          // oxlint-disable-next-line no-await-in-loop -- A large file is streamed into the hash at its turn.
          await hashFileBytes(hash, inspected);
        }
        includedFilePaths.push(inspected.absolutePath);
      } else {
        hash.update('0:');
      }
    }
  }

  // A Dockerfile may be outside the context and therefore absent from the inventory above.
  if (includeDockerfile) {
    const dockerfileContents = await readFile(absoluteDockerfilePath);
    const dockerfileIdentity = toDockerPath(relative(absoluteBuildContextPath, absoluteDockerfilePath));
    hash.update(
      `dockerfile:${Buffer.byteLength(dockerfileIdentity)}:${dockerfileIdentity}:${dockerfileContents.byteLength}:`
    );
    hash.update(dockerfileContents);
  }

  return { checksum: hash.digest('hex'), absoluteDockerfilePath, includedFilePaths };
};
