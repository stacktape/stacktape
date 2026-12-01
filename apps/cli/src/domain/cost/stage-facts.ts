import { AutoScalingClient, DescribeAutoScalingGroupsCommand } from '@aws-sdk/client-auto-scaling';
import {
  CloudFormationClient,
  DescribeStacksCommand,
  ListStackResourcesCommand,
  type Stack
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeNatGatewaysCommand, EC2Client } from '@aws-sdk/client-ec2';
import {
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  ECSClient,
  ListTaskDefinitionsCommand
} from '@aws-sdk/client-ecs';
import { DescribeLoadBalancersCommand, ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { GetFunctionConfigurationCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  DescribeEventsCommand,
  RDSClient,
  type DBInstance
} from '@aws-sdk/client-rds';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { stageTypeForAutomaticActions, type StageType } from '@stacktape/console-api/stages';
import {
  toHourlySeries,
  windowStart,
  type ContainerServiceFacts,
  type DatabaseFacts,
  type DatabaseInstanceFacts,
  type FunctionFacts,
  type LoadBalancerFacts,
  type LogGroupFacts,
  type MetricRequest,
  type MetricSeries,
  type StageFacts
} from '@stacktape/cost/snapshot';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { tagNames } from '@stacktape/naming/tag-names';
import type { StackInfoMap } from '@stacktape/stack-info/contracts';
import { parseYaml } from '@utils/yaml';

/**
 * The AWS reads of `stacktape cost`, with the user's credentials. Every value that leaves this module is a field
 * named in the `@stacktape/cost/snapshot` types: sizes, counts, dates, identifiers. Environment variables, secrets,
 * tags and other free-form fields of the describe responses are never copied, logged or reported.
 */
export type CostScanClients = {
  cloudFormation: Pick<CloudFormationClient, 'send'>;
  ecs: Pick<ECSClient, 'send'>;
  rds: Pick<RDSClient, 'send'>;
  ec2: Pick<EC2Client, 'send'>;
  loadBalancers: Pick<ElasticLoadBalancingV2Client, 'send'>;
  logs: Pick<CloudWatchLogsClient, 'send'>;
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  lambda: Pick<LambdaClient, 'send'>;
  autoScaling: Pick<AutoScalingClient, 'send'>;
  s3: Pick<S3Client, 'send'>;
};

export const COST_SCAN_CLIENT_CLASSES = {
  cloudFormation: CloudFormationClient,
  ecs: ECSClient,
  rds: RDSClient,
  ec2: EC2Client,
  loadBalancers: ElasticLoadBalancingV2Client,
  logs: CloudWatchLogsClient,
  cloudWatch: CloudWatchClient,
  lambda: LambdaClient,
  autoScaling: AutoScalingClient,
  s3: S3Client
};

/** A deployed Stacktape stack, as the stack list shows it. */
export type ScannedStack = {
  stackName: string;
  stackId: string;
  projectName: string;
  stage: string;
  createdAt: string;
  lastUpdatedAt: string;
  deploymentVersion: string | null;
  stackInfo: StackInfoMap | null;
};

const SCANNABLE_STATUSES = /_COMPLETE$/;

/** The Stacktape stacks in the region, optionally of one stage and project. */
export const listStacktapeStacks = async (
  { cloudFormation }: Pick<CostScanClients, 'cloudFormation'>,
  { stage, projectName }: { stage?: string; projectName?: string } = {}
): Promise<ScannedStack[]> => {
  const stacks: Stack[] = [];
  let nextToken: string | undefined;
  do {
    const page = await cloudFormation.send(new DescribeStacksCommand({ NextToken: nextToken }));
    stacks.push(...(page.Stacks ?? []));
    nextToken = page.NextToken;
  } while (nextToken);

  const tag = (stack: Stack, key: string) => stack.Tags?.find((candidate) => candidate.Key === key)?.Value;
  const output = (stack: Stack, key: string) =>
    stack.Outputs?.find((candidate) => candidate.OutputKey === key)?.OutputValue;
  return stacks
    .filter((stack) => SCANNABLE_STATUSES.test(stack.StackStatus ?? '') && stack.StackStatus !== 'DELETE_COMPLETE')
    .flatMap((stack): ScannedStack[] => {
      const stackStage = tag(stack, tagNames.stage());
      const stackProject = tag(stack, tagNames.projectName());
      if (!stack.StackName || !stack.StackId || !stackStage || !stackProject || !stack.CreationTime) return [];
      if (stage && stackStage !== stage) return [];
      if (projectName && stackProject !== projectName) return [];
      let stackInfo: StackInfoMap | null = null;
      try {
        stackInfo = JSON.parse(output(stack, outputNames.stackInfoMap()) ?? 'null') as StackInfoMap | null;
      } catch {
        stackInfo = null;
      }
      return [
        {
          stackName: stack.StackName,
          stackId: stack.StackId,
          projectName: stackProject,
          stage: stackStage,
          createdAt: stack.CreationTime.toISOString(),
          lastUpdatedAt: (stack.LastUpdatedTime ?? stack.CreationTime).toISOString(),
          deploymentVersion: output(stack, outputNames.deploymentVersion()) ?? null,
          stackInfo
        }
      ];
    })
    .toSorted((a, b) => a.stackName.localeCompare(b.stackName));
};

type CfResource = { logicalId: string; physicalId: string; type: string };

const CONTAINER_TYPES = new Set(['web-service', 'worker-service', 'private-service', 'multi-container-workload']);
const FUNCTION_TYPES = new Set(['function', 'durable-workflow']);
/** Types whose `logging.retentionDays` sits at `properties.logging`. */
const SIMPLE_LOGGING_TYPES = new Set([
  'function',
  'durable-workflow',
  'web-service',
  'worker-service',
  'private-service'
]);
/** Resource types the scan reads and prices, at least in part. */
const SCANNED_TYPES = new Set([
  ...CONTAINER_TYPES,
  ...FUNCTION_TYPES,
  'relational-database',
  'application-load-balancer'
]);
const STRUCTURAL_TYPES = new Set(['SHARED_GLOBAL', 'CUSTOM_CLOUDFORMATION']);

type StackInfoResource = NonNullable<ScannedStack['stackInfo']>['resources'][string];

/** The CloudFormation logical IDs of a resource and of its nested resources. */
const logicalIdsOf = (resource: StackInfoResource): string[] => [
  ...Object.keys(resource.cloudformationChildResources ?? {}),
  ...Object.values(resource._nestedResources ?? {}).flatMap(logicalIdsOf)
];

const mapLimit = async <Item, Result>(items: Item[], limit: number, run: (item: Item) => Promise<Result>) => {
  const results: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]!);
      }
    })
  );
  return results;
};

