import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { valueAtPath } from '@utils/misc';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const getNumberOrUndefined = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
};

const getArrayLength = (value: unknown) => (Array.isArray(value) ? value.length : undefined);

const getStringValue = (value: unknown) => (typeof value === 'string' ? value : undefined);

const getInstanceSizeBonusSeconds = (instanceClass: unknown) => {
  if (!instanceClass || typeof instanceClass !== 'string') return 0;
  const size = instanceClass.split('.').pop() || '';
  if (size === 'micro' || size === 'nano' || size === 'small') return 0;
  if (size === 'medium') return 30;
  if (size === 'large') return 60;
  if (size === 'xlarge') return 120;
  if (size === '2xlarge') return 180;
  if (size === '4xlarge') return 240;
  if (size === '8xlarge') return 360;
  if (size === '12xlarge' || size === '16xlarge' || size === '24xlarge') return 480;
  return 60;
};

const getDeregistrationDelaySeconds = (attributes: unknown) => {
  if (!Array.isArray(attributes)) return 0;
  const value = valueAtPath(
    attributes.find((attr: unknown) => valueAtPath(attr, 'Key') === 'deregistration_delay.timeout_seconds'),
    'Value'
  );
  return getNumberOrUndefined(value) || 0;
};

const optimisticStabilizationTypes = new Set([
  'AWS::EC2::Instance',
  'AWS::ECS::Service',
  'AWS::AutoScaling::AutoScalingGroup',
  'AWS::ElasticLoadBalancingV2::LoadBalancer',
  'AWS::ElasticLoadBalancingV2::TargetGroup',
  'AWS::Lambda::Function',
  'AWS::ApiGatewayV2::Stage',
  'AWS::ECS::TaskDefinition',
  'AWS::ECS::Cluster',
  'AWS::EC2::NatGateway',
  'AWS::EC2::VPCEndpoint'
]);

const getOptimisticStabilizationRatio = (resourceType?: string) => {
  if (!resourceType) return 1;
  return optimisticStabilizationTypes.has(resourceType) ? 0.7 : 1;
};

type EstimatedAction = 'create' | 'update' | 'delete' | 'rollback';
type Estimator = (input: { resourceProps?: unknown; oldResourceProps?: unknown; action: EstimatedAction }) => number;

/**
 * The seconds a create, an update and a delete usually take. A rollback undoes a change, which takes about as long as
 * a delete.
 */
const takes =
  (create: number, update: number, remove: number): Estimator =>
  ({ action }) =>
    action === 'create' ? create : action === 'update' ? update : remove;

/**
 * How long CloudFormation usually takes for one resource, from its first IN_PROGRESS event to its COMPLETE event.
 *
 * The numbers are the 75th percentile of 61,762 resource operations in 821 stacks (eu-west-1, October to December
 * 2026), rounded to five seconds. A type that stayed under ten seconds has no entry and counts as instant: 64 of the
 * 118 types seen. An update nobody measured is taken to last as long as a create.
 *
 * The databases and caches measured were of the smallest sizes. What a larger size, a second availability zone or more
 * nodes add is an assumption, and so is every entry marked "not measured".
 */
