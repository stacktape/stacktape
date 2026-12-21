import { clusterCannotStop, instanceCannotStop } from './sleep-plan';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { tagNames } from '@stacktape/naming/tag-names';
import type { StackInfoMap } from '@stacktape/stack-info/contracts';
import {
  smallerDatabaseClasses,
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
  type SmallerClassFacts,
  type StageFacts,
  type StageTypeDecision
} from './snapshot';

/**
 * The AWS reads of a cost scan, shared by `stacktape cost` (the user's credentials) and the Console's daily analysis
 * (the connection's role with a read-only session policy), so both read the same things the same way. The package
 * sends nothing itself: each caller passes a `send` that runs one operation of `COST_SCAN_OPERATIONS` with its own AWS
 * SDK clients, and must refuse anything else.
 *
 * The response types below name the only fields a scan reads. Every value that leaves this module is a field of the
 * `./snapshot` types: sizes, counts, dates, identifiers. Environment variables, secrets, tags and other free-form fields
 * of a describe response are never copied, logged or reported; an error is reported by its name only.
 */

type Tag = { Key?: string; Value?: string };
type Output = { OutputKey?: string; OutputValue?: string };

/** Each operation a scan sends, with the parts of its input and response the scan uses. */
export type CostScanApi = {
  'cloudformation:DescribeStacks': {
    input: { StackName?: string; NextToken?: string | undefined };
    output: {
      Stacks?: Array<{
        StackName?: string;
        StackId?: string;
        StackStatus?: string;
        CreationTime?: Date;
        LastUpdatedTime?: Date;
        Tags?: Tag[];
        Outputs?: Output[];
      }>;
      NextToken?: string;
    };
  };
  'cloudformation:ListStackResources': {
    input: { StackName: string; NextToken?: string | undefined };
    output: {
      StackResourceSummaries?: Array<{
        LogicalResourceId?: string;
        PhysicalResourceId?: string;
        ResourceType?: string;
      }>;
      NextToken?: string;
    };
  };
  's3:GetObject': {
    input: { Bucket: string; Key: string };
    output: { Body?: { transformToString: () => Promise<string> } };
  };
  's3:ListObjectsV2': {
    input: { Bucket: string; Prefix: string; MaxKeys: number };
    output: { Contents?: Array<{ Key?: string }> };
  };
  'ecs:DescribeServices': {
    input: { cluster: string; services: string[] };
    output: {
      services?: Array<{
        taskDefinition?: string;
        launchType?: string;
        capacityProviderStrategy?: Array<{ capacityProvider?: string }>;
        desiredCount?: number;
        deploymentController?: { type?: string };
        networkConfiguration?: { awsvpcConfiguration?: { assignPublicIp?: string } };
        serviceRegistries?: Array<{ registryArn?: string }>;
        deployments?: Array<{ status?: string; serviceConnectConfiguration?: { enabled?: boolean } }>;
        schedulingStrategy?: string;
        createdAt?: Date;
      }>;
    };
  };
  'ecs:DescribeTaskDefinition': {
    input: { taskDefinition: string };
    output: {
      taskDefinition?: {
        cpu?: string;
        memory?: string;
        runtimePlatform?: { cpuArchitecture?: string };
        containerDefinitions?: Array<{ cpu?: number }>;
      };
    };
  };
  'ecs:ListServiceDeployments': {
    input: {
      cluster: string;
      service: string;
      createdAt: { after: Date };
      nextToken?: string | undefined;
      maxResults: number;
    };
    output: {
      serviceDeployments?: Array<{ targetServiceRevisionArn?: string; startedAt?: Date; createdAt?: Date }>;
      nextToken?: string;
    };
  };
  'ecs:DescribeServiceRevisions': {
    input: { serviceRevisionArns: string[] };
    output: { serviceRevisions?: Array<{ serviceRevisionArn?: string; taskDefinition?: string }> };
  };
  'autoscaling:DescribeAutoScalingGroups': {
    input: { AutoScalingGroupNames: string[] };
    output: { AutoScalingGroups?: Array<{ Instances?: Array<{ InstanceType?: string }> }> };
  };
  'application-autoscaling:DescribeScalableTargets': {
    input: { ServiceNamespace: 'ecs'; ResourceIds: string[] };
    output: { ScalableTargets?: Array<{ MinCapacity?: number }> };
  };
  'ec2:DescribeNatGateways': {
    input: { NatGatewayIds: string[] };
    output: { NatGateways?: Array<{ NatGatewayId?: string; State?: string; CreateTime?: Date }> };
  };
  'elasticloadbalancing:DescribeLoadBalancers': {
    input: { LoadBalancerArns: string[] };
    output: { LoadBalancers?: Array<{ LoadBalancerArn?: string; Type?: string; CreatedTime?: Date }> };
  };
  'apigateway:GetApi': {
    input: { ApiId: string };
    output: { CreatedDate?: Date };
  };
  'lambda:GetFunctionConfiguration': {
    input: { FunctionName: string };
    output: { MemorySize?: number; Architectures?: string[] };
  };
  'logs:DescribeLogGroups': {
    input: { logGroupNamePrefix: string; limit: number };
    output: {
      logGroups?: Array<{
        logGroupName?: string;
        retentionInDays?: number;
        storedBytes?: number;
        creationTime?: number;
        logGroupClass?: string;
      }>;
    };
  };
  'rds:DescribeDBInstances': {
    input: { DBInstanceIdentifier?: string; Filters?: Array<{ Name: string; Values: string[] }> };
    output: { DBInstances?: RdsInstance[] };
  };
  'rds:DescribeDBClusters': {
    input: { DBClusterIdentifier: string };
    output: {
      DBClusters?: Array<{
        Engine?: string;
        EngineMode?: string;
        DeletionProtection?: boolean;
        StorageType?: string;
        ReplicationSourceIdentifier?: string;
        ReadReplicaIdentifiers?: string[];
        DBClusterMembers?: Array<{ DBInstanceIdentifier?: string; IsClusterWriter?: boolean }>;
        ServerlessV2ScalingConfiguration?: { MinCapacity?: number; MaxCapacity?: number };
      }>;
    };
  };
  'rds:DescribeEvents': {
    input: {
      SourceIdentifier: string;
      SourceType: 'db-instance';
      StartTime: Date;
      EndTime: Date;
      Marker?: string | undefined;
    };
    output: { Events?: Array<{ Date?: Date; Message?: string }>; Marker?: string };
  };
  'rds:DescribeOrderableDBInstanceOptions': {
    input: {
      Engine: string;
      EngineVersion: string;
      DBInstanceClass: string;
      LicenseModel?: string | undefined;
      Marker?: string | undefined;
    };
    output: {
      OrderableDBInstanceOptions?: Array<{
        StorageType?: string;
        MultiAZCapable?: boolean;
        MinStorageSize?: number;
        MaxStorageSize?: number;
      }>;
      Marker?: string;
    };
  };
  'ec2:DescribeInstanceTypes': {
    input: { InstanceTypes: string[] };
    output: {
      InstanceTypes?: Array<{
        InstanceType?: string;
        EbsInfo?: { EbsOptimizedInfo?: { BaselineThroughputInMBps?: number; BaselineIops?: number } };
      }>;
    };
  };
  'cloudwatch:GetMetricData': {
    input: {
      MetricDataQueries: MetricRequest['query'][];
      StartTime: Date;
      EndTime: Date;
      ScanBy: 'TimestampAscending';
      NextToken?: string | undefined;
    };
    output: {
      MetricDataResults?: Array<{ Id?: string; Timestamps?: Date[]; Values?: number[]; StatusCode?: string }>;
      NextToken?: string;
    };
  };
};

