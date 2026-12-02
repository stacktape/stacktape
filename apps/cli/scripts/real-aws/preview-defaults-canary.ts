/**
 * Real-AWS check of the preview defaults: a deploy marked as a preview (`--preview`) gets `sleep.whenIdle` and Spot
 * for its container services, unless its config says otherwise.
 *
 * One throwaway stack, stage `pr-1`, through the source-built CLI on local AWS credentials (no Console). Its config
 * says nothing about sleep, Spot or the stage type: `pr-1` counts as non-production by its name.
 *
 * Steps:
 *  1. `deploy --preview`: the deploy says so in one line; the stage sleeps after 30 minutes without use (settings
 *     record); the web service runs its tasks on Fargate Spot; the stored configuration has both defaults.
 *  2. `deploy --preview` with `sleep.whenIdle.afterMinutes: 10` in the config: the config wins for sleep, Spot stays,
 *     and the deploy holds the stage awake for the 30 minutes of the release deployed until then, not 2 hours. (The
 *     deploy that creates the stack writes no hold: a new stage gets afterMinutes from its first checks.)
 *  3. Nobody uses it: it falls asleep by itself, its service has no tasks, and its sleep metric (`AsleepSeconds`)
 *     records the time asleep.
 *  4. Opening its address shows the waking page, then the application, again on Spot.
 *  5. `stacktape delete`; nothing is left. The report carries what the Console's receipt needs (the stored
 *     configuration, the settings record, the stack's life and the hours its sleep metric shows), so
 *     `apps/console/api/scripts/preview-receipt-from-canary.ts` can state the receipt from real data.
 *
 *   STP_AWS_PREVIEW_DEFAULTS_CANARY_DEPLOY=1 STP_AWS_PREVIEW_DEFAULTS_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_PREVIEW_DEFAULTS_CANARY_PROFILE=<name> STP_AWS_PREVIEW_DEFAULTS_CANARY_OWNER=<run id>
 *   STP_AWS_PREVIEW_DEFAULTS_CANARY_STATE_FILE=<absolute path> [STP_AWS_PREVIEW_DEFAULTS_CANARY_REPORT=<absolute path>]
 *   [STP_AWS_PREVIEW_DEFAULTS_CANARY_REGION=eu-west-1]
 *   pnpm --filter @stacktape/cli run test:real-aws-preview-defaults-canary [-- --cleanup-only]
 */
import { ApiGatewayV2Client } from '@aws-sdk/client-apigatewayv2';
import {
  CloudFormationClient,
  DeleteStackCommand,
  ListStackResourcesCommand,
  waitUntilStackDeleteComplete
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeServicesCommand, DescribeTasksCommand, ECSClient, ListTasksCommand } from '@aws-sdk/client-ecs';
import { GetRoleCommand, IAMClient } from '@aws-sdk/client-iam';
import {
  GetFunctionCommand,
  GetFunctionConfigurationCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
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
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

const STAGE = 'pr-1';
type State = BaseState & {
  workDirectory?: string;
  cliHome?: string;
  deploymentBucket: string;
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type Runner = ReturnType<typeof createSourceCliRunner>;
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_PREVIEW_DEFAULTS_CANARY_';
const SCRIPT = 'test:real-aws-preview-defaults-canary';
const WORKFLOW = internalWorkflowResourceName('stage-power');
const MINUTE = 60_000;
const AFTER_MINUTES = 10;
/** The `afterMinutes` a preview gets by default. */
const DEFAULT_PREVIEW_IDLE_MINUTES = 30;
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const PAGE_HEADERS = { 'user-agent': BROWSER, accept: 'text/html,application/xhtml+xml' };

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-pd-' });

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    apiGateway: new ApiGatewayV2Client(config),
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    ecs: new ECSClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    // While a stack has a feature, its bucket refuses writes and deletes of the stage's records without this marker.
    s3: new S3Client({ ...config, customUserAgent: [STAGE_PROTOCOL_USER_AGENT.split('/') as [string, string]] }),
    sts: new STSClient(config)
  };
};
type Clients = ReturnType<typeof createClients>;

/** The application: answers every request with its release. */
const SERVER = [
  "const http = require('http');",
  'http.createServer((request, response) => {',
  "  response.writeHead(200, { 'content-type': 'text/plain' });",
  "  response.end('preview-defaults-canary ' + process.env.RELEASE + '\\n');",
  "}).listen(Number(process.env.PORT || 3000), '0.0.0.0');"
].join('\n');

