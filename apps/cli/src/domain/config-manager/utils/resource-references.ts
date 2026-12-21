import type { ConfigManager } from '../index';
import type { StpMongoDbAtlasCluster } from '@domain-services/config-manager/resolved-types/mongo-db-atlas-clusters';
import type {
  StpResource,
  StpResourceScopableByConnectToAffectingRole,
  StpResourceScopableByConnectToAffectingSecurityGroup,
  StpResourceType
} from '@domain-services/config-manager/resolved-types/resources';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';
import {
  isResourceTypeExcludedInDevMode,
  isResourceTypeLocallyEmulatable,
  isResourceTypeRemoteOnlyInDevMode
} from '@domain-services/config-manager/dev-mode';

import { getAdmittedLambdaSecurityGroups } from './lambda-security-groups';
import { getPropsOfResourceReferencedInConfig } from './resource-lookup';

/**
 * The workloads that connect to a resource and the security groups its own security group (or access list),
 * `admittingCfLogicalName`, admits for them.
 */
export const getConnectToReferencesForResource = ({
  activeConfig,
  nameChain,
  admittingCfLogicalName
}: {
  activeConfig: ConfigManager;
  nameChain: string | string[];
  admittingCfLogicalName: string;
}): { scopingResource: StpResource; scopingCfLogicalNameOfSecurityGroup?: string }[] => {
  const resourceReferenceableName = typeof nameChain === 'string' ? nameChain : nameChain.join('.');
  const result: { scopingResource: StpResource; scopingCfLogicalNameOfSecurityGroup?: string }[] = [];
  [
    ...activeConfig.allLambdasToUpload,
    ...activeConfig.allContainerWorkloads,
    ...activeConfig.releaseTaskWorkloads,
    ...activeConfig.batchJobs,
    ...activeConfig.agentCoreRuntimes
  ].forEach((scopingResource) => {
    const { name, connectTo, type } = scopingResource;
    if (!connectTo?.includes(resourceReferenceableName)) {
      return;
    }
    // A container that runs on the developer's machine has no security group in the dev stack to admit.
    if (
      activeConfig.deploymentContext.command === 'dev' &&
      isResourceTypeExcludedInDevMode(scopingResource.configParentResourceType)
    ) {
      return;
    }
    // Batch jobs in the dev network use the network's security group, which admits nothing of the stack's.
    if (type === 'batch-job' && activeConfig.batchJobsInDevNetwork) return;
    if (type === 'function') {
      getAdmittedLambdaSecurityGroups({ lambda: scopingResource, activeConfig, admittingCfLogicalName }).forEach(
        (scopingCfLogicalNameOfSecurityGroup) => result.push({ scopingResource, scopingCfLogicalNameOfSecurityGroup })
      );
      return;
    }
    result.push({
      scopingResource,
      scopingCfLogicalNameOfSecurityGroup:
        type === 'batch-job'
          ? cfLogicalNames.batchInstanceDefaultSecurityGroup()
          : cfLogicalNames.workloadSecurityGroup(name)
    });
  });
  // Workloads that share a security group need one ingress rule; EC2 rejects duplicate rules.
  return result.filter(
    (entry, index) =>
      result.findIndex(
        ({ scopingCfLogicalNameOfSecurityGroup }) =>
          scopingCfLogicalNameOfSecurityGroup === entry.scopingCfLogicalNameOfSecurityGroup
      ) === index
  );
};
export const resolveConnectToList = ({
  stpResourceNameOfReferencer,
  stpResourceTypeOfReferencer,
  connectTo,
  checkingDefaults,
  activeConfig
}: {
  stpResourceNameOfReferencer: string;
  stpResourceTypeOfReferencer?: StpResourceType;
  connectTo: string[] | undefined;
  checkingDefaults?: boolean;
  activeConfig: Pick<ConfigManager, 'findResourceInConfig' | 'deploymentContext'>;
}): {
  accessToResourcesRequiringRoleChanges: StpResourceScopableByConnectToAffectingRole[];
  accessToAwsServices: never[];
  accessToResourcesPotentiallyRequiringSecurityGroupCreation: StpResourceScopableByConnectToAffectingSecurityGroup[];
  accessToAtlasMongoClusterResources: StpMongoDbAtlasCluster[];
} => {
  const result: {
    accessToResourcesRequiringRoleChanges: StpResourceScopableByConnectToAffectingRole[];
    accessToAwsServices: never[];
    accessToResourcesPotentiallyRequiringSecurityGroupCreation: StpResourceScopableByConnectToAffectingSecurityGroup[];
    accessToAtlasMongoClusterResources: StpMongoDbAtlasCluster[];
  } = {
    accessToResourcesRequiringRoleChanges: [],
    accessToAwsServices: [],
    accessToResourcesPotentiallyRequiringSecurityGroupCreation: [],
    accessToAtlasMongoClusterResources: []
  };
  (connectTo || []).forEach((referencedName) => {
    const resource = getPropsOfResourceReferencedInConfig<StpResourceType>({
      activeConfig,
      referencedFrom: stpResourceNameOfReferencer,
      stpResourceReference: referencedName
    });

    // A dev stack has no CloudFormation resources for what runs locally (containers, frontends) or is emulated locally
    // (databases, Redis, DynamoDB, OpenSearch). A remote resource is deployed and gets its usual access.
    if (activeConfig.deploymentContext.command === 'dev') {
      if (isResourceTypeExcludedInDevMode(resource.type)) return;
      if (
        (isResourceTypeLocallyEmulatable(resource.type) || isResourceTypeRemoteOnlyInDevMode(resource.type)) &&
        !activeConfig.deploymentContext.remoteResourceNames.has(resource.name)
      ) {
        return;
      }
    }

    const resourceType = resource.type as StpResourceType;
    if (resourceType === 'kafka-cluster') {
      if (
        stpResourceTypeOfReferencer &&
        ![
          'function',
          'durable-workflow',
          'deployment-script',
          'web-service',
          'private-service',
          'worker-service',
          'multi-container-workload',
          'batch-job'
        ].includes(stpResourceTypeOfReferencer)
      ) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_CONNECT_TO_KAFKA_UNSUPPORTED',
          message: `Resource \`${stpResourceNameOfReferencer}\` of type \`${stpResourceTypeOfReferencer}\` cannot connect directly to Kafka.`,
          hints:
            'Use a VPC-capable Lambda function, durable workflow, deployment script, container workload, web/private/worker service, or batch job.'
        });
      }
      result.accessToResourcesRequiringRoleChanges.push(resource as StpResourceScopableByConnectToAffectingRole);
      result.accessToResourcesPotentiallyRequiringSecurityGroupCreation.push(
        resource as StpResourceScopableByConnectToAffectingSecurityGroup
      );
      return;
    }
    if (
      resourceType === 'function' ||
      resourceType === 'durable-workflow' ||
      resourceType === 'multi-container-workload' ||
      resourceType === 'batch-job' ||
      resourceType === 'state-machine' ||
      resourceType === 'event-bus' ||
      resourceType === 'bucket' ||
      resourceType === 'dynamo-db-table' ||
      resourceType === 'user-auth-pool' ||
      resourceType === 'sqs-queue' ||
      resourceType === 'sns-topic' ||
      resourceType === 'open-search-domain' ||
      resourceType === 'kinesis-stream' ||
      resourceType === 'agentcore-runtime' ||
      resourceType === 'agentcore-memory' ||
      resourceType === 'agentcore-gateway' ||
      resourceType === 'agentcore-browser' ||
      resourceType === 'agentcore-code-interpreter' ||
      resourceType === 'websocket-api-gateway' ||
      resourceType === 'appsync-api' ||
      resourceType === 'dsql-database' ||
      resourceType === 'email-sender'
    ) {
      result.accessToResourcesRequiringRoleChanges.push(resource as StpResourceScopableByConnectToAffectingRole);
      return;
    }
    if (resource.type === 'relational-database' || resource.type === 'redis') {
      result.accessToResourcesPotentiallyRequiringSecurityGroupCreation.push(resource);
      return;
    }
    if (resource.type === 'mongo-db-atlas-cluster') {
      result.accessToAtlasMongoClusterResources.push(resource);
      return;
    }
    if (resource.type === 'hosting-bucket') {
      // A hosting bucket is a higher-level website resource. IAM access is scoped
      // to its nested S3 bucket while environment variables remain named after
      // the parent resource referenced by the user.
      result.accessToResourcesRequiringRoleChanges.push(resource._nestedResources.bucket);
      return;
    }
    if (resource.type === 'efs-filesystem') {
      // EFS access happens through an explicit volume mount, which owns the IAM
      // and network wiring. connectTo only exposes the filesystem ID and ARN.
      return;
    }
    if (resource.type === 'upstash-redis') {
      // we do not need to do any changes to role or security groups when targeting these resources
      // these resources still can be targeted by "connectTo" for the sake of injecting env variables
      return;
    }
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_CONNECT_TO_RESOURCE_TYPE_UNSUPPORTED',
      message: `${checkingDefaults ? 'Default configuration' : `Resource \`${stpResourceNameOfReferencer}\``} uses \`connectTo\` with resource \`${resource.name}\` of type \`${resource.type}\`, which cannot be scoped by \`connectTo\`.`
    });
  });
  return result;
};