type RdsInstance = {
  DBInstanceIdentifier?: string;
  DBInstanceClass?: string;
  Engine?: string;
  EngineVersion?: string;
  LicenseModel?: string;
  MultiAZ?: boolean;
  AllocatedStorage?: number;
  StorageType?: string;
  DeletionProtection?: boolean;
  InstanceCreateTime?: Date;
  ReadReplicaSourceDBInstanceIdentifier?: string;
  ReadReplicaDBInstanceIdentifiers?: string[];
  ReadReplicaDBClusterIdentifiers?: string[];
  DBClusterIdentifier?: string;
};

export type CostScanOperation = keyof CostScanApi;

/**
 * Every operation a scan sends, with the SDK client that sends it and the IAM action it needs. A caller's `send` runs
 * these and nothing else; the Console's session policy allows exactly these actions. A new read in the scan is added
 * here on purpose, after checking that it changes nothing an observer would notice.
 */
export const COST_SCAN_OPERATIONS: Readonly<
  Record<CostScanOperation, { client: string; command: string; iamAction: string }>
> = {
  'cloudformation:DescribeStacks': {
    client: 'CloudFormationClient',
    command: 'DescribeStacks',
    iamAction: 'cloudformation:DescribeStacks'
  },
  'cloudformation:ListStackResources': {
    client: 'CloudFormationClient',
    command: 'ListStackResources',
    iamAction: 'cloudformation:ListStackResources'
  },
  's3:GetObject': { client: 'S3Client', command: 'GetObject', iamAction: 's3:GetObject' },
  // Only to tell a stored config that is not there from one that is refused: S3 answers both with 403 to a caller
  // that may not list. Callers grant it for the stage's own bucket and config prefix only.
  's3:ListObjectsV2': { client: 'S3Client', command: 'ListObjectsV2', iamAction: 's3:ListBucket' },
  'ecs:DescribeServices': { client: 'ECSClient', command: 'DescribeServices', iamAction: 'ecs:DescribeServices' },
  'ecs:DescribeTaskDefinition': {
    client: 'ECSClient',
    command: 'DescribeTaskDefinition',
    iamAction: 'ecs:DescribeTaskDefinition'
  },
  'ecs:ListServiceDeployments': {
    client: 'ECSClient',
    command: 'ListServiceDeployments',
    iamAction: 'ecs:ListServiceDeployments'
  },
  'ecs:DescribeServiceRevisions': {
    client: 'ECSClient',
    command: 'DescribeServiceRevisions',
    iamAction: 'ecs:DescribeServiceRevisions'
  },
  'autoscaling:DescribeAutoScalingGroups': {
    client: 'AutoScalingClient',
    command: 'DescribeAutoScalingGroups',
    iamAction: 'autoscaling:DescribeAutoScalingGroups'
  },
  'application-autoscaling:DescribeScalableTargets': {
    client: 'ApplicationAutoScalingClient',
    command: 'DescribeScalableTargets',
    iamAction: 'application-autoscaling:DescribeScalableTargets'
  },
  'ec2:DescribeNatGateways': {
    client: 'EC2Client',
    command: 'DescribeNatGateways',
    iamAction: 'ec2:DescribeNatGateways'
  },
  'elasticloadbalancing:DescribeLoadBalancers': {
    client: 'ElasticLoadBalancingV2Client',
    command: 'DescribeLoadBalancers',
    iamAction: 'elasticloadbalancing:DescribeLoadBalancers'
  },
  // API Gateway authorizes reads by HTTP method on the API's path.
  'apigateway:GetApi': { client: 'ApiGatewayV2Client', command: 'GetApi', iamAction: 'apigateway:GET' },
  // The configuration also holds the function's environment; only the memory size and architecture are kept.
  'lambda:GetFunctionConfiguration': {
    client: 'LambdaClient',
    command: 'GetFunctionConfiguration',
    iamAction: 'lambda:GetFunctionConfiguration'
  },
  'logs:DescribeLogGroups': {
    client: 'CloudWatchLogsClient',
    command: 'DescribeLogGroups',
    iamAction: 'logs:DescribeLogGroups'
  },
  'rds:DescribeDBInstances': {
    client: 'RDSClient',
    command: 'DescribeDBInstances',
    iamAction: 'rds:DescribeDBInstances'
  },
  'rds:DescribeDBClusters': { client: 'RDSClient', command: 'DescribeDBClusters', iamAction: 'rds:DescribeDBClusters' },
  'rds:DescribeEvents': { client: 'RDSClient', command: 'DescribeEvents', iamAction: 'rds:DescribeEvents' },
  // Whether a smaller database class can be ordered for the engine version in this region.
  'rds:DescribeOrderableDBInstanceOptions': {
    client: 'RDSClient',
    command: 'DescribeOrderableDBInstanceOptions',
    iamAction: 'rds:DescribeOrderableDBInstanceOptions'
  },
  // The storage throughput and IOPS an instance size sustains (a database class has its EC2 size's limits).
  'ec2:DescribeInstanceTypes': {
    client: 'EC2Client',
    command: 'DescribeInstanceTypes',
    iamAction: 'ec2:DescribeInstanceTypes'
  },
  'cloudwatch:GetMetricData': {
    client: 'CloudWatchClient',
    command: 'GetMetricData',
    iamAction: 'cloudwatch:GetMetricData'
  }
};

