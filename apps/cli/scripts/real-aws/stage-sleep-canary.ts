/**
 * Real-AWS check of stage sleep (`stackConfig.sleep`): the schedule, `stage sleep|wake|status`, what stops and what
 * comes back, a run that dies half-way, deploys and deletes of a sleeping stage, the role's reach, and what a CLI from
 * before the feature does.
 *
 * Two throwaway stacks of one project, through the source-built CLI on local AWS credentials (no Console). The first
 * stack's name is the start of the second's, on purpose: a role that reached resources by a name pattern would reach
 * the other stack.
 *
 * - stage `rd`: a web service in private subnets behind an HTTP API, an RDS PostgreSQL instance, a NAT instance, a
 *   bastion, and an SQS queue the service reads (retention 1 hour).
 * - stage `rda`: a web service behind an HTTP API with scaling, a bastion, and an Aurora Serverless v2 database that
 *   pauses by itself (minimum capacity 0). A later deploy raises the minimum to 0.5, so the next sleep stops the
 *   cluster.
 *
 * Steps:
 *  1. Deploy `rd` with awake hours that ended. Two checks at once start one sleep run. That run is stopped half-way;
 *     the next check starts another, which finishes the job: no tasks, scaling suspended, the database stopped, the
 *     NAT instance and the bastion gone.
 *  2. Deploy `rda` the same way, told to probe `rd`'s resources: AWS refuses every change outside its own stack.
 *  3. `rda`'s database paused by itself (capacity 0).
 *  4. `stage status` on both. A released CLI from before the feature (`..._OLD_CLI_VERSION`) refuses a config with
 *     `sleep`; with a config without it, the stack's bucket refuses its first write and nothing changes.
 *  5. `stage wake` on `rd`: everything is back with the values from before, the URL answers. The time is recorded.
 *  6. `stage sleep` on `rd`. While it sleeps its service breaks (its container exits at once). A deploy wakes the
 *     stage without waiting for the broken service, says so, and its new release fixes it. The next check leaves the
 *     stage awake.
 *  7. A deploy of `rda` while asleep; the minimum capacity goes to 0.5.
 *  8. `stage sleep` on `rd`, told to probe `rda`'s resources: refused. The two metrics exist.
 *  8b. A message in `rd`'s queue grows older than the wake margin: the stage check wakes the stage, outside its awake
 *     hours. The queue is emptied and the stage put back to sleep.
 *  8c. `rd` deployed with awake hours that start in 40 minutes, then `stage sleep`: the sleep lasts until the wake of
 *     those hours. The scheduled check, not ticked, starts that wake the last wake plus 6 minutes before `from`, and
 *     the stage is up by `from`. Then it sleeps again.
 *  9. `stage sleep` on `rda` stops the cluster. `stacktape delete` is killed while it starts the cluster; a second
 *     delete, whose start hook fails, finishes starting it and stops before CloudFormation. After each the stack is
 *     there and the record still lists what the sleep stopped, and `stage status` says asleep. A third delete deletes
 *     the stack.
 * 10. `stacktape delete` of the sleeping `rd`: no start needed for an RDS instance.
 * 11. Nothing is left: stacks, databases, functions, roles, buckets.
 *
 * A run takes about 3 hours 15 minutes, most of it waiting for databases and the queue, and costs well under a dollar.
 *
 *   STP_AWS_STAGE_SLEEP_CANARY_DEPLOY=1 STP_AWS_STAGE_SLEEP_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_STAGE_SLEEP_CANARY_PROFILE=<name> STP_AWS_STAGE_SLEEP_CANARY_OWNER=<run id>
 *   STP_AWS_STAGE_SLEEP_CANARY_STATE_FILE=<absolute path> [STP_AWS_STAGE_SLEEP_CANARY_REPORT=<absolute path>]
 *   [STP_AWS_STAGE_SLEEP_CANARY_REGION=eu-west-1] [STP_AWS_STAGE_SLEEP_CANARY_OLD_CLI_VERSION=4.0.1]
 *   pnpm --filter @stacktape/cli run test:real-aws-stage-sleep-canary [-- --cleanup-only]
 */