/** The AWS error's name only: messages can quote ARNs, account details or values. */
const errorName = (error: unknown) =>
  error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : 'error';

const awsEngineToStacktape = (engine: string | undefined, serverless: boolean) => {
  const base = engine ?? 'unknown';
  return serverless ? `${base}-serverless-v2` : base;
};

/**
 * The stage type as `stackConfig.stageType` declared it in the config that was deployed last, read from the
 * deployment bucket. Only that one value is taken from the file.
 */
const readDeployedStageType = async (
  { s3 }: Pick<CostScanClients, 's3'>,
  stack: ScannedStack
): Promise<StageType | null> => {
  const bucket = stack.stackInfo?.metadata?.deploymentBucket?.value;
  if (typeof bucket !== 'string' || !stack.deploymentVersion) return null;
  const response = await s3.send(
    new GetObjectCommand({ Bucket: bucket, Key: `stp-template/${stack.deploymentVersion}.yml` })
  );
  const text = await response.Body?.transformToString();
  if (!text) return null;
  const config = parseYaml(text) as { stackConfig?: { stageType?: unknown } } | null;
  const value = config?.stackConfig?.stageType;
  return value === 'production' || value === 'non-production' ? value : null;
};

export const readStageFacts = async ({
  clients,
  stack,
  awsAccountId,
  region,
  takenAt,
  windowDays
}: {
  clients: CostScanClients;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  windowDays: number;
}): Promise<StageFacts> => {
  const unreadable: string[] = [];
  const attempt = async <Result>(what: string, read: () => Promise<Result>, fallback: Result): Promise<Result> => {
    try {
      return await read();
    } catch (error) {
      unreadable.push(`${what}: ${errorName(error)}`);
      return fallback;
    }
  };

  const cfResources: CfResource[] = await attempt(
    'stack resources',
    async () => {
      const resources: CfResource[] = [];
      let nextToken: string | undefined;
      do {
        const page = await clients.cloudFormation.send(
          new ListStackResourcesCommand({ StackName: stack.stackId, NextToken: nextToken })
        );
        for (const summary of page.StackResourceSummaries ?? []) {
          if (summary.LogicalResourceId && summary.PhysicalResourceId && summary.ResourceType)
            resources.push({
              logicalId: summary.LogicalResourceId,
              physicalId: summary.PhysicalResourceId,
              type: summary.ResourceType
            });
        }
        nextToken = page.NextToken;
      } while (nextToken);
      return resources;
    },
    []
  );
  const byLogicalId = new Map(cfResources.map((resource) => [resource.logicalId, resource]));
  const stacktapeResources = Object.entries(stack.stackInfo?.resources ?? {});
  // A web service keeps its container workload and HTTP API as nested resources; they belong to the web service.
  const childLogicalIds = new Map(
    stacktapeResources.map(([resourceName, resource]) => [resourceName, logicalIdsOf(resource)])
  );
  const owners = new Map<string, { resourceName: string; resourceType: string }>();
  for (const [resourceName, resource] of stacktapeResources) {
    if (STRUCTURAL_TYPES.has(resource.resourceType)) continue;
    for (const logicalId of childLogicalIds.get(resourceName) ?? [])
      owners.set(logicalId, { resourceName, resourceType: resource.resourceType });
  }
  const childrenOf = (resourceName: string, type: string) =>
    (childLogicalIds.get(resourceName) ?? [])
      .map((logicalId) => byLogicalId.get(logicalId))
      .filter((resource): resource is CfResource => resource?.type === type);

  const explicitStageType = await attempt('the deployed config', () => readDeployedStageType(clients, stack), null);
  const window = windowStart(takenAt, windowDays);

  // Container services
  const containerServices = (
    await mapLimit(
      stacktapeResources.filter(([, resource]) => CONTAINER_TYPES.has(resource.resourceType)),
      4,
      ([resourceName, resource]) =>
        attempt(
          `service ${resourceName}`,
          () =>
            readContainerService({ clients, resourceName, resourceType: resource.resourceType, childrenOf, window }),
          null
        )
    )
  ).filter((service): service is ContainerServiceFacts => service !== null);

  // Databases
  const databases = (
    await mapLimit(
      stacktapeResources.filter(([, resource]) => resource.resourceType === 'relational-database'),
      4,
      ([resourceName]) =>
        attempt(`database ${resourceName}`, () => readDatabase({ clients, resourceName, childrenOf, takenAt }), null)
    )
  ).filter((database): database is DatabaseFacts => database !== null);

  // NAT gateways and NAT instances of the stage's own VPC
  const natGatewayIds = cfResources
    .filter((resource) => resource.type === 'AWS::EC2::NatGateway')
    .map((r) => r.physicalId);
  const natGateways = natGatewayIds.length
    ? await attempt(
        'NAT gateways',
        async () => {
          const response = await clients.ec2.send(new DescribeNatGatewaysCommand({ NatGatewayIds: natGatewayIds }));
          return (response.NatGateways ?? [])
            .filter((gateway) => gateway.NatGatewayId && gateway.State === 'available')
            .map((gateway) => ({
              natGatewayId: gateway.NatGatewayId!,
              createdAt: (gateway.CreateTime ?? new Date(stack.createdAt)).toISOString()
            }));
        },
        []
      )
    : [];
  const natGroupIds = [0, 1, 2]
    .map((index) => byLogicalId.get(cfLogicalNames.natInstanceAutoscalingGroup(index))?.physicalId)
    .filter((id): id is string => !!id);
  const natInstances = natGroupIds.length
    ? await attempt(
        'NAT instances',
        async () => {
          const response = await clients.autoScaling.send(
            new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: natGroupIds })
          );
          return (response.AutoScalingGroups ?? []).flatMap((group) =>
            (group.Instances ?? []).flatMap((instance) =>
              instance.InstanceType ? [{ instanceType: instance.InstanceType }] : []
            )
          );
        },
        []
      )
    : [];

  // Load balancers
  const loadBalancerResources = cfResources.filter(
    (resource) => resource.type === 'AWS::ElasticLoadBalancingV2::LoadBalancer'
  );
  const loadBalancers: LoadBalancerFacts[] = loadBalancerResources.length
    ? await attempt(
        'load balancers',
        async () => {
          const response = await clients.loadBalancers.send(
            new DescribeLoadBalancersCommand({
              LoadBalancerArns: loadBalancerResources.map((resource) => resource.physicalId)
            })
          );
          return (response.LoadBalancers ?? []).flatMap((loadBalancer): LoadBalancerFacts[] => {
            const arn = loadBalancer.LoadBalancerArn;
            const dimension = arn?.split(':loadbalancer/')[1];
            if (!arn || !dimension || (loadBalancer.Type !== 'application' && loadBalancer.Type !== 'network'))
              return [];
            const owner = owners.get(
              loadBalancerResources.find((resource) => resource.physicalId === arn)?.logicalId ?? ''
            );
            return [
              {
                ...(owner ? { resourceName: owner.resourceName, resourceType: owner.resourceType } : {}),
                arn,
                metricDimension: dimension,
                kind: loadBalancer.Type,
                createdAt: (loadBalancer.CreatedTime ?? new Date(stack.createdAt)).toISOString()
              }
            ];
          });
        },
        []
      )
    : [];

  // HTTP APIs, for when the stage is used: `http-api-gateway` resources and the APIs web services create for themselves.
  // WebSocket APIs count connections and messages, not requests.
  const httpApis = cfResources
    .filter((resource) => resource.type === 'AWS::ApiGatewayV2::Api')
    .flatMap((resource) => {
      const owner = owners.get(resource.logicalId);
      return owner && owner.resourceType !== 'websocket-api-gateway'
        ? [{ resourceName: owner.resourceName, apiId: resource.physicalId }]
        : [];
    });

  // Functions
  const functions = (
    await mapLimit(
      stacktapeResources
        .filter(([, resource]) => FUNCTION_TYPES.has(resource.resourceType))
        .flatMap(([resourceName, resource]) =>
          childrenOf(resourceName, 'AWS::Lambda::Function').map((fn) => ({ resourceName, resource, fn }))
        ),
      4,
      ({ resourceName, resource, fn }) =>
        attempt(
          `function ${resourceName}`,
          async (): Promise<FunctionFacts> => {
            const configuration = await clients.lambda.send(
              new GetFunctionConfigurationCommand({ FunctionName: fn.physicalId })
            );
            // Only the size and architecture: the configuration also holds the function's environment variables.
            return {
              resourceName,
              resourceType: resource.resourceType,
              functionName: fn.physicalId,
              memoryMiB: configuration.MemorySize ?? 128,
              architecture: configuration.Architectures?.[0] === 'arm64' ? 'arm64' : 'x86_64'
            };
          },
          null
        )
    )
  ).filter((fn): fn is FunctionFacts => fn !== null);

  // Log groups the config owns
  const logGroups = (
    await mapLimit(
      cfResources.filter((resource) => resource.type === 'AWS::Logs::LogGroup'),
      4,
      (resource) =>
        attempt(
          'log groups',
          async (): Promise<LogGroupFacts | null> => {
            const response = await clients.logs.send(
              new DescribeLogGroupsCommand({ logGroupNamePrefix: resource.physicalId, limit: 5 })
            );
            const group = response.logGroups?.find((candidate) => candidate.logGroupName === resource.physicalId);
            if (!group?.logGroupName) return null;
            const owner = owners.get(resource.logicalId);
            const configurable =
              owner &&
              SIMPLE_LOGGING_TYPES.has(owner.resourceType) &&
              childrenOf(owner.resourceName, 'AWS::Logs::LogGroup').length === 1;
            return {
              logGroupName: group.logGroupName,
              ...(owner ? { resourceName: owner.resourceName } : {}),
              ...(configurable
                ? { retentionConfigPath: ['resources', owner.resourceName, 'properties', 'logging', 'retentionDays'] }
                : {}),
              retentionDays: group.retentionInDays ?? null,
              storedBytes: group.storedBytes ?? 0,
              createdAt: new Date(group.creationTime ?? Date.parse(stack.createdAt)).toISOString(),
              logClass: group.logGroupClass === 'INFREQUENT_ACCESS' ? 'infrequent-access' : 'standard'
            };
          },
          null
        )
    )
  ).filter((group): group is LogGroupFacts => group !== null);

  const sleepConfigured = stacktapeResources.some(
    ([, resource]) =>
      (resource.outputs as { stacktapeFeature?: unknown } | undefined)?.stacktapeFeature === 'stage-power'
  );
  const notScanned = stacktapeResources
    .filter(([, resource]) => !SCANNED_TYPES.has(resource.resourceType) && !STRUCTURAL_TYPES.has(resource.resourceType))
    .map(([resourceName, resource]) => ({ resourceName, resourceType: resource.resourceType }));

  return {
    awsAccountId,
    region,
    stackName: stack.stackName,
    stackId: stack.stackId,
    projectName: stack.projectName,
    stage: stack.stage,
    deploymentVersion: stack.deploymentVersion,
    stackCreatedAt: stack.createdAt,
    lastInfrastructureChangeAt: stack.lastUpdatedAt,
    stageType: stageTypeForAutomaticActions({ stageName: stack.stage, explicitStageType }),
    sleepConfigured,
    natGateways,
    natInstances,
    containerServices,
    databases,
    loadBalancers,
    httpApis,
    functions,
    logGroups,
    notScanned,
    unreadable
  };
};

