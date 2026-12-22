import { codeSwapIntegration } from '@domain-services/code-swap/integration';
import { requireAwsField } from 'src/aws/response';
import { packagingManager } from '@domain-services/packaging-manager';
import { codeSwapSwap, codeSwapResolveRole, codeSwapPending } from '@domain-services/code-swap/runtime';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type {
  KeyValuePair as CfKeyValuePair,
  ContainerDefinition,
  LogConfiguration
} from '@stacktape/cloudformation/resources/aws-ecs-taskdefinition';
import type { KnownCloudFormationResource } from '@stacktape/cloudformation/resource';
import type { LoadBalancer } from '@stacktape/cloudformation/resources/aws-ecs-service';

import type {
  ECSBlueGreenService,
  StpContainerWorkload
} from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { StpResource } from '@domain-services/config-manager/resolved-types/resources';
import type { TaskDefinition, UpdateServiceCommandInput } from '@aws-sdk/client-ecs';
import type { ResolvedReleaseCommand } from '@domain-services/config-manager/utils/release-commands';
import {
  RELEASE_COMMAND_LOG_NAME,
  getEcsReleaseTaskDefinition,
  getReleaseImageContainerName
} from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads/release-command';
import { operationProgress, type Activity } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { getTaskDefinitionTemplateOverrideFns } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads';
import {
  getEcsService,
  getEcsTaskDefinition
} from '@domain-services/calculated-stack-overview-manager/resource-resolvers/multi-container-workloads/utils';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { compareEcsTaskDefinitions } from '@domain-services/deployed-stack-overview-manager/hotswap-utils';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { applyResourceOverride } from '@domain-services/template-manager/resource-overrides';
import { NewTaskExitedError, type RollingUpdateFinish } from 'src/aws/ecs';
import {
  EcsServiceDeploymentStatusPoller,
  formatFailedTask,
  inspectFailedTask,
  serviceStartFailure
} from 'src/aws/ecs-deployment-monitoring';
import { ExpectedError } from '@utils/errors';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getJobName } from '@stacktape/naming/workload-names';
import { NOT_YET_KNOWN_IDENTIFIER } from 'src/config/constants';
import {
  lowerCaseFirstCharacterOfEveryWord,
  lowerCaseFirstCharacterOfObjectKeys,
  serialize,
  valueText
} from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { replaceCloudformationRefFunctionsWithCfPhysicalIds } from '@utils/cloudformation';
import { getAwsSynchronizedTime } from '@utils/time';
import { hasEssentialContainerHealthCheck } from './container-health';
import set from 'lodash/set';
import type { ResourceOverrides } from '@stacktape/config/shared';

const normalizeAndValidateCapacityProviderStrategyForEcsApi = (input: UpdateServiceCommandInput) => {
  const strategy = (input as any).capacityProviderStrategy;
  if (!Array.isArray(strategy)) {
    return;
  }

  // Allow users to specify CF-like refs in overrides (e.g. { Ref: 'LogicalId' }).
  // Convert them to physical IDs so the ECS API accepts them.
  const withResolvedRefs = replaceCloudformationRefFunctionsWithCfPhysicalIds(
    serialize(strategy),
    stackManager.existingStackResources
  );

  const sanitized = (withResolvedRefs as any[])
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const raw = entry.capacityProvider;
      const capacityProvider = typeof raw === 'string' ? raw.trim() : undefined;
      if (!capacityProvider) return null;
      return { ...entry, capacityProvider };
    })
    .filter(Boolean);

  if (!sanitized.length) {
    // Avoid AWS error: "InvalidParameterException: Capacity Provider Identifier cannot be empty"
    delete (input as any).capacityProviderStrategy;
    return;
  }

  (input as any).capacityProviderStrategy = sanitized;
};

