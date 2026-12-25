import type { StacktapeCliArgs } from 'src/config/cli/types';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { DesiredStatus, type Service } from '@aws-sdk/client-ecs';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { templateManager } from '@domain-services/template-manager';
import { getCloudformationChildResources } from '@utils/stack-info-map';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import isPlainObject from 'lodash/isPlainObject';
import lowerFirst from 'lodash/lowerFirst';
import mapKeys from 'lodash/mapKeys';
import { requireAwsField } from 'src/aws/response';
import { publicCommandLine, shellQuote } from '../../config/cli/public-names';
import { canAskForConfirmation } from './agent-mode';
import { type DeployedTaskDefinitions, deployedTaskDefinitionNameOf } from './cw-deployment';
import { isServiceTask } from './deployed-ecs-service';

/** The parts of a task definition that say where a container's files are, as AWS or as a template spells them. */
type Mounts = {
  volumes?: { name?: string }[];
  containerDefinitions?: {
    name?: string;
    mountPoints?: { sourceVolume?: string; containerPath?: string }[];
  }[];
};

/** The same names as AWS uses, which start with a lower case letter. */
const mountsOfTemplate = (taskDefinitionLogicalName: string): Mounts =>
  JSON.parse(
    JSON.stringify(templateManager.oldTemplate.Resources[taskDefinitionLogicalName]?.Properties ?? {}),
    (_key, value) => (isPlainObject(value) ? mapKeys(value, (_item, key) => lowerFirst(key)) : value)
  );

/** The paths of a container that are on a file system, and not on a disk that ends with the task. */
const fileSystemPathsOf = (
  { volumes = [] }: Mounts,
  { mountPoints = [] }: NonNullable<Mounts['containerDefinitions']>[number]
) => {
  const onFileSystem = volumes
    .filter((volume) =>
      Object.entries(volume).some(
        ([key, value]) => value && /^(efs|fsxWindowsFileServer|s3files)VolumeConfiguration$/i.test(key)
      )
    )
    .map(({ name }) => name);
  return mountPoints.flatMap(({ sourceVolume, containerPath }) =>
    containerPath && onFileSystem.includes(sourceVolume) ? [containerPath] : []
  );
};

/** The paths where running containers write to their own disk although CloudFormation gave them a file system. */
const findLostPaths = (running: Mounts, deployed: Mounts) =>
  (deployed.containerDefinitions ?? []).flatMap((container) => {
    const runningContainers = running.containerDefinitions ?? [];
    const named = runningContainers.filter(({ name }) => name === container.name);
    return fileSystemPathsOf(deployed, container).flatMap((path) =>
      // A transform can rename a container, and an earlier CLI ignored it.
      (named.length
        ? named
        : runningContainers.filter(({ mountPoints }) =>
            mountPoints?.some(({ containerPath }) => containerPath === path)
          )
      )
        .filter((candidate) => !fileSystemPathsOf(running, candidate).includes(path))
        .map(({ name }) => ({ container: requireAwsField(name, 'name'), path }))
    );
  });

export type ServiceWithoutFileSystem = { ecsServiceArn: string; name: string; paths: string[] };

/** One command per task and path. It writes an archive on this computer and lists what is in it. */
const copyCommandsOf = async (name: string, service: Service, lostPaths: ReturnType<typeof findLostPaths>) => {
  const { args, region, targetStack } = globalStateManager;
  const { profile, awsAccount } = args as StacktapeCliArgs;
  const clusterArn = requireAwsField(service.clusterArn, 'clusterArn');
  const serviceName = requireAwsField(service.serviceName, 'serviceName');
  const tasks = await awsSdkManager.ecs.listTasks({ ecsClusterName: clusterArn, desiredStatus: DesiredStatus.RUNNING });
  return tasks
    .filter((task) => isServiceTask(task, serviceName))
    .flatMap(({ taskArn }) =>
      lostPaths.map(({ container, path }) => {
        const taskId = requireAwsField(taskArn?.split('/').at(-1), 'taskArn');
        const archive = `${[name, container, ...path.split('/'), taskId.slice(0, 8)].filter(Boolean).join('-')}.tar.gz`;
        const copy = publicCommandLine('container:exec', {
          projectName: targetStack.projectName,
          stage: targetStack.stage,
          region,
          profile,
          awsAccount,
          resourceName: name,
          container,
          taskArn: taskId,
          command: `sh -c ${shellQuote(`tar -czf - -C ${shellQuote(path)} . | base64 | tr -d "\\n"`)}`
        });
        // The result is JSON. A gzip archive as base64 text starts with these letters.
        return `${copy} | grep -o 'H4sI[A-Za-z0-9+/=]*' | base64 -d > ${shellQuote(archive)} && tar -tzf ${shellQuote(archive)}`;
      })
    );
};

