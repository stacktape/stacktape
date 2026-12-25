import { codeSwapIntegration } from '@domain-services/code-swap/integration';
import { requireAwsField } from 'src/aws/response';
import { packagingManager } from '@domain-services/packaging-manager';
import { codeSwapSwap, codeSwapPending } from '@domain-services/code-swap/runtime';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type {
  DescribeTaskDefinitionCommandOutput,
  RegisterTaskDefinitionCommandInput,
  TaskDefinition
} from '@aws-sdk/client-ecs';
import type { ResolvedReleaseCommand } from '@domain-services/config-manager/utils/release-commands';
import { operationProgress, type Activity } from '@application-services/operation-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { getReleaseCommandCustomResource } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads/release-command';
import { getEcsService } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads/utils';
import { templateManager } from '@domain-services/template-manager';
import type { RollingUpdateFinish } from 'src/aws/ecs';
import { EcsServiceDeploymentStatusPoller } from 'src/aws/ecs-deployment-monitoring';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getJobName } from '@stacktape/naming/workload-names';
import { serialize, valueText } from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getAwsSynchronizedTime } from '@utils/time';
import isEqual from 'lodash/isEqual';
import pick from 'lodash/pick';
import { hasEssentialContainerHealthCheck } from './container-health';

/** The cluster a release command's workload runs in, when the stack already has it. A function's task has no service. */
export const releaseCommandClusterOf = ({ workload }: ResolvedReleaseCommand): string | undefined =>
  workload.releaseTaskOf
    ? stackManager.existingStackResources?.find(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.ecsCluster(workload.name)
      )?.PhysicalResourceId
    : stackManager.existingStackResources?.find(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.ecsService(workload.name, !!workload.deployment)
      )?.ecsService?.clusterArn;

/** The workload's ECS service in the deployed stack, with the service and its task definition as AWS describes them. */
const getDeployedEcsService = (workload: StpContainerWorkload) => {
  const resource = stackManager.existingStackResources.find(
    ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.ecsService(workload.name, !!workload.deployment)
  );
  if (!resource?.PhysicalResourceId || !resource.ecsService || !resource.ecsServiceTaskDefinition) {
    throw new Error(`The deployed stack has no ECS service for \`${workload.name}\`.`);
  }
  return {
    ecsServiceArn: resource.PhysicalResourceId,
    ecsService: resource.ecsService,
    ecsServiceTaskDefinition: resource.ecsServiceTaskDefinition
  };
};

/** The logical name of the task definition a deployed service gets from its stack. A transform can name another one. */
export const deployedTaskDefinitionNameOf = (serviceLogicalName: string): string | undefined => {
  return serviceProperties(templateManager.oldTemplate, serviceLogicalName).TaskDefinition?.Ref;
};

type ServiceProperties = { [property: string]: unknown; TaskDefinition?: { Ref?: string } };

/** A blue/green service nests the properties of its ECS service. */
const serviceProperties = (template: CloudFormationTemplate, serviceLogicalName: string): ServiceProperties => {
  const { ECSService, ...properties } = (template.Resources[serviceLogicalName]?.Properties ??
    {}) as ServiceProperties & {
    ECSService?: ServiceProperties;
  };
  return ECSService ?? properties;
};

/** The images Stacktape built for the containers of a task definition in the template, by container name. */
const builtImagesOf = (template: CloudFormationTemplate, taskDefinitionLogicalName: string) => {
  const { ContainerDefinitions: containers } = (template.Resources[taskDefinitionLogicalName]?.Properties ?? {}) as {
    ContainerDefinitions?: unknown;
  };
  const images = new Map<string, string>();
  // A list given as a CloudFormation function is never compared here: any change of it goes through CloudFormation.
  const list: { Name: unknown; Image: unknown }[] = Array.isArray(containers) ? containers : [];
  for (const { Name, Image } of list) {
    if (typeof Image === 'string' && Image.startsWith(`${deploymentArtifactManager.repositoryUrl}:`)) {
      images.set(valueText(Name), Image);
    }
  }
  return images;
};

/** The revisions CloudFormation registered, by logical name. One that AWS no longer has is missing. */
export type DeployedTaskDefinitions = Map<string, Pick<DescribeTaskDefinitionCommandOutput, 'taskDefinition' | 'tags'>>;