const normalizeAndValidateServiceRegistriesForEcsApi = (input: UpdateServiceCommandInput) => {
  const registries = (input as any).serviceRegistries;
  if (!Array.isArray(registries)) {
    return;
  }

  // Allow users to specify CF-like refs in overrides (e.g. { Ref: 'LogicalId' }).
  // Convert them to physical IDs so the ECS API accepts them.
  const withResolvedRefs = replaceCloudformationRefFunctionsWithCfPhysicalIds(
    serialize(registries),
    stackManager.existingStackResources
  );

  const sanitized = (withResolvedRefs as any[])
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;

      const rawRegistryArn = entry.registryArn;
      const registryArn = typeof rawRegistryArn === 'string' ? rawRegistryArn.trim() : undefined;
      if (!registryArn) return null;

      const rawContainerName = entry.containerName;
      const containerName = typeof rawContainerName === 'string' ? rawContainerName.trim() : undefined;

      const rawContainerPort = entry.containerPort;
      const containerPort =
        typeof rawContainerPort === 'number'
          ? rawContainerPort
          : typeof rawContainerPort === 'string' && rawContainerPort.trim()
            ? Number(rawContainerPort)
            : undefined;

      return {
        ...entry,
        registryArn,
        containerName,
        containerPort: Number.isFinite(containerPort) ? containerPort : undefined
      };
    })
    .filter(Boolean);

  if (!sanitized.length) {
    // Avoid AWS error: "InvalidParameterException: registry arn cannot be blank"
    delete (input as any).serviceRegistries;
    return;
  }

  (input as any).serviceRegistries = sanitized;
};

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

/**
 * Prepares the task definition of a release command for `RegisterTaskDefinition`, with this deploy's image, when the
 * deploy doesn't go through CloudFormation. It returns where the service's tasks run, which is where the command runs.
 */
export const registerReleaseTaskDefinition = async (release: ResolvedReleaseCommand) => {
  const { workload } = release;
  const { ecsService, ecsServiceTaskDefinition } = getDeployedEcsService(workload);
  const resolved = await resolveTaskDefinitionLocally({
    workload,
    calculatedTaskDefinition: getEcsReleaseTaskDefinition({ workload, release }),
    taskDefinitionLogicalName: cfLogicalNames.ecsReleaseTaskDefinition(workload.name),
    logGroupContainerName: (containerName) =>
      containerName === release.containerName ? RELEASE_COMMAND_LOG_NAME : containerName,
    imageContainerNameOf: (containerName) => getReleaseImageContainerName({ release, containerName }),
    currentTaskDefinition: ecsServiceTaskDefinition
  });
  const { taskDefinitionArn } = await awsSdkManager.ecs.registerTaskDefinition({
    cloudformationEcsTaskDefinition: resolved
  });
  return {
    taskDefinitionArn: requireAwsField(taskDefinitionArn, 'taskDefinitionArn'),
    cluster: requireAwsField(ecsService.clusterArn, 'clusterArn'),
    awsvpcConfiguration: ecsService.networkConfiguration?.awsvpcConfiguration,
    capacityProviderStrategy: ecsService.capacityProviderStrategy
  };
};

