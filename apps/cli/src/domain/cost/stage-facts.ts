import { ApiGatewayV2Client, GetApiCommand } from '@aws-sdk/client-apigatewayv2';
import { ApplicationAutoScalingClient, DescribeScalableTargetsCommand } from '@aws-sdk/client-application-auto-scaling';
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
  DescribeServiceRevisionsCommand,
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  ECSClient,
  ListServiceDeploymentsCommand
} from '@aws-sdk/client-ecs';
import { DescribeLoadBalancersCommand, ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { GetFunctionConfigurationCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  DescribeEventsCommand,
  RDSClient,
  type DBInstance,
  type Event as RdsEvent
} from '@aws-sdk/client-rds';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { StacktapeConfig } from '@stacktape/config';
import { parseStageType, stageTypeForAutomaticActions, type StageType } from '@stacktape/console-api/stages';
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
  type StageFacts,
  type StageTypeDecision
} from '@stacktape/cost/snapshot';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { tagNames } from '@stacktape/naming/tag-names';
import type { StackInfoMap } from '@stacktape/stack-info/contracts';
import { parseYamlQuietly } from '@utils/yaml';
import { findPricedDirectives, readStoredConfig } from '../price-estimate/deploy-price';

/**
 * The AWS reads of `stacktape cost`, with the user's credentials. Every value that leaves this module is a field
 * named in the `@stacktape/cost/snapshot` types: sizes, counts, dates, identifiers. Environment variables, secrets,
 * tags and other free-form fields of the describe responses are never copied, logged or reported. The deployed config
 * is parsed quietly, kept in memory for the estimate, and only its `stackConfig.stageType` reaches the facts.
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
  applicationAutoScaling: Pick<ApplicationAutoScalingClient, 'send'>;
  httpApis: Pick<ApiGatewayV2Client, 'send'>;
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
  applicationAutoScaling: ApplicationAutoScalingClient,
  httpApis: ApiGatewayV2Client,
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

/**
 * What the Console says about the stage types of a project. `not-signed-in`: there is no Stacktape account, so no
 * Console type can apply. `unreadable`: signed in, but the types could not be read, so the stage counts as production.
 */
export type ConsoleStageTypes =
  | { state: 'not-signed-in' }
  | { state: 'unreadable'; reason: string }
  | {
      state: 'read';
      /** The project is in the organization and visible to this member. */
      projectFound: boolean;
      /** The member sees only some projects, so a project not found may still have types. */
      projectScoped: boolean;
      deployedStageTypes: Record<string, string>;
      consoleStageTypes: Record<string, string>;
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
type StackInfoResource = NonNullable<ScannedStack['stackInfo']>['resources'][string];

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
/** Resource types that work without a request reaching the stage. */
const BACKGROUND_TYPES = new Set(['worker-service', 'batch-job', 'state-machine', 'durable-workflow']);
/** Triggers that start work without a request: queues and streams, schedules, pipes. */
const BACKGROUND_TRIGGERS = new Set([
  'AWS::Lambda::EventSourceMapping',
  'AWS::Scheduler::Schedule',
  'AWS::Pipes::Pipe'
]);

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
export const errorName = (error: unknown) =>
  error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : 'error';

const awsEngineToStacktape = (engine: string | undefined, serverless: boolean) => {
  const base = engine ?? 'unknown';
  return serverless ? `${base}-serverless-v2` : base;
};

/** The config the last deploy uploaded, read quietly; never written anywhere. */
export type DeployedConfig =
  | { state: 'read'; config: StacktapeConfig; stageType: StageType | null; pricedDirectives: string[] }
  | { state: 'unreadable'; reason: string };

const readDeployedConfig = async (
  { s3 }: Pick<CostScanClients, 's3'>,
  stack: ScannedStack
): Promise<DeployedConfig> => {
  const bucket = stack.stackInfo?.metadata?.deploymentBucket?.value;
  if (typeof bucket !== 'string' || !stack.deploymentVersion) {
    return { state: 'unreadable', reason: 'the stack does not name its deployment bucket or version' };
  }
  let text: string | undefined;
  try {
    const response = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: `stp-template/${stack.deploymentVersion}.yml` })
    );
    text = await response.Body?.transformToString();
  } catch (error) {
    return { state: 'unreadable', reason: `the deployed config could not be read (${errorName(error)})` };
  }
  if (!text) return { state: 'unreadable', reason: 'the deployed config is empty' };
  let config: StacktapeConfig | string;
  try {
    config = readStoredConfig(text);
  } catch {
    return { state: 'unreadable', reason: 'the deployed config is not valid YAML' };
  }
  if (typeof config === 'string') return { state: 'unreadable', reason: `the deployed config is unusable: ${config}` };
  // Only this value is taken from the file into the facts.
  const stageType = parseStageType(
    (parseYamlQuietly(text) as { stackConfig?: { stageType?: string } } | null)?.stackConfig?.stageType
  );
  return { state: 'read', config, stageType, pricedDirectives: findPricedDirectives(config) };
};