/** Read once per command. A read that fails stops the command, because the answer decides what is replaced. */
export const readDeployedTaskDefinitions = async (): Promise<DeployedTaskDefinitions> => {
  const resources = stackManager.existingStackResources;
  const definitions = await Promise.all(
    resources
      .filter(
        ({ ResourceType, PhysicalResourceId }) => ResourceType === 'AWS::ECS::TaskDefinition' && PhysicalResourceId
      )
      .map(async ({ LogicalResourceId, PhysicalResourceId: arn }) => {
        const running = resources.find(
          ({ ecsServiceTaskDefinition }) => ecsServiceTaskDefinition?.taskDefinitionArn === arn
        );
        const definition = running
          ? { taskDefinition: running.ecsServiceTaskDefinition, tags: running.ecsServiceTaskDefinitionTags }
          : await awsSdkManager.ecs
              .getTaskDefinition({ ecsTaskDefinitionFamily: requireAwsField(arn, 'PhysicalResourceId') })
              .catch((error) => {
                if (`${error}`.includes('Unable to describe task definition')) return undefined;
                throw error;
              });
        return [LogicalResourceId, definition] as const;
      })
  );
  return new Map(definitions.flatMap(([name, definition]) => (name && definition ? [[name, definition]] : [])));
};

/**
 * What a code-only deploy registers: a copy of the revision CloudFormation registered, with the images of this deploy.
 * Every other change of the template goes through CloudFormation, so everything else in that revision is current. It is
 * not the running revision, which an earlier CLI may have registered incompletely. Returns a reason for a full deploy
 * when there is no such revision to copy.
 */
const copyTaskDefinitionWithNewImages = (
  taskDefinitionLogicalName: string,
  definitions: DeployedTaskDefinitions
): { taskDefinition: RegisterTaskDefinitionCommandInput } | { reason: string } => {
  const { taskDefinition: deployed, tags = [] } = definitions.get(taskDefinitionLogicalName) ?? {};
  if (deployed?.status !== 'ACTIVE') {
    return { reason: `the deployed ${taskDefinitionLogicalName} ${deployed ? 'is not active' : 'no longer exists'}` };
  }
  const {
    taskDefinitionArn: _arn,
    revision: _revision,
    status: _status,
    requiresAttributes: _requiresAttributes,
    compatibilities: _compatibilities,
    registeredAt: _registeredAt,
    registeredBy: _registeredBy,
    deregisteredAt: _deregisteredAt,
    ...copied
  } = deployed;
  const images = builtImagesOf(templateManager.template, taskDefinitionLogicalName);
  const containerDefinitions = copied.containerDefinitions ?? [];
  const missing = [...images.keys()].find((name) => !containerDefinitions.some((container) => container.name === name));
  if (missing) return { reason: `the deployed ${taskDefinitionLogicalName} has no container ${missing}` };
  // Only AWS can set tags with its prefix, and ECS refuses an empty list.
  const ownTags = tags.filter(({ key }) => !key?.startsWith('aws:'));
  return {
    taskDefinition: {
      ...copied,
      family: requireAwsField(copied.family, 'family'),
      containerDefinitions: containerDefinitions.map((container) => ({
        ...container,
        image: images.get(container.name ?? '') ?? container.image
      })),
      ...(ownTags.length && { tags: ownTags })
    }
  };
};

/** Where a release command's task runs. */
const LAUNCH_PROPERTIES = ['Cluster', 'NetworkConfiguration', 'CapacityProviderStrategy'];

/**
 * What a code-only deploy registers for a release command, or why it can't run without CloudFormation: an override or a
 * transform can give the command another task definition or make it run elsewhere.
 */