const resourceTypeEstimateSeconds: { [resourceType: string]: Estimator } = {
  'AWS::RDS::DBInstance': ({ resourceProps, oldResourceProps, action }) => {
    // An instance of an Aurora cluster: 460 s to create, 610 s to delete.
    if (valueAtPath(resourceProps, 'DBClusterIdentifier')) return takes(460, 460, 610)({ action });
    // A db.t4g.micro with 20 GB: 580 s to create, 95 s to delete.
    const allocatedStorage = getNumberOrUndefined(valueAtPath(resourceProps, 'AllocatedStorage')) || 20;
    const baseSeconds =
      520 +
      clamp(allocatedStorage * 3, 0, 600) +
      (valueAtPath(resourceProps, 'MultiAZ') === true || valueAtPath(resourceProps, 'MultiAZ') === 'true' ? 600 : 0) +
      getInstanceSizeBonusSeconds(valueAtPath(resourceProps, 'DBInstanceClass'));
    const oldVersion = getStringValue(valueAtPath(oldResourceProps, 'EngineVersion'));
    const newVersion = getStringValue(valueAtPath(resourceProps, 'EngineVersion'));
    const versionChangePenalty = oldVersion && newVersion && oldVersion !== newVersion ? 1200 : 0;
    if (action === 'delete' || action === 'rollback') return 95;
    // Not measured: the updates seen changed nothing on the instance itself.
    if (action === 'update') return Math.round(baseSeconds * 1.3) + versionChangePenalty;
    return baseSeconds;
  },
  'AWS::RDS::DBCluster': takes(35, 35, 60),
  // Two domains measured: 735 s to create, 845 s to delete.
  'AWS::OpenSearchService::Domain': ({ resourceProps, action }) => {
    const instanceCount = getNumberOrUndefined(valueAtPath(resourceProps, 'ClusterConfig', 'InstanceCount')) || 1;
    const dedicatedMasterCount =
      getNumberOrUndefined(valueAtPath(resourceProps, 'ClusterConfig', 'DedicatedMasterCount')) || 0;
    const warmCount = getNumberOrUndefined(valueAtPath(resourceProps, 'ClusterConfig', 'WarmCount')) || 0;
    const multiAz =
      valueAtPath(resourceProps, 'ClusterConfig', 'ZoneAwarenessEnabled') ||
      valueAtPath(resourceProps, 'ClusterConfig', 'MultiAZWithStandbyEnabled');
    const baseSeconds =
      735 +
      clamp((instanceCount - 1) * 240, 0, 1800) +
      clamp(dedicatedMasterCount * 180, 0, 900) +
      clamp(warmCount * 120, 0, 900) +
      (multiAz ? 300 : 0);
    if (action === 'delete' || action === 'rollback') return 845;
    return baseSeconds;
  },
  // One cache.t4g.micro node: 365 s to create, 210 s to delete.
  'AWS::ElastiCache::ReplicationGroup': ({ resourceProps, action }) => {
    const nodeGroups = getNumberOrUndefined(valueAtPath(resourceProps, 'NumNodeGroups'));
    const replicasPerNodeGroup = getNumberOrUndefined(valueAtPath(resourceProps, 'ReplicasPerNodeGroup'));
    const cacheClusters = getNumberOrUndefined(valueAtPath(resourceProps, 'NumCacheClusters'));
    const shardCount = nodeGroups || 1;
    const replicas = replicasPerNodeGroup ?? (cacheClusters ? Math.max(cacheClusters - 1, 0) : 0);
    const baseSeconds = 185 + clamp(shardCount * 180, 0, 1200) + clamp(replicas * 120, 0, 1200);
    if (action === 'delete' || action === 'rollback') return Math.max(210, Math.round(baseSeconds * 0.6));
    return baseSeconds;
  },
  'AWS::ElastiCache::ServerlessCache': takes(125, 125, 245),
  // Deleted only once the cache is gone.
  'AWS::ElastiCache::User': takes(0, 0, 60),
  'AWS::ElastiCache::UserGroup': takes(40, 40, 60),
  // Neither the number of domain names nor anything else measured changes it.
  'AWS::CloudFront::Distribution': takes(190, 125, 175),
  'AWS::CloudFront::VpcOrigin': takes(550, 550, 425),
  'AWS::ECS::Service': ({ resourceProps, action }) => {
    const extraTasks = Math.max(0, (getNumberOrUndefined(valueAtPath(resourceProps, 'DesiredCount')) || 1) - 1);
    const loadBalancers = valueAtPath(resourceProps, 'LoadBalancers');
    const behindLoadBalancer = Array.isArray(loadBalancers) && loadBalancers.length > 0;
    const capacityProviderStrategy = valueAtPath(resourceProps, 'CapacityProviderStrategy');
    const usesFargate =
      valueAtPath(resourceProps, 'LaunchType') === 'FARGATE' ||
      (Array.isArray(capacityProviderStrategy) &&
        capacityProviderStrategy.some((provider: unknown) => {
          const capacityProvider = valueAtPath(provider, 'CapacityProvider');
          return typeof capacityProvider === 'string' && capacityProvider.toUpperCase().includes('FARGATE');
        }));
    // A service behind a load balancer waits for its targets to drain.
    if (action === 'delete' || action === 'rollback') {
      return behindLoadBalancer && valueAtPath(resourceProps, 'HealthCheckGracePeriodSeconds') !== undefined
        ? 445
        : 160;
    }
    // Not measured: CodeDeploy shifts traffic on top of the deployment.
    const blueGreenSeconds = valueAtPath(resourceProps, 'DeploymentController', 'Type') === 'CODE_DEPLOY' ? 300 : 0;
    const perExtraTaskSeconds = clamp(extraTasks * 30, 0, 600);
    // The new tasks start, become healthy, and the old ones stop.
    if (action === 'update') return (behindLoadBalancer ? 205 : 265) + perExtraTaskSeconds + blueGreenSeconds;
    // On EC2 capacity the instances start first.
    return (usesFargate ? 95 : 265) + perExtraTaskSeconds + blueGreenSeconds;
  },
  // Not measured.
  'Stacktape::ECSBlueGreenV1::Service': ({ resourceProps, action }) => {
    const desired = getNumberOrUndefined(valueAtPath(resourceProps, 'DesiredCount')) || 1;
    const baseSeconds = 420 + clamp(desired * 120, 0, 2400);
    return action === 'delete' || action === 'rollback' ? Math.max(120, Math.round(baseSeconds * 0.4)) : baseSeconds;
  },
  'AWS::ECS::Cluster': takes(0, 0, 10),
  'AWS::ECS::CapacityProvider': takes(0, 0, 10),
  'AWS::ECS::ClusterCapacityProviderAssociations': takes(15, 15, 20),
  // One instance: 135 s to create, 115 s to delete.
  'AWS::AutoScaling::AutoScalingGroup': ({ resourceProps, action }) => {
    const desired = Math.max(
      getNumberOrUndefined(valueAtPath(resourceProps, 'DesiredCapacity')) || 0,
      getNumberOrUndefined(valueAtPath(resourceProps, 'MinSize')) || 0,
      1
    );
    const baseSeconds = 45 + clamp(desired * 90, 0, 1800);
    return action === 'delete' || action === 'rollback' ? Math.max(115, Math.round(baseSeconds * 0.85)) : baseSeconds;
  },
  'AWS::EC2::Instance': takes(15, 35, 30),
  'AWS::IAM::InstanceProfile': takes(135, 135, 0),
  'AWS::IAM::Role': takes(25, 15, 15),
  'AWS::IAM::Policy': takes(15, 15, 0),
  'AWS::IAM::ManagedPolicy': takes(15, 15, 0),
  // A function in a VPC waits for its network interfaces: 230 s against 10 s.
  'AWS::Lambda::Function': ({ resourceProps, action }) =>
    valueAtPath(resourceProps, 'VpcConfig') ? takes(230, 230, 130)({ action }) : takes(10, 10, 0)({ action }),
  'AWS::Lambda::Alias': ({ resourceProps, action }) => {
    const provisioned = getNumberOrUndefined(
      valueAtPath(resourceProps, 'ProvisionedConcurrencyConfig', 'ProvisionedConcurrentExecutions')
    );
    if (!provisioned) return takes(0, 25, 0)({ action });
    // Not measured.
    const baseSeconds = 120 + clamp(provisioned * 3, 0, 300);
    return action === 'delete' || action === 'rollback' ? 30 : baseSeconds;
  },
  'AWS::Lambda::EventSourceMapping': takes(20, 20, 10),
  'AWS::ApiGatewayV2::VpcLink': takes(130, 130, 15),
  'AWS::ElasticLoadBalancingV2::LoadBalancer': ({ resourceProps, action }) => {
    if (action === 'delete' || action === 'rollback') {
      return 60 + getDeregistrationDelaySeconds(valueAtPath(resourceProps, 'LoadBalancerAttributes'));
    }
    // Not measured: a network load balancer.
    return 125 + (valueAtPath(resourceProps, 'Type') === 'network' ? 60 : 0);
  },
  'AWS::ElasticLoadBalancingV2::TargetGroup': ({ resourceProps, action }) =>
    action === 'delete' || action === 'rollback'
      ? getDeregistrationDelaySeconds(valueAtPath(resourceProps, 'TargetGroupAttributes'))
      : 15,
  'AWS::ElasticLoadBalancingV2::Listener': takes(0, 0, 60),
  'AWS::EC2::NatGateway': takes(115, 115, 65),
  'AWS::EC2::VPC': takes(15, 0, 0),
  'AWS::EC2::InternetGateway': takes(15, 15, 0),
  'AWS::EC2::VPCGatewayAttachment': takes(0, 0, 110),
  'AWS::EC2::RouteTable': takes(10, 10, 0),
  'AWS::EC2::SubnetRouteTableAssociation': takes(0, 0, 15),
  'AWS::EC2::EIP': takes(15, 15, 0),
  'AWS::EC2::NetworkInterface': takes(10, 10, 0),
  // A gateway endpoint takes seconds. Not measured: an interface endpoint.
  'AWS::EC2::VPCEndpoint': ({ resourceProps, action }) =>
    valueAtPath(resourceProps, 'VpcEndpointType') === 'Interface' ? takes(120, 120, 50)({ action }) : 0,
  'AWS::EFS::MountTarget': takes(95, 95, 15),
  'AWS::ServiceDiscovery::PrivateDnsNamespace': takes(40, 40, 40),
  'AWS::SQS::Queue': takes(65, 65, 60),
  'AWS::SQS::QueuePolicy': takes(30, 30, 30),
  'AWS::SNS::Topic': takes(0, 0, 45),
  'AWS::Events::Rule': takes(60, 0, 30),
  'AWS::S3::Bucket': takes(15, 15, 0),
  'AWS::DynamoDB::Table': takes(15, 15, 10),
  'AWS::DynamoDB::GlobalTable': ({ resourceProps, action }) => {
    // Not measured: each further replica.
    const replicaCount = getArrayLength(valueAtPath(resourceProps, 'Replicas')) || 1;
    return action === 'delete' || action === 'rollback' ? 10 : 25 + clamp((replicaCount - 1) * 120, 0, 600);
  },
  // A Fargate environment takes seconds to create. Not measured: one on EC2.
  'AWS::Batch::ComputeEnvironment': ({ resourceProps, action }) => {
    if (action === 'delete' || action === 'rollback') return 75;
    const type = valueAtPath(resourceProps, 'ComputeResources', 'Type');
    return type === 'FARGATE' || type === 'FARGATE_SPOT' ? 0 : 300;
  },
  'AWS::Batch::JobQueue': takes(0, 0, 80),
  'AWS::StepFunctions::StateMachine': takes(15, 15, 45),
  'AWS::SSM::Document': takes(30, 30, 30),
  'AWS::Cognito::UserPoolDomain': takes(0, 0, 20),
  'AWS::ApplicationAutoScaling::ScalingPolicy': takes(10, 10, 0),
  // Seen once each.
  'AWS::BedrockAgentCore::Runtime': takes(210, 205, 200),
  'AWS::BedrockAgentCore::RuntimeEndpoint': takes(205, 205, 200),
  'AWS::BedrockAgentCore::Memory': takes(0, 0, 135),
  // Not measured.
  'AWS::KinesisFirehose::DeliveryStream': takes(180, 180, 60),
  'AWS::Events::Archive': takes(60, 60, 20),
  'AWS::Kinesis::StreamConsumer': takes(60, 60, 20),
  'AWS::Cognito::UserPoolIdentityProvider': takes(120, 120, 40),
  'AWS::CloudFormation::WaitCondition': ({ resourceProps }) => {
    const timeoutSeconds = getNumberOrUndefined(valueAtPath(resourceProps, 'Timeout')) || 300;
    return Math.max(30, timeoutSeconds);
  }
};

