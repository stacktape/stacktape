import { packagingMessages } from '../../runtime-contracts';
import type { CreatePackagingError, PackagingActivity, RunDocker, StpBuildpackInput } from '../../runtime-contracts';
import type { CreateBundleOutput } from '../../runtime-contracts';
import { buildRubyArtifactDockerfile } from '../../docker/dockerfiles';
import objectHash from 'object-hash';
import { relative } from 'node:path';

import { getBundleDigest, getSourceFiles } from './utils';
import type { SupportedRubyVersion } from '@stacktape/config/deployment-artifacts';
import {
  applyArtifactFileSelection,
  assertRequiredArtifactFile,
  mergeExplicitlyIncludedSourceFiles,
  resolveArtifactFileSelection
} from '../../artifact/file-selection';
import { runDockerArtifactBuild } from '../../artifact/docker-artifact-build';

type LanguageBundleOutput = Omit<CreateBundleOutput, 'distIndexFilePath'> &
  Partial<Pick<CreateBundleOutput, 'distIndexFilePath'>>;

export const buildRubyArtifact = async ({
  sourcePath,
  distFolderPath,
  rubyVersion,
  rawEntryfilePath,
  cwd: _cwd,
  additionalDigestInput,
  lambdaZip,
  distIndexFilePath,
  activity,
  existingDigests,
  requiresGlibcBinaries,
  dockerBuildOutputArchitecture,
  includeFiles,
  excludeFiles,
  target = 'lambda',
  createPackagingError,
  runDocker,
  reportSourceFiles
}: StpBuildpackInput & {
  sourcePath: string;
  rubyVersion: SupportedRubyVersion;
  rawEntryfilePath: string;
  distIndexFilePath?: string | undefined;
  activity: PackagingActivity;
  target?: 'container' | 'lambda' | undefined;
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
      target,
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
      languageSpecificBundleOutput: { ruby: { rubyVersion } }
    };
  }
  calculateChecksumStep.succeed();

  const buildCodeStep = activity.child({ kind: 'BUILD_CODE', title: 'Building code' });
  const dockerfileContents = buildRubyArtifactDockerfile({
    rubyVersion,
    alpine: !requiresGlibcBinaries,
    target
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
    relativePath: relative(sourcePath, rawEntryfilePath),
    description: 'Ruby entrypoint',
    createPackagingError
  });
  buildCodeStep.succeed();

  return {
    ...(distIndexFilePath !== undefined ? { distIndexFilePath } : {}),
    distFolderPath,
    digest,
    outcome: 'bundled' as const,
    sourceFiles,
    languageSpecificBundleOutput: { ruby: { rubyVersion } }
  };
};