/** Runs one scan operation. The caller's implementation refuses any operation outside `COST_SCAN_OPERATIONS`. */
export type CostScanSend = <Operation extends CostScanOperation>(
  operation: Operation,
  input: CostScanApi[Operation]['input']
) => Promise<CostScanApi[Operation]['output']>;

/**
 * Reads a caller may leave unwired. The scan treats them as unreadable: what they would show stays unknown, and the
 * findings that need it stay without a figure.
 */
type OptionalOperation = 'rds:DescribeOrderableDBInstanceOptions' | 'ec2:DescribeInstanceTypes';

type Handler<Operation extends CostScanOperation> = (
  input: CostScanApi[Operation]['input']
) => Promise<CostScanApi[Operation]['output']>;

/**
 * One handler per operation, so the type checker proves a caller wires every required operation and that its SDK's
 * request and response fit the types above.
 */
export type CostScanHandlers = {
  [Operation in Exclude<CostScanOperation, OptionalOperation>]: Handler<Operation>;
} & { [Operation in OptionalOperation]?: Handler<Operation> };

/** A `send` over a caller's handlers. An operation without a handler is refused before anything is sent. */
export const sendThrough =
  (handlers: CostScanHandlers): CostScanSend =>
  (operation, input) => {
    if (!Object.hasOwn(COST_SCAN_OPERATIONS, operation)) {
      return Promise.reject(Object.assign(new Error('A cost scan only reads.'), { name: 'CostScanWriteRefused' }));
    }
    const handler = handlers[operation] as Handler<typeof operation> | undefined;
    if (!handler) {
      return Promise.reject(
        Object.assign(new Error('This caller does not read it.'), { name: 'CostScanReadNotWired' })
      );
    }
    return handler(input);
  };

/** The AWS error's name only: messages can quote ARNs, account details or values. */
export const errorName = (error: unknown) =>
  error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : 'error';

// ---------------------------------------------------------------------------------------------------------------
// Stacks

/** A deployed Stacktape stack, as `DescribeStacks` shows it. */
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

type DescribedStack = NonNullable<CostScanApi['cloudformation:DescribeStacks']['output']['Stacks']>[number];

const SCANNABLE_STATUSES = /_COMPLETE$/;