/** The fixture, as JSON (which YAML reads as it is). No `sleep`, no Spot, no stage type unless asked. */
export const configFor = ({
  owner,
  release,
  afterMinutes
}: {
  owner: string;
  release: string;
  afterMinutes?: number;
}) =>
  `${JSON.stringify(
    {
      stackConfig: {
        vpc: { shared: false },
        tags: [
          { name: OWNER_TAG, value: owner },
          { name: 'owner', value: 'cost-features' }
        ],
        ...(afterMinutes && { sleep: { whenIdle: { afterMinutes } } })
      },
      resources: {
        web: {
          type: 'web-service',
          properties: {
            packaging: {
              type: 'prebuilt-image',
              properties: { image: 'public.ecr.aws/docker/library/node:22-alpine', command: ['node', '-e', SERVER] }
            },
            environment: [{ name: 'RELEASE', value: release }],
            resources: { cpu: 0.25, memory: 512 }
          }
        }
      }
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
const powerState = async (clients: Clients, state: State): Promise<FeatureState | undefined> => {
  const body = await readObject(clients, state.deploymentBucket, STAGE_STATE_S3_KEY);
  return body ? (JSON.parse(body) as StageStateRecord).features['stage-power'] : undefined;
};
const dataOf = (state: FeatureState | undefined) => (state?.data ?? {}) as PowerData;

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

type Answer = { status: number; body: string; headers: Record<string, string> };
const request = async (url: string, init: { headers?: Record<string, string> } = {}) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }).then(
    async (response): Promise<Answer> => ({
      status: response.status,
      body: await response.text(),
      headers: Object.fromEntries(response.headers.entries())
    }),
    (): Answer => ({ status: 0, body: '', headers: {} })
  );
const isApp = (answer: Answer, release?: string) =>
  answer.status === 200 && answer.body.startsWith(`preview-defaults-canary${release ? ` ${release}` : ''}`);

/** What the canary knows about the deployed stack. */
type Deployed = {
  stackId: string;
  url: string;
  cluster: string;
  service: string;
  settingsRevision: string;
  settings: StagePowerSettings;
  deploymentVersion: string;
};

const describeDeployed = async (clients: Clients, state: State): Promise<Deployed> => {
  const described = await describeStack(clients.cloudFormation, state.stackName);
  assert(described?.StackId, `${state.stackName} does not exist.`);
  const resources = await readStackResources(clients, state.stackName);
  const ofType = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  const checkFunction = awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, state.stackName);
  const configuration = await clients.lambda.send(new GetFunctionConfigurationCommand({ FunctionName: checkFunction }));
  const settingsRevision = configuration.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
  assert(settingsRevision, 'The stage check has no settings revision: the stage does not sleep.');
  const settingsBody = await readObject(clients, state.deploymentBucket, stageSettingsS3Key(settingsRevision));
  assert(settingsBody, 'The settings record is missing.');
  const settings = (JSON.parse(settingsBody) as { features: Record<string, StagePowerSettings> }).features[
    'stage-power'
  ]!;
  const [apiId] = ofType('AWS::ApiGatewayV2::Api');
  const [cluster] = ofType('AWS::ECS::Cluster');
  const [service] = ofType('AWS::ECS::Service');
  assert(apiId && cluster && service, `Expected an HTTP API, a cluster and a service, found ${resources.length}.`);
  const deploymentVersion = described.Outputs?.find(
    ({ OutputKey }) => OutputKey === outputNames.deploymentVersion()
  )?.OutputValue;
  assert(deploymentVersion, 'The stack has no deployment version output.');
  for (const { ResourceType, PhysicalResourceId } of resources) {
    if (!PhysicalResourceId) continue;
    if (ResourceType === 'AWS::Lambda::Function') state.functionNames.push(PhysicalResourceId);
    if (ResourceType === 'AWS::IAM::Role') state.roleNames.push(PhysicalResourceId);
    if (ResourceType === 'AWS::Logs::LogGroup') state.logGroupNames.push(PhysicalResourceId);
  }
  state.functionNames = [...new Set(state.functionNames)];
  state.roleNames = [...new Set(state.roleNames)];
  state.logGroupNames = [...new Set(state.logGroupNames)];
  state.stackId = described.StackId;
  return {
    stackId: described.StackId,
    url: `https://${apiId}.execute-api.${described.StackId.split(':')[3]}.amazonaws.com/`,
    cluster,
    service,
    settingsRevision,
    settings,
    deploymentVersion
  };
};

