import { stageConsoleUrl } from 'src/config/params';
import type { KnownCloudFormationResourceType } from '@stacktape/cloudformation/resource';
import type { StackInfoMapResource } from '@domain-services/stack-info/types';
import type { HelperLambdaName } from '@config';
import type { BudgetInfo } from '@domain-services/budget-manager/types';
import type { EnrichedStackResourceInfo, StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import type { OutputValue, StackInfoMap, StacktapeResourceOutput } from '@domain-services/stack-info/types';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type {
  ResolvedRemoteTarget,
  StacktapeResourceReferenceableParam,
  StpResourceType,
  TunnelTargetInfo
} from '@domain-services/config-manager/resolved-types/resources';
import type { ResourceDifference, TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { HELPER_LAMBDA_NAMES } from '@config';
import { stpErrors } from '@errors';
import { deployedResourceNotFoundError } from './errors';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import { injectedParameterEnvVarName } from '@stacktape/naming/injected-parameter-names';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { traverseResourcesInMap } from '@utils/stack-info-map';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { memoizeGetters } from '@utils/memoize-getters';
import { valueAtPath } from '@utils/misc';
import { locallyResolveSensitiveValues } from '@utils/stack-info-map-sensitive-values';
import { capitalCase } from 'change-case';
import get from 'lodash/get';
import {
  getTriggerOfUnchangedDeploymentScript,
  isCodeOnlyFunctionChange,
  isCodeOnlyWorkflowVersionChange,
  isContentOnlyLayerChange,
  isImageOnlyTaskDefinitionChange,
  isOnlyBlueGreenOrderChange,
  isOnlyReleaseCommandRunChange
} from './hotswap-utils';
import { getResourceInfoLines, getResourceTypeSpecificInfoLines } from './printing-utils';
import { sharedLayerNumberOf } from '@domain-services/deployment-artifact-manager/shared-layers';
import { isDeployedRedisResourceType } from './redis-resource-type';
import { valueText } from '@utils/misc';

@memoizeGetters
class DeployedStackOverviewManager {
  #stackResources: EnrichedStackResourceInfo[] = [];
  stackInfoMap: StackInfoMap;

  init = async ({
    stackDetails,
    stackResources,
    budgetInfo
  }: {
    /** Undefined when the stack does not exist yet. */
    stackDetails: StackDetails | undefined;
    stackResources: EnrichedStackResourceInfo[];
    budgetInfo?: BudgetInfo;
  }) => {
    this.#stackResources = stackResources;
    if (stackDetails?.stackOutput?.[outputNames.stackInfoMap()]) {
      this.stackInfoMap = await this.#getStackInfoMapOfDeployedStack({ stackDetails, budgetInfo });
    }
  };

  refreshStackInfoMap = async ({
    stackDetails,
    stackResources,
    budgetInfo
  }: {
    stackDetails: StackDetails;
    stackResources: EnrichedStackResourceInfo[];
    budgetInfo?: BudgetInfo;
  }) => {
    this.stackInfoMap = await this.#getStackInfoMapOfDeployedStack({ stackDetails, budgetInfo });
    this.#stackResources = stackResources;
  };

  get deployedWorkloadsWithEcsTaskDefinition() {
    const workloads: { nameChain: string[]; stpResourceName: string; resource: StackInfoMapResource }[] = [];
    traverseResourcesInMap({
      stackInfoMapResources: this.stackInfoMap.resources,
      applyFn: ({ nameChain, resource, stpResourceName }) => {
        if (resource.resourceType === 'multi-container-workload') {
          workloads.push({ nameChain, resource: resource as StackInfoMapResource, stpResourceName });
        }
      }
    });
    return workloads;
  }

  get deployedFunctions() {
    const workloads: { nameChain: string[]; stpResourceName: string; resource: StackInfoMapResource }[] = [];
    traverseResourcesInMap({
      stackInfoMapResources: this.stackInfoMap.resources,
      applyFn: ({ nameChain, resource, stpResourceName }) => {
        if (resource.resourceType === 'function' || resource.resourceType === 'durable-workflow') {
          workloads.push({ nameChain, resource: resource as StackInfoMapResource, stpResourceName });
        }
      }
    });
    return workloads;
  }

  // getDeployedStpResourceInfo
  getStpResource = ({ nameChain }: { nameChain: string[] | string }) => {
    const chain = typeof nameChain === 'string' ? nameChain.split('.') : nameChain;
    return get(this.stackInfoMap?.resources, chain.join('._nestedResources.'));
  };

  // getReferencableParameterOfDeployedStpResource
  getStpResourceReferenceableParameter = ({
    nameChain,
    referencableParamName
  }: {
    nameChain: string[] | string;
    referencableParamName: StacktapeResourceReferenceableParam;
  }) => {
    return this.getStpResource({ nameChain })?.referencableParams[referencableParamName]?.value;
  };

  /** Track locally-injected resource names (not actually deployed to AWS) */
  #locallyInjectedResources = new Set<string>();

  /**
   * Inject local workload info into stackInfoMap for dev mode.
   * This allows $ResourceParam directives to resolve URLs for locally-running workloads.
   *
   * @param localWorkloads - Array of workload info to inject
   * @param options - Options object
   * @param options.markAsLocallyInjected - If false, the workload won't be marked as locally injected,
   *   meaning it can still assume its IAM role. This is used when the dev stack creates
   *   IAM roles for container workloads even though they run locally. Defaults to true.
   */
  injectLocalWorkloadInfo = (
    localWorkloads: { name: string; resourceType: string; params: Record<string, string> }[],
    { markAsLocallyInjected = true }: { markAsLocallyInjected?: boolean } = {}
  ) => {
    if (!this.stackInfoMap) {
      this.stackInfoMap = { resources: {}, metadata: {} } as StackInfoMap;
    }
    for (const workload of localWorkloads) {
      const referencableParams = Object.fromEntries(
        Object.entries(workload.params).map(([name, value]) => [name, { value }])
      );
      this.stackInfoMap.resources[workload.name] = {
        resourceType: workload.resourceType,
        referencableParams
      } as StackInfoMapResource;
      if (markAsLocallyInjected) {
        this.#locallyInjectedResources.add(workload.name);
      }
    }
  };

  /** Check if a resource was locally injected (not deployed to AWS) */
  isLocallyInjectedResource = (name: string): boolean => {
    return this.#locallyInjectedResources.has(name);
  };

  /**
   * Inject local resource (database) info into stackInfoMap for dev mode.
   * This allows hooks with connectTo to resolve local database connection strings.
   */
  injectLocalResourceInfo = (
    localResources: { name: string; resourceType: string; referencableParams: Record<string, string> }[]
  ) => {
    if (!this.stackInfoMap) {
      this.stackInfoMap = { resources: {}, metadata: {} } as StackInfoMap;
    }
    for (const resource of localResources) {
      const referencableParams: Record<string, { value: string }> = {};
      for (const [key, value] of Object.entries(resource.referencableParams)) {
        referencableParams[key] = { value };
      }
      this.stackInfoMap.resources[resource.name] = {
        resourceType: resource.resourceType,
        referencableParams
      } as StackInfoMapResource;
      this.#locallyInjectedResources.add(resource.name);
    }
  };

  #getStackInfoMapOfDeployedStack = async ({
    stackDetails,
    budgetInfo
  }: {
    stackDetails: StackDetails;
    budgetInfo?: BudgetInfo;
  }) => {
    const stackData: StackInfoMap = JSON.parse(stackDetails.stackOutput[outputNames.stackInfoMap()]);
    // Without a time (a stack never updated has no update time) the value is an invalid date, which JSON writes as null.
    const toDate = (time: Date | undefined) => new Date(time ?? Number.NaN);
    await this.#resolveSensitiveParametersLocally(stackData);
    return {
      ...stackData,
      metadata: {
        [stackMetadataNames.name()]: { showDuringPrint: true, value: stackDetails.StackName },
        [stackMetadataNames.createdTime()]: { showDuringPrint: false, value: toDate(stackDetails.CreationTime) },
        [stackMetadataNames.lastUpdatedTime()]: {
          showDuringPrint: false,
          value: toDate(stackDetails.LastUpdatedTime)
        },
        ...(budgetInfo?.actualSpend
          ? {
              [stackMetadataNames.monthToDateSpend()]: {
                showDuringPrint: true,
                value: `${budgetInfo.actualSpend.Amount} (${budgetInfo.actualSpend.Unit})`
              }
            }
          : {}),
        ...(budgetInfo?.forecastedSpend
          ? {
              [stackMetadataNames.monthForecastedSpend()]: {
                showDuringPrint: false,
                value: `${budgetInfo.forecastedSpend.Amount}(${budgetInfo.forecastedSpend.Unit})`
              }
            }
          : {}),
        ...stackData.metadata
      }
    } as StackInfoMap;
  };

  // resolution and substitution of sensitive parameters happens in place on passed stackInfoMap
  #resolveSensitiveParametersLocally = async (stackInfoMap: StackInfoMap) => {
    const targets: { name: string; param: { value: OutputValue } }[] = [];
    traverseResourcesInMap<StackInfoMap>({
      stackInfoMapResources: stackInfoMap.resources,
      applyFn: ({ resource }) => {
        for (const param of Object.values(resource.referencableParams ?? {})) {
          if (param?.ssmParameterName) targets.push({ name: param.ssmParameterName, param });
        }
      }
    });
    if (!targets.length) return;
    const values = await locallyResolveSensitiveValues(targets.map(({ name }) => name));
    for (const { name, param } of targets) param.value = values.get(name)!;
  };

  /**
   * Why this deployment cannot update the changed code directly, or `undefined` when it can. Call it after the new
   * template is fully resolved, otherwise the diff is incomplete.
   */
  findReasonForFullDeployment = ({
    cfTemplateDiff,
    builtImageRepositoryUrl
  }: {
    cfTemplateDiff: TemplateDiff;
    /** Images from this repository were built by Stacktape. */
    builtImageRepositoryUrl: string;
  }): string | undefined => {
    for (const [section, difference] of Object.entries({
      'the template description': cfTemplateDiff.description,
      'the template transform': cfTemplateDiff.transform,
      'the template format version': cfTemplateDiff.awsTemplateFormatVersion
    })) {
      if (difference?.isDifferent) return `${section} changed`;
    }
    for (const sectionDiff of [
      cfTemplateDiff.conditions,
      cfTemplateDiff.mappings,
      cfTemplateDiff.outputs,
      cfTemplateDiff.parameters,
      cfTemplateDiff.metadata,
      cfTemplateDiff.unknown
    ]) {
      const changedName = Object.keys(sectionDiff?.changes ?? {}).find(
        (logicalId) => logicalId !== outputNames.deploymentVersion()
      );
      if (changedName) return `${changedName} changed`;
    }
    for (const [cfLogicalName, change] of Object.entries(cfTemplateDiff.resources.changes)) {
      const reason = this.#getReasonForFullDeployment({ cfLogicalName, change, builtImageRepositoryUrl });
      if (reason) {
        tuiManager.debug(`Full deployment needed for ${cfLogicalName}: ${JSON.stringify(change, null, 2)}`);
        return reason;
      }
    }
    return undefined;
  };

  /** Whether the new template differs from the deployed one in anything but the deployment version output. */
  hasTemplateChanges = (cfTemplateDiff: TemplateDiff) =>
    Object.keys(cfTemplateDiff.resources.changes).length > 0 ||
    [
      cfTemplateDiff.conditions,
      cfTemplateDiff.mappings,
      cfTemplateDiff.outputs,
      cfTemplateDiff.parameters,
      cfTemplateDiff.metadata,
      cfTemplateDiff.unknown
    ].some((section) => Object.keys(section?.changes ?? {}).some((name) => name !== outputNames.deploymentVersion())) ||
    [cfTemplateDiff.description, cfTemplateDiff.transform, cfTemplateDiff.awsTemplateFormatVersion].some(
      (difference) => difference?.isDifferent
    );

  #getReasonForFullDeployment = ({
    cfLogicalName,
    change,
    builtImageRepositoryUrl
  }: {
    cfLogicalName: string;
    change: ResourceDifference;
    builtImageRepositoryUrl: string;
  }): string | undefined => {
    if (change.isAddition) return `${cfLogicalName} is new`;
    if (change.isRemoval) return `${cfLogicalName} is removed`;
    const changed = `${cfLogicalName} changed`;
    if (change.resourceTypeChanged) return changed;
    if (isOnlyBlueGreenOrderChange(change)) return undefined;
    const isPartOf = (workloads: { resource: StackInfoMapResource }[]) =>
      workloads.some(({ resource }) => cfLogicalName in resource.cloudformationChildResources);
    switch (change.resourceType as KnownCloudFormationResourceType) {
      case 'AWS::ECS::TaskDefinition':
        return isPartOf(this.deployedWorkloadsWithEcsTaskDefinition) &&
          isImageOnlyTaskDefinitionChange(change, (image) => image.startsWith(`${builtImageRepositoryUrl}:`))
          ? undefined
          : changed;
      case 'AWS::Lambda::Function':
        return isPartOf(this.deployedFunctions) && isCodeOnlyFunctionChange(change) ? undefined : changed;
      case 'AWS::Lambda::LayerVersion':
        // The functions that use a shared chunk layer are given its new version directly, like their own code.
        return sharedLayerNumberOf(cfLogicalName) !== undefined && isContentOnlyLayerChange(change)
          ? undefined
          : changed;
      case 'AWS::CloudFormation::CustomResource': {
        // A fast deployment runs a due release command itself.
        if (isOnlyReleaseCommandRunChange(change)) return undefined;
        const publishedFunction = valueAtPath(
          change.newValue,
          'Properties',
          'publishLambdaVersion',
          'functionName',
          'Ref'
        );
        // A `Ref` names a logical ID, which is always a string.
        if (typeof publishedFunction === 'string' && publishedFunction) {
          const isWorkflow = this.deployedFunctions.some(
            ({ resource }) =>
              resource.resourceType === 'durable-workflow' && cfLogicalName in resource.cloudformationChildResources
          );
          return isWorkflow && isCodeOnlyWorkflowVersionChange(change)
            ? undefined
            : `${publishedFunction} is invoked through an alias`;
        }
        const scriptTrigger = getTriggerOfUnchangedDeploymentScript(change);
        if (!scriptTrigger) return changed;
        return scriptTrigger === 'after:deploy'
          ? `deployment script ${cfLogicalName} runs after every deployment`
          : undefined;
      }
      default:
        return changed;
    }
  };

  getStackMetadata = (propertyName: string): OutputValue | Date | undefined => {
    return this.stackInfoMap?.metadata[propertyName]?.value;
  };

  resolveBastionInstanceInfo = (bastionStpName?: string) => {
    const bastionResourceStpName =
      bastionStpName ||
      Object.entries(this.stackInfoMap?.resources || {}).find(([, { resourceType }]) => {
        return resourceType === 'bastion';
      })?.[0];
    if (!bastionResourceStpName) {
      throw stpErrors.e97(null);
    }
    const deployedStpResource = this.getStpResource({ nameChain: [bastionResourceStpName] });
    if (!deployedStpResource || deployedStpResource.resourceType !== 'bastion') {
      throw stpErrors.e6({
        resourceName: bastionResourceStpName,
        resourceType: 'bastion',
        stackName: globalStateManager.targetStack.stackName
      });
    }
    const bastionInstanceId = this.#stackResources
      .find(
        ({ LogicalResourceId }) =>
          LogicalResourceId === cfLogicalNames.bastionEc2AutoscalingGroup(bastionResourceStpName)
      )
      ?.asgDetail?.Instances?.sort(
        (instance1, instance2) => Number(instance2.LaunchTemplate?.Version) - Number(instance1.LaunchTemplate?.Version)
      )[0]?.InstanceId;
    if (!bastionInstanceId) {
      throw new Error(
        `Bastion ${bastionResourceStpName} has no running instance in stack ${globalStateManager.targetStack.stackName}.`
      );
    }
    return { bastionInstanceId, bastionResourceStpName };
  };

  resolveBastionTunnelsForTarget = (targetInfo: TunnelTargetInfo) => {
    const allPortForwardingTargets: ResolvedRemoteTarget[] = [];
    const targetResource = this.getStpResource({ nameChain: [targetInfo.targetStpName] });

    const { bastionInstanceId } = this.resolveBastionInstanceInfo(targetInfo.bastionStpName);
    const paramValue = (name: StacktapeResourceReferenceableParam) => {
      const param = targetResource?.referencableParams[name];
      if (!param) throw new Error(`Resource ${targetInfo.targetStpName} has no ${name} in its deployed stack info.`);
      return param.value;
    };
    if (
      targetResource?.resourceType === 'relational-database' ||
      isDeployedRedisResourceType(targetResource?.resourceType ?? '')
    ) {
      allPortForwardingTargets.push({
        bastionInstanceId,
        remoteHost: valueText(paramValue('host')),
        remotePort: Number(paramValue('port')),
        label: 'primary',
        targetStpName: targetInfo.targetStpName,
        additionalStringToSubstitute: valueText(paramValue('connectionString')),
        affectedReferencableParams: ['host', 'port', 'connectionString', 'jdbcConnectionString']
      });
      if (targetResource.referencableParams.readerHost) {
        allPortForwardingTargets.push({
          bastionInstanceId,
          remoteHost: valueText(targetResource.referencableParams.readerHost.value),
          // Node-based caches serve readers on the primary port; serverless Redis serves them on its own port.
          remotePort: Number(
            targetResource.referencableParams.readerPort
              ? targetResource.referencableParams.readerPort.value
              : paramValue('port')
          ),
          label: 'reader',
          targetStpName: targetInfo.targetStpName,
          additionalStringToSubstitute: valueText(paramValue('readerConnectionString')),
          affectedReferencableParams: [
            'readerHost',
            'readerPort',
            'readerConnectionString',
            'readerJdbcConnectionString'
          ]
        });
      }
    }
    if (targetResource?.resourceType === 'relational-database') {
      if (targetResource.referencableParams.readReplicaHosts) {
        valueText(targetResource.referencableParams.readReplicaHosts.value)
          .split(',')
          .forEach((replicaHost, index) => {
            allPortForwardingTargets.push({
              bastionInstanceId,
              remoteHost: replicaHost,
              remotePort: Number(paramValue('port')),
              targetStpName: targetInfo.targetStpName,
              label: `replica-${index}`,
              affectedReferencableParams: [
                'readReplicaConnectionStrings',
                'readReplicaHosts',
                'readReplicaJdbcConnectionStrings',
                `readReplica${index}Port`
              ]
            });
          });
      }
    }
    if (targetResource?.resourceType === 'mongo-db-atlas-cluster') {
      const [host, port] = valueText(paramValue('connectionString')).split('/')[2].split(':');
      allPortForwardingTargets.push({
        bastionInstanceId,
        remoteHost: host,
        remotePort: Number(port) || 27017,
        label: 'primary',
        targetStpName: targetInfo.targetStpName,
        additionalStringToSubstitute: `${valueText(paramValue('connectionString'))}:27017`,
        affectedReferencableParams: ['connectionString']
      });
    }
    if (
      targetResource?.resourceType === 'private-service' ||
      targetResource?.resourceType === 'application-load-balancer'
    ) {
      const host = valueText(paramValue('domain'));
      const allExposedPorts = new Set(
        ((targetResource.outputs || {}) as StacktapeResourceOutput<'application-load-balancer'>).integrations.map(
          ({ listenerPort }) => listenerPort
        )
      );
      allExposedPorts.forEach((portNum) => {
        allPortForwardingTargets.push({
          bastionInstanceId,
          remoteHost: host,
          remotePort: Number(portNum),
          label: `port-${portNum}`,
          targetStpName: targetInfo.targetStpName,
          affectedReferencableParams: ['domain', 'url', `port${portNum}`]
        });
      });
    }
    return allPortForwardingTargets;
  };

  locallyResolveEnvVariablesFromConnectTo = (connectTo: string[]): Record<string, any> => {
    const envVars: Record<string, any> = {};
    (connectTo || []).forEach((stpResourceName) => {
      const deployedResourceInfo = this.getStpResource({ nameChain: [stpResourceName] });
      // console.log(JSON.stringify(deployedResourceInfo, null, 2));
      if (deployedResourceInfo) {
        Object.entries(deployedResourceInfo.referencableParams || {}).forEach(([paramName, param]) => {
          if (param) envVars[injectedParameterEnvVarName(stpResourceName, paramName)] = param.value;
        });
      }
    });
    return { ...envVars, ...this.getLocalDynamoDbEndpointEnvVars(connectTo) };
  };

  /**
   * The AWS SDK's DynamoDB endpoint for a dev-mode workload or script whose `connectTo` names tables that run in
   * DynamoDB Local, as deployed dev functions get it: unchanged SDK code then reaches the local tables. All local tables
   * of a session share one DynamoDB Local, so one endpoint serves them. A workload that also connects to a deployed
   * table gets none, because one endpoint cannot serve both; its code passes `STP_<TABLE>_ENDPOINT` to the client of
   * the local tables instead.
   */
  getLocalDynamoDbEndpointEnvVars = (connectTo: string[]): Record<string, string> => {
    const tables = (connectTo || []).filter((name) =>
      ['dynamodb', 'dynamo-db-table'].includes(this.getStpResource({ nameChain: [name] })?.resourceType)
    );
    const localTables = tables.filter((name) => this.#locallyInjectedResources.has(name));
    if (!localTables.length || localTables.length !== tables.length) return {};
    const endpoint = this.getStpResource({ nameChain: [localTables[0]] })?.referencableParams?.endpoint?.value;
    return typeof endpoint === 'string' ? { AWS_ENDPOINT_URL_DYNAMODB: endpoint } : {};
  };

  getIamRoleNameOfDeployedResource = (nameChain: string[] | string) => {
    const {
      targetStack: { stackName },
      region
    } = globalStateManager;
    const nameChainSplit = typeof nameChain === 'string' ? nameChain.split('.') : nameChain;
    const resource = this.getStpResource({ nameChain });
    if (!resource) {
      throw deployedResourceNotFoundError({ resourceName: nameChainSplit.join('.'), stackName });
    }
    const parentResource = this.getStpResource({
      nameChain: nameChainSplit[0]
    });

    if (resource.resourceType === 'function') {
      return awsResourceNames.lambdaRole(
        stackName,
        region,
        getStpNameForResource({
          nameChain: nameChainSplit,
          parentResourceType: parentResource.resourceType as StpResourceType
        }),
        parentResource.resourceType as StpLambdaFunction['configParentResourceType']
      );
    }
    if (resource.resourceType === 'batch-job') {
      return awsResourceNames.batchJobRole(stackName, region, getStpNameForResource({ nameChain: nameChainSplit }));
    }
    if (
      resource.resourceType === 'worker-service' ||
      resource.resourceType === 'web-service' ||
      resource.resourceType === 'private-service' ||
      resource.resourceType === 'multi-container-workload'
    ) {
      return awsResourceNames.containerWorkloadRole(
        stackName,
        region,
        getStpNameForResource({ nameChain: nameChainSplit })
      );
    }
    if (resource.resourceType === 'nextjs-web') {
      return awsResourceNames.lambdaRole(
        stackName,
        region,
        getStpNameForResource({
          nameChain: [...nameChainSplit, 'serverFunction'],
          parentResourceType: parentResource.resourceType as StpResourceType
        }),
        parentResource.resourceType as StpLambdaFunction['configParentResourceType']
      );
    }
    if (
      resource.resourceType === 'astro-web' ||
      resource.resourceType === 'nuxt-web' ||
      resource.resourceType === 'sveltekit-web' ||
      resource.resourceType === 'solidstart-web' ||
      resource.resourceType === 'tanstack-web' ||
      resource.resourceType === 'remix-web'
    ) {
      return awsResourceNames.lambdaRole(
        stackName,
        region,
        getStpNameForResource({
          nameChain: [...nameChainSplit, 'serverFunction'],
          parentResourceType: parentResource.resourceType as StpResourceType
        }),
        parentResource.resourceType as StpLambdaFunction['configParentResourceType']
      );
    }
    throw stpErrors.e122({
      stpResourceName: nameChainSplit.join('.'),
      stpResourceType: resource.resourceType as StpResourceType
    });
  };

  printResourceInfo = (nameChain: string[]) => {
    const { links, referencableParams, resourceType, outputs } = this.getStpResource({
      nameChain
    });
    tuiManager.info(
      getResourceInfoLines({
        nameChain,
        resourceType,
        links,
        referencableParams,
        outputs,
        showSensitiveValues: false
      }).lines.join('\n')
    );
  };

  printShortStackInfo = () => {
    if (tuiManager.enabled) return;
    const { resources } = this.stackInfoMap;
    const linesToPrint = [`Deployment complete. Stage: ${globalStateManager.targetStack.stage}. Overview:\n`];

    for (const resourceName in resources) {
      const resource = resources[resourceName];
      if (
        [
          'http-api-gateway',
          'websocket-api-gateway',
          'bucket',
          'application-load-balancer',
          'network-load-balancer',
          'web-service',
          'hosting-bucket',
          'function',
          'nextjs-web',
          'astro-web',
          'nuxt-web',
          'sveltekit-web',
          'solidstart-web',
          'tanstack-web',
          'remix-web'
        ].includes(resource.resourceType)
      ) {
        const urlParams = [
          resource.referencableParams.cdnCustomDomainUrls,
          resource.referencableParams.cdnUrl,
          resource.referencableParams.customDomainUrls,
          resource.referencableParams.url
        ];
        const url = urlParams.filter(Boolean)[0]?.value;
        const domainParams = [
          resource.referencableParams.cdnCustomDomains,
          resource.referencableParams.cdnDomain,
          resource.referencableParams.customDomains,
          resource.referencableParams.domain
        ];
        const domain = domainParams.filter(Boolean)[0]?.value;
        if (url) {
          linesToPrint.push(
            `  ${tuiManager.makeBold(resourceName)} URL: ${tuiManager.colorize('green', valueText(url))}`
          );
          linesToPrint.push(...getResourceTypeSpecificInfoLines(resource));
        } else if (domain) {
          linesToPrint.push(
            `  ${tuiManager.makeBold(resourceName)} Domain: ${tuiManager.colorize('green', valueText(domain))}`
          );
        }
        const canonicalDomainParams = [
          resource.referencableParams.cdnCanonicalDomain,
          resource.referencableParams.canonicalDomain
        ];
        const canonicalDomain = canonicalDomainParams.filter((param) => param?.showDuringPrint)[0]?.value;
        if (canonicalDomain) {
          linesToPrint.push(
            `  ${tuiManager.makeBold(resourceName)} Canonical Domain: ${tuiManager.colorize('green', valueText(canonicalDomain))}`
          );
        }
      }
    }
    // /projects/posts-api-starter/dev2/overview
    linesToPrint.push(`\nMore details: ${tuiManager.makeBold(stageConsoleUrl(globalStateManager.targetStack))}\n`);
    tuiManager.info(linesToPrint.join('\n'));
  };

  /**
   * Get resource links for TUI summary display
   */
  getResourceLinks = (): { label: string; url: string }[] => {
    const { resources } = this.stackInfoMap;
    const links: { label: string; url: string }[] = [];

    for (const resourceName in resources) {
      const resource = resources[resourceName];
      if (
        [
          'http-api-gateway',
          'websocket-api-gateway',
          'bucket',
          'application-load-balancer',
          'network-load-balancer',
          'web-service',
          'hosting-bucket',
          'function',
          'nextjs-web',
          'astro-web',
          'nuxt-web',
          'sveltekit-web',
          'solidstart-web',
          'tanstack-web',
          'remix-web'
        ].includes(resource.resourceType)
      ) {
        const urlParams = [
          resource.referencableParams.cdnCustomDomainUrls,
          resource.referencableParams.cdnUrl,
          resource.referencableParams.customDomainUrls,
          resource.referencableParams.url
        ];
        const url = urlParams.filter(Boolean)[0]?.value;
        if (url) {
          links.push({ label: `${resourceName} URL`, url: valueText(url) });
        }
      }
    }

    return links;
  };

  printEntireStackInfo = () => {
    const {
      resources,
      customOutputs,
      metadata: { name: metaStackName, createdTime: metaCreated, lastUpdatedTime: metaLastUpdated, ...restMeta }
    } = this.stackInfoMap;

    const linesToPrint = [
      'Stack overview:',
      `${tuiManager.colorize('yellow', 'Stack name')}: ${valueText(metaStackName.value)}`,
      `${tuiManager.colorize('yellow', 'Created time')}: ${metaCreated.value instanceof Date ? metaCreated.value.toLocaleString() : valueText(metaCreated.value)}`,
      `${tuiManager.colorize('yellow', 'Last updated time')}: ${metaLastUpdated.value instanceof Date ? metaLastUpdated.value.toLocaleString() : valueText(metaLastUpdated.value)}.`
    ];
    let containsSensitiveValues = false;
    Object.entries(restMeta)
      .filter(([, { showDuringPrint }]) => showDuringPrint)
      .forEach(([metaName, { value }]) => {
        linesToPrint.push(`${tuiManager.colorize('yellow', capitalCase(metaName))}: ${valueText(value)}`);
      });

    const filteredResourcesToPrint = Object.entries(resources)
      // filter out shared global outputs and links
      .filter(([stpResourceName, { outputs }]) => {
        return (
          stpResourceName !== PARENT_IDENTIFIER_SHARED_GLOBAL &&
          !HELPER_LAMBDA_NAMES.includes(stpResourceName as HelperLambdaName) &&
          // A workflow Stacktape added for a feature is not one of the user's resources.
          !(outputs as { stacktapeFeature?: unknown } | undefined)?.stacktapeFeature
        );
      })
      // filter out all resources which do not contain any links or referencable params which we want to show
      .filter(
        ([, { links, referencableParams }]) =>
          Object.keys(links).length ||
          Object.entries(referencableParams).filter(([, param]) => param?.showDuringPrint).length
      )
      .map(([stpResourceName, resource]) => ({ nameChain: [stpResourceName], ...resource }));

    filteredResourcesToPrint.forEach(({ nameChain, links, referencableParams, resourceType, outputs }) => {
      const { lines, containsSensitiveValues: sensVals } = getResourceInfoLines({
        nameChain,
        resourceType,
        links,
        referencableParams,
        outputs,
        showSensitiveValues: false
      });
      containsSensitiveValues = sensVals || containsSensitiveValues;
      linesToPrint.push(...lines);
    });
    // dealing with user defined outputs
    const userDefinedOutputs = Object.entries(customOutputs);
    if (userDefinedOutputs.length) {
      linesToPrint.push(tuiManager.colorize('magenta', 'Custom outputs'));
      userDefinedOutputs.forEach(([descriptiveName, value], index, arr) =>
        linesToPrint.push(
          `  ${arr.length - 1 === index ? '└' : '├'} ${tuiManager.colorize('green', `${descriptiveName}`)}: ${valueText(value)}`
        )
      );
    }
    tuiManager.info(linesToPrint.join('\n'));
    return { containsSensitiveValues };
  };
}

export const deployedStackOverviewManager = compose(
  skipInitIfInitialized,
  cancelablePublicMethods
)(new DeployedStackOverviewManager());