/**
 * A settled Stacktape stack, or null for a stack that is changing, deleted or not Stacktape's. The project and stage
 * come from the stack's Stacktape tags, or from `identity` when the caller already knows them (the Console reads them
 * from the template description).
 */
export const scannedStackOf = (
  stack: DescribedStack,
  identity?: { projectName: string; stage: string }
): ScannedStack | null => {
  if (!SCANNABLE_STATUSES.test(stack.StackStatus ?? '') || stack.StackStatus === 'DELETE_COMPLETE') return null;
  const tag = (key: string) => stack.Tags?.find((candidate) => candidate.Key === key)?.Value;
  const output = (key: string) => stack.Outputs?.find((candidate) => candidate.OutputKey === key)?.OutputValue;
  const stage = tag(tagNames.stage()) ?? identity?.stage;
  const projectName = tag(tagNames.projectName()) ?? identity?.projectName;
  if (!stack.StackName || !stack.StackId || !stage || !projectName || !stack.CreationTime) return null;
  let stackInfo: StackInfoMap | null = null;
  try {
    stackInfo = JSON.parse(output(outputNames.stackInfoMap()) ?? 'null') as StackInfoMap | null;
  } catch {
    stackInfo = null;
  }
  return {
    stackName: stack.StackName,
    stackId: stack.StackId,
    projectName,
    stage,
    createdAt: stack.CreationTime.toISOString(),
    lastUpdatedAt: (stack.LastUpdatedTime ?? stack.CreationTime).toISOString(),
    deploymentVersion: output(outputNames.deploymentVersion()) ?? null,
    stackInfo
  };
};

/** The Stacktape stacks in the region, optionally of one stage and project. */
export const listStacktapeStacks = async (
  send: CostScanSend,
  { stage, projectName }: { stage?: string; projectName?: string } = {}
): Promise<ScannedStack[]> => {
  const stacks: DescribedStack[] = [];
  let nextToken: string | undefined;
  do {
    const page = await send('cloudformation:DescribeStacks', { NextToken: nextToken });
    stacks.push(...(page.Stacks ?? []));
    nextToken = page.NextToken;
  } while (nextToken);
  return stacks
    .flatMap((stack) => scannedStackOf(stack) ?? [])
    .filter((stack) => (!stage || stack.stage === stage) && (!projectName || stack.projectName === projectName))
    .toSorted((a, b) => a.stackName.localeCompare(b.stackName));
};

/** The config the stack's last deploy stored, as text, or why it could not be read. It is never written anywhere. */
export const readDeployedConfigText = async (send: CostScanSend, stack: ScannedStack): Promise<DeployedConfigText> => {
  const bucket = stack.stackInfo?.metadata?.deploymentBucket?.value;
  if (typeof bucket !== 'string' || !stack.deploymentVersion) {
    return { state: 'absent', reason: 'the stack does not name its deployment bucket or version' };
  }
  const read = await readStoredObject(send, bucket, `stp-template/${stack.deploymentVersion}.yml`);
  if (read.state === 'absent') return { state: 'absent', reason: 'the deployed config is no longer stored' };
  if (read.state === 'unreadable') {
    return {
      state: 'unreadable',
      reason: `the deployed config could not be read (${read.failedRead})`,
      failedRead: read.failedRead
    };
  }
  // An empty file is read, not absent: it cannot be used, so the stage type it may declare is unknown.
  return { state: 'read', text: read.text };
};

/**
 * The state record the stage's runtime keeps in the deployment bucket (`StageStateRecord` and `STAGE_STATE_S3_KEY` in
 * the CLI's `helper-lambdas/stage-runtime`). The scan reads only its production mark.
 */
export const STAGE_STATE_KEY = 'stacktape-feature-state.json';

/**
 * Whether the stage's runtime counts it as production whatever its deployed config says: a deploy said production, or
 * a release came back (a failed promotion) while the stage counted as production. Sleep, spend protection and database
 * resizing then refuse to act without asking, so a change allowed only outside production must not be offered either.
 * `none`: no record (no feature deployed) or no mark in it. `unreadable`: the record exists but could not be read or
 * parsed; it may hold a mark.
 */
export type ProductionMarkRead =
  | { state: 'marked'; why: string }
  | { state: 'none' }
  | { state: 'unreadable'; failedRead: string };

export const readProductionMark = async (send: CostScanSend, stack: ScannedStack): Promise<ProductionMarkRead> => {
  const bucket = stack.stackInfo?.metadata?.deploymentBucket?.value;
  if (typeof bucket !== 'string') return { state: 'none' };
  const read = await readStoredObject(send, bucket, STAGE_STATE_KEY);
  if (read.state === 'absent') return { state: 'none' };
  if (read.state === 'unreadable') return read;
  let production: unknown;
  try {
    production = (JSON.parse(read.text) as { production?: unknown } | null)?.production;
  } catch {
    return { state: 'unreadable', failedRead: 'the stage state record is not valid JSON' };
  }
  if (production === undefined || production === null) return { state: 'none' };
  const why = (production as { why?: unknown }).why;
  return { state: 'marked', why: typeof why === 'string' ? why : 'A deploy or rollback recorded it as production.' };
};

