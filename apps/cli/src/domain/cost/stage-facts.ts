import { ApiGatewayV2Client, GetApiCommand } from '@aws-sdk/client-apigatewayv2';
import { ApplicationAutoScalingClient, DescribeScalableTargetsCommand } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient, DescribeAutoScalingGroupsCommand } from '@aws-sdk/client-auto-scaling';
import { CloudFormationClient, DescribeStacksCommand, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import {
  DescribeInstanceTypesCommand,
  DescribeNatGatewaysCommand,
  EC2Client,
  type _InstanceType
} from '@aws-sdk/client-ec2';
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
  DescribeOrderableDBInstanceOptionsCommand,
  RDSClient
} from '@aws-sdk/client-rds';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { CurrentUserAndOrgDataResponse } from '@stacktape/console-api/api-key';
import { parseStageType, stageTypeForAutomaticActions, type StageType } from '@stacktape/console-api/stages';
import type { MetricRequest, MetricSeries, StageFacts, StageTypeDecision } from '@stacktape/cost/snapshot';
import {
  listStacktapeStacks as listStacks,
  readDeployedConfigText,
  readMetrics as readMetricsWith,
  readProductionMark,
  readStageFacts as readStageFactsWith,
  sendThrough,
  withProductionMark,
  type CostScanHandlers,
  type CostScanSend,
  type ScannedStack
} from '@stacktape/cost/stage-reads';
import { deployedConfigOf, type DeployedConfig } from '@stacktape/cost/stage-scan';
import { parseYamlQuietly } from '@utils/yaml';

/**
 * The AWS side of `stacktape cost`, with the user's credentials. What a scan reads and how it turns the responses into
 * facts is `@stacktape/cost/stage-reads`, which the Console's daily analysis uses too; this module only wires the CLI's
 * SDK clients to it (`sendThrough`) and decides the stage type from what the CLI can read.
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

/** Each scan operation sent through the CLI's clients. The type checker proves every operation is wired. */
export const costScanSend = (clients: CostScanClients): CostScanSend => {
  const handlers: CostScanHandlers = {
    'cloudformation:DescribeStacks': (input) => clients.cloudFormation.send(new DescribeStacksCommand(input)),
    'cloudformation:ListStackResources': (input) => clients.cloudFormation.send(new ListStackResourcesCommand(input)),
    's3:GetObject': (input) => clients.s3.send(new GetObjectCommand(input)),
    's3:ListObjectsV2': (input) => clients.s3.send(new ListObjectsV2Command(input)),
    'ecs:DescribeServices': (input) => clients.ecs.send(new DescribeServicesCommand(input)),
    'ecs:DescribeTaskDefinition': (input) => clients.ecs.send(new DescribeTaskDefinitionCommand(input)),
    'ecs:ListServiceDeployments': (input) => clients.ecs.send(new ListServiceDeploymentsCommand(input)),
    'ecs:DescribeServiceRevisions': (input) => clients.ecs.send(new DescribeServiceRevisionsCommand(input)),
    'autoscaling:DescribeAutoScalingGroups': (input) =>
      clients.autoScaling.send(new DescribeAutoScalingGroupsCommand(input)),
    'application-autoscaling:DescribeScalableTargets': (input) =>
      clients.applicationAutoScaling.send(new DescribeScalableTargetsCommand(input)),
    'ec2:DescribeNatGateways': (input) => clients.ec2.send(new DescribeNatGatewaysCommand(input)),
    'elasticloadbalancing:DescribeLoadBalancers': (input) =>
      clients.loadBalancers.send(new DescribeLoadBalancersCommand(input)),
    'apigateway:GetApi': (input) => clients.httpApis.send(new GetApiCommand(input)),
    'lambda:GetFunctionConfiguration': (input) => clients.lambda.send(new GetFunctionConfigurationCommand(input)),
    'logs:DescribeLogGroups': (input) => clients.logs.send(new DescribeLogGroupsCommand(input)),
    'rds:DescribeDBInstances': (input) => clients.rds.send(new DescribeDBInstancesCommand(input)),
    'rds:DescribeDBClusters': (input) => clients.rds.send(new DescribeDBClustersCommand(input)),
    'rds:DescribeEvents': (input) => clients.rds.send(new DescribeEventsCommand(input)),
    'rds:DescribeOrderableDBInstanceOptions': (input) =>
      clients.rds.send(new DescribeOrderableDBInstanceOptionsCommand(input)),
    // The scan names types as strings; EC2 refuses one it does not have.
    'ec2:DescribeInstanceTypes': (input) =>
      clients.ec2.send(new DescribeInstanceTypesCommand({ InstanceTypes: input.InstanceTypes as _InstanceType[] })),
    'cloudwatch:GetMetricData': (input) => clients.cloudWatch.send(new GetMetricDataCommand(input))
  };
  return sendThrough(handlers);
};

