import type { TuiManager as Printer } from '@application-services/tui-manager';
import type { StackEvent } from '@aws-sdk/client-cloudformation';
import type { FilteredLogEvent } from '@aws-sdk/client-cloudwatch-logs';
// import { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import type { Deployment, Task, TaskSet } from '@aws-sdk/client-ecs';
import type { AwsEcs } from './ecs';
import type { AwsObservability } from './observability';
import { ResourceStatus } from '@aws-sdk/client-cloudformation';
import { DeploymentControllerType, DesiredStatus } from '@aws-sdk/client-ecs';
import { consoleLinks } from '@stacktape/naming/console-links';
import { wait } from '@utils/misc';
import { requireAwsField } from './response';

type FailedContainerDetail = {
  name: string;
  healthStatus?: string;
  exitCode?: number;
  reason?: string;
  logStreamLink?: string;
  logs?: FilteredLogEvent[];
};

/** The essential containers of a failed task: how each ended and its last logs. */
export const inspectFailedTask = async ({
  failedTask,
  ecs,
  observability,
  region
}: {
  failedTask: Task;
  ecs: Pick<AwsEcs, 'getTaskDefinition'>;
  observability: Pick<AwsObservability, 'getLogEvents'>;
  region: string;
}): Promise<FailedContainerDetail[]> => {
  const { taskDefinition } = await ecs.getTaskDefinition({
    ecsTaskDefinitionFamily: requireAwsField(failedTask.taskDefinitionArn, 'taskDefinitionArn')
  });
  const containerDefinitions = requireAwsField(
    requireAwsField(taskDefinition, 'taskDefinition').containerDefinitions,
    'containerDefinitions'
  );
  const essentialContainers = containerDefinitions.filter(({ essential }) => essential).map(({ name }) => name);
  return Promise.all(
    requireAwsField(failedTask.containers, 'containers')
      .filter(({ name }) => essentialContainers.includes(name))
      .map(async (failedContainerInfo) => {
        const { healthStatus, exitCode, reason, runtimeId } = failedContainerInfo;
        const name = requireAwsField(failedContainerInfo.name, 'container name');
        // An essential container, so its definition is in the list.
        const logGroupName = containerDefinitions.find(({ name: tdName }) => tdName === name)?.logConfiguration
          ?.options?.['awslogs-group'];
        const logStreamName = logGroupName && runtimeId ? `ecs/${name}/${runtimeId.split('-')[0]}` : undefined;
        const logs =
          logGroupName && logStreamName
            ? await observability.getLogEvents({
                logGroupName,
                logStreamNames: [logStreamName]
              })
            : undefined;
        return {
          name,
          healthStatus,
          exitCode,
          reason,
          logs,
          logStreamLink:
            logGroupName && logStreamName ? consoleLinks.logStream(region, logGroupName, logStreamName) : undefined
        };
      })
  );
};

/**
 * The failure of a task for display: how each essential container ended, its last relevant logs and links to the task
 * and its logs in the AWS console.
 */