const resolveTaskDefinitionLocally = async ({
  workload,
  calculatedTaskDefinition: initialTaskDefinition,
  taskDefinitionLogicalName,
  logGroupContainerName = (containerName) => containerName,
  imageContainerNameOf = (containerName) => containerName,
  currentTaskDefinition
}: {
  workload: StpContainerWorkload;
  calculatedTaskDefinition: KnownCloudFormationResource<'AWS::ECS::TaskDefinition'>;
  taskDefinitionLogicalName: string;
  /** The container whose log group a container writes to, when it's not its own. */
  logGroupContainerName?: (containerName: string) => string;
  /** The container whose image a container runs, when it's not its own. */
  imageContainerNameOf?: (containerName: string) => string;
  currentTaskDefinition: TaskDefinition;
}) => {
  let calculatedTaskDefinition = initialTaskDefinition;

  // substitute images
  (calculatedTaskDefinition.Properties.ContainerDefinitions as ContainerDefinition[]).forEach((containerDef) => {
    if (containerDef.Image === NOT_YET_KNOWN_IDENTIFIER) {
      const jobName = getJobName({
        workloadName: workload.name,
        workloadType: workload.configParentResourceType,
        containerName: imageContainerNameOf(containerDef.Name as string)
      });
      const imageUploadInfo = deploymentArtifactManager.getImageUploadInfoForJob({ jobName });
      if (!imageUploadInfo) {
        throw new Error(`The image of \`${jobName}\` was not packaged.`);
      }
      containerDef.Image = imageUploadInfo.imageTagWithUrl;
    }
    // we also substitute log group name with actual name; containers without awslogs (disabled
    // logging) have nothing to substitute
    if (containerDef.LogConfiguration) {
      const options = (containerDef.LogConfiguration as LogConfiguration).Options;
      if (!options) {
        throw new Error(`The log configuration of container \`${valueText(containerDef.Name)}\` has no options.`);
      }
      options['awslogs-group'] = awsResourceNames.containerLogGroup({
        stackName: globalStateManager.targetStack.stackName,
        stpResourceName: workload.name,
        containerName: logGroupContainerName(containerDef.Name as string)
      });
    }
  });

  const temporaryTemplate: CloudFormationTemplate = {
    Resources: { [taskDefinitionLogicalName]: calculatedTaskDefinition }
  };

  // applying template overrides
  for (const fn of getTaskDefinitionTemplateOverrideFns({
    resource: workload,
    hotSwapDeploy: true,
    taskDefinitionLogicalName,
    imageContainerNameOf
  })) {
    await fn(temporaryTemplate);
  }

  calculatedTaskDefinition = temporaryTemplate.Resources[
    taskDefinitionLogicalName
  ] as KnownCloudFormationResource<'AWS::ECS::TaskDefinition'>;

  // applying task definition overrides
  // we have to take overrides from the upmost parent
  const { overrides } = configManager.findResourceInConfig({ nameChain: workload.nameChain[0] })
    .resource as StpResource & { overrides?: ResourceOverrides };
  if (overrides) {
    Object.entries(overrides).forEach(([cfLogicalName, resourceOverrides]) => {
      if (cfLogicalName === taskDefinitionLogicalName) {
        Object.entries(resourceOverrides).forEach(([pathToProp, value]) =>
          set(calculatedTaskDefinition.Properties, pathToProp, value)
        );
      }
    });
  }

  // resolving directives locally
  calculatedTaskDefinition = await configManager.resolveDirectives<
    KnownCloudFormationResource<'AWS::ECS::TaskDefinition'>
  >({
    itemToResolve: calculatedTaskDefinition,
    resolveRuntime: true,
    useLocalResolve: true
  });

  // we need to go through environment variables and transform them to strings.
  // this is because some of the resolved directives could have resolved to i.e number which is not allowed when registering task definition
  (calculatedTaskDefinition.Properties.ContainerDefinitions as ContainerDefinition[]).forEach((containerDef) => {
    (containerDef.Environment as CfKeyValuePair[] | undefined)?.forEach((envVar) => {
      envVar.Value = String(envVar.Value);
    });
  });

  // substituting Cloudformation intrinsic functions for actual values from already deployed task definition
  // these values are taken over from current definition
  calculatedTaskDefinition.Properties = {
    ...calculatedTaskDefinition.Properties,
    ExecutionRoleArn: currentTaskDefinition.executionRoleArn,
    TaskRoleArn: currentTaskDefinition.taskRoleArn,
    Tags: stackManager.getTags()
  };
  return calculatedTaskDefinition;
};

/**
 * A new version that exited right after it started, in a service without a health check: ECS rolls the service back to
 * the version it ran before, whose tasks never stopped. The error names the service and shows how the container ended
 * and its last logs, as a CloudFormation deploy reports a service that fails to start.
 */
