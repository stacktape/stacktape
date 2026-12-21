/**
 * Real-AWS check of `sleep.whenIdle`: a stage that sleeps when nobody uses it and wakes when someone opens it or work
 * arrives in a worker's queue.
 *
 * Throwaway stacks of one project, through the source-built CLI on local AWS credentials (no Console).
 *
 * Scenario `full` (the default) deploys two stacks. The first stack's name is the start of the second's, on purpose: a
 * role scoped by a name pattern would reach the other stack.
 *
 * - stage `ia`: a web service behind an HTTP API with a CloudFront CDN in front, a worker service that reads an SQS
 *   queue, and an Aurora Serverless v2 database (minimum capacity 0: it pauses by itself).
 * - stage `iab`: a web service behind an application load balancer (own domain, with a self-signed certificate this
 *   script imports into ACM, so no DNS and no Console) and an RDS PostgreSQL instance, which the sleep stops.
 *
 *  1. Deploy both.
 *  2. `ia` falls asleep by idleness; every route leads to the waker. At the same time, `iab` is put to sleep by hand;
 *     opening its address shows the waking page, then the application; the time is recorded (a stage with a stopped
 *     database).
 *  3. `ia` asleep: a monitor's request does not wake it. Twenty page loads and one POST arrive at once: all get a 503,
 *     the page loads get the waking page, exactly one wake run starts. The application answers; the time is recorded.
 *     The POST never reached the application, and the waker logged neither the body nor a header.
 *  4. `ia` asleep: a message arrives in the worker's queue. The stage wakes and the worker processes it.
 *  5. `ia` going to sleep: a visit after the route was swapped stops the sleep; the stage ends awake with its routes
 *     back.
 *  6. `ia` asleep: opening the CDN's address shows the waking page; the CDN keeps no 503 once the stage answers.
 *  7. `ia` asleep: a deploy wakes it first and finds the original route.
 *  8. `ia`'s waker pointed at `iab`'s records and workflow: refused.
 *  9. Both stacks are deleted, and the certificate; nothing is left.
 *
 * Scenario `review` checks what the review of #596 changed, on one stack and one refused deploy:
 *
 * - stage `irq`: a worker whose queue keeps messages for 2 minutes. The deploy is refused before anything is built.
 * - stage `ir`: one HTTP API with a route to a container (`app`) and a route to a function (`orders`) that connects to
 *   an RDS PostgreSQL instance; a container service (`back`) behind an internal load balancer (`lb`) with an imported
 *   certificate; and a function in the VPC (`caller`) that calls `back` at the load balancer's `domain` parameter, its
 *   AWS address.
 *
 *  1. Deploy `ir`: the deploy says the database keeps running; the settings stop the containers, not the database.
 *  2. A dashboard calls `/orders` every 30 seconds for longer than the idle window: the stage stays awake.
 *  3. The calls stop and the stage falls asleep. The database still runs, `/orders` still answers from it, and only
 *     the container route and the load balancer's rule lead to the waker.
 *  4. `caller` calls `back`: the waker answers, the stage wakes, and `back` answers.
 *  5. `ir` is deleted; nothing is left.
 *
 *   STP_AWS_STAGE_SLEEP_IDLE_CANARY_DEPLOY=1 STP_AWS_STAGE_SLEEP_IDLE_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_STAGE_SLEEP_IDLE_CANARY_PROFILE=<name> STP_AWS_STAGE_SLEEP_IDLE_CANARY_OWNER=<run id>
 *   STP_AWS_STAGE_SLEEP_IDLE_CANARY_STATE_FILE=<absolute path> [STP_AWS_STAGE_SLEEP_IDLE_CANARY_REPORT=<absolute path>]
 *   [STP_AWS_STAGE_SLEEP_IDLE_CANARY_REGION=eu-west-1] [STP_AWS_STAGE_SLEEP_IDLE_CANARY_SCENARIO=full|review]
 *   pnpm --filter @stacktape/cli run test:real-aws-stage-sleep-idle-canary [-- --cleanup-only]
 */
import { ACMClient, DeleteCertificateCommand, ImportCertificateCommand } from '@aws-sdk/client-acm';
import { ApiGatewayV2Client, GetRouteCommand } from '@aws-sdk/client-apigatewayv2';
import {
  CloudFormationClient,
  DeleteStackCommand,
  ListStackResourcesCommand,
  waitUntilStackDeleteComplete
} from '@aws-sdk/client-cloudformation';
import { CloudFrontClient, GetDistributionCommand } from '@aws-sdk/client-cloudfront';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeServicesCommand, DescribeTasksCommand, ECSClient, ListTasksCommand } from '@aws-sdk/client-ecs';
import {
  DescribeLoadBalancersCommand,
  DescribeRulesCommand,
  ElasticLoadBalancingV2Client
} from '@aws-sdk/client-elastic-load-balancing-v2';
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import {
  GetDurableExecutionCommand,
  GetFunctionCommand,
  GetFunctionConfigurationCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  StopDurableExecutionCommand,
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionUpdatedV2
} from '@aws-sdk/client-lambda';
import {
  DescribeDBClustersCommand,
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
import { GetQueueAttributesCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import { STAGE_WAKER_RESOURCE_NAME } from '@domain-services/stacktape-features/stage-power-idle';
import {
  STAGE_PROTOCOL_USER_AGENT,
  STAGE_RUNTIME_ENV,
  STAGE_STATE_S3_KEY,
  stageSettingsS3Key
} from '@helper-lambdas/stage-runtime/contracts';
import type { FeatureState, StageStateRecord } from '@helper-lambdas/stage-runtime/stage-state';
import type { PowerData, StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

type Scenario = 'full' | 'review';
type StageName = 'ia' | 'iab' | 'ir' | 'irq';
/** The stages of each scenario. The first one's stack names the run in the state file. */
const SCENARIO_STAGES: Record<Scenario, StageName[]> = { full: ['ia', 'iab'], review: ['ir', 'irq'] };
type StackState = {
  stackName: string;
  stackId?: string;
  deploymentBucket: string;
  databaseInstanceIds: string[];
  databaseClusterIds: string[];
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type State = BaseState & {
  workDirectory?: string;
  cliHome?: string;
  certificateArn?: string;
  stacks: Partial<Record<StageName, StackState>>;
};
type Runner = ReturnType<typeof createSourceCliRunner>;
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_STAGE_SLEEP_IDLE_CANARY_';
const SCRIPT = 'test:real-aws-stage-sleep-idle-canary';
const WORKFLOW = internalWorkflowResourceName('stage-power');
const MINUTE = 60_000;
const AFTER_MINUTES = 10;
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const PAGE_HEADERS = { 'user-agent': BROWSER, accept: 'text/html,application/xhtml+xml' };

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-si-' });
export const scenarioOf = (env = process.env): Scenario => {
  const scenario = env[`${PREFIX}SCENARIO`] ?? 'full';
  assert(scenario === 'full' || scenario === 'review', `${PREFIX}SCENARIO must be full or review, not ${scenario}.`);
  return scenario;
};

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    acm: new ACMClient(config),
    apiGateway: new ApiGatewayV2Client(config),
    cloudFormation: new CloudFormationClient(config),
    cloudFront: new CloudFrontClient({ ...config, region: 'us-east-1' }),
    ecs: new ECSClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    loadBalancing: new ElasticLoadBalancingV2Client(config),
    logs: new CloudWatchLogsClient(config),
    rds: new RDSClient(config),
    // While a stack has a feature, its bucket refuses writes and deletes of the stage's records without this marker.
    s3: new S3Client({ ...config, customUserAgent: [STAGE_PROTOCOL_USER_AGENT.split('/') as [string, string]] }),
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
    databaseInstanceIds: stage === 'iab' || stage === 'ir' ? [awsResourceNames.dbInstance('db', stackName)] : [],
    databaseClusterIds: stage === 'ia' ? [awsResourceNames.dbCluster(stackName, 'db')] : [],
    functionNames: [
      awsResourceNames.lambda(WORKFLOW, stackName),
      awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
      awsResourceNames.lambda(STAGE_WAKER_RESOURCE_NAME, stackName),
      awsResourceNames.stpServiceLambda(stackName)
    ],
    roleNames: [],
    logGroupNames: []
  };
};

/** The application: answers every request with its release, and logs each request's method and path. */
const SERVER = [
  "const http = require('http');",
  'http.createServer((request, response) => {',
  "  console.log('request ' + request.method + ' ' + request.url);",
  "  response.writeHead(200, { 'content-type': 'text/plain' });",
  "  response.end('stage-sleep-idle-canary ' + process.env.RELEASE + '\\n');",
  "}).listen(Number(process.env.PORT || 3000), '0.0.0.0');"
].join('\n');

/** The worker: receives one message at a time from its queue, logs its body, and deletes it. */
const WORKER = [
  'while true; do',
  '  out=$(aws sqs receive-message --queue-url "$STP_JOBS_URL" --wait-time-seconds 20 --max-number-of-messages 1 \\',
  "    --query 'Messages[0].[ReceiptHandle,Body]' --output text) || { echo 'receive failed'; sleep 5; continue; }",
  '  if [ -n "$out" ] && [ "$out" != "None" ]; then',
  '    handle=$(printf "%s" "$out" | cut -f1); body=$(printf "%s" "$out" | cut -f2)',
  '    echo "processed $body"',
  '    aws sqs delete-message --queue-url "$STP_JOBS_URL" --receipt-handle "$handle"',
  '  fi',
  'done'
].join('\n');

/** `orders`: answers whether it reached the database at the host and port `connectTo` gives it. */
const ORDERS_SOURCE = `import { connect } from 'node:net';

const databaseReachable = () =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: process.env.STP_DB_HOST, port: Number(process.env.STP_DB_PORT) });
    const done = (reachable: boolean) => {
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(5000);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

export const handler = async () => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ orders: [], databaseReachable: await databaseReachable() })
});
`;

/**
 * `caller`: one request to the internal load balancer at its `domain` parameter, and what came back. The certificate is
 * self-signed, so the request does not verify it.
 */
const CALLER_SOURCE = `import { request } from 'node:https';

export const handler = () =>
  new Promise<{ status: number; body: string }>((resolve) => {
    const call = request(
      { host: process.env.LB_DOMAIN, path: '/', method: 'GET', rejectUnauthorized: false, timeout: 8000 },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: body.slice(0, 2000) }));
      }
    );
    call.on('timeout', () => call.destroy(new Error('timed out')));
    call.on('error', (error) => resolve({ status: 0, body: String(error).slice(0, 500) }));
    call.end();
  });
`;

const nodeServer = (release: string) => ({
  packaging: {
    type: 'prebuilt-image',
    properties: { image: 'public.ecr.aws/docker/library/node:22-alpine', command: ['node', '-e', SERVER] }
  },
  environment: [{ name: 'RELEASE', value: release }]
});
const SMALL = { cpu: 0.25, memory: 512 };
const postgresInstance = (password: string) => ({
  type: 'relational-database',
  properties: {
    credentials: { masterUserPassword: password },
    engine: { type: 'postgres', properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } } }
  }
});