/**
 * The stage type for changes allowed only outside production. An explicit type from the deployed config or the
 * Console's record of it wins; then the Console's chosen type; then the name. A source that could override the name
 * but could not be read makes the stage production.
 */
export const decideStageType = ({
  stage,
  projectName,
  deployed,
  console: consoleTypes
}: {
  stage: string;
  projectName: string;
  deployed: DeployedConfig;
  console: ConsoleStageTypes;
}): StageTypeDecision => {
  const consoleDeployed = consoleTypes.state === 'read' ? parseStageType(consoleTypes.deployedStageTypes[stage]) : null;
  const explicit = (deployed.state === 'read' ? deployed.stageType : null) ?? consoleDeployed;
  if (explicit) return { type: explicit, source: 'explicit' };
  if (deployed.state === 'unreadable') return { type: 'production', source: 'unreadable', detail: deployed.reason };
  if (consoleTypes.state === 'unreadable') {
    return { type: 'production', source: 'unreadable', detail: `the Console's stage types ${consoleTypes.reason}` };
  }
  if (consoleTypes.state === 'read' && !consoleTypes.projectFound && consoleTypes.projectScoped) {
    return {
      type: 'production',
      source: 'unreadable',
      detail: `the project ${projectName} is not among the projects this member can see in the Console`
    };
  }
  const consoleStageType = consoleTypes.state === 'read' ? parseStageType(consoleTypes.consoleStageTypes[stage]) : null;
  return stageTypeForAutomaticActions({ stageName: stage, consoleStageType });
};

export type StageRead = {
  facts: StageFacts;
  /** The deployed config, for B2's estimator. Never part of the facts or the output. */
  deployed: DeployedConfig;
  /** The stage has no VPC of its own: it runs in the shared network, which pays for its NAT. */
  sharedNetwork: boolean;
};