/** Task definition revisions older than this many are not read to find when the size last changed. */
const MAX_REVISIONS_READ = 20;

const readContainerService = async ({
  clients,
  resourceName,
  resourceType,
  childrenOf,
  window
}: {
  clients: CostScanClients;
  resourceName: string;
  resourceType: string;
  childrenOf: (resourceName: string, type: string) => CfResource[];
  window: Date;
}): Promise<ContainerServiceFacts | null> => {
  const serviceArn = childrenOf(resourceName, 'AWS::ECS::Service')[0]?.physicalId;
  if (!serviceArn) return null;
  // arn:aws:ecs:<region>:<account>:service/<cluster>/<service>
  const [, clusterName, serviceName] = serviceArn.split(':').at(-1)!.split('/');
  if (!clusterName || !serviceName) return null;
  const described = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: clusterName, services: [serviceArn] })
  );
  const service = described.services?.[0];
  if (!service?.taskDefinition) return null;

  const providers = service.capacityProviderStrategy?.map((strategy) => strategy.capacityProvider) ?? [];
  const capacity: ContainerServiceFacts['capacity'] =
    service.launchType === 'FARGATE' || (providers.length && providers.every((provider) => provider === 'FARGATE'))
      ? 'fargate'
      : providers.length && providers.every((provider) => provider === 'FARGATE' || provider === 'FARGATE_SPOT')
        ? 'fargate-spot'
        : 'ec2';

  const sizeOf = async (taskDefinition: string) => {
    const response = await clients.ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition }));
    // Size, architecture, family and date only. The task definition also holds environment variables and secrets.
    const definition = response.taskDefinition;
    return {
      cpu: definition?.cpu ?? null,
      memory: definition?.memory ?? null,
      architecture: definition?.runtimePlatform?.cpuArchitecture === 'ARM64' ? ('arm64' as const) : ('x86_64' as const),
      family: definition?.family ?? null,
      registeredAt: definition?.registeredAt ?? null
    };
  };
  const current = await sizeOf(service.taskDefinition);

  // When the size last changed: walk back through revisions of the family while they have the same size.
  let sizeSince = current.registeredAt ?? service.createdAt ?? new Date();
  if (current.family && current.registeredAt && current.registeredAt > window) {
    const revisions = await clients.ecs.send(
      new ListTaskDefinitionsCommand({ familyPrefix: current.family, sort: 'DESC', maxResults: MAX_REVISIONS_READ })
    );
    for (const arn of revisions.taskDefinitionArns ?? []) {
      if (arn === service.taskDefinition) continue;
      const older = await sizeOf(arn);
      if (!older.registeredAt || older.registeredAt > sizeSince) continue;
      if (older.cpu !== current.cpu || older.memory !== current.memory) break;
      sizeSince = older.registeredAt;
      if (older.registeredAt <= window) break;
    }
  }

  const ec2Group = capacity === 'ec2' ? childrenOf(resourceName, 'AWS::AutoScaling::AutoScalingGroup')[0] : undefined;
  const ec2 = ec2Group
    ? await clients.autoScaling
        .send(new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [ec2Group.physicalId] }))
        .then((response) => {
          const instances = response.AutoScalingGroups?.[0]?.Instances ?? [];
          return {
            instanceTypes: [
              ...new Set(instances.flatMap((instance) => (instance.InstanceType ? [instance.InstanceType] : [])))
            ],
            instanceCount: instances.length
          };
        })
    : undefined;

  return {
    resourceName,
    resourceType,
    serviceArn,
    clusterName,
    serviceName,
    capacity,
    cpuVcpu: capacity === 'ec2' || !current.cpu ? null : Number(current.cpu) / 1024,
    memoryMiB: capacity === 'ec2' || !current.memory ? null : Number(current.memory),
    architecture: current.architecture,
    desiredCount: service.desiredCount ?? 0,
    // Every workload with scaling settings has a scalable target, also with a fixed count; the policies exist only when
    // the count can change.
    autoscaling: childrenOf(resourceName, 'AWS::ApplicationAutoScaling::ScalingPolicy').length > 0,
    deploymentController:
      service.deploymentController?.type === 'CODE_DEPLOY'
        ? 'code-deploy'
        : !service.deploymentController?.type || service.deploymentController.type === 'ECS'
          ? 'ecs'
          : 'other',
    publicIp: service.networkConfiguration?.awsvpcConfiguration?.assignPublicIp === 'ENABLED',
    createdAt: (service.createdAt ?? new Date()).toISOString(),
    sizeSince: sizeSince.toISOString(),
    ...(ec2 ? { ec2 } : {})
  };
};

