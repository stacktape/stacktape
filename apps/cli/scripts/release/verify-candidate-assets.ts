import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DIST_PACKAGE_FOLDER_PATH } from 'src/config/project-paths';

export const EXPECTED_RELEASE_ARCHIVES = [
  'alpine.tar.gz',
  'linux-arm.tar.gz',
  'linux.tar.gz',
  'macos-arm.tar.gz',
  'macos.tar.gz',
  'windows-arm.zip',
  'windows.zip'
] as const;

/**
 * The same files as each archive above in a tarball compressed with zstd, about a fifth smaller. A launcher or an
 * installer takes it where it can unpack zstd. Releases up to 4.3.0 do not have it, and their launchers
 * download the archives above, so every release publishes both.
 */
export const toZstdArchiveName = (archiveName: string) => archiveName.replace(/\.(?:tar\.gz|zip)$/, '.tar.zst');

/** Every archive a release publishes, sorted by name. */
export const PUBLISHED_RELEASE_ARCHIVES = EXPECTED_RELEASE_ARCHIVES.flatMap((name) => [
  name,
  toZstdArchiveName(name)
]).sort();

export const isReleaseArchive = (fileName: string) => /\.(?:tar\.gz|tar\.zst|zip)$/.test(fileName);

const MEBIBYTE = 1024 * 1024;

/**
 * A deliberate ceiling, about 10 % above the archives: update it only after reviewing the extracted artifact delta.
 *
 * Lowered on 24 Dec 2026, when single copies of shared packages, one TypeScript compiler and one terminal library made
 * the archives 10 to 21 % smaller: 74.1 (Alpine), 74.2 (Linux arm64), 76.2 (Linux x64), 66.1 (macOS arm64), 68.5 (macOS
 * x64), 82.6 (Windows arm64) and 84.6 MiB (Windows x64). An archive that outgrows its ceiling may bundle a package
 * twice again; `analyze:bundle` shows what is in the executable.
 */
export const MAX_RELEASE_ARCHIVE_BYTES: Record<(typeof EXPECTED_RELEASE_ARCHIVES)[number], number> = {
  'alpine.tar.gz': 82 * MEBIBYTE,
  'linux-arm.tar.gz': 82 * MEBIBYTE,
  'linux.tar.gz': 84 * MEBIBYTE,
  'macos-arm.tar.gz': 72 * MEBIBYTE,
  'macos.tar.gz': 75 * MEBIBYTE,
  'windows-arm.zip': 91 * MEBIBYTE,
  'windows.zip': 93 * MEBIBYTE
};

export const verifyCandidateArchives = async (directory = DIST_PACKAGE_FOLDER_PATH) => {
  const actualArchives = (await readdir(directory)).filter(isReleaseArchive).sort();

  if (
    actualArchives.length !== PUBLISHED_RELEASE_ARCHIVES.length ||
    actualArchives.some((fileName, index) => fileName !== PUBLISHED_RELEASE_ARCHIVES[index])
  ) {
    throw new Error(
      `Release candidate archive set mismatch. Expected ${PUBLISHED_RELEASE_ARCHIVES.join(', ')}; received ${
        actualArchives.join(', ') || '(none)'
      }.`
    );
  }

  for (const fileName of EXPECTED_RELEASE_ARCHIVES) {
    const { size } = await stat(join(directory, fileName));
    const maximumSize = MAX_RELEASE_ARCHIVE_BYTES[fileName];
    if (size > maximumSize) {
      throw new Error(
        `Release archive ${fileName} is ${(size / MEBIBYTE).toFixed(1)} MiB; the reviewed ceiling is ${(
          maximumSize / MEBIBYTE
        ).toFixed(0)} MiB.`
      );
    }
    const zstdArchiveName = toZstdArchiveName(fileName);
    const { size: zstdSize } = await stat(join(directory, zstdArchiveName));
    if (zstdSize > size) {
      throw new Error(`Release archive ${zstdArchiveName} is larger than ${fileName}.`);
    }
  }

  return actualArchives;
};

if (import.meta.main) {
  verifyCandidateArchives()
    .then((archives) => console.info(`Verified ${archives.length} release candidate archives.`))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