export const readStageFacts = async ({
  clients,
  stack,
  awsAccountId,
  region,
  takenAt,
  windowDays,
  consoleStageTypes
}: {
  clients: CostScanClients;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  windowDays: number;
  consoleStageTypes: ConsoleStageTypes;
}): Promise<StageRead> => {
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

  const deployed = await readDeployedConfig(clients, stack);
  const window = windowStart(takenAt, windowDays);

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

  const databases = (
    await mapLimit(
      stacktapeResources.filter(([, resource]) => resource.resourceType === 'relational-database'),
      4,
      ([resourceName]) =>
        attempt(`database ${resourceName}`, () => readDatabase({ clients, resourceName, childrenOf, takenAt }), null)
    )
  ).filter((database): database is DatabaseFacts => database !== null);

  // NAT gateways of the stack. Only those at Stacktape's own logical IDs follow `stackConfig.nat`.
  const managedNatIds = new Set(
    [0, 1, 2].map((index) => byLogicalId.get(cfLogicalNames.natGateway(index))?.physicalId).filter(Boolean)
  );
  const natGatewayIds = cfResources
    .filter((resource) => resource.type === 'AWS::EC2::NatGateway')
    .map((resource) => resource.physicalId);
  const natGateways = natGatewayIds.length
    ? await attempt(
        'NAT gateways',
        async () => {
          const response = await clients.ec2.send(new DescribeNatGatewaysCommand({ NatGatewayIds: natGatewayIds }));
          return (response.NatGateways ?? [])
            .filter((gateway) => gateway.NatGatewayId && gateway.State === 'available')
            .map((gateway) => ({
              natGatewayId: gateway.NatGatewayId!,
              createdAt: (gateway.CreateTime ?? new Date(stack.createdAt)).toISOString(),
              managedByStacktape: managedNatIds.has(gateway.NatGatewayId!)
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

  // HTTP APIs, for when the stage is used: `http-api-gateway` resources and the APIs web services create for
  // themselves. WebSocket APIs count connections and messages, not requests.
  const httpApis = await mapLimit(
    cfResources
      .filter((resource) => resource.type === 'AWS::ApiGatewayV2::Api')
      .flatMap((resource) => {
        const owner = owners.get(resource.logicalId);
        return owner && owner.resourceType !== 'websocket-api-gateway'
          ? [{ resourceName: owner.resourceName, apiId: resource.physicalId }]
          : [];
      }),
    4,
    async (api) => ({
      ...api,
      createdAt: await attempt(
        `HTTP API of ${api.resourceName}`,
        async () =>
          (await clients.httpApis.send(new GetApiCommand({ ApiId: api.apiId }))).CreatedDate?.toISOString() ?? null,
        null
      )
    })
  );

  // Every way a request could reach the stage that the counts above may miss. Sleep is priced only without any.
  const uncountedEntryTypes: Record<string, string> = {
    'AWS::CloudFront::Distribution': 'CloudFront distribution',
    'AWS::ApiGateway::RestApi': 'REST API',
    'AWS::AppSync::GraphQLApi': 'AppSync API',
    'AWS::Lambda::Url': 'function URL'
  };
  const entryPointGaps = [
    ...(unreadable.some((entry) => entry.startsWith('stack resources:'))
      ? ['the stack’s resources could not be read']
      : []),
    ...(loadBalancers.length < loadBalancerResources.length ? ['a load balancer could not be read'] : []),
    ...loadBalancers
      .filter((loadBalancer) => loadBalancer.kind === 'network')
      .map(
        (loadBalancer) =>
          `the network load balancer of ${loadBalancer.resourceName ?? loadBalancer.metricDimension} does not count requests`
      ),
    ...cfResources
      .filter(
        (resource) =>
          resource.type === 'AWS::ApiGatewayV2::Api' && !httpApis.some((api) => api.apiId === resource.physicalId)
      )
      .map(
        (resource) =>
          `the API ${owners.get(resource.logicalId)?.resourceName ?? resource.logicalId} is not an HTTP API whose requests the scan counts`
      ),
    ...httpApis
      .filter((api) => !api.createdAt)
      .map((api) => `when the HTTP API of ${api.resourceName} was created could not be read`),
    ...cfResources
      .filter((resource) => uncountedEntryTypes[resource.type])
      .map(
        (resource) =>
          `the ${uncountedEntryTypes[resource.type]} ${owners.get(resource.logicalId)?.resourceName ?? resource.logicalId} is not counted`
      )
  ];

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

  const backgroundWork = stacktapeResources
    .filter(([resourceName, resource]) => {
      if (STRUCTURAL_TYPES.has(resource.resourceType)) return false;
      if (BACKGROUND_TYPES.has(resource.resourceType)) return true;
      const triggers = (childLogicalIds.get(resourceName) ?? []).map((logicalId) => byLogicalId.get(logicalId)?.type);
      return triggers.some(
        (type) =>
          (type !== undefined && BACKGROUND_TRIGGERS.has(type)) ||
          (type === 'AWS::Events::Rule' && FUNCTION_TYPES.has(resource.resourceType))
      );
    })
    .map(([resourceName]) => resourceName);

  const sleepConfigured = stacktapeResources.some(
    ([, resource]) =>
      (resource.outputs as { stacktapeFeature?: unknown } | undefined)?.stacktapeFeature === 'stage-power'
  );
  const notScanned = stacktapeResources
    .filter(([, resource]) => !SCANNED_TYPES.has(resource.resourceType) && !STRUCTURAL_TYPES.has(resource.resourceType))
    .map(([resourceName, resource]) => ({ resourceName, resourceType: resource.resourceType }));

  return {
    deployed,
    sharedNetwork: !cfResources.some((resource) => resource.type === 'AWS::EC2::VPC'),
    facts: {
      awsAccountId,
      region,
      stackName: stack.stackName,
      stackId: stack.stackId,
      projectName: stack.projectName,
      stage: stack.stage,
      deploymentVersion: stack.deploymentVersion,
      stackCreatedAt: stack.createdAt,
      lastInfrastructureChangeAt: stack.lastUpdatedAt,
      stageType: decideStageType({
        stage: stack.stage,
        projectName: stack.projectName,
        deployed,
        console: consoleStageTypes
      }),
      // No trusted source marks previews yet; a stage name never does.
      preview: false,
      sleepConfigured,
      backgroundWork,
      entryPointGaps,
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
    }
  };
};

/** Deployments older than the window, or beyond this many, are not read to find when the size last changed. */
const MAX_DEPLOYMENTS_READ = 50;

type TaskSize = {
  cpu: string | null;
  memory: string | null;
  architecture: 'x86_64' | 'arm64';
  /** The containers' CPU reservations added up; null when a container's reservation is not a number. */
  containerCpuUnits: number | null;
};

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

  const sizes = new Map<string, Promise<TaskSize>>();
  const sizeOf = (taskDefinition: string) => {
    let size = sizes.get(taskDefinition);
    if (!size) {
      size = clients.ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition })).then((response) => {
        // Size, architecture and CPU reservations only. The task definition also holds environment variables and
        // secrets.
        const definition = response.taskDefinition;
        const containers = definition?.containerDefinitions;
        const reservations = (containers ?? []).map((container) => container.cpu ?? 0);
        return {
          cpu: definition?.cpu ?? null,
          memory: definition?.memory ?? null,
          architecture: definition?.runtimePlatform?.cpuArchitecture === 'ARM64' ? 'arm64' : 'x86_64',
          containerCpuUnits:
            containers?.length && reservations.every((units) => Number.isFinite(units) && units >= 0)
              ? reservations.reduce((sum, units) => sum + units, 0)
              : null
        };
      });
      sizes.set(taskDefinition, size);
    }
    return size;
  };
  const current = await sizeOf(service.taskDefinition);
  const sizeSince = await readSizeSince({ clients, clusterName, serviceArn, current, sizeOf, window }).catch(
    () => null
  );

  const ec2Group = capacity === 'ec2' ? childrenOf(resourceName, 'AWS::AutoScaling::AutoScalingGroup')[0] : undefined;
  const ec2 = ec2Group
    ? await clients.autoScaling
        .send(new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [ec2Group.physicalId] }))
        .then((response) => {
          const counts = new Map<string, number>();
          for (const instance of response.AutoScalingGroups?.[0]?.Instances ?? []) {
            if (instance.InstanceType) counts.set(instance.InstanceType, (counts.get(instance.InstanceType) ?? 0) + 1);
          }
          return { instances: [...counts].map(([instanceType, count]) => ({ instanceType, count })) };
        })
    : undefined;

  // Every workload with scaling settings has a scalable target, also with a fixed count; the policies exist only when
  // the count can change.
  const autoscaling = childrenOf(resourceName, 'AWS::ApplicationAutoScaling::ScalingPolicy').length > 0;
  const minCount = autoscaling
    ? await clients.applicationAutoScaling
        .send(
          new DescribeScalableTargetsCommand({
            ServiceNamespace: 'ecs',
            ResourceIds: [`service/${clusterName}/${serviceName}`]
          })
        )
        .then((response) => response.ScalableTargets?.[0]?.MinCapacity ?? null)
        .catch(() => null)
    : null;

  return {
    resourceName,
    resourceType,
    serviceArn,
    clusterName,
    serviceName,
    capacity,
    cpuVcpu: capacity === 'ec2' || !current.cpu ? null : Number(current.cpu) / 1024,
    memoryMiB: capacity === 'ec2' || !current.memory ? null : Number(current.memory),
    containerCpuUnits: current.containerCpuUnits,
    architecture: current.architecture,
    desiredCount: service.desiredCount ?? 0,
    autoscaling,
    minCount,
    deploymentController:
      service.deploymentController?.type === 'CODE_DEPLOY'
        ? 'code-deploy'
        : !service.deploymentController?.type || service.deploymentController.type === 'ECS'
          ? 'ecs'
          : 'other',
    publicIp: service.networkConfiguration?.awsvpcConfiguration?.assignPublicIp === 'ENABLED',
    createdAt: (service.createdAt ?? new Date()).toISOString(),
    sizeSince,
    ...(ec2 ? { ec2 } : {})
  };
};