import { ApplicationAutoScalingClient, DescribeScalableTargetsCommand } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient, DescribeAutoScalingGroupsCommand } from '@aws-sdk/client-auto-scaling';
import { CloudFormationClient, DeleteStackCommand, waitUntilStackDeleteComplete } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { DeleteRepositoryCommand, DescribeRepositoriesCommand, ECRClient } from '@aws-sdk/client-ecr';
import {
  DeregisterTaskDefinitionCommand,
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  DescribeTasksCommand,
  ECSClient,
  ListTasksCommand,
  RegisterTaskDefinitionCommand,
  UpdateServiceCommand
} from '@aws-sdk/client-ecs';
import { GetQueueUrlCommand, PurgeQueueCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { DescribeLoadBalancersCommand, ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { GetRoleCommand, IAMClient } from '@aws-sdk/client-iam';
import {
  GetDurableExecutionCommand,
  GetDurableExecutionHistoryCommand,
  GetFunctionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
import {
  DescribeDBClustersCommand,
  DescribeDBInstanceAutomatedBackupsCommand,
  DescribeDBInstancesCommand,
  RDSClient,
  StartDBClusterCommand
} from '@aws-sdk/client-rds';
import {
  DeleteBucketCommand,
  GetBucketTaggingCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import { STAGE_POWER_FOREIGN_TARGETS_ENV } from '@domain-services/stacktape-features/stage-power-feature';
import {
  STAGE_PROTOCOL_USER_AGENT,
  STAGE_RUNTIME_ENV,
  STAGE_STATE_S3_KEY
} from '@helper-lambdas/stage-runtime/contracts';
import type { FeatureState, StageStateRecord } from '@helper-lambdas/stage-runtime/stage-state';
import { clusterOfServiceArn, scalingResourceId } from '@helper-lambdas/stagePower/aws';
import type { PowerBefore, PowerData, StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { scheduledWakeLeadMinutes } from '@stacktape/cost/sleep-plan';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  assertOwned,
  type BaseState,
  type CanaryOptions,
  cleanupCommand,
  createSourceCliRunner,
  deleteLogGroups,
  describeStack,
  emptyBucket,
  type Environment,
  gone,
  isMissing,
  OWNER_TAG,
  readStackResources,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

/** `rd` is a prefix of `rda` on purpose: a role scoped by a name pattern would reach the other stack. */
type StageName = 'rda' | 'rd';
type StackState = {
  stackName: string;
  stackId?: string;
  deploymentBucket: string;
  imageRepository: string;
  databaseInstanceIds: string[];
  databaseClusterIds: string[];
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type State = BaseState & { workDirectory?: string; cliHome?: string; stacks: Record<StageName, StackState> };
type Runner = ReturnType<typeof createSourceCliRunner>;
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_STAGE_SLEEP_CANARY_';
const SCRIPT = 'test:real-aws-stage-sleep-canary';
const STAGES: StageName[] = ['rda', 'rd'];
const WORKFLOW = internalWorkflowResourceName('stage-power');
const MINUTE = 60_000;

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-sl-' });

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    ecr: new ECRClient(config),
    ecs: new ECSClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    loadBalancing: new ElasticLoadBalancingV2Client(config),
    logs: new CloudWatchLogsClient(config),
    rds: new RDSClient(config),
    // While a stack has a feature, its bucket refuses writes and deletes of the stage's records without this marker.
    s3: new S3Client({ ...config, customUserAgent: [STAGE_PROTOCOL_USER_AGENT.split('/') as [string, string]] }),
    scaling: new ApplicationAutoScalingClient(config),
    autoScaling: new AutoScalingClient(config),
    sqs: new SQSClient(config),
    sts: new STSClient(config)
  };
};
type Clients = ReturnType<typeof createClients>;

const stackStateOf = (options: CanaryOptions, stage: StageName): StackState => {
  const stackName = `${options.projectName}-${stage}`;
  const stackHash = getGloballyUniqueStackHash({
    region: options.region,
    stackName,
    accountId: options.expectedAccountId
  });
  return {
    stackName,
    deploymentBucket: awsResourceNames.deploymentBucket(stackHash),
    imageRepository: awsResourceNames.deploymentEcrRepo(stackHash),
    // Names the CLI builds from the stack's name, so cleanup can check them even when the stack never listed them.
    databaseInstanceIds: stage === 'rd' ? [awsResourceNames.dbInstance('db', stackName)] : [],
    databaseClusterIds: stage === 'rda' ? [awsResourceNames.dbCluster(stackName, 'db')] : [],
    functionNames: [
      awsResourceNames.lambda(WORKFLOW, stackName),
      awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
      awsResourceNames.stpServiceLambda(stackName)
    ],
    roleNames: [],
    logGroupNames: []
  };
};

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** The retention of `rd`'s queue. */
const QUEUE_RETENTION_SECONDS = 3600;

/**
 * The fixture, written per deploy. The awake hours are an hour that ended a minute ago, in UTC, on every day: the
 * schedule says "asleep" from the first check on, and the next wake-up is almost a day away. With `awakeFrom`, they are
 * the hour from then instead.
 */
export const configFor = ({
  stage,
  owner,
  release,
  password,
  auroraMinCapacity = 0,
  awakeFrom,
  now = Date.now()
}: {
  stage: StageName;
  owner: string;
  release: string;
  password: string;
  auroraMinCapacity?: number;
  awakeFrom?: number;
  now?: number;
}) => {
  const container = `packaging:
            type: prebuilt-image
            properties:
              image: public.ecr.aws/docker/library/busybox:1.36
              command:
                - sh
                - -c
                - mkdir -p /www && echo stage-sleep-canary > /www/index.html && httpd -f -p 3000 -h /www
          environment:
            - name: RELEASE
              value: ${release}`;
  const sizing = `resources:
        cpu: 0.25
        memory: 512
      scaling:
        minInstances: 1
        maxInstances: 2`;
  const database = (engine: string) => `  db:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: ${password}
      engine:
${engine}`;
  // Both services sit behind an HTTP API: a load balancer needs a domain of its own or the Console, and this
  // scenario runs without the Console. `rd` runs its tasks in private subnets, behind the stage's NAT instance.
  const service = (extra: string) => `  api:
    type: web-service
    properties:
      ${container.replaceAll('\n    ', '\n')}
      ${sizing}
${extra}`;
  const resources =
    stage === 'rda'
      ? service('') +
        database(`        type: aurora-postgresql-serverless-v2
        properties:
          version: '17'
          minCapacity: ${auroraMinCapacity}
          maxCapacity: 1
`) +
        `  jump:
    type: bastion
    properties: {}
`
      : `${service('      usePrivateSubnetsWithNAT: true\n      connectTo:\n        - jobs\n')}${database(`        type: postgres
        properties:
          version: '17'
          primaryInstance:
            instanceSize: db.t4g.micro
`)}  jump:
    type: bastion
    properties: {}
  # The service reads this queue: a message that waits too long wakes the stage. An hour, the shortest retention a
  # queue whose reader sleeps may have, so the scenario sees it happen.
  jobs:
    type: sqs-queue
    properties:
      messageRetentionPeriodSeconds: ${QUEUE_RETENTION_SECONDS}
`;
  return `# Written by scripts/real-aws/stage-sleep-canary.ts. Disposable.
stackConfig:
  stageType: non-production
  vpc:
    shared: false
${stage === 'rd' ? '  nat:\n    type: ec2\n    instanceSize: t4g.small\n' : ''}  tags:
    - name: ${OWNER_TAG}
      value: ${owner}
    - name: owner
      value: cost-features
  sleep:
    awakeHours:
      timezone: UTC
      days: [monday, tuesday, wednesday, thursday, friday, saturday, sunday]
      from: '${hhmm(awakeFrom ?? now - 61 * MINUTE)}'
      to: '${hhmm(awakeFrom === undefined ? now - MINUTE : awakeFrom + 60 * MINUTE)}'
resources:
${resources}`;
};

const until = async <T>(
  what: string,
  timeoutMs: number,
  probe: () => Promise<T | undefined | false>,
  everyMs = 5000
) => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return { value, seconds: Math.round((Date.now() - startedAt) / 1000) };
    assert(
      Date.now() - startedAt < timeoutMs,
      `Timed out after ${Math.round(timeoutMs / 1000)} s waiting for: ${what}.`
    );
    await sleep(everyMs);
  }
};

const readObject = async (clients: Clients, bucket: string, key: string) => {
  try {
    const response = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return (await response.Body?.transformToString()) ?? '';
  } catch (error) {
    if (isMissing(error, ['NoSuchKey', 'NoSuchBucket'])) return undefined;
    throw error;
  }
};

const powerState = async (clients: Clients, stack: StackState): Promise<FeatureState | undefined> => {
  const body = await readObject(clients, stack.deploymentBucket, STAGE_STATE_S3_KEY);
  return body ? (JSON.parse(body) as StageStateRecord).features['stage-power'] : undefined;
};
const dataOf = (state: FeatureState | undefined) => (state?.data ?? {}) as PowerData;
const beforeOf = (state: FeatureState | undefined) => (state?.before ?? {}) as Partial<PowerBefore>;

/** What the canary knows about one deployed stack. */
type Deployed = {
  stage: StageName;
  stack: StackState;
  stackId: string;
  workflowFunction: string;
  checkFunction: string;
  serviceArn: string;
  cluster: string;
  scalingResourceId: string;
  url: string;
  groups: { nat?: string; bastion?: string };
};

const describeDeployed = async (clients: Clients, stage: StageName, stack: StackState): Promise<Deployed> => {
  const described = await describeStack(clients.cloudFormation, stack.stackName);
  assert(described?.StackId, `${stack.stackName} does not exist.`);
  const resources = await readStackResources(clients.cloudFormation, stack.stackName);
  const physical = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  const [serviceArn] = physical('AWS::ECS::Service');
  assert(serviceArn, `${stack.stackName} has no ECS service.`);
  const cluster = clusterOfServiceArn(serviceArn);
  assert(cluster, `Unexpected service ARN ${serviceArn}.`);
  const groupNames = physical('AWS::AutoScaling::AutoScalingGroup');
  const [loadBalancerArn] = physical('AWS::ElasticLoadBalancingV2::LoadBalancer');
  const [apiId] = physical('AWS::ApiGatewayV2::Api');
  const loadBalancer = loadBalancerArn
    ? (await clients.loadBalancing.send(new DescribeLoadBalancersCommand({ LoadBalancerArns: [loadBalancerArn] })))
        .LoadBalancers?.[0]
    : undefined;
  const url = loadBalancer
    ? `http://${loadBalancer.DNSName}/`
    : `https://${apiId}.execute-api.${described.StackId.split(':')[3]}.amazonaws.com/`;
  assert(loadBalancer || apiId, `${stack.stackName} has no URL for the web service.`);
  stack.stackId = described.StackId;
  stack.functionNames = [...new Set([...stack.functionNames, ...physical('AWS::Lambda::Function')])];
  stack.roleNames = [...new Set([...stack.roleNames, ...physical('AWS::IAM::Role')])];
  stack.logGroupNames = [...new Set([...stack.logGroupNames, ...physical('AWS::Logs::LogGroup')])];
  return {
    stage,
    stack,
    stackId: described.StackId,
    workflowFunction: awsResourceNames.lambda(WORKFLOW, stack.stackName),
    checkFunction: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stack.stackName),
    serviceArn,
    cluster,
    scalingResourceId: scalingResourceId(cluster, serviceArn),
    url,
    groups: {
      nat: groupNames.find((name) => /nat/i.test(name)),
      bastion: groupNames.find((name) => !/nat/i.test(name))
    }
  };
};

const serviceOf = async (clients: Clients, { cluster, serviceArn }: Deployed) => {
  const { services = [] } = await clients.ecs.send(new DescribeServicesCommand({ cluster, services: [serviceArn] }));
  const [service] = services;
  assert(service, `Service ${serviceArn} was not found.`);
  return { desired: service.desiredCount ?? -1, running: service.runningCount ?? -1 };
};
/** Tasks of the service whose containers may still run: ECS stops counting them as running before they stop. */
const tasksNotStoppedOf = async (clients: Clients, { cluster, serviceArn }: Deployed) => {
  const serviceName = serviceArn.slice(serviceArn.lastIndexOf('/') + 1);
  const taskArns: string[] = [];
  for (const desiredStatus of ['RUNNING', 'STOPPED'] as const) {
    const { taskArns: found = [] } = await clients.ecs.send(
      new ListTasksCommand({ cluster, serviceName, desiredStatus })
    );
    taskArns.push(...found);
  }
  if (!taskArns.length) return [];
  const { tasks = [] } = await clients.ecs.send(new DescribeTasksCommand({ cluster, tasks: taskArns.slice(0, 100) }));
  return tasks
    .filter(({ lastStatus }) => lastStatus !== 'DEPROVISIONING' && lastStatus !== 'STOPPED')
    .map(({ taskArn, lastStatus }) => `${taskArn?.slice(taskArn.lastIndexOf('/') + 1)} ${lastStatus}`);
};
const suspensionOf = async (clients: Clients, deployed: Deployed) => {
  const { ScalableTargets = [] } = await clients.scaling.send(
    new DescribeScalableTargetsCommand({ ServiceNamespace: 'ecs', ResourceIds: [deployed.scalingResourceId] })
  );
  const state = ScalableTargets[0]?.SuspendedState;
  return [state?.DynamicScalingInSuspended, state?.DynamicScalingOutSuspended, state?.ScheduledScalingSuspended].map(
    Boolean
  );
};
const groupOf = async (clients: Clients, name: string) => {
  const { AutoScalingGroups = [] } = await clients.autoScaling.send(
    new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [name] })
  );
  const [group] = AutoScalingGroups;
  assert(group, `Auto Scaling group ${name} was not found.`);
  return { min: group.MinSize, desired: group.DesiredCapacity, instances: group.Instances?.length ?? 0 };
};
const instanceStatus = async (clients: Clients, id: string) =>
  clients.rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: id })).then(
    ({ DBInstances }) => DBInstances?.[0]?.DBInstanceStatus,
    (error: unknown) => {
      if (isMissing(error, ['DBInstanceNotFound', 'DBInstanceNotFoundFault'])) return undefined;
      throw error;
    }
  );