const startFailure = async ({
  error,
  workload,
  ecsServiceArn
}: {
  error: NewTaskExitedError;
  workload: StpContainerWorkload;
  ecsServiceArn: string;
}) => {
  const [name = workload.name] = workload.nameChain;
  const { ecs, observability, printer, region } = awsSdkManager;
  const { task } = error;
  const [rollback, details] = await Promise.allSettled([
    ecs.rollBackDeployment({ ecsServiceArn, deploymentId: error.deploymentId }),
    task && printer
      ? inspectFailedTask({ failedTask: task, ecs, observability, region }).then((containers) =>
          formatFailedTask({ failedTask: task, details: containers, printer, region })
        )
      : undefined
  ]);
  return new ExpectedError(
    'STACK',
    serviceStartFailure(name, details.status === 'fulfilled' ? details.value : undefined),
    rollback.status === 'rejected'
      ? `ECS could not roll ${name} back now (${rollback.reason instanceof Error ? rollback.reason.message : String(rollback.reason)}). It rolls it back by itself after more failed starts.`
      : undefined
  );
};

export const getECSHotswapInformation = async ({ workload }: { workload: StpContainerWorkload }) => {
  const {
    ecsServiceArn,
    ecsService: currentEcsService,
    ecsServiceTaskDefinition: currentTaskDefinition
  } = getDeployedEcsService(workload);

  const calculatedTaskDefinition = await resolveTaskDefinitionLocally({
    workload,
    calculatedTaskDefinition: getEcsTaskDefinition(workload),
    taskDefinitionLogicalName: cfLogicalNames.ecsTaskDefinition(workload.name),
    currentTaskDefinition
  });

  await codeSwapResolveRole(calculatedTaskDefinition, workload.name);
  const comparison = structuredClone(calculatedTaskDefinition);
  for (const container of comparison.Properties.ContainerDefinitions as ContainerDefinition[]) {
    const job = getJobName({
      workloadName: workload.name,
      workloadType: workload.configParentResourceType,
      containerName: container.Name as string
    });
    const packaged = packagingManager.getPackagingOutputForJob(job);
    if (
      packaged &&
      codeSwapIntegration.imageMatchesRunningCode(
        job,
        packaged.digest,
        requireAwsField(currentTaskDefinition.taskDefinitionArn, 'taskDefinitionArn')
      )
    ) {
      const current = requireAwsField(currentTaskDefinition.containerDefinitions, 'containerDefinitions').find(
        (item) => item.name === container.Name
      );
      if (current) container.Image = requireAwsField(current.image, 'image');
    }
  }
  const { needsUpdate: imageNeedsUpdate } = compareEcsTaskDefinitions({
    currentTaskDefinition,
    calculatedTaskDefinition: comparison
  });

  const ecsTaskDefinitionNeedsUpdate = imageNeedsUpdate || codeSwapPending(workload.name);
  const ecsServiceNeedsUpdate =
    ecsTaskDefinitionNeedsUpdate || currentEcsService.taskDefinition !== currentTaskDefinition.taskDefinitionArn;

  return {
    ecsServiceArn,
    newCfTaskDefinition: calculatedTaskDefinition,
    workload,
    ecsTaskDefinition: { currentState: currentTaskDefinition, needsUpdate: ecsTaskDefinitionNeedsUpdate },
    ecsService: { currentState: currentEcsService, needsUpdate: ecsServiceNeedsUpdate },
    blueGreen: !!workload.deployment
  };
};

