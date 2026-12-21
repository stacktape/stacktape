import { scrubSensitiveText } from '@stacktape/console-api/sensitive-text';
import stripAnsi from 'strip-ansi';
import { stacktapeTrpcApiManager } from './index';
import { withStacktapeOperationInvocationContext } from '@application-services/operation-invocation-context';
import type { SecurityPostureAssessment } from '@domain-services/config-manager/utils/security-posture';
import type { SecurityInventoryPointer } from '@stacktape/console-api/security';
import { SECURITY_RULE_CATALOG_VERSION } from '@stacktape/console-api/security';
import type { SourceMapManifest } from '@stacktape/console-api/source-maps';
import type { WorkflowVersions } from '@stacktape/console-api/api-key';
import { gitInfoManager } from '../../utils/git-info-manager';
import { CliError } from '@utils/errors';
import { getStacktapeVersion } from '../../utils/versioning';
import { globalStateManager } from '../global-state-manager';
import { commandArgsForRecording } from './recorded-command-args';

// Historical API name kept for console compatibility. These methods record
// Stacktape CLI operations, not only commands that directly mutate a stack.
export const recordStackOperationProgress = async ({
  stackName,
  projectName,
  logStreamName
}: {
  stackName: string;
  projectName: string;
  logStreamName?: string;
}) => {
  const gitInfo = await gitInfoManager.getGitInfo(globalStateManager.workingDir);

  return stacktapeTrpcApiManager.apiClient.recordStackOperation({
    invocationId: globalStateManager.invocationId,
    commandArgs: withStacktapeOperationInvocationContext(
      commandArgsForRecording({ args: globalStateManager.args, stage: globalStateManager.stage })
    ),
    command: globalStateManager.command,
    region: globalStateManager.region,
    stackName,
    projectName,
    accountConnectionId: globalStateManager.targetAwsAccount.id || undefined,
    logStreamName,
    inProgress: true,
    stacktapeVersion: getStacktapeVersion(),
    // git information
    gitBranch: gitInfo.branch,
    gitCommit: gitInfo.commit,
    gitUrl: gitInfo.gitUrl
  });
};

/**
 * What the Console shows for a failed operation: the message, without the error category or terminal colours. An error
 * that keeps its cause apart, such as the exception a TypeScript config threw, adds that cause on the next line. Its
 * code frame stays out, because it can quote source lines.
 */
const failureDescription = (error: unknown) => {
  const thrownMessage = typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined;
  const message = typeof thrownMessage === 'string' && thrownMessage ? thrownMessage : `${error}`;
  const cause = error instanceof CliError ? error.errorDetails?.title : undefined;
  return scrubSensitiveText(stripAnsi(cause && !message.includes(cause) ? `${message}\n${cause}` : message));
};

export const recordStackOperationEnd = async ({
  success,
  interrupted,
  error,
  stackName,
  logStreamName,
  issuesEnabled,
  hookFailure
}: {
  success: boolean;
  interrupted: boolean;
  error?: unknown;
  /** The `afterDeploy` hook failure of a deploy that finished: the operation succeeded, the command did not. */
  hookFailure?: Error;
  stackName?: string;
  logStreamName?: string;
  /** Whether a deploy wired Issues for its stack; omitted for other commands and when no configuration was loaded. */
  issuesEnabled?: boolean;
}) => {
  return stacktapeTrpcApiManager.apiClient.recordStackOperation({
    invocationId: globalStateManager.invocationId,
    endTime: Date.now(),
    success,
    interrupted,
    ...(issuesEnabled === undefined ? {} : { issuesEnabled }),
    ...(hookFailure ? { hookFailure: scrubSensitiveText(stripAnsi(hookFailure.message || `${hookFailure}`)) } : {}),
    description: error ? failureDescription(error) : interrupted ? 'Operation was interrupted' : undefined,
    commandArgs: withStacktapeOperationInvocationContext(
      commandArgsForRecording({ args: globalStateManager.args, stage: globalStateManager.stage })
    ),
    region: globalStateManager.region,
    stackName,
    logStreamName,
    command: globalStateManager.command,
    inProgress: false,
    stacktapeVersion: getStacktapeVersion()
  });
};

/**
 * Records which source maps in the deployment bucket describe the functions this operation deploys. Each call replaces
 * the previous manifest of the operation.
 */
export const recordSourceMapManifest = async (sourceMaps: SourceMapManifest) =>
  stacktapeTrpcApiManager.apiClient.recordStackOperation({
    invocationId: globalStateManager.invocationId,
    command: globalStateManager.command,
    inProgress: true,
    sourceMaps
  });

/** Records the durable workflow versions this operation published (`workflowVersions`). */
export const recordWorkflowVersions = async (workflowVersions: WorkflowVersions) =>
  stacktapeTrpcApiManager.apiClient.recordStackOperation({
    invocationId: globalStateManager.invocationId,
    command: globalStateManager.command,
    workflowVersions
  });

/**
 * Reports the security posture evaluated for this deployment. The Console binds the report to the recorded
 * operation, so only the invocation id travels with the findings.
 */
export const recordSecurityReport = async ({
  findings,
  exposure,
  resourceSizes,
  inventory
}: Pick<SecurityPostureAssessment, 'findings' | 'exposure' | 'resourceSizes'> & {
  inventory?: SecurityInventoryPointer;
}) => {
  return stacktapeTrpcApiManager.apiClient.recordSecurityReport({
    invocationId: globalStateManager.invocationId,
    catalogVersion: SECURITY_RULE_CATALOG_VERSION,
    stacktapeVersion: getStacktapeVersion(),
    coveredKinds: ['POSTURE', 'SECRET'],
    // The Console stores the severity this stage reports; the production one is for the CLI's own output.
    findings: findings.map(({ productionSeverity: _productionSeverity, ...finding }) => finding),
    exposure,
    resourceSizes,
    ...(inventory ? { inventory } : {})
  });
};

export const recordStackOperationStart = async () => {
  const gitInfo = await gitInfoManager.getGitInfo(globalStateManager.workingDir);
  return stacktapeTrpcApiManager.apiClient.recordStackOperation({
    // global state manager information
    invocationId: globalStateManager.invocationId,
    command: globalStateManager.command,
    startTime: globalStateManager.operationStart.getTime(),
    awsAccessKeyId: globalStateManager.credentials.accessKeyId,
    awsAccountId: globalStateManager.targetAwsAccount.awsAccountId || undefined,
    accountConnectionId: globalStateManager.targetAwsAccount.id || undefined,
    region: globalStateManager.region,
    commandArgs: withStacktapeOperationInvocationContext(
      commandArgsForRecording({ args: globalStateManager.args, stage: globalStateManager.stage })
    ),
    // git information
    gitBranch: gitInfo.branch,
    gitCommit: gitInfo.commit,
    gitUrl: gitInfo.gitUrl,
    // other information
    inProgress: true,
    stacktapeVersion: getStacktapeVersion()
  });
};

export const deleteUndeployedStage = async () => {
  return stacktapeTrpcApiManager.apiClient.deleteUndeployedStage({
    projectName: globalStateManager.targetStack.projectName,
    stageName: globalStateManager.targetStack.stage
  });
};