/**
 * The stage type with the runtime's production mark applied: a mark, or a record that could not be read, makes the
 * stage production whatever the deployed config, the Console or the name say.
 */
export const withProductionMark = (decision: StageTypeDecision, mark: ProductionMarkRead): StageTypeDecision => {
  if (decision.type === 'production') return decision;
  if (mark.state === 'marked') return { type: 'production', source: 'marked', detail: mark.why };
  if (mark.state === 'unreadable') {
    return {
      type: 'production',
      source: 'unreadable',
      detail: `the stage's record of whether it counts as production could not be read (${mark.failedRead})`
    };
  }
  return decision;
};

/**
 * One object of a stack's deployment bucket: read, known not to be there, or unreadable. A missing object is a 404
 * (`NoSuchKey`) to a caller that may list the bucket and a 403 to one that may not, so a refusal is checked with a
 * listing of that one key: only an empty listing proves the object is not there.
 */
export const readStoredObject = async (
  send: CostScanSend,
  bucket: string,
  key: string
): Promise<{ state: 'read'; text: string } | { state: 'absent' } | { state: 'unreadable'; failedRead: string }> => {
  try {
    const response = await send('s3:GetObject', { Bucket: bucket, Key: key });
    return { state: 'read', text: (await response.Body?.transformToString()) ?? '' };
  } catch (error) {
    const name = errorName(error);
    if (name === 'NoSuchKey') return { state: 'absent' };
    if (name !== 'AccessDenied') return { state: 'unreadable', failedRead: name };
    try {
      const listed = await send('s3:ListObjectsV2', { Bucket: bucket, Prefix: key, MaxKeys: 1 });
      return (listed.Contents ?? []).some((object) => object.Key === key)
        ? { state: 'unreadable', failedRead: name }
        : { state: 'absent' };
    } catch (listError) {
      return { state: 'unreadable', failedRead: `${name}, listing ${errorName(listError)}` };
    }
  }
};

/**
 * The stored config of a stack's current deploy: read; known to be absent (no bucket or version named, no such object),
 * which says nothing about the stage; or unreadable now (`failedRead` names the error), which may change tomorrow.
 */
export type DeployedConfigText =
  | { state: 'read'; text: string }
  | { state: 'absent'; reason: string }
  | { state: 'unreadable'; reason: string; failedRead: string };

/**
 * A `send` that records every operation that failed, with its error's name, while passing the error on. Reads that
 * fail are caught inside the scan so it can report what it could read (the CLI's need); a caller that may retire
 * findings needs to know that any read failed (the Console's need).
 */
export const recordingFailures = (send: CostScanSend) => {
  const failures: string[] = [];
  const recording: CostScanSend = async (operation, input) => {
    try {
      return await send(operation, input);
    } catch (error) {
      failures.push(`${operation}: ${errorName(error)}`);
      throw error;
    }
  };
  return { send: recording, failures };
};