/**
 * Since when the service has run today's CPU and memory without a break, from its deployments in the window, newest
 * first: a deploy of an older revision with another size ends the run. Without deployments in the window the size held
 * for all of it. Null when the history could not be read.
 */
const readSizeSince = async ({
  clients,
  clusterName,
  serviceArn,
  current,
  sizeOf,
  window
}: {
  clients: CostScanClients;
  clusterName: string;
  serviceArn: string;
  current: TaskSize;
  sizeOf: (taskDefinition: string) => Promise<TaskSize>;
  window: Date;
}): Promise<string | null> => {
  const deployments: Array<{ revisionArn: string; startedAt: Date }> = [];
  let nextToken: string | undefined;
  do {
    const page = await clients.ecs.send(
      new ListServiceDeploymentsCommand({
        cluster: clusterName,
        service: serviceArn,
        createdAt: { after: window },
        nextToken,
        maxResults: 20
      })
    );
    for (const deployment of page.serviceDeployments ?? []) {
      const startedAt = deployment.startedAt ?? deployment.createdAt;
      if (deployment.targetServiceRevisionArn && startedAt)
        deployments.push({ revisionArn: deployment.targetServiceRevisionArn, startedAt });
    }
    nextToken = page.nextToken;
  } while (nextToken && deployments.length < MAX_DEPLOYMENTS_READ);
  if (nextToken) return null;
  if (!deployments.length) return window.toISOString();

  const revisionArns = [...new Set(deployments.map((deployment) => deployment.revisionArn))];
  const taskDefinitionOf = new Map<string, string>();
  for (let index = 0; index < revisionArns.length; index += 20) {
    const response = await clients.ecs.send(
      new DescribeServiceRevisionsCommand({ serviceRevisionArns: revisionArns.slice(index, index + 20) })
    );
    for (const revision of response.serviceRevisions ?? []) {
      if (revision.serviceRevisionArn && revision.taskDefinition)
        taskDefinitionOf.set(revision.serviceRevisionArn, revision.taskDefinition);
    }
  }
  let since: Date | null = null;
  for (const deployment of deployments.toSorted((a, b) => b.startedAt.getTime() - a.startedAt.getTime())) {
    const taskDefinition = taskDefinitionOf.get(deployment.revisionArn);
    if (!taskDefinition) return null;
    const size = await sizeOf(taskDefinition);
    if (size.cpu !== current.cpu || size.memory !== current.memory) break;
    since = deployment.startedAt;
  }
  // The newest deployment had another size (it is still rolling out): nothing at today's size is measured yet.
  return since?.toISOString() ?? null;
};

