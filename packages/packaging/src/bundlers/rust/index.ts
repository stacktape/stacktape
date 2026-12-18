import { packagingMessages } from '../../runtime-contracts';
import type { CreatePackagingError, PackagingActivity, RunDocker, StpBuildpackInput } from '../../runtime-contracts';
import type { CreateBundleOutput } from '../../runtime-contracts';
import objectHash from 'object-hash';
import { buildRustArtifactDockerfile, CARGO_LAMBDA_IMAGE } from '../../docker/dockerfiles';
import { getBundleDigest, getSourceFiles } from './utils';
import {
  applyArtifactFileSelection,
  assertRequiredArtifactFile,
  mergeExplicitlyIncludedSourceFiles,
  resolveArtifactFileSelection
} from '../../artifact/file-selection';
import { runDockerArtifactBuild } from '../../artifact/docker-artifact-build';

type LanguageBundleOutput = Omit<CreateBundleOutput, 'distIndexFilePath'>;

/**
 * Builds a Rust Lambda `bootstrap` with cargo-lambda inside Docker. The architecture is decided by the function, not
 * by the Docker platform: the build runs on the host's native platform and cross-compiles, so it never emulates.
 */
export const buildRustArtifact = async ({
  sourcePath,
  packageName,
  binaryName,
  distFolderPath,
  cwd,
  additionalDigestInput,
  lambdaZip,
  activity,
  existingDigests,
  rawEntryfilePath,
  dockerBuildOutputArchitecture,
  includeFiles,
  excludeFiles,
  createPackagingError,
  runDocker,
  reportSourceFiles
}: StpBuildpackInput & {
  sourcePath: string;
  packageName: string;
  binaryName: string;
  activity: PackagingActivity;
  rawEntryfilePath: string;
  createPackagingError: CreatePackagingError;
  runDocker: RunDocker;
}): Promise<LanguageBundleOutput> => {
  const calculateChecksumStep = activity.child({
    kind: 'CALCULATE_CHECKSUM',
    title: 'Calculating checksum for caching'
  });
  const architecture = dockerBuildOutputArchitecture === 'linux/arm64' ? 'arm64' : 'x86_64';
  const artifactFileSelection = await resolveArtifactFileSelection({ cwd, includeFiles, lambdaZip });
  const digest = await getBundleDigest({
    lambdaZip,
    rootPath: sourcePath,
    additionalDigestInput: objectHash({
      additionalDigestInput,
      architecture,
      packageName,
      binaryName,
      cargoLambdaImage: CARGO_LAMBDA_IMAGE,
      includeFiles,
      excludeFiles,
      explicitlyIncludedFilesDigest: artifactFileSelection.digest
    }),
    rawEntryfilePath
  });
  const sourceFiles = mergeExplicitlyIncludedSourceFiles({
    cwd,
    sourceFiles: await getSourceFiles({ rootPath: sourcePath }),
    explicitlyIncludedFiles: artifactFileSelection.explicitlyIncludedFiles
  });
  reportSourceFiles?.(sourceFiles);
  if (existingDigests.includes(digest)) {
    calculateChecksumStep.succeed({ message: packagingMessages.unchanged, outcome: { kind: 'unchanged' } });
    return { digest, outcome: 'skipped', distFolderPath, sourceFiles, languageSpecificBundleOutput: {} };
  }
  calculateChecksumStep.succeed();

  const buildCodeStep = activity.child({ kind: 'BUILD_CODE', title: 'Building code' });
  await runDockerArtifactBuild({
    dockerfileContents: buildRustArtifactDockerfile({ packageName, binaryName, architecture }),
    sourcePath,
    distFolderPath,
    runDocker
  });
  await applyArtifactFileSelection({
    cwd,
    outputDirectory: distFolderPath,
    includeFiles,
    excludeFiles,
    explicitlyIncludedFiles: artifactFileSelection.explicitlyIncludedFiles,
    createPackagingError
  });
  await assertRequiredArtifactFile({
    outputDirectory: distFolderPath,
    relativePath: 'bootstrap',
    description: 'Rust bootstrap executable',
    createPackagingError
  });
  buildCodeStep.succeed();

  return { distFolderPath, digest, outcome: 'bundled', sourceFiles, languageSpecificBundleOutput: {} };
};