const clusterStatus = async (clients: Clients, id: string) =>
  clients.rds.send(new DescribeDBClustersCommand({ DBClusterIdentifier: id })).then(
    ({ DBClusters }) => DBClusters?.[0]?.Status,
    (error: unknown) => {
      if (isMissing(error, ['DBClusterNotFoundFault'])) return undefined;
      throw error;
    }
  );

const metricSum = async (
  clients: Clients,
  namespace: string,
  name: string,
  dimension: { Name: string; Value: string },
  statistic: 'Sum' | 'Minimum' = 'Sum'
) => {
  const { Datapoints = [] } = await clients.cloudWatch.send(
    new GetMetricStatisticsCommand({
      Namespace: namespace,
      MetricName: name,
      Dimensions: [dimension],
      StartTime: new Date(Date.now() - 3 * 3_600_000),
      EndTime: new Date(Date.now() + MINUTE),
      Period: 60,
      Statistics: [statistic]
    })
  );
  return Datapoints.map((point) => point[statistic] ?? 0);
};

/** Runs the stage check as its scheduled rule does. */
const tick = async (clients: Clients, deployed: Deployed) => {
  const configuration = await clients.lambda.send(new GetFunctionCommand({ FunctionName: deployed.checkFunction }));
  const settingsRevision = configuration.Configuration?.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
  assert(settingsRevision, 'The stage check has no settings revision.');
  const response = await clients.lambda.send(
    new InvokeCommand({
      FunctionName: deployed.checkFunction,
      Payload: Buffer.from(
        JSON.stringify({
          stacktapeStageCheck: { stackId: deployed.stackId, settingsRevision, time: new Date().toISOString() }
        })
      )
    })
  );
  assert(!response.FunctionError, `The stage check failed: ${Buffer.from(response.Payload ?? []).toString()}`);
  return JSON.parse(Buffer.from(response.Payload ?? []).toString()) as Json;
};

const listRuns = async (clients: Clients, functionName: string) => {
  const { DurableExecutions = [] } = await clients.lambda
    .send(new ListDurableExecutionsByFunctionCommand({ FunctionName: functionName, MaxItems: 100 }))
    .catch((error: unknown) => {
      if (isMissing(error, ['ResourceNotFoundException'])) return { DurableExecutions: [] };
      throw error;
    });
  return DurableExecutions;
};

const runResult = async (clients: Clients, runArn: string) => {
  const run = await clients.lambda.send(
    new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true })
  );
  return { status: run.Status, result: run.Result ? (JSON.parse(run.Result) as Json) : undefined };
};

/** What the test-only probe of another stack's resources reported, from the run's own history. */
const foreignProbeOf = async (clients: Clients, runArn: string) => {
  const { Events = [] } = await clients.lambda.send(
    new GetDurableExecutionHistoryCommand({ DurableExecutionArn: runArn, MaxItems: 200, IncludeExecutionData: true })
  );
  const event = Events.find(
    ({ Name, StepSucceededDetails }) => Name === 'probe-foreign-targets' && StepSucceededDetails
  );
  const payload = event?.StepSucceededDetails?.Result?.Payload;
  return payload ? (JSON.parse(payload) as Record<string, string>) : undefined;
};

/** Whether the web service answers. Never throws: a stage that sleeps does not answer. */
const answers = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(8000) }).then(
    (response) => response.ok,
    () => false
  );

/** RDS reports several states for a database that runs: `available`, or busy with monitoring, a backup, a change. */
const isRunning = (status: string | undefined) =>
  status !== undefined && !['stopped', 'stopping', 'starting'].includes(status);

const beforeEntries = (state: FeatureState | undefined) => ({
  services: [],
  clusters: [],
  instances: [],
  groups: [],
  ...(state?.before as Partial<PowerBefore> | undefined)
});

/**
 * Breaks a sleeping service the way an image can break while nobody looks: its task definition is replaced, out of
 * band, by one whose container exits at once. A wake that waited for the service to be healthy would wait in vain.
 * Returns the broken task definition, for the cleanup.
 */
const breakSleepingService = async (clients: Clients, { cluster, serviceArn }: Deployed) => {
  const { services = [] } = await clients.ecs.send(new DescribeServicesCommand({ cluster, services: [serviceArn] }));
  const { taskDefinition } = await clients.ecs.send(
    new DescribeTaskDefinitionCommand({ taskDefinition: services[0]!.taskDefinition! })
  );
  const current = taskDefinition!;
  const { taskDefinition: broken } = await clients.ecs.send(
    new RegisterTaskDefinitionCommand({
      family: current.family!,
      taskRoleArn: current.taskRoleArn,
      executionRoleArn: current.executionRoleArn,
      networkMode: current.networkMode,
      requiresCompatibilities: current.requiresCompatibilities,
      cpu: current.cpu,
      memory: current.memory,
      runtimePlatform: current.runtimePlatform,
      volumes: current.volumes,
      containerDefinitions: (current.containerDefinitions ?? []).map((container) =>
        container.essential === false
          ? container
          : { ...container, command: ['sh', '-c', 'echo broken while the stage slept; exit 1'] }
      )
    })
  );
  await clients.ecs.send(
    new UpdateServiceCommand({ cluster, service: serviceArn, taskDefinition: broken!.taskDefinitionArn })
  );
  return broken!.taskDefinitionArn!;
};

/** The newest `ApproximateAgeOfOldestMessage` of a queue, in seconds, or `undefined` without a datapoint. */
const oldestMessageAge = async (clients: Clients, queueName: string) => {
  const now = Date.now();
  const { MetricDataResults = [] } = await clients.cloudWatch.send(
    new GetMetricDataCommand({
      StartTime: new Date(now - 15 * MINUTE),
      EndTime: new Date(now),
      ScanBy: 'TimestampDescending',
      MetricDataQueries: [
        {
          Id: 'age',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/SQS',
              MetricName: 'ApproximateAgeOfOldestMessage',
              Dimensions: [{ Name: 'QueueName', Value: queueName }]
            },
            Period: 60,
            Stat: 'Maximum'
          }
        }
      ]
    })
  );
  return MetricDataResults[0]?.Values?.[0];
};

const waitForPhase = (clients: Clients, deployed: Deployed, phase: string, minutes: number) =>
  until(`${deployed.stack.stackName} to be ${phase}`, minutes * MINUTE, async () => {
    const state = await powerState(clients, deployed.stack);
    return state?.phase === phase && !state.operation ? state : undefined;
  });

const withoutConsole = (home: string): Environment => {
  const developerHome = process.env.HOME ?? homedir();
  return {
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials')
  };
};

const bucketExists = (clients: Clients, bucket: string) =>
  clients.s3.send(new HeadBucketCommand({ Bucket: bucket })).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error, ['NotFound', 'NoSuchBucket'])) return false;
      throw error;
    }
  );

