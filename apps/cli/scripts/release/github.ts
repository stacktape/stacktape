import { basename, join } from 'node:path';
import { DIST_PACKAGE_FOLDER_PATH } from 'src/config/project-paths';
import { createRelease, getReleaseByTag } from '@scripts/support/github-api';
import { uploadReleaseAsset } from '@scripts/support/github-file-manipulation';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { readdir, stat } from 'fs-extra';
import { RELEASE_CHECKSUMS_FILE_NAME } from './checksums';
import { isReleaseArchive } from './verify-candidate-assets';

export const checkVersionDoesNotExist = async ({ version }: { version: string }) => {
  logInfo(`Checking if version ${version} already exists on GitHub...`);
  const existingRelease = await getReleaseByTag({ tag: version });
  if (existingRelease) {
    throw new Error(
      `Version ${version} already exists on GitHub. Please use a different version or delete the existing release first.`
    );
  }
  logSuccess(`Version ${version} does not exist - proceeding with release.`);
};

export const createGithubRelease = async ({ version, isPrerelease }: { version: string; isPrerelease?: boolean }) => {
  const releaseType = isPrerelease ? 'prerelease' : 'release';
  logInfo(`Creating Github ${releaseType}...`);
  const releaseNotesText = `Version: ${version}`;
  const {
    data: { upload_url, id }
  } = await createRelease({ tag: version, body: releaseNotesText, prerelease: isPrerelease });

  logSuccess(`Successfully created Github ${releaseType}.`);

  return { uploadUrl: upload_url, releaseId: id };
};

export const uploadReleaseAssets = async ({ releaseId }: { uploadUrl: string; releaseId: number }) => {
  logInfo('Uploading release assets...');
  const allItems = await readdir(DIST_PACKAGE_FOLDER_PATH);

  // Upload the archives and the manifest that lets installers verify their integrity.
  const assetsToUpload: string[] = [];
  for (const item of allItems) {
    const absolutePath = join(DIST_PACKAGE_FOLDER_PATH, item);
    const stats = await stat(absolutePath);
    if (stats.isFile() && (isReleaseArchive(item) || item === RELEASE_CHECKSUMS_FILE_NAME)) {
      assetsToUpload.push(item);
    }
  }

  if (!assetsToUpload.includes(RELEASE_CHECKSUMS_FILE_NAME)) {
    throw new Error(`Release assets are missing ${RELEASE_CHECKSUMS_FILE_NAME}.`);
  }

  await Promise.all(
    assetsToUpload.map((assetName) => {
      const absoluteAssetPath = join(DIST_PACKAGE_FOLDER_PATH, assetName);
      return uploadReleaseAsset({
        assetName: basename(assetName),
        sourceFilePath: absoluteAssetPath,
        releaseId
      });
    })
  );
  logSuccess('Successfully created Github release and uploaded release assets.');
};