/** Custom resources run a function of the stack: 5 s to create or delete, 10 s to update. */
const customResourceSeconds = takes(5, 10, 5);

const getResourceEstimateSeconds = ({
  resourceType,
  resourceProps,
  oldResourceProps,
  action
}: {
  resourceType?: string;
  resourceProps?: unknown;
  oldResourceProps?: unknown;
  action: EstimatedAction;
}) => {
  if (!resourceType) return 0;
  if (resourceType === 'AWS::CloudFormation::CustomResource' || resourceType.startsWith('Custom::')) {
    return customResourceSeconds({ action });
  }
  return resourceTypeEstimateSeconds[resourceType]?.({ resourceProps, oldResourceProps, action }) ?? 0;
};

const getSubReferences = (value: string, resourceNames: Set<string>) => {
  const matches = value.matchAll(/\$\{([^}]+)\}/g);
  const found: string[] = [];
  for (const match of matches) {
    const token = match[1];
    if (!token) continue;
    const logicalName = token.split('.')[0];
    if (resourceNames.has(logicalName)) found.push(logicalName);
  }
  return found;
};

const collectDependencies = (value: unknown, resourceNames: Set<string>, result: Set<string>) => {
  if (!value) return;
  if (Array.isArray(value)) {
    value.forEach((item: unknown) => collectDependencies(item, resourceNames, result));
    return;
  }
  if (typeof value !== 'object') return;
  const ref = valueAtPath(value, 'Ref');
  if (typeof ref === 'string') {
    if (resourceNames.has(ref)) result.add(ref);
    return;
  }
  const getAtt = valueAtPath(value, 'Fn::GetAtt');
  if (getAtt) {
    if (Array.isArray(getAtt) && typeof getAtt[0] === 'string') {
      if (resourceNames.has(getAtt[0])) result.add(getAtt[0]);
      return;
    }
    if (typeof getAtt === 'string') {
      const logicalName = getAtt.split('.')[0];
      if (resourceNames.has(logicalName)) result.add(logicalName);
      return;
    }
  }
  const subValue = valueAtPath(value, 'Fn::Sub');
  if (subValue) {
    if (typeof subValue === 'string') {
      getSubReferences(subValue, resourceNames).forEach((name) => result.add(name));
    } else if (Array.isArray(subValue) && typeof subValue[0] === 'string') {
      getSubReferences(subValue[0], resourceNames).forEach((name) => result.add(name));
      if (subValue[1]) collectDependencies(subValue[1], resourceNames, result);
    }
  }
  Object.values(value).forEach((child) => collectDependencies(child, resourceNames, result));
};

