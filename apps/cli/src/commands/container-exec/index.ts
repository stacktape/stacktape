import type { StacktapeCliArgs } from 'src/config/cli/types';
import { requireAwsField } from 'src/aws/response';
import { tuiManager } from '@application-services/tui-manager';
import { DesiredStatus } from '@aws-sdk/client-ecs';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { runEcsExecCommand } from '@utils/ssm-session';
import { containerErrors } from '../_utils/container-errors';
import { isServiceTask, resolveDeployedEcsService } from '../_utils/deployed-ecs-service';
import { initializeStackServicesForWorkingWithDeployedStack, requiredArg } from '../_utils/initialization';
import { assertStageAwakeFor } from '../_utils/sleeping-stage';

type ContainerExecArgs = StacktapeCliArgs & { taskArn?: string };

export const commandContainerExec = async () => {
  const { args: capturedArgs } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false
  });
  const args = capturedArgs as ContainerExecArgs;

  const resourceName = requiredArg(args, 'resourceName');
  await assertStageAwakeFor({ needs: [resourceName] });

  const { task, containerName, clusterArn } = await resolveTargetContainer({ args, resourceName });
  const command = requiredArg(args, 'command');

  const result = await runEcsExecCommand({
    clusterArn,
    taskArn: task.taskArn,
    containerName,
    command
  });

  tuiManager.info(
    JSON.stringify(
      {
        resourceName,
        containerName,
        taskArn: task.taskArn,
        command,
        output: result.output,
        exitCode: result.exitCode
      },
      null,
      2
    )
  );
  if (result.exitCode !== 0) {
    throw new CliError({
      category: 'AWS',
      code: 'CONTAINER_EXEC_FAILED',
      message: `The container exec session failed (Session Manager plugin exit code ${result.exitCode}).`,
      hints: 'Check the session output and retry the command.'
    });
  }
};

const resolveTargetContainer = async ({ args, resourceName }: { args: ContainerExecArgs; resourceName: string }) => {
  const { container, taskArn: specifiedTaskArn } = args;

  const {
    clusterArn,
    serviceName,
    containerNames: containersInTaskDefinition
  } = resolveDeployedEcsService(resourceName);

  if (
    (containersInTaskDefinition.length > 1 && !container) ||
    (container && !containersInTaskDefinition.includes(container))
  ) {
    throw containerErrors.selectionRequired({ resourceName, availableContainers: containersInTaskDefinition });
  }

  const tasks = (
    await awsSdkManager.ecs.listTasks({
      ecsClusterName: clusterArn,
      desiredStatus: DesiredStatus.RUNNING
    })
  )
    .filter((task) => isServiceTask(task, serviceName))
    .map((task) => ({ ...task, taskArn: requireAwsField(task.taskArn, 'taskArn') }));

  if (tasks.length === 0) {
    throw new CliError({
      category: 'NON_EXISTING_RESOURCE',
      code: 'CONTAINER_TASK_NOT_RUNNING',
      message: `No running task was found for resource \`${resourceName}\`.`,
      hints: 'Wait for a task to start or check the ECS service status.'
    });
  }

  let taskArn = tasks[0]?.taskArn;

  // Use specified taskArn if provided
  if (specifiedTaskArn) {
    const matchingTask = tasks.find(
      (t) => t.taskArn === specifiedTaskArn || t.taskArn.endsWith(`/${specifiedTaskArn}`)
    );
    if (!matchingTask) {
      throw new CliError({
        category: 'NON_EXISTING_RESOURCE',
        code: 'CONTAINER_TASK_NOT_FOUND',
        message: `Task \`${specifiedTaskArn}\` was not found.`,
        hints: `Available tasks: ${tasks.map((task) => `\`${task.taskArn.split('/').pop()}\``).join(', ')}.`
      });
    }
    taskArn = matchingTask.taskArn;
  }

  const task = tasks.find(({ taskArn: tArn }) => tArn === taskArn);
  if (!task) {
    throw new Error(`Task \`${taskArn}\` is not among the running tasks.`);
  }
  return { task, containerName: container || containersInTaskDefinition[0], clusterArn };
};