/**
 * What the Console says about the stage types of a project. `not-signed-in`: there is no Stacktape account, so no
 * Console type can apply. `unreadable`: signed in, but the types could not be read, so the stage counts as production.
 */
export type ConsoleStageTypes =
  | { state: 'not-signed-in' }
  /**
   * Signed in, but the scanned AWS account is not an active connection of the signed-in organization: that
   * organization's stage settings say nothing about this account's stages, so no Console type applies.
   */
  | { state: 'not-connected' }
  | { state: 'unreadable'; reason: string }
  | {
      state: 'read';
      /** The project is in the organization and visible to this member. */
      projectFound: boolean;
      /** The member sees only some projects, so a project not found may still have types. */
      projectScoped: boolean;
      deployedStageTypes: Record<string, string>;
      consoleStageTypes: Record<string, string>;
      /** Stages whose stored type the Console does not recognize: they count as production. */
      unreadableStages: string[];
    };

/**
 * The Console's stage types for one stage of the signed-in organization. They apply only when the scanned AWS account is
 * an active connection of that organization: the settings are kept by project and stage name, and another account's
 * stage of the same name is not this organization's stage.
 */
export const consoleStageTypesFor = ({
  data,
  projectName,
  awsAccountId
}: {
  data: Pick<CurrentUserAndOrgDataResponse, 'connectedAwsAccounts' | 'projects' | 'isProjectScoped'>;
  projectName: string;
  awsAccountId: string;
}): ConsoleStageTypes => {
  const connected = data.connectedAwsAccounts.some(
    (account) => account.awsAccountId === awsAccountId && account.state === 'ACTIVE' && !account.deleted
  );
  if (!connected) return { state: 'not-connected' };
  const project = data.projects.find(({ name }) => name === projectName);
  return {
    state: 'read',
    projectFound: project !== undefined,
    projectScoped: data.isProjectScoped,
    deployedStageTypes: project?.deployedStageTypes ?? {},
    consoleStageTypes: project?.consoleStageTypes ?? {},
    unreadableStages: project?.unreadableStageTypes ?? []
  };
};

/** The Stacktape stacks in the region, optionally of one stage and project. */
export const listStacktapeStacks = (
  clients: Pick<CostScanClients, 'cloudFormation'>,
  filter: { stage?: string; projectName?: string } = {}
): Promise<ScannedStack[]> => listStacks(costScanSend(clients as CostScanClients), filter);