/** The newest instance class change among all RDS events of the last 14 days, read to the end. */
const readClassSince = async ({
  clients,
  instance,
  takenAt
}: {
  clients: CostScanClients;
  instance: DBInstance;
  takenAt: Date;
}): Promise<string | null> => {
  const events: RdsEvent[] = [];
  let marker: string | undefined;
  for (let page = 0; page < 20; page++) {
    const response = await clients.rds.send(
      new DescribeEventsCommand({
        SourceIdentifier: instance.DBInstanceIdentifier,
        SourceType: 'db-instance',
        // RDS keeps 14 days of events and refuses a start time at the edge of that.
        StartTime: new Date(takenAt.getTime() - (14 * 24 - 1) * 3_600_000),
        EndTime: takenAt,
        Marker: marker
      })
    );
    events.push(...(response.Events ?? []));
    marker = response.Marker;
    if (!marker) break;
  }
  if (marker) return null;
  const changes = events
    .filter((event) => event.Date && /instance class/i.test(event.Message ?? ''))
    .map((event) => event.Date!.toISOString())
    .toSorted();
  return changes.at(-1) ?? (instance.InstanceCreateTime ?? takenAt).toISOString();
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
  const instanceFacts = async (
    instance: DBInstance,
    role: DatabaseInstanceFacts['role'],
    aurora: boolean
  ): Promise<DatabaseInstanceFacts> => ({
    identifier: instance.DBInstanceIdentifier!,
    instanceClass: instance.DBInstanceClass ?? 'unknown',
    role,
    multiAz: instance.MultiAZ === true,
    createdAt: (instance.InstanceCreateTime ?? takenAt).toISOString(),
    classSince:
      instance.DBInstanceClass === 'db.serverless'
        ? (instance.InstanceCreateTime ?? takenAt).toISOString()
        : await readClassSince({ clients, instance, takenAt }).catch(() => null),
    storage:
      aurora || instance.AllocatedStorage === undefined
        ? null
        : { gib: instance.AllocatedStorage, type: instance.StorageType ?? 'unknown' }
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
      auroraStorage: cluster.StorageType === 'aurora-iopt1' ? 'io-optimized' : 'standard',
      instances: await Promise.all(
        members
          .filter((member) => member.DBInstanceIdentifier)
          .map((member) => instanceFacts(member, writers.has(member.DBInstanceIdentifier) ? 'writer' : 'reader', true))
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
    auroraStorage: null,
    instances: await Promise.all([
      instanceFacts(primary, 'standalone', false),
      ...instances.filter((instance) => instance !== primary).map((replica) => instanceFacts(replica, 'replica', false))
    ])
  };
};

/** GetMetricData returns at most 100,800 values per call: 100 queries of 336 hourly values stay well inside. */
const QUERIES_PER_CALL = 100;

/**
 * Runs the scan's metric queries. Only series read completely are returned: a query CloudWatch refused, answered in
 * part or failed with is unknown, and its key is in `unreadable`, never a series of zeros. A failed batch does not
 * discard the batches before it.
 */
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
}): Promise<{ series: Record<string, MetricSeries>; unreadable: string[] }> => {
  const series: Record<string, MetricSeries> = {};
  const unreadable: string[] = [];
  const start = windowStart(windowEnd, windowDays);
  for (let index = 0; index < requests.length; index += QUERIES_PER_CALL) {
    const batch = requests.slice(index, index + QUERIES_PER_CALL);
    const collected = new Map<string, { timestamps: Date[]; values: number[]; complete: boolean }>();
    try {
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
          if (!metric.Id) continue;
          const entry = collected.get(metric.Id) ?? { timestamps: [], values: [], complete: true };
          entry.timestamps.push(...(metric.Timestamps ?? []));
          entry.values.push(...(metric.Values ?? []));
          // PartialData with a NextToken continues on the next page; any other status leaves the series incomplete.
          if (metric.StatusCode !== 'Complete' && !(metric.StatusCode === 'PartialData' && response.NextToken))
            entry.complete = false;
          collected.set(metric.Id, entry);
        }
        nextToken = response.NextToken;
      } while (nextToken);
    } catch {
      for (const request of batch) unreadable.push(request.key);
      continue;
    }
    for (const request of batch) {
      const data = collected.get(request.query.Id);
      if (!data?.complete) {
        unreadable.push(request.key);
        continue;
      }
      series[request.key] = toHourlySeries({ windowEnd, windowDays, ...data });
    }
  }
  return { series, unreadable };
};