export const planReleaseTaskDefinition = (release: ResolvedReleaseCommand, definitions: DeployedTaskDefinitions) => {
  const { workload } = release;
  const { template } = templateManager;
  const releaseCommandOf = (resource?: { Properties?: unknown }) => {
    const { releaseCommand } = (resource?.Properties ?? {}) as { releaseCommand?: Record<string, unknown> };
    return serialize({ ...releaseCommand, run: undefined });
  };
  const blueGreen = !!workload.deployment;
  const serviceLogicalName = cfLogicalNames.ecsService(workload.name, blueGreen);
  const generated = {
    ...template,
    Resources: { [serviceLogicalName]: getEcsService({ workload, blueGreen }) }
  } as CloudFormationTemplate;
  const launchOf = (from: CloudFormationTemplate) =>
    serialize(pick(serviceProperties(from, serviceLogicalName), LAUNCH_PROPERTIES));
  if (
    !isEqual(
      releaseCommandOf(template.Resources[cfLogicalNames.releaseCommandCustomResource(workload.name)]),
      releaseCommandOf(getReleaseCommandCustomResource({ workload, release }))
    ) ||
    !isEqual(launchOf(template), launchOf(generated))
  ) {
    return { reason: `an override or a transform changes how the release command of ${workload.name} runs` };
  }
  return copyTaskDefinitionWithNewImages(cfLogicalNames.ecsReleaseTaskDefinition(workload.name), definitions);
};

/**
 * Registers the planned task definition of a release command, when the deploy doesn't go through CloudFormation. It
 * returns where CloudFormation would run the command.
 */
export const registerReleaseTaskDefinition = async (
  { workload }: ResolvedReleaseCommand,
  planned: Map<string, RegisterTaskDefinitionCommandInput>
) => {
  const taskDefinition = planned.get(workload.name);
  if (!taskDefinition) throw new Error(`The release command of ${workload.name} was not planned.`);
  const { ecsService } = getDeployedEcsService(workload);
  const { taskDefinitionArn } = await awsSdkManager.ecs.registerTaskDefinition(taskDefinition);
  return {
    taskDefinitionArn: requireAwsField(taskDefinitionArn, 'taskDefinitionArn'),
    cluster: requireAwsField(ecsService.clusterArn, 'clusterArn'),
    awsvpcConfiguration: ecsService.networkConfiguration?.awsvpcConfiguration,
    // The command of a service on Spot does not run on Spot.
    capacityProviderStrategy: workload.resources.instanceTypes ? ecsService.capacityProviderStrategy : undefined
  };
};

/** Whether the service runs another image than this deploy's, for a container that Stacktape builds. */
const runsOtherCode = async (workload: StpContainerWorkload, running: TaskDefinition) => {
  const logicalName = cfLogicalNames.ecsTaskDefinition(workload.name);
  const images = [...builtImagesOf(templateManager.template, logicalName)];
  const runs = (name: string) => running.containerDefinitions?.some((container) => container.name === name);
  // A container the running revision lost has no code to compare. Its new code counts, but not that it is missing.
  const lost = images.filter(([name]) => !runs(name));
  if (lost.length) {
    const version = stackManager.lastVersion;
    const released = builtImagesOf(
      version ? await deploymentArtifactManager.getTemplate({ version }) : templateManager.oldTemplate,
      logicalName
    );
    if (lost.some(([name, image]) => image !== released.get(name))) return true;
  }
  return images.some(([containerName, image]) => {
    const container = requireAwsField(running.containerDefinitions, 'containerDefinitions').find(
      ({ name }) => name === containerName
    );
    if (!container || container.image === image) return false;
    const job = getJobName({
      workloadName: workload.name,
      workloadType: workload.configParentResourceType,
      containerName
    });
    const packaged = packagingManager.getPackagingOutputForJob(job);
    return !(
      packaged &&
      codeSwapIntegration.imageMatchesRunningCode(
        job,
        packaged.digest,
        requireAwsField(running.taskDefinitionArn, 'taskDefinitionArn')
      )
    );
  });
};

/** How a code-only deploy updates a service: undefined when it runs this code already, or why it needs a full deploy. */
export const getECSHotswapInformation = async ({
  workload,
  definitions
}: {
  workload: StpContainerWorkload;
  definitions: DeployedTaskDefinitions;
}) => {
  const {
    ecsServiceArn,
    ecsService,
    ecsServiceTaskDefinition: runningTaskDefinition
  } = getDeployedEcsService(workload);
  const logicalName = cfLogicalNames.ecsTaskDefinition(workload.name);
  if (deployedTaskDefinitionNameOf(cfLogicalNames.ecsService(workload.name, !!workload.deployment)) !== logicalName) {
    return isEqual(templateManager.template.Resources[logicalName], templateManager.oldTemplate.Resources[logicalName])
      ? undefined
      : { reason: `${workload.name} runs a task definition that an override or a transform chose` };
  }
  if (
    !codeSwapPending(workload.name) &&
    ecsService.taskDefinition === runningTaskDefinition.taskDefinitionArn &&
    !(await runsOtherCode(workload, runningTaskDefinition))
  ) {
    return undefined;
  }
  // A direct update would bypass the traffic shifting a blue/green deployment configures.
  if (workload.deployment) return { reason: `${workload.name} uses blue/green deployment` };
  const planned = copyTaskDefinitionWithNewImages(logicalName, definitions);
  if ('reason' in planned) return planned;
  return { workload, ecsServiceArn, runningTaskDefinition, taskDefinition: planned.taskDefinition };
};