export const formatFailedTask = ({
  failedTask,
  details,
  printer,
  region
}: {
  failedTask: Task;
  details: FailedContainerDetail[];
  printer: Pick<Printer, 'makeBold' | 'colorize' | 'terminalLink'>;
  region: string;
}) => {
  const failedTaskArn = requireAwsField(failedTask.taskArn, 'taskArn');
  // arn:aws:ecs:<region>:<account>:task/<cluster>/<task ID>
  const clusterName = failedTaskArn.split('/').at(-2) ?? '';
  const failedTaskId = failedTaskArn.slice(failedTaskArn.lastIndexOf('/') + 1);
  const lines: string[] = [];

  // Container failure details
  for (const { name, exitCode, reason, logStreamLink, logs } of details) {
    const hasMultipleContainers = (failedTask.containers || []).length > 1;

    // Exit code info
    if (Number.isInteger(exitCode)) {
      const containerLabel = hasMultipleContainers ? `Container ${printer.makeBold(name)} exited` : 'Exited';
      lines.push(
        `${containerLabel} with code ${printer.colorize('red', String(exitCode))}${reason ? ` (${reason})` : ''}`
      );
    } else if (reason) {
      const containerLabel = hasMultipleContainers ? `Container ${printer.makeBold(name)}` : 'Container';
      lines.push(`${containerLabel} failed: ${reason}`);
    }

    // Container logs - filter noise and show only relevant lines
    if (logs?.length) {
      const relevantLogs = filterRelevantLogs(logs);
      if (relevantLogs.length > 0) {
        lines.push('');
        lines.push(printer.colorize('gray', 'Last logs before exit:'));

        // Limit to last 15 relevant log lines
        const logsToShow = relevantLogs.slice(-15);
        for (const { timestamp, message: logMessage } of logsToShow) {
          const time = new Date(requireAwsField(timestamp, 'timestamp')).toTimeString().split(' ')[0];
          const trimmedMessage = logMessage.trim();
          lines.push(`  ${printer.colorize('gray', time)} ${trimmedMessage}`);
        }

        if (relevantLogs.length > 15) {
          lines.push(`  ${printer.colorize('gray', `... ${relevantLogs.length - 15} earlier lines omitted`)}`);
        }
      }
    }

    // AWS Console links
    lines.push('');
    const taskLink = consoleLinks.ecsTask({
      clusterName,
      region,
      taskId: failedTaskId,
      selectedContainer: name
    });
    lines.push(printer.terminalLink('Task details', taskLink));
    if (logStreamLink) {
      lines.push(printer.terminalLink('Full logs', logStreamLink));
    }
  }

  return lines.join('\n');
};