const getResourceDependencies = ({
  resourceDef,
  resourceNames
}: {
  resourceDef: unknown;
  resourceNames: Set<string>;
}) => {
  if (!resourceDef) return [];
  const deps = new Set<string>();
  const dependsOn = valueAtPath(resourceDef, 'DependsOn');
  if (Array.isArray(dependsOn)) {
    dependsOn.forEach((dep) => {
      if (typeof dep === 'string' && resourceNames.has(dep)) deps.add(dep);
    });
  } else if (typeof dependsOn === 'string' && resourceNames.has(dependsOn)) {
    deps.add(dependsOn);
  }
  collectDependencies(valueAtPath(resourceDef, 'Properties'), resourceNames, deps);
  return Array.from(deps);
};

const getCriticalPathSeconds = ({
  resourceEstimatesSeconds,
  dependencyMap,
  resourceTypes
}: {
  resourceEstimatesSeconds: { [logicalName: string]: number };
  dependencyMap: { [logicalName: string]: string[] };
  resourceTypes: { [logicalName: string]: string | undefined };
}) => {
  const visiting = new Set<string>();
  const memo: { [logicalName: string]: number } = {};
  const compute = (logicalName: string): number => {
    if (memo[logicalName] !== undefined) return memo[logicalName];
    if (visiting.has(logicalName)) return 0;
    visiting.add(logicalName);
    const deps = dependencyMap[logicalName] || [];
    const maxDep = deps.reduce((max, dep) => {
      const depTotal = compute(dep);
      const depDuration = resourceEstimatesSeconds[dep] || 0;
      const ratio = getOptimisticStabilizationRatio(resourceTypes[dep]);
      const effectiveCompletion = Math.max(0, depTotal - depDuration * (1 - ratio));
      return Math.max(max, effectiveCompletion);
    }, 0);
    const total = maxDep + (resourceEstimatesSeconds[logicalName] || 0);
    memo[logicalName] = total;
    visiting.delete(logicalName);
    return total;
  };
  return Object.keys(resourceEstimatesSeconds).reduce((max, logicalName) => {
    return Math.max(max, compute(logicalName));
  }, 0);
};