/** Stage `ir`: functions, a database they use, a container route next to a function route, an internal load balancer. */
const reviewResources = ({
  release,
  password,
  certificateArn
}: {
  release: string;
  password: string;
  certificateArn?: string;
}) => ({
  gateway: { type: 'http-api-gateway', properties: {} },
  app: {
    type: 'multi-container-workload',
    properties: {
      resources: SMALL,
      containers: [
        {
          name: 'app',
          ...nodeServer(release),
          events: [
            {
              type: 'http-api-gateway',
              properties: { httpApiGatewayName: 'gateway', containerPort: 3000, path: '/app', method: '*' }
            }
          ]
        }
      ]
    }
  },
  orders: {
    type: 'function',
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/orders.ts' } },
      connectTo: ['db'],
      timeout: 10,
      events: [
        { type: 'http-api-gateway', properties: { httpApiGatewayName: 'gateway', path: '/orders', method: 'GET' } }
      ]
    }
  },
  db: postgresInstance(password),
  // Internal, with a certificate of its own: without the Console a load balancer needs one (no default domain).
  lb: {
    type: 'application-load-balancer',
    properties: {
      interface: 'internal',
      listeners: [{ port: 443, protocol: 'HTTPS', customCertificateArns: [certificateArn] }]
    }
  },
  back: {
    type: 'multi-container-workload',
    properties: {
      resources: SMALL,
      containers: [
        {
          name: 'back',
          ...nodeServer(release),
          events: [
            {
              type: 'application-load-balancer',
              properties: { loadBalancerName: 'lb', listenerPort: 443, containerPort: 3000, priority: 1, paths: ['*'] }
            }
          ]
        }
      ]
    }
  },
  caller: {
    type: 'function',
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/caller.ts' } },
      joinDefaultVpc: true,
      timeout: 15,
      environment: [{ name: 'LB_DOMAIN', value: "$ResourceParam('lb', 'domain')" }]
    }
  }
});

/** Stage `irq`: a worker whose queue keeps a message for 2 minutes. `whenIdle` must refuse it. */
const shortRetentionResources = (region: string) => ({
  worker: {
    type: 'worker-service',
    properties: {
      packaging: {
        type: 'prebuilt-image',
        properties: {
          image: 'public.ecr.aws/aws-cli/aws-cli:2.27.50',
          entryPoint: ['/bin/sh', '-c'],
          command: [WORKER]
        }
      },
      environment: [{ name: 'AWS_DEFAULT_REGION', value: region }],
      resources: SMALL,
      connectTo: ['jobs']
    }
  },
  jobs: { type: 'sqs-queue', properties: { messageRetentionPeriodSeconds: 120 } }
});

/** The function sources a stage's config points at, by path in the stage's directory. */
export const sourcesFor = (stage: StageName): Record<string, string> =>
  stage === 'ir' ? { 'src/orders.ts': ORDERS_SOURCE, 'src/caller.ts': CALLER_SOURCE } : {};

/** The fixture, as JSON (which YAML reads as it is). */
export const configFor = ({
  stage,
  owner,
  release,
  password,
  region,
  certificateArn,
  domainName
}: {
  stage: StageName;
  owner: string;
  release: string;
  password: string;
  region: string;
  certificateArn?: string;
  domainName?: string;
}) => {
  if (stage === 'ir') return asConfig(owner, reviewResources({ release, password, certificateArn }));
  if (stage === 'irq') return asConfig(owner, shortRetentionResources(region));
  const web = {
    type: 'web-service',
    properties: {
      packaging: {
        type: 'prebuilt-image',
        properties: { image: 'public.ecr.aws/docker/library/node:22-alpine', command: ['node', '-e', SERVER] }
      },
      environment: [{ name: 'RELEASE', value: release }],
      resources: { cpu: 0.25, memory: 512 },
      ...(stage === 'ia'
        ? { cdn: { enabled: true } }
        : {
            loadBalancing: { type: 'application-load-balancer' },
            customDomains: [{ domainName, disableDnsRecordCreation: true, customCertificateArn: certificateArn }]
          })
    }
  };
  const resources =
    stage === 'ia'
      ? {
          web,
          worker: {
            type: 'worker-service',
            properties: {
              packaging: {
                type: 'prebuilt-image',
                properties: {
                  image: 'public.ecr.aws/aws-cli/aws-cli:2.27.50',
                  entryPoint: ['/bin/sh', '-c'],
                  command: [WORKER]
                }
              },
              environment: [{ name: 'AWS_DEFAULT_REGION', value: region }],
              resources: { cpu: 0.25, memory: 512 },
              connectTo: ['jobs']
            }
          },
          jobs: { type: 'sqs-queue', properties: {} },
          db: {
            type: 'relational-database',
            properties: {
              credentials: { masterUserPassword: password },
              engine: {
                type: 'aurora-postgresql-serverless-v2',
                properties: { version: '17', minCapacity: 0, maxCapacity: 1 }
              }
            }
          }
        }
      : {
          web,
          db: {
            type: 'relational-database',
            properties: {
              credentials: { masterUserPassword: password },
              engine: {
                type: 'postgres',
                properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } }
              }
            }
          }
        };
  return asConfig(owner, resources);
};

const asConfig = (owner: string, resources: Json) =>
  `${JSON.stringify(
    {
      stackConfig: {
        stageType: 'non-production',
        vpc: { shared: false },
        tags: [
          { name: OWNER_TAG, value: owner },
          { name: 'owner', value: 'cost-features' }
        ],
        sleep: { whenIdle: { afterMinutes: AFTER_MINUTES } }
      },
      resources
    },
    null,
    2
  )}\n`;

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

/**
 * Every resource of a stack. `DescribeStackResources` (the shared helper) returns only the first 100, and `ia` has more:
 * its queue and some log groups were missing from that list.
 */
const readStackResources = async (clients: Clients, stackName: string) => {
  const resources: { LogicalResourceId?: string; PhysicalResourceId?: string; ResourceType?: string }[] = [];
  let NextToken: string | undefined;
  do {
    const page = await clients.cloudFormation.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
    resources.push(...(page.StackResourceSummaries ?? []));
    NextToken = page.NextToken;
  } while (NextToken);
  return resources;
};