// ---------------------------------------------------------------------------------------------------------------
// Stage facts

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
  'application-load-balancer',
  'bastion'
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
/** Entry points whose requests the scan does not count. */
const UNCOUNTED_ENTRY_TYPES = new Map([
  ['AWS::CloudFront::Distribution', 'CloudFront distribution'],
  ['AWS::ApiGateway::RestApi', 'REST API'],
  ['AWS::AppSync::GraphQLApi', 'AppSync API'],
  ['AWS::Lambda::Url', 'function URL']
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

const awsEngineToStacktape = (engine: string | undefined, serverless: boolean) => {
  const base = engine ?? 'unknown';
  return serverless ? `${base}-serverless-v2` : base;
};

export type StageFactsRead = {
  facts: StageFacts;
  /** The stage has no VPC of its own: it runs in the shared network, which pays for its NAT. */
  sharedNetwork: boolean;
};

/** The workflows of Stacktape's own features are named `stp_…`. */
const isStacktapeOwn = (resourceName: string) => resourceName.startsWith('stp_');

/**
 * Reads one stage's facts. A read that fails is named in `facts.unreadable` (by the error's name) and the scan goes
 * on; what it would have shown is missing, never zero. The stage type is decided by the caller, which knows where it
 * can be read from (the deployed config, the Console).
 */
export const readStageFacts = async ({
  send,
  stack,
  awsAccountId,
  region,
  takenAt,
  windowDays,
  stageType
}: {
  send: CostScanSend;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  windowDays: number;
  stageType: StageTypeDecision;
}): Promise<StageFactsRead> => {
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
        const page = await send('cloudformation:ListStackResources', {
          StackName: stack.stackId,
          NextToken: nextToken
        });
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
  // Stacktape's helper functions sit under `SHARED_GLOBAL`.
  const stacktapeOwnLogicalIds = new Set(
    stacktapeResources
      .filter(([resourceName, resource]) => resource.resourceType === 'SHARED_GLOBAL' || isStacktapeOwn(resourceName))
      .flatMap(([resourceName]) => childLogicalIds.get(resourceName) ?? [])
  );
  const childrenOf = (resourceName: string, type: string) =>
    (childLogicalIds.get(resourceName) ?? [])
      .map((logicalId) => byLogicalId.get(logicalId))
      .filter((resource): resource is CfResource => resource?.type === type);

  const window = windowStart(takenAt, windowDays);

  const containerServices = (
    await mapLimit(
      stacktapeResources.filter(([, resource]) => CONTAINER_TYPES.has(resource.resourceType)),
      4,
      ([resourceName, resource]) =>
        attempt(
          `service ${resourceName}`,
          () => readContainerService({ send, resourceName, resourceType: resource.resourceType, childrenOf, window }),
          null
        )
    )
  ).filter((service): service is ContainerServiceFacts => service !== null);

  const databases = (
    await mapLimit(
      stacktapeResources.filter(([, resource]) => resource.resourceType === 'relational-database'),
      4,
      ([resourceName]) =>
        attempt(`database ${resourceName}`, () => readDatabase({ send, resourceName, childrenOf, takenAt }), null)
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
          const response = await send('ec2:DescribeNatGateways', { NatGatewayIds: natGatewayIds });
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
  const natGroups = natGroupIds.length
    ? await attempt(
        'NAT instances',
        async () => {
          const response = await send('autoscaling:DescribeAutoScalingGroups', { AutoScalingGroupNames: natGroupIds });
          return (response.AutoScalingGroups ?? []).map((group) =>
            (group.Instances ?? []).flatMap((instance) =>
              instance.InstanceType ? [{ instanceType: instance.InstanceType }] : []
            )
          );
        },
        []
      )
    : [];
  const natInstances = natGroups.flat();
  const emptyNatInstanceGroups = natGroups.filter((instances) => !instances.length).length;

  const bastions = await mapLimit(
    stacktapeResources.filter(([, resource]) => resource.resourceType === 'bastion'),
    4,
    async ([resourceName]) => {
      const groupName = childrenOf(resourceName, 'AWS::AutoScaling::AutoScalingGroup')[0]?.physicalId;
      const instanceTypes = groupName
        ? await attempt(
            `bastion ${resourceName}`,
            async () =>
              (
                await send('autoscaling:DescribeAutoScalingGroups', { AutoScalingGroupNames: [groupName] })
              ).AutoScalingGroups?.[0]?.Instances?.flatMap((instance) =>
                instance.InstanceType ? [instance.InstanceType] : []
              ) ?? [],
            []
          )
        : [];
      return { resourceName, instanceTypes };
    }
  );

  const loadBalancerResources = cfResources.filter(
    (resource) => resource.type === 'AWS::ElasticLoadBalancingV2::LoadBalancer'
  );
  const loadBalancers: LoadBalancerFacts[] = loadBalancerResources.length
    ? await attempt(
        'load balancers',
        async () => {
          const response = await send('elasticloadbalancing:DescribeLoadBalancers', {
            LoadBalancerArns: loadBalancerResources.map((resource) => resource.physicalId)
          });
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
        async () => (await send('apigateway:GetApi', { ApiId: api.apiId })).CreatedDate?.toISOString() ?? null,
        null
      )
    })
  );

  // Every way a request could reach the stage that the counts above may miss. Sleep is priced only without any.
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
      .filter((resource) => UNCOUNTED_ENTRY_TYPES.has(resource.type))
      .map(
        (resource) =>
          `the ${UNCOUNTED_ENTRY_TYPES.get(resource.type)} ${owners.get(resource.logicalId)?.resourceName ?? resource.logicalId} is not counted`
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
            const configuration = await send('lambda:GetFunctionConfiguration', { FunctionName: fn.physicalId });
            // Only the size and architecture: the configuration also holds the function's environment variables.
            return {
              resourceName,
              resourceType: resource.resourceType,
              functionName: fn.physicalId,
              memoryMiB: configuration.MemorySize ?? 128,
              architecture: configuration.Architectures?.[0] === 'arm64' ? 'arm64' : 'x86_64',
              ...(isStacktapeOwn(resourceName) ? { stacktapeOwn: true as const } : {})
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
            const response = await send('logs:DescribeLogGroups', {
              logGroupNamePrefix: resource.physicalId,
              limit: 5
            });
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
              ...(stacktapeOwnLogicalIds.has(resource.logicalId) ? { stacktapeOwn: true as const } : {}),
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
      stageType,
      // No trusted source marks previews yet; a stage name never does.
      preview: false,
      sleepConfigured,
      backgroundWork,
      entryPointGaps,
      natGateways,
      natInstances,
      ...(emptyNatInstanceGroups ? { emptyNatInstanceGroups } : {}),
      bastions,
      connections: null,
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

type ChildrenOf = (resourceName: string, type: string) => CfResource[];

const readContainerService = async ({
  send,
  resourceName,
  resourceType,
  childrenOf,
  window
}: {
  send: CostScanSend;
  resourceName: string;
  resourceType: string;
  childrenOf: ChildrenOf;
  window: Date;
}): Promise<ContainerServiceFacts | null> => {
  const serviceArn = childrenOf(resourceName, 'AWS::ECS::Service')[0]?.physicalId;
  if (!serviceArn) return null;
  // arn:aws:ecs:<region>:<account>:service/<cluster>/<service>
  const [, clusterName, serviceName] = serviceArn.split(':').at(-1)!.split('/');
  if (!clusterName || !serviceName) return null;
  const described = await send('ecs:DescribeServices', { cluster: clusterName, services: [serviceArn] });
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
      size = send('ecs:DescribeTaskDefinition', { taskDefinition }).then((response) => {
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
  const sizeSince = await readSizeSince({ send, clusterName, serviceArn, current, sizeOf, window }).catch(() => null);

  const ec2Group = capacity === 'ec2' ? childrenOf(resourceName, 'AWS::AutoScaling::AutoScalingGroup')[0] : undefined;
  const ec2 = ec2Group
    ? await send('autoscaling:DescribeAutoScalingGroups', { AutoScalingGroupNames: [ec2Group.physicalId] }).then(
        (response) => {
          const counts = new Map<string, number>();
          for (const instance of response.AutoScalingGroups?.[0]?.Instances ?? []) {
            if (instance.InstanceType) counts.set(instance.InstanceType, (counts.get(instance.InstanceType) ?? 0) + 1);
          }
          return { instances: [...counts].map(([instanceType, count]) => ({ instanceType, count })) };
        }
      )
    : undefined;

  // Every workload with scaling settings has a scalable target, also with a fixed count; the policies exist only when
  // the count can change.
  const autoscaling = childrenOf(resourceName, 'AWS::ApplicationAutoScaling::ScalingPolicy').length > 0;
  const minCount = autoscaling
    ? await send('application-autoscaling:DescribeScalableTargets', {
        ServiceNamespace: 'ecs',
        ResourceIds: [`service/${clusterName}/${serviceName}`]
      })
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
    serviceDiscovery: service.serviceRegistries?.length
      ? 'cloud-map'
      : service.deployments?.some((deployment) => deployment.serviceConnectConfiguration?.enabled)
        ? 'service-connect'
        : null,
    daemon: service.schedulingStrategy === 'DAEMON',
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
  send,
  clusterName,
  serviceArn,
  current,
  sizeOf,
  window
}: {
  send: CostScanSend;
  clusterName: string;
  serviceArn: string;
  current: TaskSize;
  sizeOf: (taskDefinition: string) => Promise<TaskSize>;
  window: Date;
}): Promise<string | null> => {
  const deployments: Array<{ revisionArn: string; startedAt: Date }> = [];
  let nextToken: string | undefined;
  do {
    const page = await send('ecs:ListServiceDeployments', {
      cluster: clusterName,
      service: serviceArn,
      createdAt: { after: window },
      nextToken,
      maxResults: 20
    });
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
    const response = await send('ecs:DescribeServiceRevisions', {
      serviceRevisionArns: revisionArns.slice(index, index + 20)
    });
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
  send,
  instance,
  takenAt
}: {
  send: CostScanSend;
  instance: RdsInstance;
  takenAt: Date;
}): Promise<string | null> => {
  const events: Array<{ Date?: Date; Message?: string }> = [];
  let marker: string | undefined;
  for (let page = 0; page < 20; page++) {
    const response = await send('rds:DescribeEvents', {
      SourceIdentifier: instance.DBInstanceIdentifier!,
      SourceType: 'db-instance',
      // RDS keeps 14 days of events and refuses a start time at the edge of that.
      StartTime: new Date(takenAt.getTime() - (14 * 24 - 1) * 3_600_000),
      EndTime: takenAt,
      Marker: marker
    });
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

/**
 * Smaller classes of the same family a plain RDS instance could move to, with whether AWS offers each for its engine,
 * version, license, storage type and Multi-AZ setting, and the storage bandwidth of each class's EC2 equivalent.
 * Undefined when what decides a move could not be read: no class is then offered.
 */
const readSmallerClasses = async (
  send: CostScanSend,
  instance: RdsInstance
): Promise<SmallerClassFacts[] | undefined> => {
  const classes = smallerDatabaseClasses(instance.DBInstanceClass ?? '');
  if (!classes.length || !instance.Engine || !instance.EngineVersion) return undefined;
  try {
    return await Promise.all(
      classes.map(async (instanceClass): Promise<SmallerClassFacts> => {
        const options: Array<{
          StorageType?: string;
          MultiAZCapable?: boolean;
          MinStorageSize?: number;
          MaxStorageSize?: number;
        }> = [];
        let marker: string | undefined;
        do {
          const page = await send('rds:DescribeOrderableDBInstanceOptions', {
            Engine: instance.Engine!,
            EngineVersion: instance.EngineVersion!,
            DBInstanceClass: instanceClass,
            LicenseModel: instance.LicenseModel,
            Marker: marker
          });
          options.push(...(page.OrderableDBInstanceOptions ?? []));
          marker = page.Marker;
        } while (marker);
        // The class must also take the storage already allocated: a smaller class can have a lower maximum (16 TiB on
        // a db.t4g.small for PostgreSQL, 32 TiB on a db.t4g.medium), and AWS refuses the move.
        const allocated = instance.AllocatedStorage;
        const orderable = options.some(
          (option) =>
            (!instance.StorageType || option.StorageType === instance.StorageType) &&
            (!instance.MultiAZ || option.MultiAZCapable === true) &&
            allocated !== undefined &&
            (option.MinStorageSize === undefined || allocated >= option.MinStorageSize) &&
            (option.MaxStorageSize === undefined || allocated <= option.MaxStorageSize)
        );
        // AWS refuses the whole call for a type EC2 does not have, so each class is asked on its own.
        const ebs = await send('ec2:DescribeInstanceTypes', { InstanceTypes: [instanceClass.replace(/^db\./, '')] })
          .then((response) => response.InstanceTypes?.[0]?.EbsInfo?.EbsOptimizedInfo)
          .catch(() => undefined);
        return {
          instanceClass,
          orderable,
          ebsBaseline:
            ebs?.BaselineThroughputInMBps !== undefined && ebs.BaselineIops !== undefined
              ? { throughputMBps: ebs.BaselineThroughputInMBps, iops: ebs.BaselineIops }
              : null
        };
      })
    );
  } catch {
    return undefined;
  }
};

const readDatabase = async ({
  send,
  resourceName,
  childrenOf,
  takenAt
}: {
  send: CostScanSend;
  resourceName: string;
  childrenOf: ChildrenOf;
  takenAt: Date;
}): Promise<DatabaseFacts | null> => {
  const instanceFacts = async (
    instance: RdsInstance,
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
        : await readClassSince({ send, instance, takenAt }).catch(() => null),
    storage:
      aurora || instance.AllocatedStorage === undefined
        ? null
        : { gib: instance.AllocatedStorage, type: instance.StorageType ?? 'unknown' }
  });

  const clusterId = childrenOf(resourceName, 'AWS::RDS::DBCluster')[0]?.physicalId;
  if (clusterId) {
    const cluster = (await send('rds:DescribeDBClusters', { DBClusterIdentifier: clusterId })).DBClusters?.[0];
    if (!cluster) return null;
    const members =
      (await send('rds:DescribeDBInstances', { Filters: [{ Name: 'db-cluster-id', Values: [clusterId] }] }))
        .DBInstances ?? [];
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
      cannotStop: clusterCannotStop(cluster) ?? null,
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
        async (id) => (await send('rds:DescribeDBInstances', { DBInstanceIdentifier: id })).DBInstances?.[0]
      )
    )
  ).filter((instance): instance is RdsInstance => !!instance?.DBInstanceIdentifier);
  const primary = instances.find((instance) => !instance.ReadReplicaSourceDBInstanceIdentifier);
  if (!primary) return null;
  const replicas = instances.filter((instance) => instance !== primary);
  const [primaryFacts, ...replicaFacts] = await Promise.all([
    instanceFacts(primary, 'standalone', false),
    ...replicas.map((replica) => instanceFacts(replica, 'replica', false))
  ]);
  // A database with read replicas changes size with them; only one without replicas is offered a smaller class.
  const smallerClasses = replicas.length ? undefined : await readSmallerClasses(send, primary);
  return {
    resourceName,
    engineType: awsEngineToStacktape(primary.Engine, false),
    kind: 'rds',
    deletionProtection: primary.DeletionProtection === true,
    auroraStorage: null,
    cannotStop: instanceCannotStop(primary) ?? null,
    instances: [{ ...primaryFacts!, ...(smallerClasses ? { smallerClasses } : {}) }, ...replicaFacts]
  };
};

// ---------------------------------------------------------------------------------------------------------------
// Metrics

/** GetMetricData returns at most 100,800 values per call: 100 queries of 336 hourly values stay well inside. */
const QUERIES_PER_CALL = 100;

type CollectedMetric = { timestamps: Date[]; values: number[]; complete: boolean };

const collectMetricPage = (
  collected: Map<string, CollectedMetric>,
  response: CostScanApi['cloudwatch:GetMetricData']['output']
) => {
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
};

/**
 * Runs the scan's metric queries. Only series read completely are returned: a query CloudWatch refused, answered in
 * part or failed with is unknown, and its key is in `unreadable`, never a series of zeros. A failed batch does not
 * discard the batches before it.
 */
export const readMetrics = async ({
  send,
  requests,
  windowEnd,
  windowDays
}: {
  send: CostScanSend;
  requests: MetricRequest[];
  windowEnd: Date;
  windowDays: number;
}): Promise<{ series: Record<string, MetricSeries>; unreadable: string[] }> => {
  const series: Record<string, MetricSeries> = {};
  const unreadable: string[] = [];
  const start = windowStart(windowEnd, windowDays);
  for (let index = 0; index < requests.length; index += QUERIES_PER_CALL) {
    const batch = requests.slice(index, index + QUERIES_PER_CALL);
    const collected = new Map<string, CollectedMetric>();
    try {
      let nextToken: string | undefined;
      do {
        const response = await send('cloudwatch:GetMetricData', {
          MetricDataQueries: batch.map((request) => request.query),
          StartTime: start,
          EndTime: windowEnd,
          ScanBy: 'TimestampAscending',
          NextToken: nextToken
        });
        collectMetricPage(collected, response);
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