/**
 * Warns about running services that do not have a file system CloudFormation gave them. Code-only deploys of Stacktape
 * 4.3.0 and older left it out of the task definition, so the containers write to an empty folder that ends with them.
 * It looks at the services of the deployed stack, so it also covers one that this operation removes or renames.
 */
export const warnAboutLostFileSystems = async (
  definitions: DeployedTaskDefinitions
): Promise<ServiceWithoutFileSystem[]> => {
  const affected = await Promise.all(
    stackManager.existingStackResources.map(
      async ({ LogicalResourceId, PhysicalResourceId, ecsService, ecsServiceTaskDefinition: running }) => {
        const taskDefinitionName = LogicalResourceId && deployedTaskDefinitionNameOf(LogicalResourceId);
        if (!taskDefinitionName || !PhysicalResourceId || !ecsService || !running) return [];
        const deployed =
          definitions.get(taskDefinitionName)?.taskDefinition ??
          // AWS no longer has the revision. The template still says which paths are on a file system.
          mountsOfTemplate(taskDefinitionName);
        const lostPaths = findLostPaths(running, deployed);
        if (!lostPaths.length) return [];
        const [name = LogicalResourceId] =
          Object.entries(deployedStackOverviewManager.stackInfoMap?.resources ?? {}).find(
            ([, resource]) => LogicalResourceId in getCloudformationChildResources({ resource })
          ) ?? [];
        const paths = [...new Set(lostPaths.map(({ path }) => path))];
        const copyCommands = ecsService.enableExecuteCommand ? await copyCommandsOf(name, ecsService, lostPaths) : [];
        tuiManager.warn(
          [
            `${name} runs without its file system at ${paths.join(', ')}. A code-only deploy with Stacktape 4.3.0 or older disconnected it.`,
            'The files on the file system are intact. Files written there since then exist only in the running containers, and are lost when those are replaced.',
            ...(copyCommands.length
              ? [
                  'To copy them out first, run this in a Unix shell. Each command saves a .tar.gz archive and lists the files in it:',
                  ...copyCommands
                ]
              : ecsService.enableExecuteCommand
                ? ['No task of the service runs now, so there is nothing to copy out.']
                : [
                    'Remote sessions are off for this service, so only your application can copy them out. Turning on `enableRemoteSessions` replaces the containers.'
                  ]),
            'The next deploy that replaces the containers connects the file system again: one with changed code, or one through CloudFormation. `stacktape deploy --full` alone does nothing when the template has not changed.'
          ].join('\n')
        );
        return [{ ecsServiceArn: PhysicalResourceId, name, paths }];
      }
    )
  );
  return affected.flat();
};

/**
 * Asks before an operation that can replace the containers of these services. Without a terminal, and with `--yes`, it
 * goes on: refusing would stop every code deploy of a pipeline.
 */
export const confirmLosingFiles = async (services: ServiceWithoutFileSystem[]): Promise<boolean> => {
  const { autoConfirmOperation } = globalStateManager.args as StacktapeCliArgs;
  if (!services.length || autoConfirmOperation || !canAskForConfirmation()) return true;
  return tuiManager.promptConfirm({
    message: `Replace the containers of ${services.map(({ name }) => name).join(', ')}? Files written to ${services.flatMap(({ paths }) => paths).join(', ')} since the file system was disconnected are deleted.`,
    defaultValue: false
  });
};