/** The service's capacity provider strategy and the capacity provider of each running task. */
const capacityOf = async (clients: Clients, deployed: Deployed) => {
  const { services } = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: deployed.cluster, services: [deployed.service] })
  );
  const { taskArns = [] } = await clients.ecs.send(
    new ListTasksCommand({ cluster: deployed.cluster, serviceName: deployed.service, desiredStatus: 'RUNNING' })
  );
  const tasks = taskArns.length
    ? ((await clients.ecs.send(new DescribeTasksCommand({ cluster: deployed.cluster, tasks: taskArns }))).tasks ?? [])
    : [];
  return {
    strategy: services?.[0]?.capacityProviderStrategy?.map(({ capacityProvider }) => capacityProvider),
    launchType: services?.[0]?.launchType,
    desiredCount: services?.[0]?.desiredCount,
    tasks: tasks.map(({ capacityProviderName, lastStatus }) => ({ capacityProviderName, lastStatus }))
  };
};
const assertOnSpot = async (clients: Clients, deployed: Deployed) => {
  const { value } = await until(
    'a running task on Fargate Spot',
    10 * MINUTE,
    async () => {
      const capacity = await capacityOf(clients, deployed);
      return capacity.tasks.some(({ lastStatus }) => lastStatus === 'RUNNING') ? capacity : undefined;
    },
    10_000
  );
  assert(
    JSON.stringify(value.strategy) === JSON.stringify(['FARGATE_SPOT']),
    `The service's capacity providers are ${JSON.stringify(value.strategy)}.`
  );
  assert(
    value.tasks.every(({ capacityProviderName }) => capacityProviderName === 'FARGATE_SPOT'),
    `Tasks run on ${JSON.stringify(value.tasks)}.`
  );
  return value;
};

/** The hours the stack's `AsleepSeconds` metric shows between two times. */
const asleepHours = async (clients: Clients, stackName: string, from: Date, to: Date) => {
  let seconds = 0;
  let datapoints = 0;
  let NextToken: string | undefined;
  do {
    const page = await clients.cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: from,
        EndTime: to,
        NextToken,
        MetricDataQueries: [
          {
            Id: 'asleep',
            MetricStat: {
              Metric: {
                Namespace: 'Stacktape/Cost',
                MetricName: 'AsleepSeconds',
                Dimensions: [{ Name: 'Stack', Value: stackName }]
              },
              Period: 300,
              Stat: 'Sum'
            }
          }
        ]
      })
    );
    for (const value of page.MetricDataResults?.[0]?.Values ?? []) {
      seconds += value;
      datapoints += 1;
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return { hours: seconds / 3600, datapoints };
};

/** The line the CLI printed about the preview defaults, from the agent output. */
const previewLine = (records: Record<string, unknown>[]) =>
  records
    .flatMap((record) => Object.values(record))
    .find((value): value is string => typeof value === 'string' && value.startsWith('Preview deploy'));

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

/** Checks with AWS that nothing of the stack is left, and removes what a failed deploy can leave behind. */
const verifyStackGone = async (clients: Clients, options: CanaryOptions, state: State) => {
  assert(!(await describeStack(clients.cloudFormation, state.stackName)), `${state.stackName} still exists.`);
  const leftovers: string[] = [];
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously.
  const deadline = Date.now() + 10 * MINUTE;
  for (const name of state.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
    if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  }
  for (const name of state.roleNames) {
    if (
      !(await gone(
        () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
        ['NoSuchEntityException', 'NoSuchEntity']
      ))
    ) {
      leftovers.push(`role ${name}`);
    }
  }
  assert(leftovers.length === 0, `Deleting ${state.stackName} left owned resources: ${leftovers.join(', ')}.`);
  const result: Json = {
    absent: { functions: state.functionNames.length, roles: state.roleNames.length },
    logGroups: await deleteLogGroups(clients.logs, [
      ...state.logGroupNames,
      ...state.functionNames.map((name) => `/aws/lambda/${name}`)
    ])
  };
  if (await bucketExists(clients, state.deploymentBucket)) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: state.deploymentBucket }));
    const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(
      owner === options.owner,
      `Refusing to delete bucket ${state.deploymentBucket}: its owner tag is ${owner ?? 'missing'}.`
    );
    await emptyBucket(clients.s3, state.deploymentBucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: state.deploymentBucket }));
    result.deploymentBucketDeleted = state.deploymentBucket;
  }
  return result;
};