const readDatabase = async ({
  clients,
  resourceName,
  childrenOf,
  takenAt
}: {
  clients: CostScanClients;
  resourceName: string;
  childrenOf: (resourceName: string, type: string) => CfResource[];
  takenAt: Date;
}): Promise<DatabaseFacts | null> => {
  const classSince = async (instance: DBInstance) => {
    const created = (instance.InstanceCreateTime ?? takenAt).toISOString();
    const events = await clients.rds.send(
      new DescribeEventsCommand({
        SourceIdentifier: instance.DBInstanceIdentifier,
        SourceType: 'db-instance',
        // RDS keeps 14 days of events and refuses a start time at the edge of that.
        StartTime: new Date(takenAt.getTime() - (14 * 24 - 1) * 3_600_000),
        EndTime: takenAt
      })
    );
    const changes = (events.Events ?? [])
      .filter((event) => event.Date && /instance class/i.test(event.Message ?? ''))
      .map((event) => event.Date!.toISOString())
      .toSorted();
    return changes.at(-1) ?? created;
  };
  const instanceFacts = async (
    instance: DBInstance,
    role: DatabaseInstanceFacts['role']
  ): Promise<DatabaseInstanceFacts> => ({
    identifier: instance.DBInstanceIdentifier!,
    instanceClass: instance.DBInstanceClass ?? 'unknown',
    role,
    multiAz: instance.MultiAZ === true,
    createdAt: (instance.InstanceCreateTime ?? takenAt).toISOString(),
    classSince:
      instance.DBInstanceClass === 'db.serverless'
        ? (instance.InstanceCreateTime ?? takenAt).toISOString()
        : await classSince(instance)
  });

  const clusterId = childrenOf(resourceName, 'AWS::RDS::DBCluster')[0]?.physicalId;
  if (clusterId) {
    const cluster = (await clients.rds.send(new DescribeDBClustersCommand({ DBClusterIdentifier: clusterId })))
      .DBClusters?.[0];
    if (!cluster) return null;
    const members =
      (
        await clients.rds.send(
          new DescribeDBInstancesCommand({ Filters: [{ Name: 'db-cluster-id', Values: [clusterId] }] })
        )
      ).DBInstances ?? [];
    const writers = new Set(
      (cluster.DBClusterMembers ?? [])
        .filter((member) => member.IsClusterWriter)
        .map((member) => member.DBInstanceIdentifier)
    );
    const serverless = members.some((member) => member.DBInstanceClass === 'db.serverless');
    const scaling = cluster.ServerlessV2ScalingConfiguration;
    return {
      resourceName,
      engineType: awsEngineToStacktape(cluster.Engine, serverless),
      kind: serverless ? 'aurora-serverless-v2' : 'aurora',
      deletionProtection: cluster.DeletionProtection === true,
      storageGib: null,
      hasReplicas: false,
      instances: await Promise.all(
        members
          .filter((member) => member.DBInstanceIdentifier)
          .map((member) => instanceFacts(member, writers.has(member.DBInstanceIdentifier) ? 'writer' : 'reader'))
      ),
      ...(serverless && scaling
        ? { serverlessV2: { minAcu: scaling.MinCapacity ?? 0, maxAcu: scaling.MaxCapacity ?? 0 } }
        : {})
    };
  }

  const instanceIds = childrenOf(resourceName, 'AWS::RDS::DBInstance').map((resource) => resource.physicalId);
  const instances = (
    await Promise.all(
      instanceIds.map(
        async (id) =>
          (await clients.rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: id }))).DBInstances?.[0]
      )
    )
  ).filter((instance): instance is DBInstance => !!instance?.DBInstanceIdentifier);
  const primary = instances.find((instance) => !instance.ReadReplicaSourceDBInstanceIdentifier);
  if (!primary) return null;
  return {
    resourceName,
    engineType: awsEngineToStacktape(primary.Engine, false),
    kind: 'rds',
    deletionProtection: primary.DeletionProtection === true,
    storageGib: primary.AllocatedStorage ?? null,
    hasReplicas: (primary.ReadReplicaDBInstanceIdentifiers?.length ?? 0) > 0 || instances.length > 1,
    instances: [await instanceFacts(primary, 'standalone')]
  };
};