/** A value the record has itself: a stage named `constructor` reads nothing inherited. */
const ownValue = (record: Record<string, string>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** The stage type a deployed config declares: none, a known type, or a value that is not one (unreadable). */
export const declaredStageTypeOf = (deployed: DeployedConfig): StageType | 'absent' | 'unreadable' => {
  if (deployed.state !== 'read' || deployed.declaredStageType.state === 'absent') return 'absent';
  const { value } = deployed.declaredStageType;
  return parseStageType(typeof value === 'string' ? value : undefined) ?? 'unreadable';
};

/**
 * The stage type for changes allowed only outside production. A source that could override the name but cannot be
 * read makes the stage production, before anything else is considered: a deployed config that exists but could not be
 * read, a declared type that is not a stage type, or the Console. Then an explicit type from the deployed config or the
 * Console's record of it; then the Console's chosen type; then the name.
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
  if (deployed.state === 'unreadable') return { type: 'production', source: 'unreadable', detail: deployed.reason };
  const declared = declaredStageTypeOf(deployed);
  if (declared === 'unreadable') {
    return {
      type: 'production',
      source: 'unreadable',
      detail: 'the deployed config sets `stackConfig.stageType` to a value that is not a stage type'
    };
  }
  if (consoleTypes.state === 'unreadable') {
    return { type: 'production', source: 'unreadable', detail: `the Console's stage types ${consoleTypes.reason}` };
  }
  if (consoleTypes.state === 'read' && consoleTypes.unreadableStages.includes(stage)) {
    return {
      type: 'production',
      source: 'unreadable',
      detail: 'the stage type stored in the Console is not one this CLI knows'
    };
  }
  const consoleDeployed =
    consoleTypes.state === 'read' ? parseStageType(ownValue(consoleTypes.deployedStageTypes, stage)) : null;
  const explicit = declared !== 'absent' ? declared : consoleDeployed;
  if (explicit) return { type: explicit, source: 'explicit' };
  if (consoleTypes.state === 'read' && !consoleTypes.projectFound && consoleTypes.projectScoped) {
    return {
      type: 'production',
      source: 'unreadable',
      detail: `the project ${projectName} is not among the projects this member can see in the Console`
    };
  }
  const consoleStageType =
    consoleTypes.state === 'read' ? parseStageType(ownValue(consoleTypes.consoleStageTypes, stage)) : null;
  return stageTypeForAutomaticActions({ stageName: stage, consoleStageType });
};

/**
 * `decideStageType`, then the stage's production mark: a stage its runtime records as production (or whose record
 * cannot be read) is production for the scan too, so no change allowed only outside production is offered for it.
 */
export const decideStageTypeWithMark = async ({
  send,
  stack,
  deployed,
  console: consoleTypes
}: {
  send: CostScanSend;
  stack: ScannedStack;
  deployed: DeployedConfig;
  console: ConsoleStageTypes;
}): Promise<StageTypeDecision> =>
  withProductionMark(
    decideStageType({ stage: stack.stage, projectName: stack.projectName, deployed, console: consoleTypes }),
    await readProductionMark(send, stack)
  );

/** The deployed config of a stack, read quietly and kept in memory for the estimate. */
export const readDeployedConfig = async (send: CostScanSend, stack: ScannedStack): Promise<DeployedConfig> =>
  deployedConfigOf(await readDeployedConfigText(send, stack), parseYamlQuietly);

export type StageRead = {
  facts: StageFacts;
  /** The deployed config, for the estimate. Never part of the facts or the output. */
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
  const send = costScanSend(clients);
  const deployed = await readDeployedConfig(send, stack);
  const stageType = await decideStageTypeWithMark({ send, stack, deployed, console: consoleStageTypes });
  const { facts, sharedNetwork } = await readStageFactsWith({
    send,
    stack,
    awsAccountId,
    region,
    takenAt,
    windowDays,
    stageType
  });
  return { facts, deployed, sharedNetwork };
};

export const readMetrics = ({
  cloudWatch,
  requests,
  windowEnd,
  windowDays
}: {
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  requests: MetricRequest[];
  windowEnd: Date;
  windowDays: number;
}): Promise<{ series: Record<string, MetricSeries>; unreadable: string[] }> =>
  readMetricsWith({
    send: costScanSend({ cloudWatch } as CostScanClients),
    requests,
    windowEnd,
    windowDays
  });