/** What the canary knows about one deployed stack. */
type Deployed = {
  stage: StageName;
  stack: StackState;
  stackId: string;
  checkFunction: string;
  wakerFunction: string;
  workflowFunction: string;
  settings: StagePowerSettings;
  physical: Map<string, string>;
  /** Where people open the stage. */
  url: string;
  /** The HTTP API's address, without a path. */
  apiBase?: string;
  cdnUrl?: string;
  /** The `Host` people send: the stage's own domain, the one its certificate is for. */
  host?: string;
  /** `ir`'s function that calls `back` through the internal load balancer. */
  callerFunction?: string;
  services: { cluster: string; service: string }[];
  queueUrl?: string;
};

const describeDeployed = async (clients: Clients, stage: StageName, stack: StackState): Promise<Deployed> => {
  const described = await describeStack(clients.cloudFormation, stack.stackName);
  assert(described?.StackId, `${stack.stackName} does not exist.`);
  const resources = await readStackResources(clients, stack.stackName);
  const physical = new Map(
    resources.flatMap(({ LogicalResourceId, PhysicalResourceId }) =>
      LogicalResourceId && PhysicalResourceId ? [[LogicalResourceId, PhysicalResourceId] as const] : []
    )
  );
  const ofType = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  const checkFunction = awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stack.stackName);
  const configuration = await clients.lambda.send(new GetFunctionConfigurationCommand({ FunctionName: checkFunction }));
  const revision = configuration.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
  assert(revision, 'The stage check has no settings revision.');
  const settingsBody = await readObject(clients, stack.deploymentBucket, stageSettingsS3Key(revision));
  assert(settingsBody, 'The settings record is missing.');
  const settings = (JSON.parse(settingsBody) as { features: Record<string, StagePowerSettings> }).features[
    'stage-power'
  ]!;
  const [apiId] = ofType('AWS::ApiGatewayV2::Api');
  const [loadBalancerArn] = ofType('AWS::ElasticLoadBalancingV2::LoadBalancer');
  const [distributionId] = ofType('AWS::CloudFront::Distribution');
  const loadBalancer = loadBalancerArn
    ? (await clients.loadBalancing.send(new DescribeLoadBalancersCommand({ LoadBalancerArns: [loadBalancerArn] })))
        .LoadBalancers?.[0]
    : undefined;
  const region = described.StackId.split(':')[3];
  const apiBase = apiId ? `https://${apiId}.execute-api.${region}.amazonaws.com` : undefined;
  const url = apiBase ? `${apiBase}/app` : `https://${loadBalancer?.DNSName}/app`;
  const cdnUrl = distributionId
    ? `https://${(await clients.cloudFront.send(new GetDistributionCommand({ Id: distributionId }))).Distribution?.DomainName}/app`
    : undefined;
  stack.stackId = described.StackId;
  stack.functionNames = [...new Set([...stack.functionNames, ...ofType('AWS::Lambda::Function')])];
  stack.roleNames = [...new Set([...stack.roleNames, ...ofType('AWS::IAM::Role')])];
  stack.logGroupNames = [...new Set([...stack.logGroupNames, ...ofType('AWS::Logs::LogGroup')])];
  const services = ofType('AWS::ECS::Service').map((service) => ({
    cluster: service.split('/').at(-2)!,
    service
  }));
  return {
    stage,
    stack,
    stackId: described.StackId,
    checkFunction,
    wakerFunction: awsResourceNames.lambda(STAGE_WAKER_RESOURCE_NAME, stack.stackName),
    workflowFunction: awsResourceNames.lambda(WORKFLOW, stack.stackName),
    settings,
    physical,
    url,
    ...(apiBase && { apiBase }),
    ...(cdnUrl && { cdnUrl }),
    ...(physical.has(cfLogicalNames.lambda('caller')) && {
      callerFunction: physical.get(cfLogicalNames.lambda('caller'))
    }),
    services,
    // The worker's queue, found as the stage check finds it: by the logical ID the settings name.
    ...(settings.whenIdle?.queues[0] && { queueUrl: physical.get(settings.whenIdle.queues[0].logicalId) })
  };
};

/** Where each swapped route and rule leads now: `app`, `waker` or anything else AWS says. */
const routesOf = async (clients: Clients, deployed: Deployed) => {
  const where: string[] = [];
  for (const swap of deployed.settings.whenIdle?.swaps ?? []) {
    const id = (logicalId: string) => deployed.physical.get(logicalId)!;
    if (swap.kind === 'http-api-route') {
      const { Target } = await clients.apiGateway.send(
        new GetRouteCommand({ ApiId: id(swap.apiLogicalId), RouteId: id(swap.routeLogicalId) })
      );
      where.push(
        Target === `integrations/${id(swap.integrationLogicalId)}`
          ? 'app'
          : Target === `integrations/${id(swap.wakerIntegrationLogicalId)}`
            ? 'waker'
            : String(Target)
      );
    } else {
      const { Rules = [] } = await clients.loadBalancing.send(
        new DescribeRulesCommand({ RuleArns: [id(swap.ruleLogicalId)] })
      );
      // As the template has it: one target group. As a sleep sets it: the service's with weight 0, the waker's with 1.
      const [action] = Rules[0]?.Actions ?? [];
      const groups = action?.ForwardConfig?.TargetGroups?.length
        ? action.ForwardConfig.TargetGroups.map(({ TargetGroupArn, Weight }) => ({
            arn: TargetGroupArn,
            weight: Weight ?? 1
          }))
        : [{ arn: action?.TargetGroupArn, weight: 1 }];
      const weightOf = (arn: string) => groups.find((group) => group.arn === arn)?.weight;
      const app = id(swap.targetGroupLogicalId);
      const waker = id(swap.wakerTargetGroupLogicalId);
      where.push(
        groups.length === 1 && groups[0]!.arn === app
          ? 'app'
          : (weightOf(waker) ?? 0) > 0 && !weightOf(app)
            ? 'waker'
            : JSON.stringify(groups)
      );
    }
  }
  return where;
};

const tasksOf = async (clients: Clients, deployed: Deployed) =>
  Promise.all(
    deployed.services.map(async ({ cluster, service }) => {
      const { services = [] } = await clients.ecs.send(new DescribeServicesCommand({ cluster, services: [service] }));
      return { desired: services[0]?.desiredCount ?? -1, running: services[0]?.runningCount ?? -1 };
    })
  );

/**
 * Tasks whose containers still run. ECS stops counting a task as running as soon as it starts stopping, while its
 * container runs on until it exits or its stop timeout ends.
 */
const containersStillUp = async (clients: Clients, deployed: Deployed) => {
  const left = await Promise.all(
    deployed.services.map(async ({ cluster, service }) => {
      const taskArns = (
        await Promise.all(
          (['RUNNING', 'STOPPED'] as const).map(
            async (desiredStatus) =>
              (await clients.ecs.send(new ListTasksCommand({ cluster, serviceName: service, desiredStatus })))
                .taskArns ?? []
          )
        )
      ).flat();
      if (!taskArns.length) return 0;
      const { tasks = [] } = await clients.ecs.send(new DescribeTasksCommand({ cluster, tasks: taskArns }));
      return tasks.filter(({ lastStatus }) => lastStatus !== 'STOPPED').length;
    })
  );
  return left.reduce((sum, count) => sum + count, 0);
};

/** Runs the stage check as its scheduled rule does. */
const tick = async (clients: Clients, deployed: Deployed) => {
  const configuration = await clients.lambda.send(new GetFunctionCommand({ FunctionName: deployed.checkFunction }));
  const settingsRevision = configuration.Configuration?.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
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
const runsSince = async (clients: Clients, deployed: Deployed, prefix: string, sinceMs: number) =>
  (await listRuns(clients, deployed.workflowFunction)).filter(
    ({ DurableExecutionName, StartTimestamp }) =>
      DurableExecutionName?.startsWith(prefix) && (StartTimestamp?.getTime() ?? 0) >= sinceMs - 5000
  );
const runResult = async (clients: Clients, runArn: string) => {
  const run = await clients.lambda.send(
    new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true })
  );
  return { status: run.Status, result: run.Result ? (JSON.parse(run.Result) as Json) : undefined };
};

type Answer = { status: number; body: string; headers: Record<string, string> };
/** One request. Never throws: a timeout is status 0. The load balancer's certificate is self-signed. */
const request = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    tls: { rejectUnauthorized: false }
  } as RequestInit).then(
    async (response): Promise<Answer> => ({
      status: response.status,
      body: await response.text(),
      headers: Object.fromEntries(response.headers.entries())
    }),
    (): Answer => ({ status: 0, body: '', headers: {} })
  );
