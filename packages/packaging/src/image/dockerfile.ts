import { containerImageOutcome, packagingMessages } from '../runtime-contracts';
import type { BuildDockerImage, ImageCache, PackagingActivity } from '../runtime-contracts';
import type { DockerBuildOutputArchitecture, PackagingOutput } from '../runtime-contracts';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import objectHash from 'object-hash';

import type {
  DockerfileBjImagePackagingProps,
  DockerfileCwImagePackagingProps
} from '@stacktape/config/deployment-artifacts';
import { mergeHashes } from '../artifact/hashing';
import { getDockerContextChecksum, getDockerIgnoreContents } from '../artifact/docker-context';

const isSingleStage = (dockerfile: string) => dockerfile.match(/^\s*FROM\s/gim)?.length === 1;

export const buildUsingDockerfile = async ({
  name,
  localImageName = name,
  cwd,
  buildContextPath,
  dockerfilePath,
  activity,
  buildArgs,
  existingDigests,
  dockerBuildOutputArchitecture,
  cacheFromRef,
  cacheToRef,
  imageCache,
  buildDockerImage,
  reportSourceFiles
}: {
  /** Receives the files of the build context before the build runs, so a caller can watch them when it fails. */
  reportSourceFiles?: ((sourceFiles: { path: string }[]) => void) | undefined;
  /** The local image tag the build produces; the job name `name` when not given. */
  localImageName?: string | undefined;
  name: string;
  cwd: string;
  activity: PackagingActivity;
  existingDigests: string[];
  dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture | undefined;
  cacheFromRef?: string | undefined;
  cacheToRef?: string | undefined;
  imageCache?: ImageCache | undefined;
  buildDockerImage: BuildDockerImage;
} & DockerfileCwImagePackagingProps &
  DockerfileBjImagePackagingProps): Promise<PackagingOutput> => {
  const buildArgsObject: Record<string, string> = {};
  (buildArgs || []).forEach(({ argName, value }) => {
    buildArgsObject[argName] = value;
  });
  const start = Date.now();
  const absoluteBuildContextPath = isAbsolute(buildContextPath) ? buildContextPath : join(cwd, buildContextPath);

  const calculateChecksumStep = activity.child({
    kind: 'CALCULATE_CHECKSUM',
    title: 'Calculating checksum for caching'
  });
  const effectiveDockerfilePath = dockerfilePath || 'Dockerfile';
  const {
    checksum: contextChecksum,
    includedFilePaths,
    absoluteDockerfilePath
  } = await getDockerContextChecksum({
    absoluteBuildContextPath,
    dockerfilePath: effectiveDockerfilePath
  });
  reportSourceFiles?.(includedFilePaths.map((path) => ({ path })));
  const digest = mergeHashes(
    contextChecksum,
    objectHash({
      buildArgs: buildArgsObject,
      dockerBuildOutputArchitecture,
      dockerfilePath: effectiveDockerfilePath.replaceAll('\\', '/')
    })
  );
  if (existingDigests.includes(digest)) {
    calculateChecksumStep.succeed({ message: packagingMessages.unchanged, outcome: { kind: 'unchanged' } });
    return {
      digest,
      outcome: 'skipped' as const,
      details: { duration: Date.now() - start },
      sourceFiles: [],
      size: null,
      jobName: name
    };
  }
  calculateChecksumStep.succeed();

  const buildImageStep = activity.child({ kind: 'BUILD_IMAGE', title: 'Building docker image' });
  // Docker reads the exclusions of a build from `<Dockerfile>.dockerignore` next to the Dockerfile before the context's
  // `.dockerignore`. A copy of the Dockerfile in a directory of its own carries the project's exclusions followed by
  // Stacktape's, so the image never receives the project's `.stacktape` state, whatever `.dockerignore` lists.
  const buildFileDirectory = await mkdtemp(join(tmpdir(), 'stp-dockerfile-'));
  let imageDetails: Awaited<ReturnType<BuildDockerImage>>;
  try {
    const buildFilePath = join(buildFileDirectory, 'Dockerfile');
    await copyFile(absoluteDockerfilePath, buildFilePath);
    await writeFile(
      `${buildFilePath}.dockerignore`,
      await getDockerIgnoreContents({ absoluteBuildContextPath, absoluteDockerfilePath })
    );
    imageDetails = await buildDockerImage({
      imageTag: localImageName,
      buildContextPath: absoluteBuildContextPath,
      dockerfilePath: buildFilePath,
      buildArgs: buildArgsObject,
      dockerBuildOutputArchitecture,
      // Every step of a single stage is a layer of the image. The steps of an earlier stage are in no image.
      ...(imageCache && isSingleStage(await readFile(buildFilePath, 'utf8'))
        ? { imageCache }
        : { cacheFromRef, cacheToRef })
    });
  } finally {
    await rm(buildFileDirectory, { recursive: true, force: true });
  }
  buildImageStep.succeed({
    message: packagingMessages.containerImage(imageDetails.size),
    outcome: containerImageOutcome(imageDetails.size, digest)
  });

  return {
    outcome: 'bundled',
    size: imageDetails.size,
    digest,
    imageName: localImageName,
    imageId: imageDetails.id,
    sourceFiles: includedFilePaths.map((path) => ({ path })),
    details: { duration: Date.now() - start },
    jobName: name
  };
};