export const updateEcsService = async ({
  workload,
  ecsServiceArn,
  newCfTaskDefinition,
  blueGreen,
  ecsTaskDefinition,
  ecsService,
  parent
}: Awaited<ReturnType<typeof getECSHotswapInformation>> & {
  /** The hotswap update this service's update belongs to. */
  parent?: Activity;
}): Promise<{ finishedWhen?: RollingUpdateFinish }> => {
  if (await codeSwapSwap({ workload, ecsServiceArn, newCfTaskDefinition, blueGreen, ecsTaskDefinition, ecsService }))
    return {};
  await codeSwapResolveRole(newCfTaskDefinition, workload.name);
  const step = (kind: 'REGISTER_ECS_TASK_DEFINITION' | 'UPDATE_ECS_SERVICE', title: string) =>
    operationProgress.start(
      { kind, title, instance: workload.name, label: workload.name, subject: { resource: workload.nameChain[0]! } },
      parent
    );
  // The deployment status poller ignores deployments that started before this time. Reading AWS's clock is a request
  // of its own, so it runs while the task definition is registered.
  const updateStartTime = ecsService.needsUpdate ? getAwsSynchronizedTime() : undefined;
  let { taskDefinitionArn } = ecsTaskDefinition.currentState;
  if (ecsTaskDefinition.needsUpdate) {
    const registerStep = step('REGISTER_ECS_TASK_DEFINITION', 'Registering new task definition');
    try {
      ({ taskDefinitionArn } = await awsSdkManager.ecs.registerTaskDefinition({
        cloudformationEcsTaskDefinition: newCfTaskDefinition
      }));
    } catch (error) {
      registerStep.fail(error);
      throw error;
    }
    registerStep.succeed({ message: 'New task definition registered' });
  }

  if (ecsService.needsUpdate) {
    const updateStep = step('UPDATE_ECS_SERVICE', 'Updating ECS service');
    const clusterName = ecsServiceArn.split('/')[1];
    const { stackName } = globalStateManager.targetStack;
    let finishedWhen: RollingUpdateFinish = 'rollout-completed';
    const statusPoller = new EcsServiceDeploymentStatusPoller({
      ecsServiceArn,
      pollerPrintName: workload.nameChain[0],
      ecs: awsSdkManager.ecs,
      observability: awsSdkManager.observability,
      printer: awsSdkManager.printer,
      region: awsSdkManager.region,
      inspectDeploymentsCreatedAfterDate: await updateStartTime!
    });
    try {
      if (blueGreen) {
        const {
          Properties: { ECSService }
        } = getEcsService({ workload, blueGreen: true }) as ECSBlueGreenService;
        const { deploymentId } = await awsSdkManager.ecs.startCodeDeployUpdate({
          applicationName: awsResourceNames.ecsCodeDeployApp(stackName),
          autoRollbackConfiguration: {
            enabled: true,
            events: ['DEPLOYMENT_FAILURE', 'DEPLOYMENT_STOP_ON_ALARM', 'DEPLOYMENT_STOP_ON_REQUEST']
          },
          deploymentGroupName: awsResourceNames.codeDeployDeploymentGroup({
            stackName,
            stpResourceName: workload.name
          }),
          deploymentConfigName: 'CodeDeployDefault.ECSAllAtOnce',
          revision: {
            revisionType: 'AppSpecContent',
            appSpecContent: {
              content: JSON.stringify({
                Resources: [
                  {
                    TargetService: {
                      Type: 'AWS::ECS::Service',
                      Properties: {
                        TaskDefinition: taskDefinitionArn,
                        LoadBalancerInfo: {
                          ContainerName: (ECSService.LoadBalancers as LoadBalancer[])[0].ContainerName,
                          ContainerPort: (ECSService.LoadBalancers as LoadBalancer[])[0].ContainerPort
                        },
                        PlatformVersion: ECSService.PlatformVersion,
                        NetworkConfiguration:
                          ECSService.NetworkConfiguration &&
                          replaceCloudformationRefFunctionsWithCfPhysicalIds(
                            serialize(ECSService.NetworkConfiguration),
                            stackManager.existingStackResources
                          ),
                        CapacityProviderStrategy:
                          ECSService.CapacityProviderStrategy &&
                          replaceCloudformationRefFunctionsWithCfPhysicalIds(
                            serialize(ECSService.CapacityProviderStrategy),
                            stackManager.existingStackResources
                          )
                      }
                    }
                  }
                ]
              })
            }
          }
        });
        await awsSdkManager.ecs.waitForCodeDeployUpdate({ deploymentId });
      } else {
        const { ServiceRegistries: serviceRegistriesFromTemplate, DeploymentConfiguration } = (
          getEcsService({ workload, blueGreen: false }) as KnownCloudFormationResource<'AWS::ECS::Service'>
        ).Properties;

        const updateServiceInput: UpdateServiceCommandInput = {
          service: ecsServiceArn,
          taskDefinition: taskDefinitionArn,
          cluster: clusterName,
          serviceRegistries: serviceRegistriesFromTemplate
            ? replaceCloudformationRefFunctionsWithCfPhysicalIds(
                serialize(serviceRegistriesFromTemplate),
                stackManager.existingStackResources
              )
            : undefined,
          forceNewDeployment: true
        };

        // The template's deployment configuration with the same overrides CloudFormation applies, so a hotswap rolls
        // out exactly like a CloudFormation deploy, including early success. Overrides are written in CloudFormation
        // casing, so they are applied before the conversion to the SDK's casing.
        const templateProperties: Record<string, any> = { DeploymentConfiguration: serialize(DeploymentConfiguration) };
        // we have to take overrides from the upmost parent
        const { overrides } = configManager.findResourceInConfig({ nameChain: workload.nameChain[0] })
          .resource as StpResource & { overrides?: ResourceOverrides };
        if (overrides) {
          Object.entries(overrides).forEach(([cfLogicalName, resourceOverrides]) => {
            if (cfLogicalName === cfLogicalNames.ecsService(workload.name, blueGreen)) {
              Object.entries(resourceOverrides).forEach(([pathToProp, value]) => {
                if (pathToProp.split('.')[0] === 'DeploymentConfiguration') {
                  applyResourceOverride(templateProperties, pathToProp, value);
                } else {
                  set(updateServiceInput, lowerCaseFirstCharacterOfEveryWord(pathToProp), value);
                }
              });
            }
          });
        }
        if (templateProperties.DeploymentConfiguration) {
          updateServiceInput.deploymentConfiguration = lowerCaseFirstCharacterOfObjectKeys(
            serialize(templateProperties.DeploymentConfiguration)
          );
        }
        normalizeAndValidateCapacityProviderStrategyForEcsApi(updateServiceInput);
        normalizeAndValidateServiceRegistriesForEcsApi(updateServiceInput);
        const { deploymentId } = await awsSdkManager.ecs.startRollingUpdate(updateServiceInput);
        ({ finishedWhen } = await awsSdkManager.ecs
          .waitForRollingUpdate({
            ecsServiceArn,
            deploymentId,
            allowUncheckedDiscovery:
              workload.configParentResourceType === 'web-service' &&
              workload.containers.some(({ events }) =>
                (events ?? []).some(({ type }) => type === 'http-api-gateway')
              ) &&
              !hasEssentialContainerHealthCheck(newCfTaskDefinition.Properties.ContainerDefinitions)
          })
          .catch(async (error: unknown) => {
            throw error instanceof NewTaskExitedError ? await startFailure({ error, workload, ecsServiceArn }) : error;
          }));
      }
    } finally {
      statusPoller.stopPolling();
    }
    updateStep.succeed({
      message: {
        'rollout-completed': 'Service updated (new version running)',
        // The load balancer and API Gateway start routing to the new containers within seconds; no AWS API shows when.
        'new-targets-healthy':
          'New version healthy and registered with the load balancer; traffic moves to it within seconds. Old containers drain in the background',
        'new-instances-discoverable': hasEssentialContainerHealthCheck(
          newCfTaskDefinition.Properties.ContainerDefinitions
        )
          ? "New version healthy and registered with API Gateway's service discovery; traffic moves to it within seconds. Old containers drain in the background"
          : "New task running and registered with API Gateway's service discovery; application health is unchecked. Old containers drain in the background",
        'new-targets-healthy-and-instances-discoverable':
          "New version healthy and registered with the load balancer and API Gateway's service discovery; traffic moves to it within seconds. Old containers drain in the background",
        'new-tasks-healthy': 'New version healthy; old containers drain in the background'
      }[finishedWhen]
    });
    return { finishedWhen };
  }
  return {};
};