/** Checks with AWS that nothing of a stack is left, and removes what a failed deploy can leave behind. */
const verifyStackGone = async (clients: Clients, options: CanaryOptions, stack: StackState) => {
  assert(!(await describeStack(clients.cloudFormation, stack.stackName)), `${stack.stackName} still exists.`);
  const leftovers: string[] = [];
  for (const id of stack.databaseInstanceIds) if (await instanceStatus(clients, id)) leftovers.push(`database ${id}`);
  for (const id of stack.databaseClusterIds) if (await clusterStatus(clients, id)) leftovers.push(`cluster ${id}`);
  for (const id of stack.databaseInstanceIds) {
    const backups = await clients.rds
      .send(new DescribeDBInstanceAutomatedBackupsCommand({ DBInstanceIdentifier: id }))
      .then(
        ({ DBInstanceAutomatedBackups = [] }) => DBInstanceAutomatedBackups.length,
        (error: unknown) => {
          // A database that never existed has none.
          if (isMissing(error, ['DBInstanceAutomatedBackupNotFoundFault', 'DBInstanceNotFound'])) return 0;
          throw error;
        }
      );
    if (backups) leftovers.push(`automated backups of ${id}`);
  }
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously: it stays in `Deleting` for a few minutes after the stack is gone.
  const deadline = Date.now() + 10 * MINUTE;
  for (const name of stack.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
    if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  }
  for (const name of stack.roleNames) {
    const roleGone = await gone(
      () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
      ['NoSuchEntityException', 'NoSuchEntity']
    );
    if (!roleGone) leftovers.push(`role ${name}`);
  }
  assert(leftovers.length === 0, `Deleting ${stack.stackName} left owned resources: ${leftovers.join(', ')}.`);
  const result: Json = {
    absent: {
      databases: stack.databaseInstanceIds.length + stack.databaseClusterIds.length,
      functions: stack.functionNames.length,
      roles: stack.roleNames.length
    },
    logGroups: await deleteLogGroups(clients.logs, [
      ...stack.logGroupNames,
      ...stack.functionNames.map((name) => `/aws/lambda/${name}`)
    ])
  };
  if (await bucketExists(clients, stack.deploymentBucket)) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: stack.deploymentBucket }));
    const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(
      owner === options.owner,
      `Refusing to delete bucket ${stack.deploymentBucket}: its owner tag is ${owner ?? 'missing'}.`
    );
    await emptyBucket(clients.s3, stack.deploymentBucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: stack.deploymentBucket }));
    result.deploymentBucketDeleted = stack.deploymentBucket;
  }
  const repository = await clients.ecr
    .send(new DescribeRepositoriesCommand({ repositoryNames: [stack.imageRepository] }))
    .then(
      ({ repositories }) => repositories?.[0],
      () => undefined
    );
  if (repository) {
    await clients.ecr.send(new DeleteRepositoryCommand({ repositoryName: stack.imageRepository, force: true }));
    result.imageRepositoryDeleted = stack.imageRepository;
  }
  return result;
};

/** Starts a stopped Aurora cluster and waits until it runs, because AWS deletes an Aurora cluster only while it runs. */
const runCluster = async (clients: Clients, id: string) => {
  if ((await clusterStatus(clients, id)) === 'stopped') {
    await clients.rds.send(new StartDBClusterCommand({ DBClusterIdentifier: id }));
  }
  await until(
    `cluster ${id} to run`,
    30 * MINUTE,
    async () => {
      const status = await clusterStatus(clients, id);
      return !status || status === 'available';
    },
    15_000
  );
};