const isApp = (answer: Answer) => answer.status === 200 && answer.body.startsWith('stage-sleep-idle-canary');

const waitForPhase = (clients: Clients, deployed: Deployed, phase: string, minutes: number) =>
  until(`${deployed.stack.stackName} to be ${phase}`, minutes * MINUTE, async () => {
    const state = await powerState(clients, deployed.stack);
    return state?.phase === phase && !state.operation ? state : undefined;
  });

/** Lines of a log group since a time that contain `text`. */
const logLines = async (clients: Clients, logGroupName: string, sinceMs: number, text: string, slackMs = MINUTE) => {
  const lines: string[] = [];
  let nextToken: string | undefined;
  do {
    const page = await clients.logs
      .send(
        new FilterLogEventsCommand({
          logGroupName,
          startTime: sinceMs - slackMs,
          filterPattern: `"${text}"`,
          nextToken
        })
      )
      .catch((error: unknown) => {
        if (isMissing(error, ['ResourceNotFoundException'])) return { events: [], nextToken: undefined };
        throw error;
      });
    lines.push(...(page.events ?? []).map(({ message }) => message ?? ''));
    nextToken = page.nextToken;
  } while (nextToken);
  return lines;
};
const serviceLogGroup = (deployed: Deployed, service: 'web' | 'worker') => {
  // `/stp/<stack>/ecs/<service>/service-container/process-logs`
  const group = deployed.stack.logGroupNames.find((name) => name.includes(`/ecs/${service}/`));
  assert(group, `No log group for ${service} in ${JSON.stringify(deployed.stack.logGroupNames)}.`);
  return group;
};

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

/** A self-signed certificate for a name nobody resolves: the load balancer needs one, nothing checks it. */
const importCertificate = async (clients: Clients, workDirectory: string, domainName: string, owner: string) => {
  const key = join(workDirectory, 'cert-key.pem');
  const cert = join(workDirectory, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      `/CN=${domainName}`,
      '-addext',
      `subjectAltName=DNS:${domainName}`
    ],
    { stdio: 'ignore' }
  );
  const certificate = { Certificate: await readFile(cert), PrivateKey: await readFile(key) };
  await rm(key, { force: true });
  // The certificate starts at this machine's "now", which can be a moment ahead of ACM's clock (run 11).
  const { value: CertificateArn } = await until(
    'ACM to accept the certificate',
    30_000,
    async () => {
      try {
        const imported = await clients.acm.send(
          new ImportCertificateCommand({ ...certificate, Tags: [{ Key: OWNER_TAG, Value: owner }] })
        );
        return imported.CertificateArn;
      } catch (error) {
        if (String(error).includes('valid in the future')) return undefined;
        throw error;
      }
    },
    5000
  );
  assert(CertificateArn, 'ACM did not return a certificate ARN.');
  return CertificateArn;
};

const instanceStatus = (clients: Clients, id: string) =>
  clients.rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: id })).then(
    ({ DBInstances }) => DBInstances?.[0]?.DBInstanceStatus,
    (error: unknown) => {
      if (isMissing(error, ['DBInstanceNotFound', 'DBInstanceNotFoundFault'])) return undefined;
      throw error;
    }
  );
