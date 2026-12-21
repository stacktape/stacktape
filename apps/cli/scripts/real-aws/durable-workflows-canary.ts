/**
 * Real-AWS scenario for durable workflows (`durable-workflow` resources): runs keep their code across deploys, a failed
 * run raises the built-in alarm, deleting a workflow with runs in progress needs confirmation, and delete cleans up.
 *
 * It writes a small YAML project with one workflow (its handler uses `@aws/durable-execution-sdk-js`, installed into
 * the project) into a temporary folder and drives it with the source-built CLI. The CLI runs without a Stacktape
 * account: its home folder is a temporary one, so no stored login applies, and AWS credentials come from the profile.
 * 1. deploy. The `stp-live` alias serves version V1, whose description names this deploy's invocation;
 * 2. start run A, which holds at a callback, then change only the handler's code and deploy again. The deploy must take
 *    the fast path, publish V2 and move the alias, with V2 naming the second deploy. Run A must still be held once the
 *    alias serves V2; only then does the canary release it;
 * 3. start run B: it runs entirely on V2. Run A, which started on V1, must finish both of its steps on V1;
 * 4. deploy through CloudFormation right after the fast deploy (`--fullDeploy`): the stack must update, and a new run must
 *    still use the new code;
 * 5. start run C, which fails. The service Lambda's minute check must count it, the workflow's
 *    built-in failed-runs alarm must go to ALARM, and the alarm's expression must still count the run with AWS's
 *    `DurableExecutionFailed` metric replaced by an empty one (AWS does not always emit it);
 * 6. start run D, which waits, and require `stacktape delete` without `--autoConfirmOperation` to refuse because a run
 *    is in progress;
 * 7. delete the stack with `--autoConfirmOperation` and confirm with AWS that the stack, its deployment bucket and
 *    image repository (created outside CloudFormation and recorded before the first deploy), the function and its log
 *    group are gone. When `stacktape delete` fails, the canary deletes the stack directly and then the bucket and the
 *    repository, after checking their owner tag.
 *
 * Guardrails (docs/testing.md, "Live AWS"): an explicit opt-in; STS must resolve the profile to the expected account;
 * a new `stp-dw-` project carrying the run's owner tag and `owner=durable-workflows`; recovery state written before
 * the first deploy; cleanup in `finally` after success or failure, verified with AWS; one exact `--cleanup-only`
 * command when cleanup does not finish. Credentials never appear in commands, logs or the report.
 *
 *   STP_AWS_DW_CANARY_DEPLOY=1 STP_AWS_DW_CANARY_EXPECTED_ACCOUNT_ID=<12 digits> STP_AWS_DW_CANARY_PROFILE=<name>
 *   STP_AWS_DW_CANARY_OWNER=<run id> STP_AWS_DW_CANARY_STATE_FILE=<absolute path>
 *   [STP_AWS_DW_CANARY_REPORT=<absolute path>] [STP_AWS_DW_CANARY_PROJECT_NAME=stp-dw-…]
 *   [STP_AWS_DW_CANARY_REGION=eu-west-1]
 *   pnpm --filter @stacktape/cli run test:real-aws-durable-workflows-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStackResourcesCommand,
  DescribeStacksCommand,
  waitUntilStackDeleteComplete,
  type Stack
} from '@aws-sdk/client-cloudformation';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  GetMetricDataCommand,
  type MetricAlarm,
  type MetricDataQuery
} from '@aws-sdk/client-cloudwatch';
import {
  CloudWatchLogsClient,
  DeleteLogGroupCommand,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand
} from '@aws-sdk/client-cloudwatch-logs';
import {
  GetAliasCommand,
  GetDurableExecutionCommand,
  GetFunctionCommand,
  GetDurableExecutionHistoryCommand,
  GetFunctionConfigurationCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  SendDurableExecutionCallbackSuccessCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetBucketTaggingCommand,
  HeadBucketCommand,
  ListObjectVersionsCommand,
  S3Client
} from '@aws-sdk/client-s3';
import {
  DeleteRepositoryCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  ListTagsForResourceCommand
} from '@aws-sdk/client-ecr';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { getStpNameForAlarm } from '@stacktape/naming/alarm-names';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, DURABLE_WORKFLOW_RUN_METRICS } from '../../src/config/constants';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { asError } from './caught-error';

type Environment = Record<string, string | undefined>;
type Options = {
  expectedAccountId: string;
  profile: string;
  region: string;
  projectName: string;
  owner: string;
  stateFile: string;
  reportFile?: string;
};
type State = {
  accountId: string;
  region: string;
  projectName: string;
  stage: string;
  stackName: string;
  owner: string;
  projectDirectory: string;
  stackId?: string;
  /** Created by the CLI outside CloudFormation; recorded before the first deploy. */
  deploymentBucket?: string;
  repositoryName?: string;
  functionNames?: string[];
  logGroupNames?: string[];
  cleanupVerifiedAt?: string;
};
type Clients = {
  cloudFormation: CloudFormationClient;
  cloudWatch: CloudWatchClient;
  ecr: ECRClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  sts: STSClient;
};
type AgentRecord = Record<string, unknown> & { type: string };

const PREFIX = 'STP_AWS_DW_CANARY_';
const STAGE = 'canary';
const WORKFLOW = 'flow';
const OWNER_TAG = 'stacktape-canary-owner';
const DURABLE_SDK_VERSION = '3.2.0';
const CLI_DIRECTORY = join(import.meta.dir, '..', '..');
const COMMAND_TIMEOUT_MS = 30 * 60 * 1000;
const ALIAS = awsResourceNames.lambdaStpAlias();
const RELEASE_CALLBACK = 'release';

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const runMetricQuery = (
  namespace: string,
  metricName: string,
  functionName: string,
  stat: 'Sum' | 'Maximum' = 'Sum'
): MetricDataQuery => ({
  Id: 'runs',
  MetricStat: {
    Metric: {
      Namespace: namespace,
      MetricName: metricName,
      Dimensions: [{ Name: 'FunctionName', Value: functionName }]
    },
    Period: 60,
    Stat: stat
  }
});

