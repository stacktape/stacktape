import { packagingMessages } from '../../runtime-contracts';
import type { CreatePackagingError, PackagingActivity, RunDocker, StpBuildpackInput } from '../../runtime-contracts';
import type { CreateBundleOutput } from '../../runtime-contracts';
import { relative } from 'node:path';
import { buildGoArtifactDockerfile } from '../../docker/dockerfiles';
import { transformToUnixPath } from '../../fs/files';
import objectHash from 'object-hash';
import { getBundleDigest, getSourceFiles } from './utils';
import {
  applyArtifactFileSelection,
  assertRequiredArtifactFile,
  mergeExplicitlyIncludedSourceFiles,
  resolveArtifactFileSelection
} from '../../artifact/file-selection';
import { runDockerArtifactBuild } from '../../artifact/docker-artifact-build';

type LanguageBundleOutput = Omit<CreateBundleOutput, 'distIndexFilePath'> &
  Partial<Pick<CreateBundleOutput, 'distIndexFilePath'>>;

export const buildGoArtifact = async ({
  sourcePath,
  artifactSourcePath = sourcePath,
  distFolderPath,
  cwd: _cwd,
  additionalDigestInput,
  lambdaZip,
  distIndexFilePath,
  activity,
  existingDigests,
  rawEntryfilePath,
  requiresGlibcBinaries,
  dockerBuildOutputArchitecture,
  includeFiles,
  excludeFiles,
  createPackagingError,
  runDocker,
  reportSourceFiles
}: StpBuildpackInput & {
  sourcePath: string;
  artifactSourcePath?: string | undefined;
  distIndexFilePath?: string | undefined;
  activity: PackagingActivity;
  rawEntryfilePath: string;
  createPackagingError: CreatePackagingError;
  runDocker: RunDocker;
}): Promise<LanguageBundleOutput> => {
  const calculateChecksumStep = activity.child({
    kind: 'CALCULATE_CHECKSUM',
    title: 'Calculating checksum for caching'
  });
  const artifactFileSelection = await resolveArtifactFileSelection({ cwd: _cwd, includeFiles, lambdaZip });
  const digest = await getBundleDigest({
    lambdaZip,
    externalDependencies: [],
    rootPath: sourcePath,
    additionalDigestInput: objectHash({
      additionalDigestInput,
      dockerBuildOutputArchitecture,
      includeFiles,
      excludeFiles,
      explicitlyIncludedFilesDigest: artifactFileSelection.digest
    }),
    rawEntryfilePath
  });
  const sourceFiles = mergeExplicitlyIncludedSourceFiles({
    cwd: _cwd,
    sourceFiles: await getSourceFiles({ rootPath: sourcePath }),
    explicitlyIncludedFiles: artifactFileSelection.explicitlyIncludedFiles
  });
  reportSourceFiles?.(sourceFiles);
  if (existingDigests.includes(digest)) {
    calculateChecksumStep.succeed({ message: packagingMessages.unchanged, outcome: { kind: 'unchanged' } });
    return {
      digest,
      outcome: 'skipped' as const,
      distFolderPath,
      ...(distIndexFilePath !== undefined ? { distIndexFilePath } : {}),
      sourceFiles,
      languageSpecificBundleOutput: {}
    };
  }
  calculateChecksumStep.succeed();

  const buildCodeStep = activity.child({ kind: 'BUILD_CODE', title: 'Building code' });
  const entryfilePathRelative = transformToUnixPath(relative(sourcePath, rawEntryfilePath));
  const artifactSourcePathRelative = transformToUnixPath(relative(sourcePath, artifactSourcePath)) || '.';
  const dockerfileContents = buildGoArtifactDockerfile({
    alpine: !requiresGlibcBinaries,
    entryfilePath: entryfilePathRelative,
    artifactSourcePath: artifactSourcePathRelative
  });
  await runDockerArtifactBuild({
    dockerfileContents,
    sourcePath,
    distFolderPath,
    dockerBuildOutputArchitecture,
    runDocker
  });
  await applyArtifactFileSelection({
    cwd: _cwd,
    outputDirectory: distFolderPath,
    includeFiles,
    excludeFiles,
    explicitlyIncludedFiles: artifactFileSelection.explicitlyIncludedFiles,
    createPackagingError
  });
  await assertRequiredArtifactFile({
    outputDirectory: distFolderPath,
    relativePath: 'bootstrap',
    description: 'Go bootstrap executable',
    createPackagingError
  });
  buildCodeStep.succeed();

  return {
    ...(distIndexFilePath !== undefined ? { distIndexFilePath } : {}),
    distFolderPath,
    digest,
    outcome: 'bundled' as const,
    sourceFiles,
    languageSpecificBundleOutput: {}
  };
};