const deleteStack = async (clients: Clients, options: CanaryOptions, runner: Runner, state: State, home: string) => {
  const verification: Json = {};
  const stack = await describeStack(clients.cloudFormation, state.stackName);
  if (stack) {
    assertOwned(stack, options.owner, state.stackId);
    const { DurableExecutions = [] } = await clients.lambda
      .send(
        new ListDurableExecutionsByFunctionCommand({
          FunctionName: awsResourceNames.lambda(WORKFLOW, state.stackName),
          MaxItems: 100
        })
      )
      .catch(() => ({ DurableExecutions: [] }));
    await Promise.all(
      DurableExecutions.filter(({ Status }) => Status === 'RUNNING').map(({ DurableExecutionArn }) =>
        clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn })).catch(() => {})
      )
    );
    if (stack.StackStatus !== 'DELETE_IN_PROGRESS') {
      try {
        await runner.run({
          args: [
            'delete',
            ...(state.workDirectory ? ['--configPath', join(state.workDirectory, 'stacktape.yml')] : []),
            '--projectName',
            options.projectName,
            '--stage',
            STAGE,
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ],
          fixture: withoutConsole(home),
          invocationId: `preview-defaults-canary-delete-${Date.now()}`
        });
        verification.deletedBy = 'stacktape delete';
      } catch (cliError) {
        console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 600)}`);
        verification.cliDeleteError = String(cliError).slice(0, 600);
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
      `CloudFormation did not confirm deletion of ${state.stackName}: ${waited.state}.`
    );
  }
  Object.assign(verification, await verifyStackGone(clients, options, state));
  return verification;
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner) => {
  const state = await readState<State>(options, `${options.projectName}-${STAGE}`);
  assert(state.region === options.region, `The state file is for region ${state.region}, not ${options.region}.`);
  const home = await mkdtemp(join(tmpdir(), 'stp-preview-defaults-canary-home-'));
  try {
    const verification = await deleteStack(clients, options, runner, state, home);
    if (state.workDirectory) await rm(state.workDirectory, { recursive: true, force: true });
    if (state.cliHome) await rm(state.cliHome, { recursive: true, force: true });
    state.cleanupVerifiedAt = new Date().toISOString();
    await writeState(options, state);
    return verification;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

export const runPreviewDefaultsCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-preview-defaults-canary',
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

    const workDirectory = await mkdtemp(join(tmpdir(), 'stp-preview-defaults-canary-'));
    const home = await mkdtemp(join(tmpdir(), 'stp-preview-defaults-canary-home-'));
    const stackName = `${options.projectName}-${STAGE}`;
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      awsAccountName: '',
      workDirectory,
      cliHome: home,
      deploymentBucket: awsResourceNames.deploymentBucket(
        getGloballyUniqueStackHash({ region: options.region, stackName, accountId: options.expectedAccountId })
      ),
      functionNames: [
        awsResourceNames.lambda(WORKFLOW, stackName),
        awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
        awsResourceNames.lambda(STAGE_WAKER_RESOURCE_NAME, stackName),
        awsResourceNames.stpServiceLambda(stackName)
      ],
      roleNames: [],
      logGroupNames: []
    };
    await writeState(options, state);
    assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} already exists.`);

    const deploy = async (release: string, afterMinutes?: number) => {
      await mkdir(workDirectory, { recursive: true });
      await writeFile(
        join(workDirectory, 'stacktape.yml'),
        configFor({ owner: options.owner, release, afterMinutes }),
        { mode: 0o600 }
      );
      const startedAt = new Date();
      const result = await runner.run({
        args: [
          'deploy',
          '--configPath',
          join(workDirectory, 'stacktape.yml'),
          '--projectName',
          options.projectName,
          '--stage',
          STAGE,
          '--region',
          options.region,
          '--profile',
          options.profile,
          '--autoConfirmOperation',
          '--preview'
        ],
        fixture: withoutConsole(home),
        invocationId: `preview-defaults-canary-deploy-${release}-${Date.now()}`
      });
      const deployed = await describeDeployed(clients, state);
      await writeState(options, state);
      return { startedAt, line: previewLine(result.records), deployed, durationSeconds: result.durationMs / 1000 };
    };
    const storedConfig = async (deployed: Deployed) => {
      const body = await readObject(clients, state.deploymentBucket, `stp-template/${deployed.deploymentVersion}.yml`);
      assert(body, `stp-template/${deployed.deploymentVersion}.yml is missing.`);
      return body;
    };

    let deployed!: Deployed;
    let liveSince!: Date;
    let firstHold: string | undefined;
    await step('1 deploy --preview: sleep when unused and Spot without a word in the config', async () => {
      const first = await deploy('r1');
      deployed = first.deployed;
      liveSince = first.startedAt;
      report.liveSince = liveSince.toISOString();
      assert(
        first.line ===
          'Preview deploy: Stacktape puts this stage to sleep after 30 minutes without use and runs `web` on Spot.',
        `The deploy said: ${first.line}`
      );
      assert(
        deployed.settings.whenIdle?.afterMinutes === 30,
        `whenIdle: ${JSON.stringify(deployed.settings.whenIdle)}`
      );
      const stored = await storedConfig(deployed);
      assert(/whenIdle["']?:\s*true/.test(stored), `The stored configuration has no whenIdle: ${stored.slice(0, 600)}`);
      assert(/useSpotInstances["']?:\s*true/.test(stored), 'The stored configuration has no useSpotInstances.');
      const { seconds: answeredAfter } = await until(
        'the application to answer',
        10 * MINUTE,
        async () => isApp(await request(deployed.url), 'r1'),
        5000
      );
      // A deploy that creates the stack writes no hold: the stage has no state yet, and its first checks give it
      // afterMinutes before it counts as unused. A later deploy holds it (step 2).
      firstHold = dataOf(await powerState(clients, state)).heldAwakeUntil ?? undefined;
      return {
        deploySeconds: first.durationSeconds,
        line: first.line,
        heldAwakeUntilAfterCreate: firstHold ?? null,
        settings: { whenIdle: deployed.settings.whenIdle, targets: deployed.settings.targets.map(({ kind }) => kind) },
        capacity: await assertOnSpot(clients, deployed),
        answeredAfterSeconds: answeredAfter
      };
    });

    let quietSince!: number;
    await step(
      `2 deploy --preview with whenIdle.afterMinutes ${AFTER_MINUTES}: the config wins, Spot stays`,
      async () => {
        const second = await deploy('r2', AFTER_MINUTES);
        deployed = second.deployed;
        assert(
          second.line ===
            'Preview deploy: Stacktape runs `web` on Spot. The config sets `sleep` itself, and the config wins.',
          `The deploy said: ${second.line}`
        );
        assert(
          deployed.settings.whenIdle?.afterMinutes === AFTER_MINUTES,
          `whenIdle: ${JSON.stringify(deployed.settings.whenIdle)}`
        );
        await until('r2 to answer', 10 * MINUTE, async () => isApp(await request(deployed.url), 'r2'), 5000);
        quietSince = Date.now();
        const held = dataOf(await powerState(clients, state)).heldAwakeUntil;
        assert(held, 'The deploy did not hold the stage awake.');
        // The deploy wakes and holds the stage before it updates the stack, so the hold lasts the afterMinutes of the
        // release deployed until then (30, the preview default), not 2 hours. It never cuts short a longer hold.
        const deployedAfterMinutes = DEFAULT_PREVIEW_IDLE_MINUTES;
        const startMs = second.startedAt.getTime();
        const earlierHold = firstHold ? Date.parse(firstHold) : 0;
        assert(
          Date.parse(held) >= Math.max(earlierHold - 1000, startMs + (deployedAfterMinutes - 1) * MINUTE),
          `The deploy holds the stage awake until ${held}, shorter than ${deployedAfterMinutes} minutes or the earlier hold.`
        );
        assert(
          Date.parse(held) <=
            Math.max(earlierHold, startMs + (second.durationSeconds / 60 + deployedAfterMinutes + 1) * MINUTE),
          `The deploy holds the stage awake until ${held}: longer than ${deployedAfterMinutes} minutes (2 hours?).`
        );
        const heldMinutes = (Date.parse(held) - second.startedAt.getTime()) / MINUTE;
        return {
          deploySeconds: second.durationSeconds,
          line: second.line,
          heldAwakeUntil: held,
          heldBeforeThisDeploy: firstHold ?? null,
          heldAwakeMinutesAfterDeployStart: Math.round(heldMinutes * 10) / 10,
          capacity: await assertOnSpot(clients, deployed)
        };
      }
    );

    let asleepAt!: number;
    await step('3 nobody uses it: it falls asleep by itself and the sleep metric records it', async () => {
      const { value: asleep, seconds } = await until(
        'the stage to fall asleep by idleness',
        50 * MINUTE,
        async () => {
          const power = await powerState(clients, state);
          return power?.phase === 'asleep' && !power.operation ? power : undefined;
        },
        20_000
      );
      asleepAt = Date.now();
      const capacity = await capacityOf(clients, deployed);
      assert(capacity.desiredCount === 0, `The asleep service wants ${capacity.desiredCount} tasks.`);
      // The stage check writes 300 seconds for each 5-minute check while the stage sleeps.
      const { value: metric, seconds: metricSeconds } = await until(
        'AsleepSeconds to record the sleep',
        12 * MINUTE,
        async () => {
          const read = await asleepHours(clients, stackName, liveSince, new Date());
          return read.hours > 0 ? read : undefined;
        },
        30_000
      );
      return {
        minutesFromQuietToAsleep: Math.round(((asleepAt - quietSince) / MINUTE) * 10) / 10,
        waitedSeconds: seconds,
        sleptBy: { why: dataOf(asleep).why, since: dataOf(asleep).since },
        desiredCount: capacity.desiredCount,
        asleepSecondsRecordedAfterSeconds: metricSeconds,
        asleepHoursSoFar: metric.hours
      };
    });

    await step('4 a visit wakes it: the waking page, then the application, on Spot', async () => {
      const openedAt = Date.now();
      const first = await request(deployed.url, { headers: PAGE_HEADERS });
      assert(first.status === 503, `The first answer was ${first.status}, not 503: ${first.body.slice(0, 200)}`);
      assert(first.body.includes('<h1>Waking up</h1>'), `Not the waking page: ${first.body.slice(0, 300)}`);
      const { seconds } = await until(
        'the application to answer',
        25 * MINUTE,
        async () => isApp(await request(deployed.url, { headers: PAGE_HEADERS }), 'r2'),
        3000
      );
      const power = await powerState(clients, state);
      return {
        wakeSecondsUntilTheApplicationAnswered: Math.round((Date.now() - openedAt) / 1000),
        pollSeconds: seconds,
        wakingPage: first.body.match(/<p>(This stage is waking up[^<]*)<\/p>/)?.[1],
        recordedWake: dataOf(power).lastWake,
        capacity: await assertOnSpot(clients, deployed)
      };
    });

    await step('5 delete: nothing is left, and the receipt inputs are recorded', async () => {
      const settingsRecord = await readObject(
        clients,
        state.deploymentBucket,
        stageSettingsS3Key(deployed.settingsRevision)
      );
      const stored = await storedConfig(deployed);
      const verification = await deleteStack(clients, options, runner, state, home);
      const deletedAt = new Date();
      // The last datapoints of a check arrive in CloudWatch a few minutes later.
      await sleep(3 * MINUTE);
      const metric = await asleepHours(clients, stackName, liveSince, deletedAt);
      report.receiptInputs = {
        stackName,
        region: options.region,
        awsAccountId: options.expectedAccountId,
        profile: options.profile,
        liveSince: liveSince.toISOString(),
        deletedAt: deletedAt.toISOString(),
        storedConfig: stored,
        settingsRecord: settingsRecord ? JSON.parse(settingsRecord) : null,
        asleepHoursFromMetric: metric.hours
      };
      state.cleanupVerifiedAt = new Date().toISOString();
      await writeState(options, state);
      await rm(workDirectory, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
      return {
        verification,
        livedHours: (deletedAt.getTime() - liveSince.getTime()) / 3_600_000,
        asleepHours: metric.hours,
        asleepDatapoints: metric.datapoints
      };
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
        console.error(`Cleanup did not finish. Run it again with:\n${cleanupCommand(options, PREFIX, SCRIPT)}`);
      }
    }
    report.finishedAt = new Date().toISOString();
    await writeReport();
    await runner.dispose();
  }
};

if (import.meta.main) {
  console.log(`Cleanup, if this run is interrupted:\n${cleanupCommand(resolveOptions(), PREFIX, SCRIPT)}`);
  runPreviewDefaultsCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).then(
    (report) => {
      console.log(JSON.stringify({ passed: report.passed, cleanup: report.cleanup, steps: report.steps }, null, 2));
    },
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    }
  );
}