const getMetricPoints = async (clients: Clients, queries: MetricDataQuery[], since: number) => {
  const { MetricDataResults } = await clients.cloudWatch.send(
    new GetMetricDataCommand({
      MetricDataQueries: queries,
      StartTime: new Date(since),
      EndTime: new Date(Date.now() + 60_000)
    })
  );
  const result = MetricDataResults?.find(({ Id }) => Id === 'runs');
  return (result?.Values ?? []).map((value, index) => ({ value, timestamp: result?.Timestamps?.[index] }));
};

const getMetricValues = async (clients: Clients, queries: MetricDataQuery[], since: number) =>
  (await getMetricPoints(clients, queries, since)).map(({ value }) => value);

/**
 * The billed durations of the service Lambda's invocations since a time, from its REPORT log lines. After the deploys,
 * nearly all of them are the minute checks.
 */
const serviceLambdaBilledMs = async (clients: Clients, stackName: string, since: number) => {
  const logGroupName = awsResourceNames.lambdaLogGroup({
    lambdaAwsResourceName: awsResourceNames.stpServiceLambda(stackName)
  });
  const { events } = await clients.logs.send(
    new FilterLogEventsCommand({ logGroupName, startTime: since, filterPattern: '"REPORT RequestId"', limit: 100 })
  );
  const billed = (events ?? [])
    .flatMap(({ message }) => message?.match(/Billed Duration: (\d+) ms/u)?.[1] ?? [])
    .map(Number)
    .toSorted((a, b) => a - b);
  return { invocations: billed.length, medianMs: billed[Math.floor(billed.length / 2)], maxMs: billed.at(-1) };
};

/** How many runs a run metric of the workflow counted since a time. */
const sumMetric = async (
  clients: Clients,
  {
    namespace,
    metricName,
    functionName,
    since
  }: { namespace: string; metricName: string; functionName: string; since: number }
) =>
  (await getMetricValues(clients, [runMetricQuery(namespace, metricName, functionName)], since)).reduce(
    (sum, value) => sum + value,
    0
  );

const waitForMetricSum = async (
  clients: Clients,
  query: { namespace: string; metricName: string; functionName: string; since: number; timeoutMs: number }
) => {
  const deadline = Date.now() + query.timeoutMs;
  let sum = 0;
  while (Date.now() < deadline) {
    sum = await sumMetric(clients, query);
    if (sum > 0) return sum;
    await sleep(10_000);
  }
  return sum;
};

/** The largest value of the alarm's expression since a time, with its AWS/Lambda metric replaced by one with no data. */
const evaluateAlarmWithoutAwsMetric = async (clients: Clients, alarm: MetricAlarm, since: number) => {
  assert(alarm.Metrics?.length, `The alarm ${alarm.AlarmName} does not use a metric expression.`);
  const queries = alarm.Metrics.map((metric): MetricDataQuery => {
    const stat = metric.MetricStat;
    if (stat?.Metric?.Namespace !== 'AWS/Lambda') return metric;
    return {
      ...metric,
      MetricStat: { ...stat, Metric: { ...stat.Metric, MetricName: 'StacktapeCanaryMetricWithoutData' } }
    };
  });
  return Math.max(0, ...(await getMetricValues(clients, queries, since)));
};

export const resolveOptions = (env: Environment = process.env): Options => {
  assert(env[`${PREFIX}DEPLOY`] === '1', `Refusing to mutate AWS without explicit opt-in. Set ${PREFIX}DEPLOY=1.`);
  assert(
    !Object.keys(env).some((name) => name === 'AWS_ENDPOINT_URL' || name.startsWith('AWS_ENDPOINT_URL_')),
    'Refusing to run while an AWS endpoint override is set.'
  );
  const expectedAccountId = env[`${PREFIX}EXPECTED_ACCOUNT_ID`]?.trim() ?? '';
  assert(/^\d{12}$/.test(expectedAccountId), `${PREFIX}EXPECTED_ACCOUNT_ID must be the exact 12-digit account id.`);
  const profile = env[`${PREFIX}PROFILE`]?.trim() ?? '';
  assert(/^[\w.-]{1,64}$/.test(profile), `${PREFIX}PROFILE must name the exact local AWS profile.`);
  const region = env[`${PREFIX}REGION`]?.trim() || 'eu-west-1';
  assert(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region), `${PREFIX}REGION must be an AWS region.`);
  const projectName =
    env[`${PREFIX}PROJECT_NAME`]?.trim() || `stp-dw-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  assert(
    projectName.length <= 30 && /^stp-dw-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(projectName),
    `${PREFIX}PROJECT_NAME must start with stp-dw- and contain only lowercase letters, digits and dashes.`
  );
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  const reportFile = env[`${PREFIX}REPORT`]?.trim();
  assert(!reportFile || isAbsolute(reportFile), `${PREFIX}REPORT must be an absolute path.`);
  return { expectedAccountId, profile, region, projectName, owner, stateFile, ...(reportFile && { reportFile }) };
};

const createClients = ({ profile, region }: Options): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    ecr: new ECRClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    s3: new S3Client(config),
    sts: new STSClient(config)
  };
};

/** The workflow handler. Its code version is the only thing the canary changes between the first two deploys. */
const handlerSource = (codeVersion: string) => `import { withDurableExecution } from '@aws/durable-execution-sdk-js';

const CODE_VERSION = '${codeVersion}';

type Input = { waitSeconds?: number; fail?: boolean; hold?: boolean };