const clusterStatus = (clients: Clients, id: string) =>
  clients.rds.send(new DescribeDBClustersCommand({ DBClusterIdentifier: id })).then(
    ({ DBClusters }) => DBClusters?.[0]?.Status,
    (error: unknown) => {
      if (isMissing(error, ['DBClusterNotFoundFault'])) return undefined;
      throw error;
    }
  );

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
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously.
  const deadline = Date.now() + 10 * MINUTE;
  for (const name of stack.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
    if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  }
  for (const name of stack.roleNames) {
    if (
      !(await gone(
        () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
        ['NoSuchEntityException', 'NoSuchEntity']
      ))
    ) {
      leftovers.push(`role ${name}`);
    }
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

const deleteStack = async ({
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
  const stackState = state.stacks[stage]!;
  const verification: Json = {};
  const stack = await describeStack(clients.cloudFormation, stackState.stackName);
  if (stack) {
    assertOwned(stack, options.owner, stackState.stackId);
    for (const { ResourceType, PhysicalResourceId } of await readStackResources(clients, stackState.stackName)) {
      if (!PhysicalResourceId) continue;
      if (ResourceType === 'AWS::Lambda::Function') stackState.functionNames.push(PhysicalResourceId);
      if (ResourceType === 'AWS::IAM::Role') stackState.roleNames.push(PhysicalResourceId);
      if (ResourceType === 'AWS::Logs::LogGroup') stackState.logGroupNames.push(PhysicalResourceId);
    }
    await writeState(options, state);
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
          invocationId: `stage-sleep-idle-canary-delete-${stage}-${Date.now()}`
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
      { client: clients.cloudFormation, maxWaitTime: 50 * 60, minDelay: 10, maxDelay: 30 },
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

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner, only?: StageName[]) => {
  const state = await readState<State>(options, `${options.projectName}-${SCENARIO_STAGES[scenarioOf()][0]}`);
  assert(state.region === options.region, `The state file is for region ${state.region}, not ${options.region}.`);
  const verification: Json = {};
  const failures: string[] = [];
  const home = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-idle-canary-home-'));
  try {
    await Promise.all(
      (only ?? (Object.keys(state.stacks) as StageName[])).map(async (stage) => {
        try {
          verification[stage] = await deleteStack({ clients, options, runner, state, stage, home });
        } catch (error) {
          failures.push(`${stage}: ${String(error)}`);
        }
      })
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  assert(!failures.length, `Cleanup failed for ${failures.join('; ')}`);
  if (only) return verification;
  if (state.certificateArn) {
    // The load balancer that used it is gone; ACM may take a moment to notice.
    await until(
      'the certificate to be deleted',
      10 * MINUTE,
      async () =>
        clients.acm.send(new DeleteCertificateCommand({ CertificateArn: state.certificateArn })).then(
          () => true,
          (error: unknown) => isMissing(error, ['ResourceNotFoundException'])
        ),
      20_000
    );
    verification.certificateDeleted = true;
  }
  if (state.workDirectory) await rm(state.workDirectory, { recursive: true, force: true });
  if (state.cliHome) await rm(state.cliHome, { recursive: true, force: true });
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

type RunResult = Awaited<ReturnType<Runner['run']>>;
type CliFailure = Error & { result?: { code?: unknown; message?: unknown; data?: { hints?: unknown } } };

/** `caller`'s one request to `back`, through the internal load balancer. */
const callThroughInternalLoadBalancer = async (clients: Clients, deployed: Deployed) => {
  assert(deployed.callerFunction, `${deployed.stack.stackName} has no caller function.`);
  const response = await clients.lambda.send(new InvokeCommand({ FunctionName: deployed.callerFunction }));
  const payload = Buffer.from(response.Payload ?? []).toString();
  assert(!response.FunctionError, `The caller failed: ${payload.slice(0, 500)}`);
  return JSON.parse(payload) as { status: number; body: string };
};

/** The review scenario: see the top of this file. */
const runReviewScenario = async ({
  clients,
  state,
  step,
  deploy,
  cleanup: cleanupAll
}: {
  clients: Clients;
  state: State;
  step: (name: string, body: () => Promise<Json>) => Promise<void>;
  deploy: (stage: StageName, release: string) => Promise<{ result: RunResult; deployed: Deployed }>;
  cleanup: () => Promise<Json>;
}) => {
  await step(
    '1 irq: a worker queue that keeps messages for 2 minutes is refused before anything is built',
    async () => {
      const failure = await deploy('irq', 'r1').then(
        () => undefined,
        (error: unknown) => error as CliFailure
      );
      assert(failure, 'The deploy of irq was not refused.');
      const message = typeof failure.result?.message === 'string' ? failure.result.message : String(failure);
      const hints = Array.isArray(failure.result?.data?.hints) ? (failure.result.data.hints as string[]) : [];
      assert(
        message.includes('`jobs`') && message.includes('120 seconds'),
        `irq failed for another reason: ${String(failure).slice(0, 1000)}`
      );
      assert(
        hints.some((hint) => hint.includes('sleep.keepAwake')),
        `The refusal does not offer keepAwake: ${JSON.stringify(hints)}`
      );
      const stack = state.stacks.irq!;
      assert(!(await describeStack(clients.cloudFormation, stack.stackName)), 'The refused deploy created a stack.');
      assert(!(await bucketExists(clients, stack.deploymentBucket)), 'The refused deploy created a deployment bucket.');
      return { code: failure.result?.code, message, hints, stackCreated: false, deploymentBucketCreated: false };
    }
  );

  let ir!: Deployed;
  const ordersUrl = () => `${ir.apiBase}/orders`;
  const callOrders = async () => {
    const answer = await request(ordersUrl(), { headers: { 'user-agent': BROWSER, accept: 'application/json' } });
    let reachable = false;
    try {
      reachable =
        answer.status === 200 &&
        (JSON.parse(answer.body) as { databaseReachable?: boolean }).databaseReachable === true;
    } catch {
      // Not the function's JSON.
    }
    return { status: answer.status, databaseReachable: reachable };
  };
  await step(
    '2 deploy ir: functions and the database they use, a container route, an internal load balancer',
    async () => {
      const { result, deployed } = await deploy('ir', 'r1');
      ir = deployed;
      // The deploy says once that the database keeps running. Backticks may be styled; the words are what count.
      const said = result.records.some(
        ({ message }) =>
          typeof message === 'string' &&
          /keeps \W*db\W* \(used by \W*orders\W*\) running while the stage sleeps/.test(message)
      );
      assert(said, 'The deploy did not say that the database keeps running.');
      const targets = ir.settings.targets.map(({ kind, resourceName }) => `${kind}:${resourceName}`).sort();
      assert(
        JSON.stringify(targets) === JSON.stringify(['service:app', 'service:back']),
        `The sleep stops ${targets.join(', ')}, not the two services alone.`
      );
      const keptDatabase = ir.settings.stillBilling.find(({ resourceName }) => resourceName === 'db');
      assert(
        keptDatabase?.reason.includes('`orders` connects to it'),
        `The database is not listed as kept running for orders: ${JSON.stringify(ir.settings.stillBilling)}`
      );
      // The container's route and the load balancer's rule. Never the function's route.
      const swaps = ir.settings.whenIdle?.swaps ?? [];
      assert(
        swaps.length === 2 && swaps.every(({ resourceName }) => resourceName === 'app' || resourceName === 'back'),
        `Swaps: ${JSON.stringify(swaps)}`
      );
      const { seconds: ordersSeconds } = await until(
        '/orders to answer from the database',
        10 * MINUTE,
        async () => (await callOrders()).databaseReachable,
        5000
      );
      const { seconds: appSeconds } = await until(
        'the container route to answer',
        10 * MINUTE,
        async () => isApp(await request(ir.url)),
        5000
      );
      const { value: viaCaller, seconds: callerSeconds } = await until(
        'back to answer the caller',
        10 * MINUTE,
        async () => {
          const answer = await callThroughInternalLoadBalancer(clients, ir);
          return answer.status === 200 && answer.body.startsWith('stage-sleep-idle-canary') ? answer : undefined;
        },
        10_000
      );
      return {
        deploySeconds: Math.round(result.durationMs / 1000),
        deploySaidTheDatabaseKeepsRunning: said,
        targets,
        keptDatabase,
        swaps: swaps.map(({ kind, resourceName }) => `${kind}:${resourceName}`),
        ordersAnsweredAfterSeconds: ordersSeconds,
        appAnsweredAfterSeconds: appSeconds,
        backAnsweredTheCallerAfterSeconds: callerSeconds,
        callerSaw: viaCaller.body.trim()
      };
    }
  );

  await step('3 ir: a dashboard that calls /orders every 30 seconds keeps the stage awake', async () => {
    const startedAt = Date.now();
    // A tick reads a whole window of the dashboard's calls alone once the window and CloudWatch's delay have passed
    // since this step began, and since the deploy's request.
    const requestAt = Date.parse(dataOf(await powerState(clients, ir.stack)).request?.at ?? '');
    const wholeWindowFrom =
      Math.max(startedAt, Number.isNaN(requestAt) ? startedAt : requestAt) + (AFTER_MINUTES + 2) * MINUTE;
    const dashboard = { stop: false, statuses: [] as number[] };
    const polling = (async () => {
      while (!dashboard.stop) {
        dashboard.statuses.push((await callOrders()).status);
        await sleep(30_000);
      }
    })();
    const ticks: Json[] = [];
    try {
      while (Date.now() < wholeWindowFrom + 4 * MINUTE) {
        ticks.push(await tick(clients, ir));
        const current = await powerState(clients, ir.stack);
        assert(
          current?.phase === 'awake' && dataOf(current).request?.source !== 'idle',
          `ir went to sleep while the dashboard used it: ${current?.phase}, ${JSON.stringify(dataOf(current).request)}`
        );
        await sleep(MINUTE);
      }
    } finally {
      dashboard.stop = true;
      await polling;
    }
    const checkLog = `/aws/lambda/${ir.checkFunction}`;
    const { value: used } = await until(
      'the stage check to log the use',
      3 * MINUTE,
      async () => {
        const lines = await logLines(clients, checkLog, wholeWindowFrom, 'power: the stage is used', 0);
        return lines.length ? lines : undefined;
      },
      15_000
    );
    const unused = await logLines(clients, checkLog, startedAt, 'nobody used the stage', 0);
    assert(!unused.length, `The check found the stage unused: ${unused.join(' | ')}`);
    const tasks = await tasksOf(clients, ir);
    assert(
      tasks.every(({ desired }) => desired > 0),
      `A service was stopped: ${JSON.stringify(tasks)}`
    );
    assert(
      !(await runsSince(clients, ir, 'sleep-', startedAt)).length,
      'A sleep run started while the dashboard used the stage.'
    );
    return {
      minutesOfCalls: Math.round((Date.now() - startedAt) / 6000) / 10,
      dashboardStatuses: [...new Set(dashboard.statuses)],
      dashboardCalls: dashboard.statuses.length,
      ticks: ticks.length,
      checkSaidUsed: used.length,
      lastUseLine: used.at(-1)?.slice(0, 400),
      tasks
    };
  });

  await step('4 ir: the calls stop; it falls asleep, the database keeps running, /orders keeps answering', async () => {
    const stoppedAt = Date.now();
    let ticks = 0;
    const { value: asleep } = await until(
      'ir to fall asleep by idleness',
      30 * MINUTE,
      async () => {
        if (ticks++ % 2 === 0) await tick(clients, ir);
        const current = await powerState(clients, ir.stack);
        return current?.phase === 'asleep' && !current.operation ? current : undefined;
      },
      30_000
    );
    const data = dataOf(asleep);
    assert(data.why === 'idle' && data.request?.source === 'idle', `ir went to sleep for ${data.why}, not idle.`);
    const stopped = await until(
      'the containers to stop',
      5 * MINUTE,
      async () => (await containersStillUp(clients, ir)) === 0
    );
    const routes = await routesOf(clients, ir);
    assert(
      routes.every((where) => where === 'waker'),
      `Routes lead to ${routes.join(', ')}.`
    );
    const database = await instanceStatus(clients, ir.stack.databaseInstanceIds[0]!);
    assert(database === 'available', `The database is ${database}, not available.`);
    const orders = await callOrders();
    assert(
      orders.status === 200 && orders.databaseReachable,
      `/orders answered ${orders.status} while the stage sleeps, database reachable: ${orders.databaseReachable}.`
    );
    // The function's answer is no visit: the stage sleeps on.
    await sleep(10_000);
    const after = await powerState(clients, ir.stack);
    assert(
      after?.phase === 'asleep' && dataOf(after).request?.id === data.request?.id,
      `/orders changed the stage: ${after?.phase}, ${JSON.stringify(dataOf(after).request)}`
    );
    const keptDatabase = data.stillBilling?.find(({ resourceName }) => resourceName === 'db');
    assert(
      keptDatabase,
      `The stage's record does not list the database as still billing: ${JSON.stringify(data.stillBilling)}`
    );
    return {
      minutesFromLastCallToAsleep: Math.round((Date.parse(data.since!) - stoppedAt) / 6000) / 10,
      asleepSince: data.since,
      containersStoppedSecondsAfterAsleep: stopped.seconds,
      routes,
      database,
      ordersWhileAsleep: orders,
      keptDatabase
    };
  });

  await step('5 ir: a function calls the internal load balancer at its domain parameter; the stage wakes', async () => {
    const calledAt = Date.now();
    const first = await callThroughInternalLoadBalancer(clients, ir);
    assert(
      first.status === 503,
      `The first call got ${first.status}, not the waker's 503: ${first.body.slice(0, 300)}`
    );
    const statuses = [first.status];
    const { seconds } = await until(
      'back to answer the caller',
      25 * MINUTE,
      async () => {
        const answer = await callThroughInternalLoadBalancer(clients, ir);
        statuses.push(answer.status);
        return answer.status === 200 && answer.body.startsWith('stage-sleep-idle-canary');
      },
      5000
    );
    const answeredAt = Date.now();
    const awake = await waitForPhase(clients, ir, 'awake', 10);
    const lastWake = dataOf(awake.value).lastWake;
    assert(lastWake?.by === 'visit', `The stage woke by ${JSON.stringify(lastWake)}, not by a visit.`);
    const routes = await routesOf(clients, ir);
    assert(
      routes.every((where) => where === 'app'),
      `After the wake the routes lead to ${routes.join(', ')}.`
    );
    const wakeRuns = await runsSince(clients, ir, 'wake-', calledAt);
    return {
      firstAnswer: { status: first.status, wakingPage: first.body.includes('<h1>Waking up</h1>') },
      statusesSeen: [...new Set(statuses)],
      wakeSecondsUntilBackAnswered: Math.round((answeredAt - calledAt) / 1000),
      pollSeconds: seconds,
      recordedWake: lastWake,
      wakeRuns: wakeRuns.map(({ DurableExecutionName }) => DurableExecutionName),
      routes
    };
  });

  await step('6 delete ir; nothing is left', async () => {
    const startedAt = Date.now();
    const verification = await cleanupAll();
    return { deleteSeconds: Math.round((Date.now() - startedAt) / 1000), verification };
  });
};

export const runStageSleepIdleCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const scenario = scenarioOf();
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-stage-sleep-idle-canary',
    scenario,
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
    console.log(`[${new Date().toISOString()}] done: ${name}`);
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

    const workDirectory = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-idle-canary-'));
    const home = await mkdtemp(join(tmpdir(), 'stp-stage-sleep-idle-canary-home-'));
    const stages = SCENARIO_STAGES[scenario];
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: stages[0]!,
      stackName: `${options.projectName}-${stages[0]}`,
      owner: options.owner,
      awsAccountName: '',
      workDirectory,
      cliHome: home,
      stacks: Object.fromEntries(stages.map((stage) => [stage, stackStateOf(options, stage)]))
    };
    await writeState(options, state);
    for (const stage of stages) {
      const { stackName } = state.stacks[stage]!;
      assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} already exists.`);
    }
    const password = `Stp${randomBytes(12).toString('hex')}`;
    const domainName = `${options.projectName}.stage-sleep-idle.invalid`;
    state.certificateArn = await importCertificate(clients, workDirectory, domainName, options.owner);
    await writeState(options, state);

    const cli = (stage: StageName, command: string, extra: string[] = []) =>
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
        fixture: withoutConsole(home),
        invocationId: `stage-sleep-idle-canary-${stage}-${command.replace(':', '-')}-${Date.now()}`
      });
    const deploy = async (stage: StageName, release: string) => {
      await mkdir(join(workDirectory, stage), { recursive: true });
      for (const [path, body] of Object.entries(sourcesFor(stage))) {
        await mkdir(dirname(join(workDirectory, stage, path)), { recursive: true });
        await writeFile(join(workDirectory, stage, path), body);
      }
      await writeFile(
        join(workDirectory, stage, 'stacktape.yml'),
        configFor({
          stage,
          owner: options.owner,
          release,
          password,
          region: options.region,
          certificateArn: state.certificateArn,
          domainName
        }),
        { mode: 0o600 }
      );
      const result = await cli(stage, 'deploy', ['--autoConfirmOperation']);
      const deployed = await describeDeployed(clients, stage, state.stacks[stage]!);
      await writeState(options, state);
      return { result, deployed };
    };
    const statusOf = async (stage: StageName) => {
      const { result } = await cli(stage, 'stage:status');
      return (result.data as { result: Json }).result;
    };
    /** `stage sleep` by hand, and the time it took. */
    const sleepByHand = async (deployed: Deployed) => {
      const startedAt = Date.now();
      await cli(deployed.stage, 'stage:sleep');
      const asleep = await powerState(clients, deployed.stack);
      assert(asleep?.phase === 'asleep', `${deployed.stage} is ${asleep?.phase}, not asleep.`);
      const routes = await routesOf(clients, deployed);
      assert(
        routes.every((where) => where === 'waker'),
        `${deployed.stage}: routes lead to ${routes.join(', ')}.`
      );
      return { seconds: Math.round((Date.now() - startedAt) / 1000), routes };
    };
    /** Opens the address as a browser does: the waking page, then the application. */
    const openAddress = async (deployed: Deployed, url: string) => {
      const openedAt = Date.now();
      const headers = { ...PAGE_HEADERS, ...(deployed.host && url === deployed.url && { host: deployed.host }) };
      const first = await request(url, { headers });
      assert(first.status === 503, `The first answer was ${first.status}, not 503: ${first.body.slice(0, 200)}`);
      assert(first.headers['cache-control'] === 'no-store', `cache-control: ${first.headers['cache-control']}`);
      assert(first.headers['retry-after'] === '10', `retry-after: ${first.headers['retry-after']}`);
      assert(first.body.includes('<h1>Waking up</h1>'), `Not the waking page: ${first.body.slice(0, 300)}`);
      const page = first.body.match(/<p>(This stage is waking up[^<]*)<\/p>/)?.[1];
      const answers: number[] = [];
      const { seconds } = await until(
        'the application to answer',
        25 * MINUTE,
        async () => {
          const answer = await request(url, { headers });
          answers.push(answer.status);
          return isApp(answer);
        },
        3000
      );
      const awake = await waitForPhase(clients, deployed, 'awake', 5);
      const routes = await routesOf(clients, deployed);
      assert(
        routes.every((where) => where === 'app'),
        `${deployed.stage}: routes lead to ${routes.join(', ')}.`
      );
      return {
        wakeSecondsUntilTheApplicationAnswered: Math.round((Date.now() - openedAt) / 1000),
        pollSeconds: seconds,
        pageSaid: page,
        answersSeen: [...new Set(answers)],
        recordedWake: dataOf(awake.value).lastWake,
        routes
      };
    };

    if (scenario === 'review') {
      await runReviewScenario({ clients, state, step, deploy, cleanup: () => cleanup(clients, options, runner) });
      report.passed = true;
      return report;
    }

    let ia!: Deployed;
    let iab!: Deployed;
    let iaAnsweredAt = 0;
    await step(
      '1 deploy ia (HTTP API, CDN, worker, queue, Aurora Serverless v2) and iab (load balancer, RDS)',
      async () => {
        const first = await deploy('ia', 'r1');
        ia = first.deployed;
        const { seconds: iaAnswers } = await until(
          'ia to answer',
          10 * MINUTE,
          async () => isApp(await request(ia.url)),
          5000
        );
        iaAnsweredAt = Date.now();
        const second = await deploy('iab', 'r1');
        iab = { ...second.deployed, host: domainName };
        const { seconds: iabAnswers } = await until(
          'iab to answer',
          10 * MINUTE,
          async () => isApp(await request(iab.url)),
          5000
        );
        assert(
          (await routesOf(clients, ia)).every((where) => where === 'app'),
          'ia routes do not lead to the app after the deploy.'
        );
        return {
          iaDeploySeconds: Math.round(first.result.durationMs / 1000),
          iabDeploySeconds: Math.round(second.result.durationMs / 1000),
          iaAnswersAfterSeconds: iaAnswers,
          iabAnswersAfterSeconds: iabAnswers,
          whenIdle: ia.settings.whenIdle,
          iaQueueUrl: ia.queueUrl,
          sqsQueuesInIa: [...ia.physical.entries()].filter(([, id]) => id.includes('://sqs.')),
          iabSwaps: iab.settings.whenIdle?.swaps
        };
      }
    );

    await Promise.all([
      step('2a ia falls asleep by idleness', async () => {
        const watchStartedAt = Date.now();
        let ticks = 0;
        const { value: asleep } = await until(
          'ia to fall asleep by idleness',
          35 * MINUTE,
          async () => {
            if (ticks++ % 3 === 0) await tick(clients, ia);
            const power = await powerState(clients, ia.stack);
            return power?.phase === 'asleep' && !power.operation ? power : undefined;
          },
          30_000
        );
        const data = dataOf(asleep);
        assert(data.why === 'idle' && data.request?.source === 'idle', `ia went to sleep for ${data.why}, not idle.`);
        const tasks = await tasksOf(clients, ia);
        assert(
          tasks.every(({ desired, running }) => desired === 0 && running === 0),
          `Tasks still run: ${JSON.stringify(tasks)}`
        );
        const routes = await routesOf(clients, ia);
        assert(
          routes.every((where) => where === 'waker'),
          `Routes lead to ${routes.join(', ')}.`
        );
        const sleepRuns = await runsSince(clients, ia, 'sleep-', watchStartedAt);
        return {
          minutesFromDeployToAsleep: Math.round((Date.parse(data.since!) - iaAnsweredAt) / 6000) / 10,
          minutesWaitedInThisStep: Math.round((Date.now() - watchStartedAt) / 6000) / 10,
          asleepSince: data.since,
          sleepRuns: sleepRuns.map(({ DurableExecutionName }) => DurableExecutionName),
          tasks,
          routes,
          stillBilling: data.stillBilling
        };
      }),
      step('2b iab asleep by hand; opening its address wakes it, database included', async () => {
        const slept = await sleepByHand(iab);
        assert(
          (await instanceStatus(clients, iab.stack.databaseInstanceIds[0]!)) === 'stopped',
          'The database is not stopped.'
        );
        // iab's load balancer has a custom domain, so its AWS address is the `domain` parameter the stack's functions
        // get: a request to it wakes the stage. The requests here name the custom domain, as people do.
        const opened = await openAddress(iab, iab.url);
        assert(
          (await instanceStatus(clients, iab.stack.databaseInstanceIds[0]!)) !== 'stopped',
          'The database is still stopped.'
        );
        const status = await statusOf('iab');
        return {
          sleepByHandSeconds: slept.seconds,
          ...opened,
          status: { why: status.why, lastWake: status.lastWake }
        };
      })
    ]);

    await step(
      '3 ia: a monitor does not wake it; twenty page loads and a POST at once: one run, no POST applied',
      async () => {
        const before = await powerState(clients, ia.stack);
        const monitor = await request(ia.url, {
          headers: { 'user-agent': 'Mozilla/5.0+(compatible; UptimeRobot/2.0)' }
        });
        assert(monitor.status === 503, `The monitor got ${monitor.status}.`);
        await sleep(5000);
        const afterMonitor = await powerState(clients, ia.stack);
        assert(
          dataOf(afterMonitor).request?.id === dataOf(before).request?.id,
          'A monitor request changed the request.'
        );
        assert(!(await runsSince(clients, ia, 'wake-', Date.now() - 6000)).length, 'A monitor request started a run.');

        const marker = `post-${randomBytes(6).toString('hex')}`;
        const secret = `header-${randomBytes(6).toString('hex')}`;
        const openedAt = Date.now();
        const answers = await Promise.all([
          ...Array.from({ length: 20 }, () =>
            request(ia.url, { headers: { ...PAGE_HEADERS, cookie: `session=${secret}` } })
          ),
          request(`${ia.url}/${marker}`, {
            method: 'POST',
            headers: {
              'user-agent': 'stage-sleep-idle-canary/1',
              'content-type': 'application/json',
              // A frontend on another origin: it must be able to read the answer (CORS).
              origin: 'https://app.example.com'
            },
            body: JSON.stringify({ marker })
          })
        ]);
        const pages = answers.slice(0, 20);
        const post = answers[20]!;
        assert(
          pages.every(({ status, body }) => status === 503 && body.includes('<h1>Waking up</h1>')),
          `Page loads got ${pages.map(({ status }) => status).join(',')}.`
        );
        assert(
          post.status === 503 && post.headers['retry-after'] === '30',
          `The POST got ${post.status}, retry-after ${post.headers['retry-after']}.`
        );
        assert(
          post.headers['x-stacktape-stage'] === 'waking' &&
            post.headers['access-control-allow-origin'] === 'https://app.example.com' &&
            (JSON.parse(post.body) as { stage?: string }).stage === 'waking',
          `The POST's answer is not readable by a frontend: ${JSON.stringify(post.headers)} ${post.body.slice(0, 200)}`
        );
        const { seconds } = await until(
          'the application to answer',
          15 * MINUTE,
          async () => isApp(await request(ia.url, { headers: PAGE_HEADERS })),
          3000
        );
        const answeredAt = Date.now();
        const wakeRuns = await runsSince(clients, ia, 'wake-', openedAt);
        assert(
          wakeRuns.length === 1,
          `Expected one wake run, found ${wakeRuns.map(({ DurableExecutionName }) => DurableExecutionName).join(', ')}.`
        );
        const awake = await waitForPhase(clients, ia, 'awake', 5);
        // The application logs every request it gets. The POST must never reach it.
        await sleep(30_000);
        const applied = await logLines(clients, serviceLogGroup(ia, 'web'), openedAt, marker);
        assert(applied.length === 0, `The POST reached the application: ${applied.join(' | ')}`);
        const wakerLog = `/aws/lambda/${ia.wakerFunction}`;
        const leakedBody = await logLines(clients, wakerLog, openedAt, marker);
        const leakedHeader = await logLines(clients, wakerLog, openedAt, secret);
        assert(!leakedBody.length && !leakedHeader.length, 'The waker logged a request body or a header.');
        const wakerLines = await logLines(clients, wakerLog, openedAt, 'stage waker');
        return {
          monitor: { status: monitor.status, woke: false },
          pageStatuses: [...new Set(pages.map(({ status }) => status))],
          postStatus: post.status,
          postRetryAfter: post.headers['retry-after'],
          wakeRuns: wakeRuns.map(({ DurableExecutionName }) => DurableExecutionName),
          wakeRunResult: (await runResult(clients, wakeRuns[0]!.DurableExecutionArn!)).result,
          wakeSecondsUntilTheApplicationAnswered: Math.round((answeredAt - openedAt) / 1000),
          pollSeconds: seconds,
          recordedWake: dataOf(awake.value).lastWake,
          postReachedApplication: applied.length,
          wakerLogLines: wakerLines.length,
          wakerLoggedBodyOrHeader: leakedBody.length + leakedHeader.length
        };
      }
    );

    await step('4 ia: a queue message while asleep wakes the stage and is processed', async () => {
      const slept = await sleepByHand(ia);
      // A worker that is still shutting down would take the message itself (run 9 saw exactly that).
      const stopped = await until(
        'the containers to stop',
        5 * MINUTE,
        async () => (await containersStillUp(clients, ia)) === 0
      );
      const marker = `job-${randomBytes(6).toString('hex')}`;
      const sentAt = Date.now();
      assert(ia.queueUrl, 'ia has no queue.');
      await clients.sqs.send(new SendMessageCommand({ QueueUrl: ia.queueUrl, MessageBody: marker })).catch((error) => {
        throw new Error(`Sending to ${ia.queueUrl} failed: ${String(error)}`);
      });
      const { value: requested } = await until(
        'a work request',
        10 * MINUTE,
        async () => {
          await tick(clients, ia);
          const power = await powerState(clients, ia.stack);
          return dataOf(power).request?.source === 'work' ? power : undefined;
        },
        20_000
      );
      const { seconds } = await until(
        'the worker to process the message',
        15 * MINUTE,
        async () => (await logLines(clients, serviceLogGroup(ia, 'worker'), sentAt, `processed ${marker}`)).length > 0,
        10_000
      );
      const { Attributes = {} } = await clients.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: ia.queueUrl,
          AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible']
        })
      );
      await waitForPhase(clients, ia, 'awake', 10);
      return {
        sleepByHandSeconds: slept.seconds,
        containersStoppedSecondsAfterAsleep: stopped.seconds,
        workRequest: dataOf(requested).request,
        secondsFromMessageToProcessed: Math.round((Date.now() - sentAt) / 1000),
        pollSeconds: seconds,
        queueAfter: Attributes
      };
    });

    await step('5 ia: a visit while the stage is still going to sleep wakes it, routes back', async () => {
      const startedAt = Date.now();
      const sleeping = cli('ia', 'stage:sleep').then(
        () => 'finished',
        (error: unknown) => String(error).slice(0, 300)
      );
      const { value: goingToSleep } = await until(
        'the routes to lead to the waker while going to sleep',
        5 * MINUTE,
        async () => {
          const power = await powerState(clients, ia.stack);
          if (power?.phase !== 'going-to-sleep') return undefined;
          return (await routesOf(clients, ia)).every((where) => where === 'waker') ? power : undefined;
        },
        1000
      );
      // The route's new target takes effect when the HTTP API has deployed it, a few seconds after the change. Until
      // then the tasks still run and answer; the sleep stops them only a round later.
      const visitsBefore: number[] = [];
      const { value: visit } = await until(
        'a visit to reach the waker',
        2 * MINUTE,
        async () => {
          const answer = await request(ia.url, { headers: PAGE_HEADERS });
          if (answer.status === 503 && answer.body.includes('<h1>Waking up</h1>')) return answer;
          visitsBefore.push(answer.status);
          return undefined;
        },
        1000
      );
      const phaseAfterTheVisit = (await powerState(clients, ia.stack))?.phase;
      const cliOutcome = await sleeping;
      const { seconds } = await until(
        'the application to answer again',
        15 * MINUTE,
        async () => isApp(await request(ia.url)),
        3000
      );
      const awake = await waitForPhase(clients, ia, 'awake', 5);
      const routes = await routesOf(clients, ia);
      assert(
        routes.every((where) => where === 'app'),
        `Routes lead to ${routes.join(', ')}.`
      );
      const sleepRun = (await runsSince(clients, ia, 'sleep-', startedAt))[0];
      assert(sleepRun, 'No sleep run was found.');
      const sleepResult = await runResult(clients, sleepRun.DurableExecutionArn!);
      assert(
        sleepResult.result?.outcome === 'superseded',
        `The sleep was not stopped by the visit: ${JSON.stringify(sleepResult.result)}`
      );
      return {
        whenVisited: {
          phase: goingToSleep.phase,
          phaseAfterTheVisit,
          answersBeforeTheWaker: visitsBefore,
          visitStatus: visit.status
        },
        sleepCommand: cliOutcome,
        sleepRun: { id: sleepRun.DurableExecutionName, ...sleepResult },
        secondsUntilTheApplicationAnswered: seconds,
        endedAs: { phase: awake.value.phase, why: dataOf(awake.value).why, routes }
      };
    });

    await step('6 ia: through the CDN, the waking page, then the application; no 503 kept by the CDN', async () => {
      assert(ia.cdnUrl, 'ia has no CDN address.');
      const slept = await sleepByHand(ia);
      const opened = await openAddress(ia, ia.cdnUrl);
      // Once the HTTP API answers, so does the CDN: it kept no 503.
      const direct = await request(ia.url);
      const throughCdn = await request(ia.cdnUrl);
      assert(isApp(direct) && isApp(throughCdn), `Direct ${direct.status}, through the CDN ${throughCdn.status}.`);
      return { sleepByHandSeconds: slept.seconds, ...opened, cdnCacheHeader: throughCdn.headers['x-cache'] };
    });

    await step('7 ia: a deploy while asleep wakes the stage first and finds the original route', async () => {
      await sleepByHand(ia);
      const { result, deployed } = await deploy('ia', 'r2');
      ia = deployed;
      const routes = await routesOf(clients, ia);
      assert(
        routes.every((where) => where === 'app'),
        `After the deploy the routes lead to ${routes.join(', ')}.`
      );
      const { seconds } = await until(
        'the new release to answer',
        10 * MINUTE,
        async () => (await request(ia.url)).body.includes('r2'),
        5000
      );
      const power = await powerState(clients, ia.stack);
      return {
        deploySeconds: Math.round(result.durationMs / 1000),
        routes,
        newReleaseAnswersAfterSeconds: seconds,
        state: { phase: power?.phase, why: dataOf(power).why, heldAwakeUntil: dataOf(power).heldAwakeUntil },
        saidItWakes: /asleep\. Waking it before the deploy/.test(JSON.stringify(result.records))
      };
    });

    await step("8 ia's waker pointed at iab's records and workflow: refused", async () => {
      await sleepByHand(ia);
      const original = await clients.lambda.send(
        new GetFunctionConfigurationCommand({ FunctionName: ia.wakerFunction })
      );
      const variables = original.Environment?.Variables ?? {};
      const iabAlias = JSON.parse(
        (await clients.lambda.send(new GetFunctionConfigurationCommand({ FunctionName: iab.wakerFunction })))
          .Environment?.Variables?.[STAGE_RUNTIME_ENV.workflowAliasArns] ?? '{}'
      )['stage-power'] as string;
      const attempt = async (overrides: Record<string, string>) => {
        await clients.lambda.send(
          new UpdateFunctionConfigurationCommand({
            FunctionName: ia.wakerFunction,
            Environment: { Variables: { ...variables, ...overrides } }
          })
        );
        await waitUntilFunctionUpdatedV2(
          { client: clients.lambda, maxWaitTime: 120 },
          { FunctionName: ia.wakerFunction }
        );
        const sentAt = Date.now();
        const response = await clients.lambda.send(
          new InvokeCommand({
            FunctionName: ia.wakerFunction,
            Payload: Buffer.from(
              JSON.stringify({
                version: '2.0',
                requestContext: { http: { method: 'GET' } },
                headers: { 'user-agent': BROWSER, accept: 'text/html' }
              })
            )
          })
        );
        const answer = JSON.parse(Buffer.from(response.Payload ?? []).toString()) as { statusCode?: number };
        const { value: lines } = await until(
          'the waker log line',
          3 * MINUTE,
          async () => {
            const found = await logLines(clients, `/aws/lambda/${ia.wakerFunction}`, sentAt, 'problem', 0);
            return found.length ? found : undefined;
          },
          10_000
        );
        const { problem, runId } = JSON.parse(lines.at(-1)!.slice(lines.at(-1)!.indexOf('{'))) as {
          problem?: string;
          runId?: string;
        };
        return { statusCode: answer.statusCode, problem, runId };
      };
      // S3 answers a role that may not read a record as if the record were missing, and the waker then has no
      // settings: what counts is that no visit request reaches iab's state record and no run starts. iab's own check
      // may write to its record meanwhile, so only a visit request counts.
      const attemptedAt = Date.now();
      const records = await attempt({ [STAGE_RUNTIME_ENV.deploymentBucket]: iab.stack.deploymentBucket });
      const workflow = await attempt({
        [STAGE_RUNTIME_ENV.workflowAliasArns]: JSON.stringify({ 'stage-power': iabAlias })
      });
      const iabRequest = dataOf(await powerState(clients, iab.stack)).request;
      assert(
        !(iabRequest?.source === 'visit' && Date.parse(iabRequest.at) >= attemptedAt - 60_000),
        `The waker wrote a visit request into iab's state record: ${JSON.stringify(iabRequest)}.`
      );
      assert(records.problem && !records.runId, `The waker got through to iab's records: ${JSON.stringify(records)}.`);
      assert(
        workflow.problem === 'AccessDeniedException' && !workflow.runId,
        `Starting iab's workflow was not refused: ${JSON.stringify(workflow)}.`
      );
      // Writing the state record: what IAM says for the waker's role, on its own record and on iab's.
      const roleArn = original.Role!;
      const simulate = async (bucket: string) =>
        (
          await clients.iam.send(
            new SimulatePrincipalPolicyCommand({
              PolicySourceArn: roleArn,
              ActionNames: ['s3:PutObject', 's3:GetObject'],
              ResourceArns: [`arn:aws:s3:::${bucket}/${STAGE_STATE_S3_KEY}`],
              ContextEntries: [
                { ContextKeyName: 's3:if-match', ContextKeyType: 'string', ContextKeyValues: ['"etag"'] }
              ]
            })
          )
        ).EvaluationResults?.map(({ EvalActionName, EvalDecision }) => `${EvalActionName} ${EvalDecision}`);
      const own = await simulate(ia.stack.deploymentBucket);
      const other = await simulate(iab.stack.deploymentBucket);
      assert(
        own?.every((line) => line.endsWith('allowed')),
        `The waker may not keep its own record: ${own?.join(', ')}`
      );
      assert(
        other?.every((line) => !line.endsWith('allowed')),
        `The waker may write iab's record: ${other?.join(', ')}`
      );
      return {
        records,
        iabRequestAfter: iabRequest ?? null,
        workflow,
        simulatedOwnRecord: own,
        simulatedOtherRecord: other,
        iabStackName: iab.stack.stackName
      };
    });

    await step('9 delete both stacks while asleep, and the certificate', async () => {
      const startedAt = Date.now();
      const verification = await cleanup(clients, options, runner);
      return { deleteSeconds: Math.round((Date.now() - startedAt) / 1000), verification };
    });

    report.passed = true;
    return report;
  } catch (error) {
    report.passed = false;
    report.error = String(error).slice(0, 3000);
    throw error;
  } finally {
    if (!cleanupOnly && report.passed !== true) {
      try {
        report.cleanup = await cleanup(clients, options, runner);
      } catch (cleanupError) {
        report.cleanupError = String(cleanupError).slice(0, 2000);
        console.error(
          `Cleanup did not finish. Run it again with:\n${PREFIX}SCENARIO=${scenario} ${cleanupCommand(options, PREFIX, SCRIPT)}`
        );
      }
    }
    report.finishedAt = new Date().toISOString();
    await writeReport();
    await runner.dispose();
  }
};

if (import.meta.main) {
  runStageSleepIdleCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).then(
    (report) => {
      console.log(JSON.stringify({ passed: report.passed, cleanup: report.cleanup }, null, 2));
    },
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    }
  );
}