const getImplicitEcsServiceUpdates = ({
  template,
  oldTemplate,
  updatedResourceLogicalNames
}: {
  template?: CloudFormationTemplate;
  oldTemplate?: CloudFormationTemplate;
  updatedResourceLogicalNames: string[];
}) => {
  const allResources = template?.Resources || oldTemplate?.Resources || {};
  const resourceNames = new Set(Object.keys(allResources));
  const updatedSet = new Set(updatedResourceLogicalNames);
  const changedTaskDefinitions = new Set(
    updatedResourceLogicalNames.filter(
      (logicalName) => allResources?.[logicalName]?.Type === 'AWS::ECS::TaskDefinition'
    )
  );
  if (!changedTaskDefinitions.size) return [];
  return Object.entries(allResources)
    .filter(([logicalName, resource]) => {
      if (updatedSet.has(logicalName)) return false;
      if (resource?.Type !== 'AWS::ECS::Service' && resource?.Type !== 'Stacktape::ECSBlueGreenV1::Service')
        return false;
      const deps = getResourceDependencies({ resourceDef: resource, resourceNames });
      return deps.some((dep) => changedTaskDefinitions.has(dep));
    })
    .map(([logicalName]) => logicalName);
};

export const getStackDeploymentEstimate = ({
  cfStackAction,
  template,
  oldTemplate,
  existingStackResources,
  resourceLogicalNames
}: {
  cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  template?: CloudFormationTemplate;
  oldTemplate?: CloudFormationTemplate;
  existingStackResources?: StackResourceSummary[];
  resourceLogicalNames?: string[];
}) => {
  const extraUpdateResources =
    cfStackAction === 'update' && resourceLogicalNames?.length
      ? getImplicitEcsServiceUpdates({
          template,
          oldTemplate,
          updatedResourceLogicalNames: resourceLogicalNames
        })
      : [];
  const resourceLogicalNamesForEstimate =
    resourceLogicalNames?.length || extraUpdateResources.length
      ? Array.from(new Set([...(resourceLogicalNames || []), ...extraUpdateResources]))
      : undefined;
  const allResources: { [logicalName: string]: { Type?: string; Properties?: unknown } } =
    cfStackAction === 'delete' || cfStackAction === 'rollback'
      ? Object.fromEntries(
          (existingStackResources || []).map((resource) => [
            resource.LogicalResourceId,
            { Type: resource.ResourceType }
          ])
        )
      : template?.Resources || {};

  const resources: { [logicalName: string]: { Type?: string; Properties?: unknown } } =
    resourceLogicalNamesForEstimate?.length
      ? Object.fromEntries(
          resourceLogicalNamesForEstimate.map((logicalName) => {
            const fromNew = template?.Resources?.[logicalName];
            const fromOld = oldTemplate?.Resources?.[logicalName];
            return [logicalName, fromNew || fromOld || allResources[logicalName] || {}];
          })
        )
      : allResources;

  const resourceEstimatesSeconds: { [logicalName: string]: number } = {};
  const allResourceEstimatesSeconds: { [logicalName: string]: number } = {};
  const resourceNames = new Set(Object.keys(resources));
  const resourceDefinitions = template?.Resources || oldTemplate?.Resources || {};
  const resourceTypes = Object.fromEntries(
    Object.entries(resources).map(([logicalName, resource]) => [logicalName, resource?.Type])
  );
  const dependencyMap = Object.fromEntries(
    Object.keys(resources).map((logicalName) => [
      logicalName,
      getResourceDependencies({
        resourceDef: resourceDefinitions?.[logicalName] || resources[logicalName],
        resourceNames
      })
    ])
  );
  // An update creates the resources it adds and deletes the ones it removes.
  const actionFor = (logicalName: string): EstimatedAction => {
    if (cfStackAction !== 'update' || !oldTemplate?.Resources || !template?.Resources) return cfStackAction;
    if (!oldTemplate.Resources[logicalName]) return 'create';
    return template.Resources[logicalName] ? 'update' : 'delete';
  };
  Object.entries(resources).forEach(([logicalName, resource]) => {
    const seconds = getResourceEstimateSeconds({
      resourceType: resource?.Type,
      resourceProps: resource?.Properties,
      oldResourceProps: oldTemplate?.Resources?.[logicalName]?.Properties,
      action: actionFor(logicalName)
    });
    allResourceEstimatesSeconds[logicalName] = seconds;
    if (seconds > 0) {
      resourceEstimatesSeconds[logicalName] = seconds;
    }
  });
  const totalSeconds = getCriticalPathSeconds({
    resourceEstimatesSeconds: allResourceEstimatesSeconds,
    dependencyMap,
    resourceTypes
  });
  return { totalSeconds, resourceEstimatesSeconds };
};

export const getEstimatedRemainingPercent = ({
  totalSeconds,
  startTime,
  now
}: {
  totalSeconds: number;
  startTime?: Date;
  now: Date;
}) => {
  if (!totalSeconds || !startTime) return null;
  const elapsedSeconds = Math.max(0, (now.getTime() - startTime.getTime()) / 1000);
  const remainingRatio = clamp((totalSeconds - elapsedSeconds) / totalSeconds, 0, 1);
  return Math.round(remainingRatio * 100);
};
