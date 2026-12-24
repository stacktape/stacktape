import { isWindowsPlatform, type SupportedPlatform } from '@utils/platform';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { constants, zstdCompress } from 'node:zlib';
import { DIST_PACKAGE_FOLDER_PATH } from 'src/config/project-paths';
import { getPlatform } from '@utils/bin-executable';
import { exec } from '@utils/exec';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { archiveItem } from '@utils/zip';
import { readdir, remove, stat } from 'fs-extra';
import yargsParser from 'yargs-parser';
import { generateStarterProjectsMetadata } from './generate-starter-projects-metadata';
import { packageHelperLambdas, RELEASE_HELPER_LAMBDAS_BUILD_FOLDER_PATH } from './package-helper-lambdas';
import { getCliArgs } from './release/args';
import {
  buildBinaryFile,
  copyBridgeFiles,
  copyConfigSchema,
  copyInitWizardBundle,
  copyMcpDocs,
  copySessionsManagerPluginBinary,
  createReleaseDataFile,
  EXECUTABLE_FILE_PATTERNS,
  generateSourceMapInstall,
  generateLambdaTracingRuntime
} from './release/build-cli-sources';

const recursivelyChmodPlusX = async (directoryPath: string) => {
  const entries = await readdir(directoryPath, { withFileTypes: true });

  await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(directoryPath, entry.name);
      if (entry.isDirectory()) {
        await recursivelyChmodPlusX(fullPath);
      } else if (entry.isFile()) {
        const stats = await stat(fullPath);
        if (!(stats.mode & 0o111)) {
          await exec('chmod', ['+x', fullPath], {});
        }
      }
    })
  );
};

type DistFolderOptions = {
  platform: SupportedPlatform;
  version: string;
  debug?: boolean;
  distFolderPath?: string;
  bytecodeDepth?: number | 'off';
  errorTrackingSourceMapDirectory?: string;
};

/**
 * Builds the unarchived contents of `platform`'s release into `distFolderPath`, which it empties first, and returns
 * the platform folder. `windows-host/windows-host.ts` copies this folder to the Windows host.
 */
export const buildDistFolder = async ({
  platform,
  version,
  debug,
  distFolderPath = DIST_PACKAGE_FOLDER_PATH,
  bytecodeDepth,
  errorTrackingSourceMapDirectory
}: DistFolderOptions) => {
  logInfo(`Building binary for platform: ${platform}, version: ${version}`);

  await remove(distFolderPath);

  const platformDistFolderPath = await buildBinaryFile({
    distFolderPath,
    platform,
    debug,
    version,
    bytecodeDepth,
    errorTrackingSourceMapDirectory
  });

  await Promise.all([
    copySessionsManagerPluginBinary({ distFolderPath, platform }),
    copyConfigSchema({ distFolderPath: platformDistFolderPath }),
    copyBridgeFiles({ distFolderPath: platformDistFolderPath }),
    copyInitWizardBundle({ distFolderPath: platformDistFolderPath }),
    copyMcpDocs({ distFolderPath: platformDistFolderPath }),
    generateStarterProjectsMetadata({ distFolderPath: platformDistFolderPath }),
    packageHelperLambdas({
      distFolderPath: platformDistFolderPath,
      buildFolderPath: RELEASE_HELPER_LAMBDAS_BUILD_FOLDER_PATH
    }),
    createReleaseDataFile({ distFolderPath: platformDistFolderPath, version }),
    generateSourceMapInstall({ distFolderPath: platformDistFolderPath }),
    generateLambdaTracingRuntime({ distFolderPath: platformDistFolderPath })
  ]);

  if (!isWindowsPlatform(platform)) {
    await recursivelyChmodPlusX(platformDistFolderPath);
  }
  return platformDistFolderPath;
};

/**
 * Writes `<folder>.tar.zst` (`toZstdArchiveName`). Takes about 25 s. The 128 MiB window saves another 3 % over the
 * level's own 8 MiB, and is the largest one that decoders accept without being asked to.
 */
const writeZstdArchive = async (folderPath: string) => {
  const workDirectory = await mkdtemp(join(tmpdir(), 'stacktape-zstd-archive-'));
  try {
    const tarPath = await archiveItem({
      absoluteSourcePath: folderPath,
      absoluteDestDirPath: workDirectory,
      format: 'tgz',
      store: true,
      executablePatterns: EXECUTABLE_FILE_PATTERNS
    });
    const compressed = await promisify(zstdCompress)(await readFile(tarPath), {
      params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_windowLog]: 27 }
    });
    await writeFile(`${folderPath}.tar.zst`, compressed);
  } finally {
    await remove(workDirectory);
  }
};

/**
 * Builds `platform`'s release archive into `distFolderPath`, which it empties first, and with `zstd` the zstd archive
 * beside it. `bytecodeDepth` overrides the platform's release bytecode, for `release/qualify-bytecode.ts` only.
 */
export const buildDistPackage = async ({
  keepUnarchived,
  zstd,
  ...options
}: DistFolderOptions & { keepUnarchived?: boolean; zstd?: boolean }) => {
  const { platform } = options;
  const platformDistFolderPath = await buildDistFolder(options);

  const [archivePath] = await Promise.all([
    archiveItem({
      absoluteSourcePath: platformDistFolderPath,
      format: isWindowsPlatform(platform) ? 'zip' : 'tgz',
      executablePatterns: EXECUTABLE_FILE_PATTERNS,
      parallelZip: isWindowsPlatform(platform)
    }),
    zstd && writeZstdArchive(platformDistFolderPath)
  ]);

  if (!keepUnarchived) {
    logInfo('Cleaning up temporary files...');
    await Promise.all([remove(platformDistFolderPath), remove(join(platformDistFolderPath, 'downloaded'))]);
    logSuccess('Temporary files cleaned up successfully.');
  }

  logSuccess(`Binary for platform ${platform} built successfully: ${archivePath}`);
  return { archivePath, platformDistFolderPath };
};

if (import.meta.main) {
  const argv = yargsParser(process.argv.slice(2));
  const platform = (argv.platform as SupportedPlatform) || getPlatform();
  const version = (argv.version as string) || 'dev';

  if (!platform || !version) {
    throw new Error('Platform and version are required. Usage: --platform <platform> --version <version>');
  }
  const { debug, keepUnarchived } = getCliArgs();
  // The release workflow uploads this directory to PostHog error tracking; it is not part of the archive.
  const errorTrackingSourceMapDirectory = argv.errorTrackingSourceMapDirectory as string | undefined;
  const zstd = argv.zstd === true;
  buildDistPackage({ platform, version, debug, keepUnarchived, zstd, errorTrackingSourceMapDirectory }).catch(
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    }
  );
}
