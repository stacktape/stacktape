import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CF_TEMPLATE_FILE_NAME, INITIAL_CF_TEMPLATE_FILE_NAME, IS_DEV, STP_TEMPLATE_FILE_NAME } from '@config';
import type { ExternalToolDownloadOptions } from '@utils/external-tools';
import { getPlatform } from '@utils/bin-executable';
import { resolveExternalTool } from '@utils/external-tools';
import { isWindowsPlatform } from '@utils/platform';
import {
  BRIDGE_FILES_FOLDER_NAME,
  DEV_ARTIFACTS_FOLDER_PATH,
  HELPER_LAMBDAS_FOLDER_NAME,
  PYTHON_BRIDGE_SCRIPT_SOURCE_PATH,
  SCRIPTS_ASSETS_PATH,
  STARTER_PROJECTS_METADATA_FOLDER_NAME
} from './project-paths';
import { getHomeDir } from '@utils/misc';
import { localStatePaths } from './local-state-paths';

export const fsPaths = {
  absoluteExecutableDirname() {
    // this can be either in node_modules, or in user's home directory
    // for development mode, it's in the project root
    return dirname(process.execPath);
  },
  absoluteTempFolderPath({ invocationId }: { invocationId: string }) {
    return localStatePaths.invocationDirectory({ commandWorkingDirectory: process.cwd(), invocationId });
  },
  absoluteBuildFolderPath({ invocationId }: { invocationId: string }) {
    return join(fsPaths.absoluteTempFolderPath({ invocationId }), 'build');
  },
  absoluteBinDepsInstallPath({ invocationId, installationHash }: { invocationId: string; installationHash: string }) {
    return join(fsPaths.absoluteTempFolderPath({ invocationId }), 'build', '_bin-install', installationHash);
  },
  absoluteContainerArtifactFolderPath({ invocationId, jobName }: { jobName: string; invocationId: string }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/containers/${jobName}`;
  },
  absoluteLambdaArtifactFolderPath({ invocationId, jobName }: { jobName: string; invocationId: string }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/lambdas/${jobName}`;
  },
  absoluteSharedLayerFolderPath({ invocationId }: { invocationId: string }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/shared-layer`;
  },
  absoluteSharedLayerNumberedPath({ invocationId, layerNumber }: { invocationId: string; layerNumber: number }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/shared-layers/layer-${layerNumber}`;
  },
  absoluteSplitBundleOutdir({ invocationId }: { invocationId: string }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/split-bundle`;
  },
  absoluteAwsCdkConstructArtifactFolderPath({
    invocationId,
    constructName
  }: {
    constructName: string;
    invocationId: string;
  }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/constructs/${constructName}`;
  },
  absoluteNextjsBuiltProjectFolderPath({
    invocationId,
    stpResourceName
  }: {
    stpResourceName: string;
    invocationId: string;
  }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/nextjs/${stpResourceName}`;
  },
  absoluteSsrWebBuiltProjectFolderPath({
    invocationId,
    stpResourceName,
    resourceType
  }: {
    stpResourceName: string;
    invocationId: string;
    resourceType: string;
  }) {
    return `${fsPaths.absoluteBuildFolderPath({ invocationId })}/${resourceType}/${stpResourceName}`;
  },
  absoluteInitialCfTemplateFilePath({ invocationId }: { invocationId: string }) {
    return join(fsPaths.absoluteTempFolderPath({ invocationId }), INITIAL_CF_TEMPLATE_FILE_NAME);
  },
  absoluteCfTemplateFilePath({ invocationId }: { invocationId: string }) {
    return join(fsPaths.absoluteTempFolderPath({ invocationId }), CF_TEMPLATE_FILE_NAME);
  },
  absoluteStpTemplateFilePath({ invocationId }: { invocationId: string }) {
    return join(fsPaths.absoluteTempFolderPath({ invocationId }), STP_TEMPLATE_FILE_NAME);
  },
  helperLambdasDir() {
    if (IS_DEV) {
      return join(DEV_ARTIFACTS_FOLDER_PATH, HELPER_LAMBDAS_FOLDER_NAME);
    }
    return join(fsPaths.absoluteExecutableDirname(), HELPER_LAMBDAS_FOLDER_NAME);
  },
  stackInfoDirectory({ workingDir, directoryName }: { workingDir: string; directoryName: string | undefined }) {
    return join(workingDir, directoryName || '.stacktape-stack-info');
  },
  /** Where the AWS SDK and CLI read credentials: `AWS_SHARED_CREDENTIALS_FILE`, else `~/.aws/credentials`. */
  awsCredentialsFilePath() {
    return process.env.AWS_SHARED_CREDENTIALS_FILE || join(getHomeDir(), '.aws/credentials');
  },
  /** Where the AWS SDK and CLI read profiles: `AWS_CONFIG_FILE`, else `~/.aws/config`. */
  awsConfigFilePath() {
    return process.env.AWS_CONFIG_FILE || join(getHomeDir(), '.aws/config');
  },
  stackInfoCommandOutFile({ outputFileName, outputFormat }: { outputFileName: string; outputFormat: 'json' | 'yml' }) {
    return join(process.cwd(), outputFileName || `stack-info.${outputFormat}`);
  },
  pythonBridgeScriptPath() {
    // A release ships the bridge script beside the executable. Source runs (dev CLI and tests) have no such folder
    // next to Bun's binary; they read the script from the source tree.
    const shippedPath = join(fsPaths.absoluteExecutableDirname(), BRIDGE_FILES_FOLDER_NAME, 'python-bridge.py');
    if (IS_DEV || !existsSync(shippedPath)) {
      return PYTHON_BRIDGE_SCRIPT_SOURCE_PATH;
    }
    return shippedPath;
  },
  stackInfoPath({ dirPath, stackName }: { dirPath: string; stackName: string }) {
    return join(dirPath, `${stackName}.json`);
  },
  startersMetadataFilePath() {
    return IS_DEV
      ? join(process.cwd(), STARTER_PROJECTS_METADATA_FOLDER_NAME)
      : join(fsPaths.absoluteExecutableDirname(), STARTER_PROJECTS_METADATA_FOLDER_NAME);
  },
  /**
   * The Session Manager plugin. On Windows it ships beside the executable, because AWS publishes only an installer
   * there; elsewhere it is downloaded from AWS the first time a command needs it (`@utils/external-tools`).
   */
  async sessionManagerPath(options?: ExternalToolDownloadOptions) {
    if (isWindowsPlatform(getPlatform())) {
      return IS_DEV
        ? join(SCRIPTS_ASSETS_PATH, 'session-manager-plugin', 'smp-win.exe')
        : join(fsPaths.absoluteExecutableDirname(), 'session-manager-plugin', 'smp.exe');
    }
    return resolveExternalTool({ tool: 'session-manager-plugin', ...options });
  },
  /** railpack, downloaded from its GitHub release the first time a command needs it (`@utils/external-tools`). */
  railpackPath(options?: ExternalToolDownloadOptions) {
    return resolveExternalTool({ tool: 'railpack', ...options });
  }
};