export const handler = withDurableExecution(async (event: Input, ctx) => {
  const started = await ctx.step('record-start', async () => ({ code: CODE_VERSION }));
  if (event.hold) {
    const [released] = await ctx.createCallback('${RELEASE_CALLBACK}', { timeout: { seconds: 900 } });
    await released;
  }
  if (event.fail) {
    await ctx.step(
      'fail',
      async () => {
        throw new Error('The canary asked this run to fail.');
      },
      { retryStrategy: () => ({ shouldRetry: false }) }
    );
  }
  if (event.waitSeconds) await ctx.wait('pause', { seconds: event.waitSeconds });
  const ended = await ctx.step('record-end', async () => ({ code: CODE_VERSION }));
  return { started, ended };
});
`;

const configSource = (owner: string) => `stackConfig:
  tags:
    - name: owner
      value: durable-workflows
    - name: ${OWNER_TAG}
      value: '${owner}'
resources:
  ${WORKFLOW}:
    type: durable-workflow
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/flow.ts
      memory: 256
      timeout: 60
      runTimeout: 3600
      historyRetentionDays: 1
`;

/** The YAML project with its handler and the durable execution SDK installed, in a new temporary folder. */
const createProject = async (owner: string) => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-dw-canary-'));
  await mkdir(join(directory, 'src'));
  await writeFile(
    join(directory, 'package.json'),
    `${JSON.stringify(
      {
        name: 'stp-dw-canary',
        private: true,
        type: 'module',
        dependencies: { '@aws/durable-execution-sdk-js': DURABLE_SDK_VERSION }
      },
      null,
      2
    )}\n`
  );
  await writeFile(join(directory, 'stacktape.yml'), configSource(owner));
  await writeFile(join(directory, 'src', 'flow.ts'), handlerSource('v1'));
  const install = Bun.spawn({
    cmd: ['npm', 'install', '--no-audit', '--no-fund'],
    cwd: directory,
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [stderr, exitCode] = await Promise.all([new Response(install.stderr).text(), install.exited]);
  assert(exitCode === 0, `npm install failed in the canary project: ${stderr.slice(-1000)}`);
  return directory;
};

const describeStack = async (client: CloudFormationClient, stackName: string): Promise<Stack | undefined> => {
  try {
    return (await client.send(new DescribeStacksCommand({ StackName: stackName }))).Stacks?.[0];
  } catch (error) {
    if (error instanceof Error && error.name === 'ValidationError' && /does not exist/i.test(error.message)) {
      return undefined;
    }
    throw error;
  }
};

const assertOwned = (stack: Stack, options: Options, state?: State) => {
  const owner = stack.Tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
  assert(owner === options.owner, `Refusing to touch ${stack.StackName}: its owner tag is ${owner ?? 'missing'}.`);
  assert(!state?.stackId || state.stackId === stack.StackId, `Refusing to touch ${stack.StackName}: its id changed.`);
};

const writeState = (options: Options, state: State) =>
  writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

const readState = async (options: Options, stackName: string): Promise<State> => {
  const state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
  assert(state.accountId === options.expectedAccountId, 'The state file belongs to another AWS account.');
  assert(state.owner === options.owner && state.stackName === stackName, 'The state file belongs to another run.');
  return state;
};

let activeChild: ReturnType<typeof Bun.spawn> | undefined;
const invocationIds: string[] = [];
const stopActiveChild = (signal: NodeJS.Signals = 'SIGTERM') => {
  if (!activeChild) return;
  try {
    process.kill(-activeChild.pid, signal);
  } catch {
    activeChild.kill(signal);
  }
};

const parseAgentOutput = (stdout: string, command: string) => {
  const records = stdout.split(/\r?\n/).flatMap((line): AgentRecord[] => {
    if (!line.trim().startsWith('{')) return [];
    try {
      const value: unknown = JSON.parse(line);
      return isRecord(value) && typeof value.type === 'string' ? [value as AgentRecord] : [];
    } catch {
      return [];
    }
  });
  const results = records.filter(({ type }) => type === 'result');
  assert(results.length === 1 && records.at(-1) === results[0], `CLI ${command} did not end with one result record.`);
  return { records, result: results[0] as AgentRecord & { ok?: unknown; code?: unknown; message?: unknown } };
};

/**
 * The environment of a source-built CLI command: an empty temporary home, so the CLI finds no stored Stacktape login
 * and runs without an account, the developer's AWS profile files, and no inherited credentials or API key.
 */
const sourceCliEnvironment = ({
  options,
  invocationId,
  home
}: {
  options: Options;
  invocationId: string;
  home: string;
}) => {
  const developerHome = process.env.HOME ?? homedir();
  const env: Environment = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials'),
    AWS_PROFILE: options.profile,
    AWS_DEFAULT_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    STP_DISABLE_TELEMETRY: '1',
    STP_INVOCATION_ID: invocationId,
    // The dev runner builds the CLI once (the canary's first command); later commands reuse that bundle.
    STP_DEV_REUSE_BUILD: invocationIds.length > 1 ? '1' : undefined
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  return env;
};

/** One source-built CLI command, `bun run scripts/dev.ts <args> --agent`, in agent mode. */
const runSourceCli = async ({
  options,
  args,
  invocationId,
  home,
  expectFailure = false
}: {
  options: Options;
  args: string[];
  invocationId: string;
  home: string;
  expectFailure?: boolean;
}) => {
  invocationIds.push(invocationId);
  const env = sourceCliEnvironment({ options, invocationId, home });
  const cliArgs = ['run', 'scripts/dev.ts', ...args, '--agent'];
  const startedAt = Date.now();
  const child = Bun.spawn({
    cmd: ['bun', ...cliArgs],
    cwd: CLI_DIRECTORY,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  });
  activeChild = child;
  const timer = setTimeout(() => stopActiveChild('SIGKILL'), COMMAND_TIMEOUT_MS);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]).finally(() => {
    clearTimeout(timer);
    activeChild = undefined;
  });
  const { records, result } = parseAgentOutput(stdout, args[0]);
  if (expectFailure) {
    assert(exitCode !== 0 && result.ok !== true, `CLI ${args[0]} was expected to fail but exited ${exitCode}.`);
  } else {
    assert(
      exitCode === 0 && result.ok === true,
      `CLI ${args[0]} failed (${exitCode}): ${String(result.code)}: ${String(result.message)}\n${stderr.trim().slice(-2000)}`
    );
  }
  return {
    command: `bun ${cliArgs.join(' ')}`,
    records,
    result,
    exitCode,
    seconds: Math.round((Date.now() - startedAt) / 100) / 10
  };
};

const stackCommandArgs = ({
  options,
  command,
  configPath,
  confirm = true
}: {
  options: Options;
  command: 'deploy' | 'delete';
  configPath: string;
  confirm?: boolean;
}) => [
  command,
  '--configPath',
  configPath,
  '--projectName',
  options.projectName,
  '--stage',
  STAGE,
  '--region',
  options.region,
  '--profile',
  options.profile,
  ...(confirm ? ['--autoConfirmOperation'] : [])
];

const readStackResources = async (clients: Clients, stackName: string) =>
  (await clients.cloudFormation.send(new DescribeStackResourcesCommand({ StackName: stackName }))).StackResources ?? [];

const describeOwnedResources = (resources: Awaited<ReturnType<typeof readStackResources>>) => {
  const physical = (type: string) =>
    resources.filter(({ ResourceType }) => ResourceType === type).map(({ PhysicalResourceId }) => PhysicalResourceId!);
  return {
    functionNames: physical('AWS::Lambda::Function'),
    logGroupNames: physical('AWS::Logs::LogGroup')
  };
};

/** The version the alias serves and the description of that version. */
const readAlias = async (clients: Clients, functionName: string) => {
  const { FunctionVersion } = await clients.lambda.send(
    new GetAliasCommand({ FunctionName: functionName, Name: ALIAS })
  );
  assert(FunctionVersion, `The ${ALIAS} alias has no version.`);
  const { Description } = await clients.lambda.send(
    new GetFunctionConfigurationCommand({ FunctionName: functionName, Qualifier: FunctionVersion })
  );
  return { version: FunctionVersion, description: Description ?? '' };
};

/** Starts a run on the alias, as `@stacktape/workflows` will, and returns its ARN. */
const startRun = async (clients: Clients, functionName: string, name: string, payload: Record<string, unknown>) => {
  const response = await clients.lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      Qualifier: ALIAS,
      InvocationType: 'Event',
      DurableExecutionName: name,
      Payload: new TextEncoder().encode(JSON.stringify(payload))
    })
  );
  assert(response.DurableExecutionArn, `Starting run ${name} returned no execution ARN.`);
  return response.DurableExecutionArn;
};

const readRun = (clients: Clients, arn: string) =>
  clients.lambda.send(new GetDurableExecutionCommand({ DurableExecutionArn: arn }));

/** Waits until the run holds at the named callback, and returns the callback's id. */
const waitForCallback = async (clients: Clients, arn: string, name: string, deadlineMs: number) => {
  const startedAt = Date.now();
  for (;;) {
    const { Events } = await clients.lambda.send(
      new GetDurableExecutionHistoryCommand({ DurableExecutionArn: arn, MaxItems: 100 })
    );
    const callbackId = Events?.find(({ EventType, Name }) => EventType === 'CallbackStarted' && Name === name)
      ?.CallbackStartedDetails?.CallbackId;
    if (callbackId) return callbackId;
    assert(
      Date.now() - startedAt < deadlineMs,
      `Run ${arn} did not reach callback ${name} within ${deadlineMs / 1000} s.`
    );
    await sleep(2000);
  }
};

/** Polls a run until it leaves RUNNING, and returns it with its parsed result. */
const waitForRun = async (clients: Clients, arn: string, deadlineMs: number) => {
  const startedAt = Date.now();
  for (;;) {
    const run = await readRun(clients, arn).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'ResourceNotFoundException') return undefined;
      throw error;
    });
    if (run && run.Status !== 'RUNNING') {
      return { ...run, parsedResult: run.Result ? (JSON.parse(run.Result) as unknown) : undefined };
    }
    assert(Date.now() - startedAt < deadlineMs, `Run ${arn} did not finish within ${deadlineMs / 1000} s.`);
    await sleep(3000);
  }
};

/**
 * Stops the canary's runs that are still in progress. Lambda keeps a durable function in the Deleting state until its
 * runs end, so the deletion check would otherwise wait for the longest of them.
 */
const stopRunsInProgress = async (clients: Clients, functionName: string) => {
  const { DurableExecutions } = await clients.lambda
    .send(
      new ListDurableExecutionsByFunctionCommand({ FunctionName: functionName, Statuses: ['RUNNING'], MaxItems: 50 })
    )
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === 'ResourceNotFoundException') return { DurableExecutions: [] };
      throw error;
    });
  for (const { DurableExecutionArn } of DurableExecutions ?? []) {
    await clients.lambda.send(
      new StopDurableExecutionCommand({
        DurableExecutionArn,
        Error: { ErrorType: 'CanaryCleanup', ErrorMessage: 'Stopped by the canary before deleting the stack.' }
      })
    );
  }
  return DurableExecutions?.length ?? 0;
};

const isMissing = (error: unknown, names: string[]) =>
  error instanceof Error && (names.includes(error.name) || /not ?found|does not exist/i.test(error.message));

/**
 * The stack's deployment bucket and image repository. A new stack gets them from the CLI before CloudFormation creates
 * it, named by the stack's hash, so they are known before the first deploy.
 */
const artifactStoreNames = ({ accountId, region, stackName }: Pick<State, 'accountId' | 'region' | 'stackName'>) => {
  const hash = getGloballyUniqueStackHash({ region, stackName, accountId });
  return {
    deploymentBucket: awsResourceNames.deploymentBucket(hash),
    repositoryName: awsResourceNames.deploymentEcrRepo(hash)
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

const findRepository = (clients: Clients, repositoryName: string) =>
  clients.ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [repositoryName] })).then(
    ({ repositories }) => repositories?.[0],
    (error: unknown) => {
      if (isMissing(error, ['RepositoryNotFoundException'])) return undefined;
      throw error;
    }
  );

/**
 * Deletes the deployment bucket and image repository when `stacktape delete` left them, for example after it failed and
 * the stack was deleted directly. Each one must carry this run's owner tag. Missing ones count as deleted.
 */
const deleteOwnedArtifactStore = async (clients: Clients, options: Options, state: State) => {
  const result: Record<string, string> = {};
  const bucket = state.deploymentBucket;
  if (bucket) {
    if (await bucketExists(clients, bucket)) {
      const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: bucket }));
      const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
      assert(owner === options.owner, `Refusing to delete bucket ${bucket}: its owner tag is ${owner ?? 'missing'}.`);
      for (;;) {
        const { Versions = [], DeleteMarkers = [] } = await clients.s3.send(
          new ListObjectVersionsCommand({ Bucket: bucket, MaxKeys: 1000 })
        );
        const objects = [...Versions, ...DeleteMarkers].map(({ Key, VersionId }) => ({ Key: Key!, VersionId }));
        if (!objects.length) break;
        await clients.s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }));
      }
      await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
      result.deploymentBucket = 'deleted by the canary';
    }
    assert(!(await bucketExists(clients, bucket)), `The deployment bucket ${bucket} still exists.`);
    result.deploymentBucket ??= 'absent';
  }
  const repositoryName = state.repositoryName;
  if (repositoryName) {
    const repository = await findRepository(clients, repositoryName);
    if (repository) {
      const { tags } = await clients.ecr.send(
        new ListTagsForResourceCommand({ resourceArn: repository.repositoryArn })
      );
      const owner = tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
      assert(
        owner === options.owner,
        `Refusing to delete repository ${repositoryName}: its owner tag is ${owner ?? 'missing'}.`
      );
      await clients.ecr.send(new DeleteRepositoryCommand({ repositoryName, force: true }));
      result.repository = 'deleted by the canary';
    }
    assert(!(await findRepository(clients, repositoryName)), `The image repository ${repositoryName} still exists.`);
    result.repository ??= 'absent';
  }
  return result;
};

/** Deletes the stack with the CLI, then checks with AWS that everything owned is gone. */
const cleanup = async (clients: Clients, options: Options, stackName: string, home: string) => {
  const state = await readState(options, stackName);
  // State files written before the canary recorded the artifact store get the same names.
  const names = artifactStoreNames(state);
  state.deploymentBucket ??= names.deploymentBucket;
  state.repositoryName ??= names.repositoryName;
  const stack = await describeStack(clients.cloudFormation, stackName);
  const verification: Record<string, unknown> = {};
  if (stack) {
    assertOwned(stack, options, state);
    Object.assign(state, describeOwnedResources(await readStackResources(clients, stackName)));
    await writeState(options, state);
    let stoppedRuns = 0;
    for (const functionName of state.functionNames ?? [])
      stoppedRuns += await stopRunsInProgress(clients, functionName);
    verification.runsStoppedBeforeDelete = stoppedRuns;
    const startedAt = Date.now();
    try {
      await runSourceCli({
        options,
        args: stackCommandArgs({
          options,
          command: 'delete',
          configPath: join(state.projectDirectory, 'stacktape.yml')
        }),
        invocationId: `dw-canary-delete-${Date.now()}`,
        home
      });
      verification.deletedBy = 'stacktape delete --autoConfirmOperation';
    } catch (cliError) {
      console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 400)}`);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 20 * 60, minDelay: 5, maxDelay: 20 },
      { StackName: stack.StackId }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
    verification.deleteSeconds = Math.round((Date.now() - startedAt) / 1000);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  verification.stack = 'absent';
  Object.assign(verification, await deleteOwnedArtifactStore(clients, options, state));
  // A durable function stays in the Deleting state for a while after CloudFormation removed it.
  for (const functionName of state.functionNames ?? []) {
    let gone = false;
    for (let attempt = 0; attempt < 36 && !gone; attempt += 1) {
      gone = await clients.lambda.send(new GetFunctionCommand({ FunctionName: functionName })).then(
        () => false,
        (error: unknown) => isMissing(error, ['ResourceNotFoundException'])
      );
      if (!gone) await sleep(5000);
    }
    assert(gone, `Lambda function ${functionName} still exists.`);
  }
  verification.functions = `${state.functionNames?.length ?? 0} absent`;
  const logGroupNames = [
    ...new Set([...(state.logGroupNames ?? []), ...(state.functionNames ?? []).map((name) => `/aws/lambda/${name}`)])
  ];
  for (const logGroupName of logGroupNames) {
    const existing = await clients.logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: logGroupName }));
    if (existing.logGroups?.some((group) => group.logGroupName === logGroupName)) {
      await clients.logs.send(new DeleteLogGroupCommand({ logGroupName }));
    }
    const after = await clients.logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: logGroupName }));
    assert(!after.logGroups?.some((group) => group.logGroupName === logGroupName), `${logGroupName} still exists.`);
  }
  verification.logGroups = `${logGroupNames.length} absent`;
  await writeState(options, { ...state, cleanupVerifiedAt: new Date().toISOString() });
  // The temporary project is needed only to delete the stack with the CLI.
  await rm(state.projectDirectory, { recursive: true, force: true });
  return verification;
};