/** GetMetricData returns at most 100,800 values per call: 100 queries of 336 hourly values stay well inside. */
const QUERIES_PER_CALL = 100;

/** Runs the scan's metric queries; a series that could not be read is absent from the result. */
export const readMetrics = async ({
  cloudWatch,
  requests,
  windowEnd,
  windowDays
}: {
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  requests: MetricRequest[];
  windowEnd: Date;
  windowDays: number;
}): Promise<Record<string, MetricSeries>> => {
  const result: Record<string, MetricSeries> = {};
  const start = windowStart(windowEnd, windowDays);
  for (let index = 0; index < requests.length; index += QUERIES_PER_CALL) {
    const batch = requests.slice(index, index + QUERIES_PER_CALL);
    const byId = new Map(batch.map((request) => [request.query.Id, request]));
    const collected = new Map<string, { timestamps: Date[]; values: number[] }>();
    let nextToken: string | undefined;
    do {
      const response = await cloudWatch.send(
        new GetMetricDataCommand({
          MetricDataQueries: batch.map((request) => request.query),
          StartTime: start,
          EndTime: windowEnd,
          ScanBy: 'TimestampAscending',
          NextToken: nextToken
        })
      );
      for (const metric of response.MetricDataResults ?? []) {
        if (!metric.Id || metric.StatusCode === 'Forbidden' || metric.StatusCode === 'InternalError') continue;
        const entry = collected.get(metric.Id) ?? { timestamps: [], values: [] };
        entry.timestamps.push(...(metric.Timestamps ?? []));
        entry.values.push(...(metric.Values ?? []));
        collected.set(metric.Id, entry);
      }
      nextToken = response.NextToken;
    } while (nextToken);
    for (const [id, data] of collected) {
      const request = byId.get(id);
      if (request) result[request.key] = toHourlySeries({ windowEnd, windowDays, ...data });
    }
  }
  return result;
};