/** Drops noisy log lines; keeps errors, stack traces and startup failures. */
const filterRelevantLogs = (logs: FilteredLogEvent[]): (FilteredLogEvent & { message: string })[] => {
  const noisePatterns = [
    /DeprecationWarning/i,
    /ExperimentalWarning/i,
    /\(Use `node --trace/i,
    /FastifyWarning.*deprecated/i,
    /Server listening at http:\/\/127\.0\.0\.1/i,
    /Server listening at http:\/\/169\.254/i, // AWS metadata IP
    /Server listening at http:\/\/172\./i // Internal Docker IPs
  ];

  return logs.filter((event): event is FilteredLogEvent & { message: string } => {
    const { message } = event;
    if (!message) return false;
    // Always keep error-related messages
    if (/error|exception|fatal|failed|crash/i.test(message)) return true;
    if (/^\s+at\s+/.test(message)) return true; // Stack trace lines
    // Filter out noise
    return !noisePatterns.some((pattern) => pattern.test(message));
  });
};

/** A service that could not start, with how its container ended and its last logs when they are known. */
export const serviceStartFailure = (name: string, details: string | undefined) =>
  details
    ? `Service ${name} failed to start\n\n${details}`
    : `Service ${name} failed to start. Check ECS task logs for details.`;

export class EcsServiceDeploymentStatusPoller {
  #serviceArn: string;
  #pollerPrintName?: string;
  #clusterName: string;
  #ecs: Pick<AwsEcs, 'getService' | 'getTaskDefinition' | 'listTasks'>;
  #observability: Pick<AwsObservability, 'getLogEvents'>;
  #region: string;
  #targetDeploymentOrTaskSet?: Deployment | TaskSet;
  #pollInterval: NodeJS.Timeout;
  #inspectDeploymentsCreatedAfterDate: Date;
  #pollInProgress = false;
  #printer?: Printer;
  #failedTask?: Task;
  #failedContainersDetail: FailedContainerDetail[] = [];

  #warnMessagePrinted = false;

  constructor({
    ecsServiceArn,
    pollerPrintName,
    ecs,
    observability,
    printer,
    region,
    inspectDeploymentsCreatedAfterDate
  }: {
    ecsServiceArn: string;
    pollerPrintName?: string;
    ecs: Pick<AwsEcs, 'getService' | 'getTaskDefinition' | 'listTasks'>;
    observability: Pick<AwsObservability, 'getLogEvents'>;
    printer?: Printer;
    region: string;
    inspectDeploymentsCreatedAfterDate?: Date;
  }) {
    this.#serviceArn = ecsServiceArn;
    this.#clusterName = ecsServiceArn.split('/')[1];
    this.#ecs = ecs;
    this.#observability = observability;
    this.#printer = printer;
    this.#region = region;
    this.#pollerPrintName = pollerPrintName || this.#serviceArn.split('/').at(-1);
    this.#pollInterval = setInterval(this.#pollStatus, 4000);
    this.#inspectDeploymentsCreatedAfterDate = inspectDeploymentsCreatedAfterDate || new Date(Date.now() - 30000);
  }

  // get pollingFinished() {
  //   return this.#failedTask && !this.#pollInProgress;
  // }

  #pollStatus = async () => {
    if (this.#pollInProgress || this.#warnMessagePrinted) {
      return;
    }

    this.#pollInProgress = true;

    // if we already found failed task, we stop polling
    if (this.#failedTask) {
      this.stopPolling();
      this.#pollInProgress = false;
      this.printWarningMessage();
      return;
    }

    const service = await this.#ecs.getService({ serviceArn: this.#serviceArn });

    this.#targetDeploymentOrTaskSet =
      service.deploymentController?.type === DeploymentControllerType.CODE_DEPLOY
        ? service.taskSets?.find(
            ({ createdAt, status }) =>
              status === 'ACTIVE' &&
              createdAt !== undefined &&
              new Date(createdAt) > this.#inspectDeploymentsCreatedAfterDate
          )
        : service.deployments?.find(
            ({ status, createdAt }) =>
              status === 'PRIMARY' &&
              createdAt !== undefined &&
              new Date(createdAt) > this.#inspectDeploymentsCreatedAfterDate
          );

    const targetDeploymentOrTaskSet = this.#targetDeploymentOrTaskSet;
    if (targetDeploymentOrTaskSet) {
      const tasks = await this.#ecs.listTasks({
        ecsClusterName: this.#clusterName,
        desiredStatus: DesiredStatus.STOPPED
      });
      this.#failedTask = tasks.find(
        ({ createdAt }) =>
          createdAt !== undefined &&
          targetDeploymentOrTaskSet.createdAt !== undefined &&
          new Date(createdAt) > new Date(targetDeploymentOrTaskSet.createdAt)
      );
      // inspecting failed task
      const failedTask = this.#failedTask;
      if (failedTask) {
        // wait for logs to be delivered and other things before inspecting
        await wait(20000);
        this.#failedContainersDetail = await inspectFailedTask({
          failedTask,
          ecs: this.#ecs,
          observability: this.#observability,
          region: this.#region
        });
      }
    }
    this.#pollInProgress = false;
  };

  /**
   * Formats the failure message for display.
   * Returns a clean, readable error message focused on actionable information.
   */
  getFailureMessage() {
    if (!this.#printer || !this.#failedTask || this.#pollInProgress) {
      return undefined;
    }
    return formatFailedTask({
      failedTask: this.#failedTask,
      details: this.#failedContainersDetail,
      printer: this.#printer,
      region: this.#region
    });
  }

  printWarningMessage = () => {
    if (this.#printer) {
      const failureMessage = this.getFailureMessage();
      if (failureMessage) {
        this.#printer.warn(`[${this.#pollerPrintName}] Container startup failed\n${failureMessage}`);
        this.#printer.hint('Task logs are only available during deployment. Save the links above if needed.');
      }
      this.#warnMessagePrinted = true;
    }
  };

  get hasFailedTask() {
    return Boolean(this.#failedTask) && !this.#pollInProgress;
  }

  stopPolling = () => {
    clearInterval(this.#pollInterval);
  };
}

/**
 * Whether an event announces an ECS service the deployment poller should start watching.
 *
 * The `PhysicalResourceId` check is the one this function already performed; the predicate return type only makes it
 * visible to callers, which is what lets the single caller read the service ARN without re-testing it. The expression
 * below is unchanged.
 */
export const isEcsServiceCreateOrUpdateCloudformationEvent = (
  stackEvent: StackEvent
): stackEvent is StackEvent & { PhysicalResourceId: string } =>
  (stackEvent.ResourceType === 'AWS::ECS::Service' ||
    stackEvent.ResourceType === 'Stacktape::ECSBlueGreenV1::Service') &&
  (stackEvent.ResourceStatus === ResourceStatus.CREATE_IN_PROGRESS ||
    stackEvent.ResourceStatus === ResourceStatus.ROLLBACK_IN_PROGRESS ||
    stackEvent.ResourceStatus === ResourceStatus.UPDATE_IN_PROGRESS) &&
  Boolean(stackEvent.PhysicalResourceId);