const cleanupCommand = (options: Options) =>
  [
    `${PREFIX}DEPLOY=1`,
    `${PREFIX}EXPECTED_ACCOUNT_ID=${options.expectedAccountId}`,
    `${PREFIX}PROFILE=${options.profile}`,
    `${PREFIX}REGION=${options.region}`,
    `${PREFIX}PROJECT_NAME=${options.projectName}`,
    `${PREFIX}OWNER=${options.owner}`,
    `${PREFIX}STATE_FILE=${options.stateFile}`,
    'pnpm --filter @stacktape/cli run test:real-aws-durable-workflows-canary -- --cleanup-only'
  ].join(' ');

export const runDurableWorkflowsCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const stackName = `${options.projectName}-${STAGE}`;
  const scenarioStartedAt = Date.now();
  const report: Record<string, unknown> = {
    kind: 'stacktape-durable-workflows-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    stage: STAGE,
    stackName,
    owner: options.owner
  };
  const timings: Record<string, number> = {};
  report.timingsSeconds = timings;
  const mark = (name: string) => {
    timings[name] = Math.round((Date.now() - scenarioStartedAt) / 1000);
  };
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  const home = await mkdtemp(join(tmpdir(), 'stp-dw-canary-home-'));
  let deployAttempted = false;
  let bodyError: Error | undefined;
  let cleanupError: Error | undefined;
  const onSignal = (signal: NodeJS.Signals) => stopActiveChild(signal);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
    assert(
      identity.Account === options.expectedAccountId,
      `AWS credentials resolved to account ${identity.Account}, not the expected ${options.expectedAccountId}.`
    );
    report.accountId = identity.Account;
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options, stackName, home);
      return;
    }
    assert(
      !(await describeStack(clients.cloudFormation, stackName)),
      `Refusing to mutate existing stack ${stackName}.`
    );
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 40);
    const projectDirectory = await createProject(options.owner);
    const configPath = join(projectDirectory, 'stacktape.yml');
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      projectDirectory
    };
    // The CLI creates these outside CloudFormation before the stack. They must not exist yet, so whatever cleanup finds
    // under these names was created by this run (it also checks their owner tag).
    Object.assign(state, artifactStoreNames(state));
    assert(!(await bucketExists(clients, state.deploymentBucket!)), `Bucket ${state.deploymentBucket} already exists.`);
    assert(
      !(await findRepository(clients, state.repositoryName!)),
      `Image repository ${state.repositoryName} already exists.`
    );
    await writeState(options, state);
    // The helper Lambdas the stack deploys (the version publisher among them) are built from this checkout.
    const build = Bun.spawn({
      cmd: ['pnpm', '--filter', '@stacktape/cli', 'run', 'build:dev-artifacts'],
      cwd: CLI_DIRECTORY,
      stdout: 'pipe',
      stderr: 'pipe'
    });
    const [buildErr, buildExit] = await Promise.all([new Response(build.stderr).text(), build.exited]);
    assert(buildExit === 0, `Building the helper Lambdas failed: ${buildErr.slice(-1000)}`);
    mark('prepared');

    // 1. First deploy.
    deployAttempted = true;
    const firstInvocation = `dw-canary-1-${run}`;
    const first = await runSourceCli({
      options,
      args: stackCommandArgs({ options, command: 'deploy', configPath }),
      invocationId: firstInvocation,
      home
    });
    mark('firstDeployDone');
    const stack = await describeStack(clients.cloudFormation, stackName);
    assert(stack, `${stackName} does not exist after the first deploy.`);
    assertOwned(stack, options);
    const resources = await readStackResources(clients, stackName);
    const functionName = resources.find(
      ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.lambda(WORKFLOW)
    )?.PhysicalResourceId;
    assert(functionName, `The stack has no ${cfLogicalNames.lambda(WORKFLOW)} function.`);
    Object.assign(state, { stackId: stack.StackId, ...describeOwnedResources(resources) });
    await writeState(options, state);
    report.resources = resources.map(({ LogicalResourceId, ResourceType }) => `${LogicalResourceId} ${ResourceType}`);
    const { DurableConfig } = await clients.lambda.send(
      new GetFunctionConfigurationCommand({ FunctionName: functionName })
    );
    const v1 = await readAlias(clients, functionName);
    report.firstDeploy = { seconds: first.seconds, durableConfig: DurableConfig, alias: v1 };
    await writeReport();
    assert(
      DurableConfig?.ExecutionTimeout === 3600 && DurableConfig?.RetentionPeriodInDays === 1,
      `The function's DurableConfig is ${JSON.stringify(DurableConfig)}.`
    );
    assert(
      v1.description === `stacktape:invocation=${firstInvocation}`,
      `Version ${v1.version} is described as "${v1.description}", not as the first deploy.`
    );

    // 2. Run A holds at a callback; meanwhile only the code changes and the stack is fast-deployed.
    const runA = await startRun(clients, functionName, `a-${run}`, { hold: true });
    mark('runAStarted');
    const releaseRunA = await waitForCallback(clients, runA, RELEASE_CALLBACK, 2 * 60 * 1000);
    const runABefore = await readRun(clients, runA);
    assert(runABefore.Status === 'RUNNING', `Run A is ${runABefore.Status} before the second deploy.`);
    await writeFile(join(projectDirectory, 'src', 'flow.ts'), handlerSource('v2'));
    const secondInvocation = `dw-canary-2-${run}`;
    const second = await runSourceCli({
      options,
      args: stackCommandArgs({ options, command: 'deploy', configPath }),
      invocationId: secondInvocation,
      home
    });
    mark('secondDeployDone');
    const tookFastPath = second.records.some(({ eventType }) => eventType === 'HOTSWAP_UPDATE');
    const fullDeployReason = second.records
      .map(({ message }) => (typeof message === 'string' ? message : ''))
      .find((message) => message.startsWith('Deploying through CloudFormation'));
    const v2 = await readAlias(clients, functionName);
    report.secondDeploy = { seconds: second.seconds, tookFastPath, fullDeployReason, alias: v2 };
    await writeReport();
    assert(
      tookFastPath,
      `The code-only deploy did not take the fast path: ${fullDeployReason ?? 'no reason printed'}.`
    );
    assert(Number(v2.version) > Number(v1.version), `The alias still serves version ${v2.version} after the deploy.`);
    assert(
      v2.description === `stacktape:invocation=${secondInvocation}`,
      `Version ${v2.version} is described as "${v2.description}", not as the second deploy.`
    );
    // Run A spans the alias switch: it is still held now that the alias serves V2, and continues only after release.
    const runAAfterSwitch = await readRun(clients, runA);
    assert(runAAfterSwitch.Status === 'RUNNING', `Run A is ${runAAfterSwitch.Status} after the alias switch.`);
    await clients.lambda.send(
      new SendDurableExecutionCallbackSuccessCommand({
        CallbackId: releaseRunA,
        Result: new TextEncoder().encode(JSON.stringify('released'))
      })
    );
    mark('runAReleased');

    // 3. A new run uses the new code; the held run finishes on the code it started with.
    const runB = await startRun(clients, functionName, `b-${run}`, {});
    const finishedB = await waitForRun(clients, runB, 3 * 60 * 1000);
    mark('runBFinished');
    const finishedA = await waitForRun(clients, runA, 4 * 60 * 1000);
    mark('runAFinished');
    report.runs = {
      a: { status: finishedA.Status, version: finishedA.Version, result: finishedA.parsedResult },
      b: { status: finishedB.Status, version: finishedB.Version, result: finishedB.parsedResult }
    };
    await writeReport();
    const codesOf = (result: unknown) =>
      isRecord(result) && isRecord(result.started) && isRecord(result.ended)
        ? [result.started.code, result.ended.code]
        : [];
    assert(finishedA.Status === 'SUCCEEDED', `Run A ended ${finishedA.Status}.`);
    assert(finishedA.Version === v1.version, `Run A ran on version ${finishedA.Version}, not ${v1.version}.`);
    assert(
      JSON.stringify(codesOf(finishedA.parsedResult)) === JSON.stringify(['v1', 'v1']),
      `Run A did not finish on its original code: ${JSON.stringify(finishedA.parsedResult)}.`
    );
    assert(finishedB.Status === 'SUCCEEDED', `Run B ended ${finishedB.Status}.`);
    assert(finishedB.Version === v2.version, `Run B ran on version ${finishedB.Version}, not ${v2.version}.`);
    assert(
      JSON.stringify(codesOf(finishedB.parsedResult)) === JSON.stringify(['v2', 'v2']),
      `Run B did not use the new code: ${JSON.stringify(finishedB.parsedResult)}.`
    );

    // 4. A CloudFormation deploy right after the fast deploy. CloudFormation still has the first deploy's code and
    // version; this deploy gives it the current code, reruns the version publisher and points the alias at its result.
    const thirdInvocation = `dw-canary-3-${run}`;
    const third = await runSourceCli({
      options,
      args: [...stackCommandArgs({ options, command: 'deploy', configPath }), '--fullDeploy'],
      invocationId: thirdInvocation,
      home
    });
    mark('fullDeployDone');
    const v3 = await readAlias(clients, functionName);
    const runE = await startRun(clients, functionName, `e-${run}`, {});
    const finishedE = await waitForRun(clients, runE, 3 * 60 * 1000);
    mark('runEFinished');
    report.fullDeployAfterFastDeploy = {
      seconds: third.seconds,
      tookFastPath: third.records.some(({ eventType }) => eventType === 'HOTSWAP_UPDATE'),
      alias: v3,
      publishedNewVersion: v3.version !== v2.version,
      run: { status: finishedE.Status, version: finishedE.Version, result: finishedE.parsedResult }
    };
    await writeReport();
    assert(
      !third.records.some(({ eventType }) => eventType === 'HOTSWAP_UPDATE'),
      'The --fullDeploy deploy took the fast path.'
    );
    assert(Number(v3.version) >= Number(v2.version), `The alias moved back to version ${v3.version}.`);
    assert(
      v3.version === v2.version || v3.description === `stacktape:invocation=${thirdInvocation}`,
      `Version ${v3.version} is described as "${v3.description}", not as the deploy that published it.`
    );
    assert(finishedE.Status === 'SUCCEEDED', `Run E ended ${finishedE.Status}.`);
    assert(finishedE.Version === v3.version, `Run E ran on version ${finishedE.Version}, not ${v3.version}.`);
    assert(
      JSON.stringify(codesOf(finishedE.parsedResult)) === JSON.stringify(['v2', 'v2']),
      `Run E did not use the current code after the full deploy: ${JSON.stringify(finishedE.parsedResult)}.`
    );

    // 5. A failed run raises the built-in alarm.
    const runC = await startRun(clients, functionName, `c-${run}`, { fail: true });
    const finishedC = await waitForRun(clients, runC, 3 * 60 * 1000);
    mark('runCFailed');
    assert(finishedC.Status === 'FAILED', `Run C ended ${finishedC.Status}, not FAILED.`);
    const alarmName = awsResourceNames.cloudwatchAlarm(
      stackName,
      getStpNameForAlarm({
        nameChain: [WORKFLOW],
        alarmTriggerType: 'durable-workflow-failed-runs',
        alarmIndexOrGlobalAlarmName: 'BuiltIn'
      })
    );
    // The service Lambda's minute check lists the run through Lambda's API and counts it, about two minutes later.
    const failedAt = Date.now();
    const checkedCount = await waitForMetricSum(clients, {
      namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
      metricName: DURABLE_WORKFLOW_RUN_METRICS.FAILED.stacktape,
      functionName,
      since: failedAt - 10 * 60 * 1000,
      timeoutMs: 5 * 60 * 1000
    });
    mark('failedRunCounted');
    let alarm: MetricAlarm | undefined;
    for (let attempt = 0; attempt < 60 && alarm?.StateValue !== 'ALARM'; attempt += 1) {
      const { MetricAlarms } = await clients.cloudWatch.send(new DescribeAlarmsCommand({ AlarmNames: [alarmName] }));
      assert(MetricAlarms?.length === 1, `The stack has no alarm named ${alarmName}.`);
      alarm = MetricAlarms[0];
      if (alarm.StateValue !== 'ALARM') await sleep(10_000);
    }
    mark('failedRunAlarm');
    // Whether AWS emitted its own metric this time. It misses some failed runs (6 of 22 in a probe on 30 Nov).
    const awsCount = await sumMetric(clients, {
      namespace: 'AWS/Lambda',
      metricName: DURABLE_WORKFLOW_RUN_METRICS.FAILED.aws,
      functionName,
      since: failedAt - 10 * 60 * 1000
    });
    // The alarm's own expression, with AWS's metric swapped for one that has no data: it must still count the run, so
    // the minute check alone raises the alarm.
    const withoutAwsMetric = await evaluateAlarmWithoutAwsMetric(clients, alarm!, failedAt - 10 * 60 * 1000);
    // The check's datapoint carries the minute the run ended (the minute AWS's metric uses), with the count of one run.
    const checkedPoints = (
      await getMetricPoints(
        clients,
        [
          runMetricQuery(
            DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
            DURABLE_WORKFLOW_RUN_METRICS.FAILED.stacktape,
            functionName,
            'Maximum'
          )
        ],
        failedAt - 10 * 60 * 1000
      )
    ).filter(({ value }) => value > 0);
    const endedMinute = Math.floor(finishedC.EndTimestamp!.getTime() / 60_000) * 60_000;
    const runChecks = await serviceLambdaBilledMs(clients, stackName, failedAt - 2 * 60 * 1000);
    report.failedRun = {
      status: finishedC.Status,
      error: finishedC.Error,
      alarmName,
      alarmState: alarm?.StateValue,
      alarmReason: alarm?.StateReason,
      checkedCount,
      checkedPoints: checkedPoints.map(({ value, timestamp }) => ({ value, minute: timestamp?.toISOString() })),
      runEndedMinute: new Date(endedMinute).toISOString(),
      awsMetricCount: awsCount,
      alarmExpressionWithoutAwsMetric: withoutAwsMetric,
      runChecks
    };
    await writeReport();
    assert(checkedCount >= 1, "The service Lambda's minute check did not count failed run C.");
    assert(
      checkedPoints.length === 1 &&
        checkedPoints[0]!.value === 1 &&
        checkedPoints[0]!.timestamp?.getTime() === endedMinute,
      `The minute check's datapoints ${JSON.stringify(checkedPoints)} are not one run in the minute run C ended.`
    );
    assert(alarm?.StateValue === 'ALARM', `The failed-runs alarm ${alarmName} stayed ${alarm?.StateValue}.`);
    assert(
      withoutAwsMetric >= 1,
      `Without AWS's ${DURABLE_WORKFLOW_RUN_METRICS.FAILED.aws} metric the alarm expression counted ${withoutAwsMetric} failed runs.`
    );

    // 6. Deleting the workflow while a run is in progress needs confirmation.
    await startRun(clients, functionName, `d-${run}`, { waitSeconds: 900 });
    await sleep(3000);
    const refused = await runSourceCli({
      options,
      args: stackCommandArgs({ options, command: 'delete', configPath, confirm: false }),
      invocationId: `dw-canary-refused-delete-${run}`,
      home,
      expectFailure: true
    });
    const refusal = typeof refused.result.message === 'string' ? refused.result.message : '';
    report.unconfirmedDelete = { code: refused.result.code, message: refusal.slice(0, 1200) };
    await writeReport();
    assert(
      /Runs in progress \(running or paused\) will fail/.test(refusal) &&
        refusal.includes(`${WORKFLOW}: 1 run in progress`),
      `The unconfirmed delete did not name the run in progress: ${refusal.slice(0, 600)}`
    );
    assert(await describeStack(clients.cloudFormation, stackName), 'The refused delete removed the stack.');
    mark('guardChecked');
  } catch (error) {
    bodyError = asError(error);
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, stackName, home);
        mark('cleanupVerified');
      } catch (error) {
        cleanupError = asError(error);
        report.cleanup = { failed: String(error), recoveryCommand: cleanupCommand(options) };
      }
    }
    await Promise.all(
      invocationIds.map((invocationId) =>
        rm(join(CLI_DIRECTORY, '.stacktape', invocationId), { recursive: true, force: true })
      )
    );
    await rm(home, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();
    report.result = bodyError || cleanupError ? 'failed' : 'passed';
    if (bodyError) report.error = String(bodyError);
    await writeReport();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    for (const client of Object.values(clients)) client.destroy();
  }

  if (cleanupError) {
    console.error(`Cleanup did not finish. Keep ${options.stateFile} and run:\n${cleanupCommand(options)}`);
  }
  if (bodyError && cleanupError)
    throw new AggregateError([bodyError, cleanupError], 'The canary and its cleanup failed.');
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  console.info(`Durable workflows canary passed for ${stackName}, and its deletion was verified.`);
};

if (import.meta.main) {
  runDurableWorkflowsCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