export type EcsServiceUpdate = Exclude<
  Awaited<ReturnType<typeof getECSHotswapInformation>>,
  undefined | { reason: string }
>;

export const updateEcsService = async (
  update: EcsServiceUpdate & {
    /** The hotswap update this service's update belongs to. */
    parent?: Activity;
  }
): Promise<{ finishedWhen?: RollingUpdateFinish }> => {
  const { workload, ecsServiceArn, taskDefinition, parent } = update;
  if (await codeSwapSwap(update)) return {};
  const step = (kind: 'REGISTER_ECS_TASK_DEFINITION' | 'UPDATE_ECS_SERVICE', title: string) =>
    operationProgress.start(
      { kind, title, instance: workload.name, label: workload.name, subject: { resource: workload.nameChain[0]! } },
      parent
    );
  // The deployment status poller ignores deployments that started before this time. Reading AWS's clock is a request
  // of its own, so it runs while the task definition is registered.
  const updateStartTime = getAwsSynchronizedTime();
  const registerStep = step('REGISTER_ECS_TASK_DEFINITION', 'Registering new task definition');
  const { taskDefinitionArn } = await awsSdkManager.ecs.registerTaskDefinition(taskDefinition).catch((error) => {
    registerStep.fail(error);
    throw error;
  });
  registerStep.succeed({ message: 'New task definition registered' });

  const updateStep = step('UPDATE_ECS_SERVICE', 'Updating ECS service');
  const statusPoller = new EcsServiceDeploymentStatusPoller({
    ecsServiceArn,
    pollerPrintName: workload.nameChain[0],
    ecs: awsSdkManager.ecs,
    observability: awsSdkManager.observability,
    printer: awsSdkManager.printer,
    region: awsSdkManager.region,
    inspectDeploymentsCreatedAfterDate: await updateStartTime
  });
  const checksHealth = hasEssentialContainerHealthCheck(taskDefinition.containerDefinitions);
  let finishedWhen: RollingUpdateFinish;
  try {
    // ECS keeps every setting that is not named here, such as the rollout configuration CloudFormation gave the service.
    const { deploymentId } = await awsSdkManager.ecs.startRollingUpdate({
      service: ecsServiceArn,
      cluster: ecsServiceArn.split('/')[1],
      taskDefinition: taskDefinitionArn,
      forceNewDeployment: true
    });
    ({ finishedWhen } = await awsSdkManager.ecs.waitForRollingUpdate({
      ecsServiceArn,
      deploymentId,
      allowUncheckedDiscovery:
        workload.configParentResourceType === 'web-service' &&
        workload.containers.some(({ events }) => (events ?? []).some(({ type }) => type === 'http-api-gateway')) &&
        !checksHealth
    }));
  } finally {
    statusPoller.stopPolling();
  }
  updateStep.succeed({
    message: {
      'rollout-completed': 'Service updated (new version running)',
      // The load balancer and API Gateway start routing to the new containers within seconds; no AWS API shows when.
      'new-targets-healthy':
        'New version healthy and registered with the load balancer; traffic moves to it within seconds. Old containers drain in the background',
      'new-instances-discoverable': checksHealth
        ? "New version healthy and registered with API Gateway's service discovery; traffic moves to it within seconds. Old containers drain in the background"
        : "New task running and registered with API Gateway's service discovery; application health is unchecked. Old containers drain in the background",
      'new-targets-healthy-and-instances-discoverable':
        "New version healthy and registered with the load balancer and API Gateway's service discovery; traffic moves to it within seconds. Old containers drain in the background",
      'new-tasks-healthy': 'New version healthy; old containers drain in the background'
    }[finishedWhen]
  });
  return { finishedWhen };
};