const cleanupStack = async ({
  clients,
  options,
  runner,
  state,
  stage,
  home
}: {
  clients: Clients;
  options: CanaryOptions;
  runner: Runner;
  state: State;
  stage: StageName;
  home: string;
}) => {
  const stackState = state.stacks[stage];
  const verification: Json = {};
  const stack = await describeStack(clients.cloudFormation, stackState.stackName);
  if (stack) {
    assertOwned(stack, options.owner, stackState.stackId);
    for (const { ResourceType, PhysicalResourceId } of await readStackResources(
      clients.cloudFormation,
      stackState.stackName
    )) {
      if (!PhysicalResourceId) continue;
      if (ResourceType === 'AWS::Lambda::Function') stackState.functionNames.push(PhysicalResourceId);
      if (ResourceType === 'AWS::IAM::Role') stackState.roleNames.push(PhysicalResourceId);
      if (ResourceType === 'AWS::Logs::LogGroup') stackState.logGroupNames.push(PhysicalResourceId);
    }
    await writeState(options, state);
    // Open runs are stopped with direct AWS calls first, so recovery works even when the CLI is what failed.
    const runs = await listRuns(clients, awsResourceNames.lambda(WORKFLOW, stackState.stackName));
    await Promise.all(
      runs
        .filter(({ Status }) => Status === 'RUNNING')
        .map(({ DurableExecutionArn }) =>
          clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn })).catch(() => {})
        )
    );
    if (stack.StackStatus !== 'DELETE_IN_PROGRESS') {
      try {
        await runner.run({
          args: [
            'delete',
            ...(state.workDirectory ? ['--configPath', join(state.workDirectory, stage, 'stacktape.yml')] : []),
            '--projectName',
            options.projectName,
            '--stage',
            stage,
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ],
          fixture: withoutConsole(home),
          invocationId: `stage-sleep-canary-cleanup-${stage}-${Date.now()}`
        });
        verification.deletedBy = 'stacktape delete';
      } catch (cliError) {
        console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 600)}`);
        verification.cliDeleteError = String(cliError).slice(0, 600);
        for (const id of stackState.databaseClusterIds) await runCluster(clients, id);
        await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
        verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
      }
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 40 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId }
    );
    assert(
      waited.state === 'SUCCESS',
      `CloudFormation did not confirm deletion of ${stackState.stackName}: ${waited.state}.`
    );
  }
  Object.assign(verification, await verifyStackGone(clients, options, stackState));
  return verification;
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner) => {
  const state = await readState<State>(options, `${options.projectName}-rd`);
  assert(state.region === options.region, `The state file is for region ${state.region}, not ${options.region}.`);
  const verification: Json = {};
  const failures: string[] = [];
  const home = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-canary-home-'));
  try {
    for (const stage of STAGES) {
      try {
        verification[stage] = await cleanupStack({ clients, options, runner, state, stage, home });
      } catch (error) {
        failures.push(`${stage}: ${String(error)}`);
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  assert(!failures.length, `Cleanup failed for ${failures.join('; ')}`);
  if (state.workDirectory) await rm(state.workDirectory, { recursive: true, force: true });
  if (state.cliHome) await rm(state.cliHome, { recursive: true, force: true });
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

/**
 * Runs a released CLI from before stage sleep against a stage for a while and returns what it printed. Such a CLI
 * must wait on the sleeping stage. It is killed after `seconds`; a CLI that finishes earlier deployed over the stage.
 */
const runOlderCli = async ({
  version,
  home,
  options,
  args,
  seconds
}: {
  version: string;
  home: string;
  options: CanaryOptions;
  args: string[];
  seconds: number;
}) => {
  const installDirectory = join(home, 'older-cli');
  await mkdir(installDirectory, { recursive: true });
  const env: Environment = {
    ...process.env,
    ...withoutConsole(home),
    AWS_PROFILE: options.profile,
    AWS_DEFAULT_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    STP_DISABLE_TELEMETRY: '1',
    npm_config_cache: join(home, 'npm-cache')
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY'])
    delete env[name];
  const install = Bun.spawn({
    cmd: ['npm', 'install', '--prefix', installDirectory, `stacktape@${version}`, '--no-audit', '--no-fund'],
    env,
    stdout: 'pipe',
    stderr: 'pipe'
  });
  assert(
    (await install.exited) === 0,
    `Could not install stacktape@${version}: ${await new Response(install.stderr).text()}`
  );
  const child = Bun.spawn({
    cmd: [join(installDirectory, 'node_modules', '.bin', 'stacktape'), ...args],
    cwd: installDirectory,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  });
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const exited = await Promise.race([child.exited.then(() => true), sleep(seconds * 1000).then(() => false)]);
  if (!exited) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
  const [stdout, stderr] = await output;
  return { exited, exitCode: exited ? await child.exited : undefined, text: `${stdout}\n${stderr}` };
};

export const runStageSleepCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const olderCliVersion = process.env[`${PREFIX}OLD_CLI_VERSION`]?.trim() || undefined;
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-stage-sleep-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    owner: options.owner,
    steps: {}
  };
  const steps = report.steps as Json;
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  const step = async (name: string, body: () => Promise<Json>) => {
    const startedAt = Date.now();
    console.log(`[${new Date().toISOString()}] ${name}`);
    try {
      steps[name] = { ...(await body()), seconds: Math.round((Date.now() - startedAt) / 1000) };
    } catch (error) {
      steps[name] = { failed: String(error).slice(0, 2000), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      throw error;
    }
    await writeReport();
  };

  const { Account } = await clients.sts.send(new GetCallerIdentityCommand({}));
  assert(
    Account === options.expectedAccountId,
    `Profile ${options.profile} is account ${Account}, not ${options.expectedAccountId}.`
  );

  try {
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options, runner);
      console.log(JSON.stringify(report, null, 2));
      return report;
    }

    const workDirectory = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-canary-'));
    const home = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-canary-home-'));
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: 'rd',
      stackName: `${options.projectName}-rd`,
      owner: options.owner,
      // No Console account: the CLI runs with an empty home.
      awsAccountName: '',
      workDirectory,
      cliHome: home,
      stacks: { rda: stackStateOf(options, 'rda'), rd: stackStateOf(options, 'rd') }
    };
    // Before anything is created: the names to clean up are known from the project name alone.
    await writeState(options, state);
    for (const stage of STAGES) {
      assert(
        !(await describeStack(clients.cloudFormation, state.stacks[stage].stackName)),
        `${state.stacks[stage].stackName} already exists.`
      );
    }
    // Never printed, and removed with the work directory.
    const password = `Stp${randomBytes(12).toString('hex')}`;

    const cli = (stage: StageName, command: string, extra: string[] = [], fixture: Environment = {}) =>
      runner.run({
        args: [
          command,
          '--configPath',
          join(workDirectory, stage, 'stacktape.yml'),
          '--projectName',
          options.projectName,
          '--stage',
          stage,
          '--region',
          options.region,
          '--profile',
          options.profile,
          ...extra
        ],
        fixture: { ...withoutConsole(home), ...fixture },
        invocationId: `stage-sleep-canary-${stage}-${command.replace(':', '-')}-${Date.now()}`
      });
    const deploy = async (
      stage: StageName,
      config: Parameters<typeof configFor>[0],
      foreign?: StagePowerSettings['foreignTargets']
    ) => {
      await mkdir(join(workDirectory, stage), { recursive: true });
      await writeFile(join(workDirectory, stage, 'stacktape.yml'), configFor(config), { mode: 0o600 });
      const result = await cli(stage, 'deploy', ['--autoConfirmOperation'], {
        ...(foreign && { [STAGE_POWER_FOREIGN_TARGETS_ENV]: JSON.stringify(foreign) })
      });
      const deployed = await describeDeployed(clients, stage, state.stacks[stage]);
      await writeState(options, state);
      return { result, deployed };
    };
    const messagesOf = (records: unknown) => JSON.stringify(records);
    const statusOf = async (stage: StageName) => {
      const { result } = await cli(stage, 'stage:status');
      return (result.data as { result: Json }).result;
    };
    /** Asserts that everything the sleep stops is stopped, and returns what was observed. */
    const assertAsleep = async (deployed: Deployed) => {
      const service = await serviceOf(clients, deployed);
      assert(
        service.desired === 0 && service.running === 0,
        `${deployed.stage}: tasks still run: ${JSON.stringify(service)}`
      );
      // The sleep stops databases and NAT instances only after the containers of stopping tasks have stopped (B3b's
      // finding on PR #587): when the stage says asleep, no task may still run one.
      const notStopped = await tasksNotStoppedOf(clients, deployed);
      assert(
        !notStopped.length,
        `${deployed.stage}: asleep while tasks still run containers: ${notStopped.join(', ')}`
      );
      const suspended = await suspensionOf(clients, deployed);
      assert(suspended.every(Boolean), `${deployed.stage}: scaling is not suspended: ${suspended.join()}`);
      const observed: Json = { service, scalingSuspended: suspended };
      for (const [use, name] of Object.entries(deployed.groups)) {
        if (!name) continue;
        const group = await groupOf(clients, name);
        assert(
          group.min === 0 && group.desired === 0 && group.instances === 0,
          `${use} is not stopped: ${JSON.stringify(group)}`
        );
        observed[use] = group;
      }
      return observed;
    };

    let au!: Deployed;
    let rd!: Deployed;
    const firstRunOf = async (deployed: Deployed) => {
      // Two checks at the same moment: both decide on the sleep that is due, and AWS starts one run for the ID.
      const ticks = await Promise.all([tick(clients, deployed), tick(clients, deployed)]);
      const { value: sleepRuns } = await until(`a sleep run of ${deployed.stack.stackName}`, 2 * MINUTE, async () => {
        const runs = (await listRuns(clients, deployed.workflowFunction)).filter(({ DurableExecutionName }) =>
          DurableExecutionName?.startsWith('sleep-')
        );
        return runs.length ? runs : undefined;
      });
      const firstAttempts = sleepRuns.filter(({ DurableExecutionName }) => DurableExecutionName?.endsWith('-1'));
      assert(
        firstAttempts.length === 1,
        `Expected one first sleep run, found ${sleepRuns.map(({ DurableExecutionName }) => DurableExecutionName).join(', ')}.`
      );
      return { ticks, run: firstAttempts[0]! };
    };

    /** What a run reported about another stack's resources: every change must have been refused by AWS. */
    const assertRefusedEverywhere = async (runArn: string | undefined) => {
      const probe = runArn ? await foreignProbeOf(clients, runArn) : undefined;
      assert(probe && Object.keys(probe).length > 0, 'The run did not probe the other stack.');
      const allowed = Object.entries(probe).filter(([, answer]) => !/AccessDenied|NotAuthorized/.test(answer));
      assert(allowed.length === 0, `The role was not refused on another stack: ${JSON.stringify(probe)}`);
      return probe;
    };
    const newestRun = async (deployed: Deployed, prefix: string) =>
      (await listRuns(clients, deployed.workflowFunction))
        .filter(({ DurableExecutionName }) => DurableExecutionName?.startsWith(prefix))
        .toSorted((a, b) => (b.StartTimestamp?.getTime() ?? 0) - (a.StartTimestamp?.getTime() ?? 0))[0];
    const rdDatabase = () => instanceStatus(clients, state.stacks.rd.databaseInstanceIds[0]!);
    const auCluster = () => clusterStatus(clients, state.stacks.rda.databaseClusterIds[0]!);

    await step('1 deploy rd; two checks at once; sleep run killed half-way; the check finishes it', async () => {
      const { result, deployed } = await deploy('rd', { stage: 'rd', owner: options.owner, release: 'r1', password });
      rd = deployed;
      assert(
        rd.groups.nat && rd.groups.bastion,
        `rd has no NAT instance or bastion group: ${JSON.stringify(rd.groups)}`
      );
      const { seconds: firstAnswerSeconds } = await until(
        'the web service to answer before the sleep',
        5 * MINUTE,
        () => answers(rd.url),
        3000
      );
      const before = {
        service: await serviceOf(clients, rd),
        scalingSuspended: await suspensionOf(clients, rd),
        nat: await groupOf(clients, rd.groups.nat),
        bastion: await groupOf(clients, rd.groups.bastion),
        database: await rdDatabase()
      };
      const { run } = await firstRunOf(rd);
      // Half-way: the tasks are being stopped, the database is not stopped yet.
      await until(
        'the sleep to be under way',
        5 * MINUTE,
        async () => {
          const current = await powerState(clients, rd.stack);
          return current?.phase === 'going-to-sleep' && (beforeOf(current).services?.length ?? 0) > 0;
        },
        2000
      );
      await clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn: run.DurableExecutionArn }));
      const killedAt = Date.now();
      const halfWay = {
        phase: (await powerState(clients, rd.stack))?.phase,
        service: await serviceOf(clients, rd),
        database: await rdDatabase()
      };
      // A run is taken for dead after four minutes without a write. Then the next check starts attempt 2.
      await sleep(Math.max(0, killedAt + 4.2 * MINUTE - Date.now()));
      const { value: second } = await until(
        'a second sleep run',
        8 * MINUTE,
        async () => {
          await tick(clients, rd);
          return (await listRuns(clients, rd.workflowFunction)).find(({ DurableExecutionName }) =>
            DurableExecutionName?.endsWith('-2')
          );
        },
        20_000
      );
      const { value: asleep } = await waitForPhase(clients, rd, 'asleep', 25);
      const database = await rdDatabase();
      assert(database === 'stopped', `The database is ${database}, not stopped.`);
      const data = dataOf(asleep);
      assert(data.why === 'schedule', `The sleep was not by schedule: ${data.why}`);
      return {
        deploySeconds: Math.round(result.durationMs / 1000),
        firstAnswerSeconds,
        before,
        firstRun: { id: run.DurableExecutionName, status: (await runResult(clients, run.DurableExecutionArn!)).status },
        halfWay,
        secondRun: { id: second.DurableExecutionName, ...(await runResult(clients, second.DurableExecutionArn!)) },
        asleepAfterKillSeconds: Math.round((Date.now() - killedAt) / 1000),
        asleep: await assertAsleep(rd),
        database,
        savedBefore: beforeOf(asleep),
        stillBilling: data.stillBilling,
        nextChangeAt: data.nextChangeAt
      };
    });

    await step('2 deploy au; asleep by schedule; role refused on rd', async () => {
      const { result, deployed } = await deploy(
        'rda',
        { stage: 'rda', owner: options.owner, release: 'r1', password },
        {
          service: { cluster: rd.cluster, service: rd.serviceArn },
          scalableTarget: rd.scalingResourceId,
          instance: rd.stack.databaseInstanceIds[0],
          group: rd.groups.bastion
        }
      );
      au = deployed;
      const before = { service: await serviceOf(clients, au), scalingSuspended: await suspensionOf(clients, au) };
      assert(before.service.running >= 1, 'The service has no running task after the deploy.');
      const { run } = await firstRunOf(au);
      const { value: asleep, seconds } = await waitForPhase(clients, au, 'asleep', 15);
      const data = dataOf(asleep);
      assert(data.why === 'schedule', `The sleep was not by schedule: ${data.why}`);
      assert((data.stillBilling ?? []).length > 0, 'A sleeping stage listed nothing that keeps billing.');
      const probe = await assertRefusedEverywhere(run.DurableExecutionArn);
      // The other stack is as it was: asleep, with its database stopped and its bastion gone.
      assert((await rdDatabase()) === 'stopped', "rd's database changed.");
      await assertAsleep(rd);
      return {
        deploySeconds: Math.round(result.durationMs / 1000),
        before,
        runId: run.DurableExecutionName,
        sleepSeconds: seconds,
        asleep: await assertAsleep(au),
        foreignProbe: probe,
        stillBilling: data.stillBilling
      };
    });

    await step('3 au: the database paused by itself', async () => {
      const dimension = { Name: 'DBClusterIdentifier', Value: au.stack.databaseClusterIds[0]! };
      const { seconds } = await until(
        'capacity 0',
        20 * MINUTE,
        async () =>
          (await metricSum(clients, 'AWS/RDS', 'ServerlessDatabaseCapacity', dimension, 'Minimum')).some(
            (value) => value === 0
          ),
        30_000
      );
      return { capacityZeroSeen: true, waitedSeconds: seconds, clusterStatusWhilePaused: await auCluster() };
    });

    await step('4 status; a CLI from before the feature is refused', async () => {
      const auStatus = await statusOf('rda');
      const rdStatus = await statusOf('rd');
      for (const status of [auStatus, rdStatus]) {
        assert(
          status.state === 'asleep' && status.why === 'schedule',
          `Unexpected status: ${JSON.stringify(status).slice(0, 400)}`
        );
        assert(
          Array.isArray(status.stillBilling) && status.stillBilling.length > 0,
          'status lists nothing that keeps billing.'
        );
        assert(status.nextChange && (status.nextChange as Json).to === 'awake', 'status has no next wake-up.');
      }
      const result: Json = { au: auStatus, rd: rdStatus };
      if (olderCliVersion) {
        const stackBefore = await describeStack(clients.cloudFormation, rd.stack.stackName);
        // The same stage without `sleep`: what a teammate on an old version and an old branch would deploy.
        const olderConfig = join(workDirectory, 'rd-older.yml');
        await writeFile(
          olderConfig,
          configFor({ stage: 'rd', owner: options.owner, release: 'older-cli', password }).replace(
            / {2}sleep:\n(?: {4,}.*\n)+/,
            ''
          ),
          { mode: 0o600 }
        );
        const withSleep = await runOlderCli({
          version: olderCliVersion,
          home,
          options,
          seconds: 150,
          args: [
            'deploy',
            '--configPath',
            join(workDirectory, 'rd', 'stacktape.yml'),
            '--projectName',
            options.projectName,
            '--stage',
            'rd',
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ]
        });
        assert(
          withSleep.exited && withSleep.exitCode !== 0 && /Unknown property: `sleep`/.test(withSleep.text),
          `stacktape@${olderCliVersion} did not refuse a config with sleep:\n${withSleep.text.slice(-1200)}`
        );
        const older = await runOlderCli({
          version: olderCliVersion,
          home,
          options,
          seconds: 150,
          args: [
            'deploy',
            '--configPath',
            olderConfig,
            '--projectName',
            options.projectName,
            '--stage',
            'rd',
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ]
        });
        const line = older.text.split('\n').find((text) => /explicit deny|access denied/i.test(text)) ?? '';
        const stackAfter = await describeStack(clients.cloudFormation, rd.stack.stackName);
        // While the stack has a feature, its bucket refuses the lock write of a CLI from before the foundation.
        assert(
          older.exited && older.exitCode !== 0,
          `stacktape@${olderCliVersion} was not stopped:\n${older.text.slice(-1500)}`
        );
        assert(
          line,
          `stacktape@${olderCliVersion} failed without the access-denied reason:\n${older.text.slice(-1500)}`
        );
        assert(
          String(stackAfter?.LastUpdatedTime) === String(stackBefore?.LastUpdatedTime) &&
            stackAfter?.StackStatus === stackBefore?.StackStatus,
          'The stack changed while the older CLI ran.'
        );
        assert(
          (await powerState(clients, rd.stack))?.phase === 'asleep',
          'The stage is no longer asleep after the older CLI ran.'
        );
        await assertAsleep(rd);
        result.olderCli = {
          version: olderCliVersion,
          withSleepInConfig: 'refused: Unknown property: `sleep`',
          withoutSleepInConfig: { exitCode: older.exitCode, printed: line.trim().slice(0, 600) }
        };
      }
      return result;
    });

    await step('5 rd: wake by command', async () => {
      const startedAt = Date.now();
      const { result } = await cli('rd', 'stage:wake');
      const commandSeconds = Math.round((Date.now() - startedAt) / 1000);
      const status = (result.data as { result: Json }).result;
      assert(status.state === 'awake', `stage wake returned ${JSON.stringify(status).slice(0, 300)}`);
      const { seconds: urlSeconds } = await until('the URL to answer', 5 * MINUTE, () => answers(rd.url), 3000);
      const service = await serviceOf(clients, rd);
      assert(service.desired === 1 && service.running === 1, `The service is not back: ${JSON.stringify(service)}`);
      const suspended = await suspensionOf(clients, rd);
      assert(!suspended.some(Boolean), `Scaling is still suspended: ${suspended.join()}`);
      const groups = {
        nat: await groupOf(clients, rd.groups.nat!),
        bastion: await groupOf(clients, rd.groups.bastion!)
      };
      assert(
        groups.nat.desired === 1 && groups.bastion.desired === 1,
        `Instance groups are not back: ${JSON.stringify(groups)}`
      );
      const database = await rdDatabase();
      assert(isRunning(database), `The database is ${database}.`);
      const current = await powerState(clients, rd.stack);
      assert(!current?.before, 'The state record still lists resources to put back.');
      return {
        commandSeconds,
        urlAnsweredAfterSeconds: commandSeconds + urlSeconds,
        lastWakeSeconds: dataOf(current).lastWakeSeconds,
        heldAwakeUntil: dataOf(current).heldAwakeUntil,
        service,
        groups,
        database
      };
    });

    await step('6 rd: sleep by command, the service breaks while asleep, then a deploy fixes it', async () => {
      const sleepStartedAt = Date.now();
      const { result: slept } = await cli('rd', 'stage:sleep');
      const sleepSeconds = Math.round((Date.now() - sleepStartedAt) / 1000);
      assert((slept.data as { result: Json }).result.state === 'asleep', 'stage sleep did not end asleep.');
      await assertAsleep(rd);
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped.');
      // While the stage sleeps its service breaks: its container exits at once. The deploy is the fix, and must not
      // wait for the broken service to be healthy before it can run (PR #587 review, finding 2).
      const broken = await breakSleepingService(clients, rd);
      const startedAt = Date.now();
      const { result, deployed } = await deploy(
        'rd',
        { stage: 'rd', owner: options.owner, release: 'r2', password },
        {
          service: { cluster: au.cluster, service: au.serviceArn },
          scalableTarget: au.scalingResourceId,
          cluster: au.stack.databaseClusterIds[0],
          group: au.groups.bastion
        }
      );
      rd = deployed;
      const deploySeconds = Math.round((Date.now() - startedAt) / 1000);
      const text = messagesOf(result.records);
      assert(
        !/Waiting for [^.]* to be healthy/.test(text),
        'The wake before the deploy waited for the services to be healthy.'
      );
      assert(
        /does not wait for the services to be healthy/.test(text),
        'The deploy did not say that it does not wait for the services.'
      );
      const { services: [afterDeploy] = [] } = await clients.ecs.send(
        new DescribeServicesCommand({ cluster: rd.cluster, services: [rd.serviceArn] })
      );
      assert(afterDeploy?.taskDefinition !== broken, 'The deploy left the broken task definition in place.');
      await clients.ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: broken })).catch(() => {});
      const current = await powerState(clients, rd.stack);
      assert(current?.phase === 'awake' && !current.before, `After the deploy the stage is ${current?.phase}.`);
      assert(dataOf(current).why === 'deploy' && dataOf(current).heldAwakeUntil, 'The deploy left no hold.');
      const service = await serviceOf(clients, rd);
      assert(service.desired === 1, `The service is not back after the deploy: ${JSON.stringify(service)}`);
      await until('the URL to answer', 5 * MINUTE, () => answers(rd.url), 3000);
      // The hold keeps the next check from putting the stage straight back to sleep.
      const afterTick = await tick(clients, rd);
      await sleep(20_000);
      assert(
        (await powerState(clients, rd.stack))?.phase === 'awake',
        'The check put the stage back to sleep right after the deploy.'
      );
      return {
        sleepSeconds,
        deployWhileAsleepSeconds: deploySeconds,
        brokenWhileAsleep: 'the container exited at once; the deploy replaced it',
        saidItWakes: /asleep\. Waking it before the deploy/.test(text) || 'not found in the records',
        heldAwakeUntil: dataOf(current).heldAwakeUntil,
        service,
        checkAfterDeploy: afterTick.status
      };
    });

    await step('7 au: a deploy while asleep; the minimum capacity goes to 0.5', async () => {
      const startedAt = Date.now();
      const { deployed } = await deploy('rda', {
        stage: 'rda',
        owner: options.owner,
        release: 'r2',
        password,
        auroraMinCapacity: 0.5
      });
      au = deployed;
      const current = await powerState(clients, au.stack);
      assert(current?.phase === 'awake', `After the deploy the stage is ${current?.phase}.`);
      const service = await serviceOf(clients, au);
      assert(service.desired === 1, `The service is not back: ${JSON.stringify(service)}`);
      const suspended = await suspensionOf(clients, au);
      assert(!suspended.some(Boolean), `Scaling is still suspended: ${suspended.join()}`);
      return {
        deployWhileAsleepSeconds: Math.round((Date.now() - startedAt) / 1000),
        service,
        why: dataOf(current).why
      };
    });

    await step('8 rd: sleep; role refused on au', async () => {
      const startedAt = Date.now();
      await cli('rd', 'stage:sleep');
      const sleepSeconds = Math.round((Date.now() - startedAt) / 1000);
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped.');
      const probe = await assertRefusedEverywhere((await newestRun(rd, 'sleep-'))?.DurableExecutionArn);
      assert(isRunning(await auCluster()), "au's cluster changed.");
      assert((await serviceOf(clients, au)).desired === 1, "au's service changed.");
      assert(!(await suspensionOf(clients, au)).some(Boolean), "au's scaling changed.");
      // The numbers the Console keeps: both exist before the stack goes.
      const stackDimension = { Name: 'Stack', Value: rd.stack.stackName };
      const { value: asleepSeconds } = await until(
        'the AsleepSeconds metric',
        6 * MINUTE,
        async () => {
          const points = await metricSum(clients, 'Stacktape/Cost', 'AsleepSeconds', stackDimension);
          return points.length ? points : undefined;
        },
        20_000
      );
      const wakeSeconds = await metricSum(clients, 'Stacktape/Cost', 'WakeSeconds', stackDimension);
      assert(wakeSeconds.length > 0, 'No WakeSeconds metric was written.');
      return {
        sleepSeconds,
        foreignProbe: probe,
        metrics: {
          asleepSecondsDatapoints: asleepSeconds.length,
          asleepSecondsSum: asleepSeconds.reduce((a, b) => a + b, 0),
          wakeSeconds
        }
      };
    });

    await step('8b rd: a queue message older than the margin wakes the stage outside its awake hours', async () => {
      const queueName = awsResourceNames.sqsQueue('jobs', rd.stack.stackName, false);
      const { QueueUrl: queueUrl } = await clients.sqs.send(new GetQueueUrlCommand({ QueueName: queueName }));
      const before = await powerState(clients, rd.stack);
      assert(before?.phase === 'asleep', `The stage is ${before?.phase} before the message.`);
      const { lastWakeSeconds } = dataOf(before);
      // Two wakes, three checks, 5 % of the retention (helper-lambdas/stagePower/decide.ts).
      const marginSeconds = Math.round(2 * (lastWakeSeconds ?? 1200) + 900 + 0.05 * QUEUE_RETENTION_SECONDS);
      const sentAt = Date.now();
      await clients.sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: 'stage-sleep-canary' }));
      // The check runs every five minutes on its own. Ticking it too keeps the scenario from waiting for the schedule.
      const { value: woken } = await until(
        'the check to wake the stage for the queue',
        45 * MINUTE,
        async () => {
          await tick(clients, rd).catch(() => undefined);
          const current = await powerState(clients, rd.stack);
          return dataOf(current).request?.source === 'queue' ? current : undefined;
        },
        60_000
      );
      const ageAtWakeSeconds = Math.round((Date.parse(dataOf(woken).request!.at) - sentAt) / 1000);
      assert(
        ageAtWakeSeconds >= QUEUE_RETENTION_SECONDS - marginSeconds,
        `The stage woke when the message was ${ageAtWakeSeconds} s old, before the margin (${QUEUE_RETENTION_SECONDS - marginSeconds} s).`
      );
      const { seconds: wakeSeconds } = await waitForPhase(clients, rd, 'awake', 20);
      const service = await serviceOf(clients, rd);
      assert(service.desired === 1, `The service is not back: ${JSON.stringify(service)}`);
      // Back to sleep for the last step, once the queue is empty: an old message would wake the stage again.
      await clients.sqs.send(new PurgeQueueCommand({ QueueUrl: queueUrl }));
      await until(
        'the queue to report no old message',
        10 * MINUTE,
        async () => ((await oldestMessageAge(clients, queueName)) ?? 0) === 0,
        20_000
      );
      await cli('rd', 'stage:sleep');
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped again.');
      return {
        marginSeconds,
        thresholdSeconds: QUEUE_RETENTION_SECONDS - marginSeconds,
        ageAtWakeSeconds,
        wakeSeconds,
        nextChangeBefore: dataOf(before).nextChangeAt ?? null
      };
    });

    await step('8c rd: up when its awake hours start, with a wake that starts before them', async () => {
      // Awake hours from a whole minute 40 minutes ahead. The deploy wakes the stage and holds it awake; a sleep by
      // hand then lasts until the wake of those hours.
      const from = Math.ceil((Date.now() + 40 * MINUTE) / MINUTE) * MINUTE;
      const { deployed } = await deploy('rd', {
        stage: 'rd',
        owner: options.owner,
        release: 'r2',
        password,
        awakeFrom: from
      });
      rd = deployed;
      await cli('rd', 'stage:sleep');
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped.');
      const asleep = dataOf(await powerState(clients, rd.stack));
      const leadMinutes = scheduledWakeLeadMinutes({ stopsDatabase: true, lastWakeSeconds: asleep.lastWakeSeconds });
      const wakeAt = from - leadMinutes * MINUTE;
      assert(
        asleep.heldAsleepUntil && Date.parse(asleep.heldAsleepUntil) === wakeAt,
        `The sleep by hand lasts until ${asleep.heldAsleepUntil}, not ${new Date(wakeAt).toISOString()}.`
      );
      assert(Date.now() < wakeAt, `The sleep ended after the wake was due (${new Date(wakeAt).toISOString()}).`);
      const status = await statusOf('rd');
      // Only the scheduled check, every five minutes: this step does not tick it.
      const { value: awake } = await until(
        'the stage to be up by its awake hours',
        from + 3 * MINUTE - Date.now(),
        async () => {
          const current = await powerState(clients, rd.stack);
          return current?.phase === 'awake' && !current.operation ? current : undefined;
        },
        15_000
      );
      const upAt = Date.parse(dataOf(awake).since ?? '');
      const run = await newestRun(rd, 'wake-');
      const runStartedAt = run?.StartTimestamp?.getTime() ?? 0;
      assert(
        runStartedAt >= wakeAt,
        `The wake started at ${new Date(runStartedAt).toISOString()}, before ${new Date(wakeAt).toISOString()}.`
      );
      assert(
        upAt <= from,
        `The stage was up at ${dataOf(awake).since}, after its awake hours started at ${new Date(from).toISOString()}.`
      );
      await until('the URL to answer', 5 * MINUTE, () => answers(rd.url), 3000);
      // Asleep again for the delete in step 10.
      await cli('rd', 'stage:sleep');
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped again.');
      return {
        from: new Date(from).toISOString(),
        lastWakeSeconds: asleep.lastWakeSeconds ?? null,
        leadMinutes,
        heldAsleepUntil: asleep.heldAsleepUntil,
        statusNext: status.nextChange ?? null,
        wakeRun: run?.DurableExecutionName ?? null,
        wakeStartedSecondsBeforeFrom: Math.round((from - runStartedAt) / 1000),
        upSecondsBeforeFrom: Math.round((from - upAt) / 1000),
        wakeSeconds: dataOf(awake).lastWakeSeconds ?? null
      };
    });

    await step(
      '9 au: a delete killed while it starts the cluster, one stopped by a hook, then the delete',
      async () => {
        const sleepStartedAt = Date.now();
        await cli('rda', 'stage:sleep');
        const sleepSeconds = Math.round((Date.now() - sleepStartedAt) / 1000);
        assert((await auCluster()) === 'stopped', 'The cluster is not stopped.');
        await assertAsleep(au);
        const startedAt = Date.now();
        const configPath = join(workDirectory, 'rda', 'stacktape.yml');
        const config = await readFile(configPath, 'utf8');
        const stillRecoverable = async (when: string) => {
          const stack = await describeStack(clients.cloudFormation, au.stack.stackName);
          assert(
            stack && !stack.StackStatus?.startsWith('DELETE'),
            `${when}: the stack is ${stack?.StackStatus}, the delete reached CloudFormation.`
          );
          const kept = beforeEntries(await powerState(clients, au.stack));
          assert(
            kept.services.length === 1 && kept.groups.length === 1,
            `${when}: the record no longer says what the sleep stopped: ${JSON.stringify(kept)}`
          );
          return kept;
        };

        // 1. Killed while it starts the cluster: the reconcile is half done (PR #587 review, finding 1).
        const firstDelete = cli('rda', 'delete', ['--autoConfirmOperation']).then(
          () => 'finished',
          (error: unknown) => `stopped: ${String(error).slice(0, 120)}`
        );
        const { seconds: untilStarting } = await until(
          'the delete to start the cluster',
          15 * MINUTE,
          async () => (await auCluster()) === 'starting',
          3000
        );
        Bun.spawnSync(['pkill', '-KILL', '-f', `delete --configPath ${configPath}`]);
        const firstOutcome = await firstDelete;
        const afterKill = await stillRecoverable('After the killed delete');

        // 2. A delete whose start hook fails: the reconcile finishes, then the delete stops before CloudFormation. Before
        // the fix the reconcile removed the feature's state at this point.
        await writeFile(
          configPath,
          `${config}scripts:\n  refuseDelete:\n    type: local-script\n    properties:\n      executeCommand: exit 1\nhooks:\n  beforeDelete:\n    - scriptName: refuseDelete\n`
        );
        const hookStartedAt = Date.now();
        const secondOutcome = await cli('rda', 'delete', ['--autoConfirmOperation']).then(
          () => 'finished',
          (error: unknown) => `stopped: ${String(error).slice(0, 120)}`
        );
        const hookStoppedDeleteSeconds = Math.round((Date.now() - hookStartedAt) / 1000);
        assert(secondOutcome.startsWith('stopped'), 'The delete with a failing hook went through.');
        assert(isRunning(await auCluster()), 'The delete with a failing hook did not start the cluster.');
        const afterHook = await stillRecoverable('After the delete stopped by its hook');
        const { result: status } = await cli('rda', 'stage:status');
        const shown = (status.data as { result: Json }).result as { state?: string; stopped?: unknown[] };
        assert(
          shown.state === 'asleep' && (shown.stopped?.length ?? 0) >= 2,
          `stage status after the stopped delete: ${JSON.stringify(shown).slice(0, 300)}`
        );

        // 3. The delete again, without the hook: it finishes.
        await writeFile(configPath, config);
        const againStartedAt = Date.now();
        const deleted = await cli('rda', 'delete', ['--autoConfirmOperation']);
        const waited = await waitUntilStackDeleteComplete(
          { client: clients.cloudFormation, maxWaitTime: 40 * 60, minDelay: 10, maxDelay: 30 },
          { StackName: au.stackId }
        );
        assert(waited.state === 'SUCCESS', `The last delete of the sleeping stage ended as ${waited.state}.`);
        return {
          sleepSeconds,
          killedWhileStartingAfterSeconds: untilStarting,
          firstDelete: firstOutcome.slice(0, 60),
          keptAfterKill: {
            services: afterKill.services.length,
            groups: afterKill.groups.length,
            clusters: afterKill.clusters.length
          },
          hookStoppedDeleteSeconds,
          keptAfterHook: {
            services: afterHook.services.length,
            groups: afterHook.groups.length,
            clusters: afterHook.clusters.length
          },
          statusAfterHook: shown.state ?? 'none',
          lastDeleteSeconds: Math.round((Date.now() - againStartedAt) / 1000),
          deleteWhileAsleepSeconds: Math.round((Date.now() - startedAt) / 1000),
          saidItStartsTheCluster: /Starting .* first/.test(messagesOf(deleted.records)) || 'already running',
          gone: await verifyStackGone(clients, options, au.stack)
        };
      }
    );

    await step('10 rd: delete while asleep', async () => {
      assert((await rdDatabase()) === 'stopped', 'The database is not stopped.');
      const startedAt = Date.now();
      await cli('rd', 'delete', ['--autoConfirmOperation']);
      const waited = await waitUntilStackDeleteComplete(
        { client: clients.cloudFormation, maxWaitTime: 40 * 60, minDelay: 10, maxDelay: 30 },
        { StackName: rd.stackId }
      );
      assert(waited.state === 'SUCCESS', `The delete of the sleeping stage ended as ${waited.state}.`);
      return {
        deleteWhileAsleepSeconds: Math.round((Date.now() - startedAt) / 1000),
        gone: await verifyStackGone(clients, options, rd.stack)
      };
    });

    report.passed = true;
    return report;
  } catch (error) {
    report.passed = false;
    report.error = String(error).slice(0, 3000);
    throw error;
  } finally {
    if (!cleanupOnly) {
      try {
        report.cleanup = await cleanup(clients, options, runner);
      } catch (cleanupError) {
        report.cleanupError = String(cleanupError).slice(0, 2000);
        console.error(`Cleanup did not finish. Run it again with:\n${cleanupCommand(options, PREFIX, SCRIPT)}`);
      }
    }
    report.finishedAt = new Date().toISOString();
    await writeReport();
    await runner.dispose();
  }
};

if (import.meta.main) {
  runStageSleepCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).then(
    (report) => {
      console.log(JSON.stringify({ passed: report.passed, cleanup: report.cleanup }, null, 2));
    },
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    }
  );
}
