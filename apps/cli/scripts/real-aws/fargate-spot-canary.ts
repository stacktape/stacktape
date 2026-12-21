/**
 * Real-AWS check of `resources.useSpotInstances` on an existing web service: the switch to Fargate Spot and back is a
 * normal `stacktape deploy` that keeps the same ECS service and keeps it serving.
 *
 * It writes a small Node.js web service (two instances behind its default HTTP API Gateway) into a temporary folder and
 * drives it with the source CLI, without a Stacktape account (an empty temporary home; AWS credentials come from the
 * profile). Without an account a load balancer would need a custom domain, so the service uses the HTTP API, which
 * most services use. A probe requests the API every second for the whole run. The scenario:
 *
 * 1. deploys on normal capacity: the service uses `LaunchType: FARGATE`;
 * 2. deploys `useSpotInstances: true`: the same service ARN, and both tasks run on `FARGATE_SPOT`;
 * 3. runs `stacktape rollback` to the release from step 1: the same service, both tasks on `FARGATE`, on a strategy
 *    with normal capacity only (going back to the launch type would replace the service);
 * 4. deploys `useSpotInstances: { onDemandInstances: 1 }`: the same service, one task on `FARGATE`, one on Spot;
 * 5. deploys without `useSpotInstances`: the same service, both tasks on `FARGATE`;
 * 6. marks the stage production in the config and requires `stacktape rollback` to the all-Spot release of step 2 to
 *    refuse before it changes anything;
 * 7. deletes the stack and verifies that the stack, its deployment bucket, image repository and log groups are gone.
 *
 * Every switch must keep failed probe requests at or below `FAILED_REQUESTS_TOLERANCE`. The report records the
 * requests, failures and duration of each deploy.
 *
 * Guardrails (docs/testing/live-aws.md): an explicit opt-in; STS must resolve the profile to the expected account; a
 * new `stp-spot-` project carrying the run's owner tag; recovery state written before the first deploy; cleanup after
 * success or failure, verified with AWS; one exact `--cleanup-only` command when cleanup does not finish.
 *
 *   STP_AWS_SPOT_CANARY_DEPLOY=1 STP_AWS_SPOT_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_SPOT_CANARY_PROFILE=<name> STP_AWS_SPOT_CANARY_OWNER=<run id>
 *   STP_AWS_SPOT_CANARY_STATE_FILE=<absolute path> [STP_AWS_SPOT_CANARY_REPORT=<absolute path>]
 *   pnpm --filter @stacktape/cli run test:real-aws-fargate-spot-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStackResourcesCommand,
  DescribeStacksCommand,
  waitUntilStackDeleteComplete,
  type Stack,
  type StackResource
} from '@aws-sdk/client-cloudformation';
import { CloudWatchLogsClient, DeleteLogGroupCommand, DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import {
  DeleteRepositoryCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  ListTagsForResourceCommand
} from '@aws-sdk/client-ecr';
import { DescribeServicesCommand, DescribeTasksCommand, ECSClient, ListTasksCommand } from '@aws-sdk/client-ecs';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetBucketTaggingCommand,
  HeadBucketCommand,
  ListObjectVersionsCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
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
  logGroupNames?: string[];
  cleanupVerifiedAt?: string;
};
type Clients = {
  cloudFormation: CloudFormationClient;
  ecr: ECRClient;
  ecs: ECSClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  sts: STSClient;
};
type Spot = undefined | true | { onDemandInstances: number };

const PREFIX = 'STP_AWS_SPOT_CANARY_';
/** A stage name that marks the stage as non-production, which plain `useSpotInstances: true` needs. */
const STAGE = 'dev';
const SERVICE = 'web';
const INSTANCES = 2;
const OWNER_TAG = 'stacktape-canary-owner';
const CLI_DIRECTORY = join(import.meta.dir, '..', '..');
const COMMAND_TIMEOUT_MS = 40 * 60 * 1000;
/**
 * Failed probe requests one switch may cause. A rolling deployment keeps old tasks registered until new ones run, and
 * Stacktape keeps a retired task serving while API Gateway's cached routing expires, so a switch should cause none; one
 * request may still meet a task as it stops.
 */
const FAILED_REQUESTS_TOLERANCE = 1;

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
/** Set by Ctrl+C or SIGTERM: polling stops and no further command starts; cleanup still runs. */
const run = { cancelled: false };
const assertNotCancelled = () => assert(!run.cancelled, 'Cancelled.');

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
    env[`${PREFIX}PROJECT_NAME`]?.trim() || `stp-spot-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  assert(
    projectName.length <= 36 && /^stp-spot-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(projectName),
    `${PREFIX}PROJECT_NAME must start with stp-spot- and contain only lowercase letters, digits and dashes.`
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
    ecr: new ECRClient(config),
    ecs: new ECSClient(config),
    logs: new CloudWatchLogsClient(config),
    s3: new S3Client(config),
    sts: new STSClient(config)
  };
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
const stopActiveChild = (signal: NodeJS.Signals = 'SIGTERM') => {
  if (!activeChild) return;
  try {
    process.kill(-activeChild.pid, signal);
  } catch {
    activeChild.kill(signal);
  }
};
let builtOnce = false;

/**
 * The environment of a source-built CLI command: an empty temporary home, so the CLI finds no stored Stacktape login
 * and runs without an account, the developer's AWS profile files, and no inherited credentials or API key.
 */
const sourceCliEnvironment = (options: Options, invocationId: string, home: string): Environment => {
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
    // The dev runner builds the CLI once; later commands reuse that bundle.
    STP_DEV_REUSE_BUILD: builtOnce ? '1' : undefined
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  return env;
};

/** One source-built CLI command in agent mode; returns its duration, or its error code when it must fail. */
const runSourceCli = async (
  options: Options,
  args: string[],
  invocationId: string,
  home: string,
  { expectFailure = false }: { expectFailure?: boolean } = {}
) => {
  if (args[0] !== 'delete') assertNotCancelled();
  const startedAt = Date.now();
  const child = Bun.spawn({
    cmd: ['bun', 'run', 'scripts/dev.ts', ...args, '--agent'],
    cwd: CLI_DIRECTORY,
    env: sourceCliEnvironment(options, invocationId, home),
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
  builtOnce = true;
  await rm(join(CLI_DIRECTORY, '.stacktape', invocationId), { recursive: true, force: true });
  const result = stdout
    .split(/\r?\n/)
    .flatMap((line) => {
      try {
        const value: unknown = JSON.parse(line);
        return isRecord(value) && value.type === 'result' ? [value] : [];
      } catch {
        return [];
      }
    })
    .at(-1);
  if (expectFailure) {
    assert(exitCode !== 0 && result?.ok !== true, `CLI ${args[0]} was expected to fail but succeeded.`);
    return { seconds: Math.round((Date.now() - startedAt) / 100) / 10, code: String(result?.code) };
  }
  assert(
    exitCode === 0 && result?.ok === true,
    `CLI ${args[0]} failed (${exitCode}): ${String(result?.code)}: ${String(result?.message)}\n${stderr.trim().slice(-2000)}`
  );
  return { seconds: Math.round((Date.now() - startedAt) / 100) / 10, code: undefined };
};

const stackCommandArgs = (options: Options, command: 'deploy' | 'delete' | 'rollback', configPath: string) => [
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
  '--autoConfirmOperation'
];

const SERVER_SOURCE = `import { createServer } from 'node:http';

const server = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
  response.end('ok');
}).listen(Number(process.env.PORT) || 3000);

process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

const configSource = (owner: string, spot: Spot, stageType?: 'production') => `stackConfig:${
  stageType ? `\n  stageType: ${stageType}` : ''
}
  tags:
    - name: ${OWNER_TAG}
      value: '${owner}'
resources:
  ${SERVICE}:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/server.ts
      resources:
        cpu: 0.25
        memory: 512${spot === undefined ? '' : `\n        useSpotInstances: ${JSON.stringify(spot)}`}
      scaling:
        minInstances: ${INSTANCES}
        maxInstances: ${INSTANCES}
`;

const createProject = async (owner: string) => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-spot-canary-'));
  await mkdir(join(directory, 'src'), { recursive: true });
  await writeFile(join(directory, 'src', 'server.ts'), SERVER_SOURCE);
  await writeFile(join(directory, 'package.json'), `${JSON.stringify({ name: 'spot-canary', private: true })}\n`);
  await writeFile(join(directory, 'stacktape.yml'), configSource(owner, undefined));
  return directory;
};

const readStackResources = async (clients: Clients, stackName: string): Promise<StackResource[]> =>
  (await clients.cloudFormation.send(new DescribeStackResourcesCommand({ StackName: stackName }))).StackResources ?? [];

const isMissing = (error: unknown, names: string[]) =>
  error instanceof Error && (names.includes(error.name) || /not ?found|does not exist/i.test(error.message));

/** The deployment bucket and image repository the CLI creates for a new stack, named by the stack's hash. */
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

/** What the service runs on now: its launch type or strategy, and the capacity provider of each running task. */
const readCapacity = async (clients: Clients, serviceArn: string) => {
  const cluster = serviceArn.split('/')[1]!;
  const { services } = await clients.ecs.send(new DescribeServicesCommand({ cluster, services: [serviceArn] }));
  const service = services?.[0];
  const { taskArns = [] } = await clients.ecs.send(
    new ListTasksCommand({ cluster, serviceName: serviceArn, desiredStatus: 'RUNNING' })
  );
  const { tasks = [] } = taskArns.length
    ? await clients.ecs.send(new DescribeTasksCommand({ cluster, tasks: taskArns }))
    : { tasks: [] };
  return {
    status: service?.status,
    launchType: service?.launchType,
    strategy: service?.capacityProviderStrategy?.map(({ capacityProvider, base, weight }) => ({
      capacityProvider,
      base,
      weight
    })),
    tasks: tasks
      .filter(({ lastStatus }) => lastStatus === 'RUNNING')
      .map(({ capacityProviderName }) => capacityProviderName ?? 'FARGATE (launch type)')
      .sort()
  };
};

/**
 * Waits until the running tasks are exactly `expected`. CloudFormation can finish before old tasks stop: services use
 * early deployment success, which cleans up the old revision afterwards.
 */
const waitForTasks = async (clients: Clients, serviceArn: string, expected: string[]) => {
  const deadline = Date.now() + 8 * 60 * 1000;
  let capacity = await readCapacity(clients, serviceArn);
  while (
    JSON.stringify(capacity.tasks) !== JSON.stringify([...expected].sort()) &&
    Date.now() < deadline &&
    !run.cancelled
  ) {
    await sleep(10_000);
    capacity = await readCapacity(clients, serviceArn);
  }
  assert(
    JSON.stringify(capacity.tasks) === JSON.stringify([...expected].sort()),
    `Tasks run on ${JSON.stringify(capacity.tasks)}, not ${JSON.stringify(expected)}.`
  );
  return capacity;
};

/** Requests the service every second until stopped and counts failures per labelled window. */
const startProbe = (url: string) => {
  const windows: Record<string, { requests: number; failures: number; failureSamples: string[] }> = {};
  let label = 'idle';
  const control = { running: true };
  const loop = (async () => {
    while (control.running) {
      const startedAt = Date.now();
      const window = (windows[label] ??= { requests: 0, failures: 0, failureSamples: [] });
      window.requests += 1;
      try {
        const response = await fetch(`${url}?probe=${startedAt}`, { signal: AbortSignal.timeout(5000) });
        const body = await response.text();
        if (response.status !== 200 || body !== 'ok') {
          window.failures += 1;
          if (window.failureSamples.length < 5)
            window.failureSamples.push(`${new Date(startedAt).toISOString()} ${response.status}`);
        }
      } catch (error) {
        window.failures += 1;
        if (window.failureSamples.length < 5) {
          window.failureSamples.push(`${new Date(startedAt).toISOString()} ${String(error).slice(0, 120)}`);
        }
      }
      await sleep(Math.max(0, 1000 - (Date.now() - startedAt)));
    }
  })();
  return {
    windows,
    setWindow: (next: string) => {
      label = next;
    },
    stop: async () => {
      control.running = false;
      await loop;
    }
  };
};

/** Deletes the deployment bucket and image repository when `stacktape delete` left them; each must carry the owner tag. */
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
      assert(owner === options.owner, `Refusing to delete repository ${repositoryName}: its owner tag is ${owner}.`);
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
  const stack = await describeStack(clients.cloudFormation, stackName);
  const verification: Record<string, unknown> = {};
  if (stack) {
    assertOwned(stack, options, state);
    state.logGroupNames = (await readStackResources(clients, stackName))
      .filter(({ ResourceType }) => ResourceType === 'AWS::Logs::LogGroup')
      .map(({ PhysicalResourceId }) => PhysicalResourceId!);
    await writeState(options, state);
    const startedAt = Date.now();
    try {
      await runSourceCli(
        options,
        stackCommandArgs(options, 'delete', join(state.projectDirectory, 'stacktape.yml')),
        `spot-canary-delete-${Date.now()}`,
        home
      );
      verification.deletedBy = 'stacktape delete --autoConfirmOperation';
    } catch (cliError) {
      console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 400)}`);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 5, maxDelay: 20 },
      { StackName: stack.StackId }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
    verification.deleteSeconds = Math.round((Date.now() - startedAt) / 1000);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  verification.stack = 'absent';
  Object.assign(verification, await deleteOwnedArtifactStore(clients, options, state));
  for (const logGroupName of state.logGroupNames ?? []) {
    const { logGroups } = await clients.logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: logGroupName }));
    if (logGroups?.some((group) => group.logGroupName === logGroupName)) {
      await clients.logs.send(new DeleteLogGroupCommand({ logGroupName }));
    }
  }
  verification.logGroups = 'absent';
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

const main = async () => {
  const options = resolveOptions();
  const cleanupOnly = process.argv.includes('--cleanup-only');
  const clients = createClients(options);
  const stackName = `${options.projectName}-${STAGE}`;
  const home = await mkdtemp(join(tmpdir(), 'stp-spot-canary-home-'));
  const report: Record<string, unknown> = { stackName, startedAt: new Date().toISOString() };
  const writeReport = async () => {
    if (options.reportFile) await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`);
  };
  let deployAttempted = false;
  let bodyError: Error | undefined;
  let cleanupError: Error | undefined;
  let probe: ReturnType<typeof startProbe> | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    run.cancelled = true;
    stopActiveChild(signal);
  };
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
    const projectDirectory = await createProject(options.owner);
    const configPath = join(projectDirectory, 'stacktape.yml');
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      projectDirectory,
      ...artifactStoreNames({ accountId: options.expectedAccountId, region: options.region, stackName })
    };
    // The CLI creates these outside CloudFormation. They must not exist yet, so what cleanup finds was made by this run.
    assert(!(await bucketExists(clients, state.deploymentBucket!)), `Bucket ${state.deploymentBucket} already exists.`);
    assert(!(await findRepository(clients, state.repositoryName!)), `Repository ${state.repositoryName} exists.`);
    await writeState(options, state);
    const build = Bun.spawn({
      cmd: ['pnpm', '--filter', '@stacktape/cli', 'run', 'build:dev-artifacts'],
      cwd: CLI_DIRECTORY,
      stdout: 'pipe',
      stderr: 'pipe'
    });
    const [buildErr, buildExit] = await Promise.all([new Response(build.stderr).text(), build.exited]);
    assert(buildExit === 0, `Building the helper Lambdas failed: ${buildErr.slice(-1000)}`);

    // 1. On normal capacity.
    deployAttempted = true;
    const { seconds: firstSeconds } = await runSourceCli(
      options,
      stackCommandArgs(options, 'deploy', configPath),
      `spot-canary-1-${Date.now()}`,
      home
    );
    const deployedVersion = async () =>
      (await describeStack(clients.cloudFormation, stackName))?.Outputs?.find(
        ({ OutputKey }) => OutputKey === outputNames.deploymentVersion()
      )?.OutputValue;
    const onDemandVersion = await deployedVersion();
    assert(onDemandVersion, 'The stack has no deployment version output.');
    const stack = await describeStack(clients.cloudFormation, stackName);
    assert(stack, `${stackName} does not exist after the first deploy.`);
    assertOwned(stack, options);
    state.stackId = stack.StackId;
    await writeState(options, state);
    const resources = await readStackResources(clients, stackName);
    const physical = (logicalId: string) =>
      resources.find(({ LogicalResourceId }) => LogicalResourceId === logicalId)?.PhysicalResourceId;
    const serviceArn = physical(cfLogicalNames.ecsService(SERVICE, false));
    assert(serviceArn, 'The stack has no ECS service.');
    const apiId = resources.find(({ ResourceType }) => ResourceType === 'AWS::ApiGatewayV2::Api')?.PhysicalResourceId;
    assert(apiId, 'The stack has no HTTP API.');
    const url = `https://${apiId}.execute-api.${options.region}.amazonaws.com/`;
    const onDemand = await waitForTasks(clients, serviceArn, ['FARGATE (launch type)', 'FARGATE (launch type)']);
    assert(onDemand.launchType === 'FARGATE', `The new service uses launch type ${onDemand.launchType}.`);
    report.onDemand = { deploySeconds: firstSeconds, serviceArn, ...onDemand };
    await writeReport();

    probe = startProbe(url);
    // The API may need a few seconds after the deploy before every request reaches a running task.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const response = await fetch(url).catch(() => undefined);
      if (response?.status === 200) break;
      await sleep(2000);
    }
    probe.setWindow('baseline');
    await sleep(15_000);

    /** Runs one deploy or rollback while the probe counts its requests, then checks the service and its tasks. */
    const switchTo = async (
      label: string,
      spot: Spot,
      expectedTasks: string[],
      command: { name: 'deploy' } | { name: 'rollback'; targetVersion: string } = { name: 'deploy' }
    ) => {
      await writeFile(configPath, configSource(options.owner, spot));
      probe!.setWindow(label);
      const { seconds: deploySeconds } = await runSourceCli(
        options,
        [
          ...stackCommandArgs(options, command.name, configPath),
          ...(command.name === 'rollback' ? ['--targetVersion', command.targetVersion] : [])
        ],
        `spot-canary-${label}-${Date.now()}`,
        home
      );
      const capacity = await waitForTasks(clients, serviceArn, expectedTasks);
      await sleep(15_000);
      probe!.setWindow(`after-${label}`);
      const currentArn = physical(cfLogicalNames.ecsService(SERVICE, false));
      const deployedArn = (await readStackResources(clients, stackName)).find(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.ecsService(SERVICE, false)
      )?.PhysicalResourceId;
      const window = probe!.windows[label]!;
      report[label] = { deploySeconds, serviceArn: deployedArn, ...capacity, probe: window };
      await writeReport();
      assert(deployedArn === currentArn, `The service was replaced: ${deployedArn} is not ${currentArn}.`);
      assert(capacity.status === 'ACTIVE', `The service is ${capacity.status}.`);
      assert(
        window.failures <= FAILED_REQUESTS_TOLERANCE,
        `${window.failures} of ${window.requests} requests failed while switching to ${label}: ${window.failureSamples.join('; ')}`
      );
      return capacity;
    };

    // 2. Every instance on Spot.
    const spot = await switchTo('spot', true, ['FARGATE_SPOT', 'FARGATE_SPOT']);
    assert(
      !spot.launchType &&
        JSON.stringify(spot.strategy) === JSON.stringify([{ capacityProvider: 'FARGATE_SPOT', base: 0, weight: 1 }]),
      `The service runs with ${JSON.stringify(spot)}.`
    );
    const allSpotVersion = await deployedVersion();
    assert(allSpotVersion && allSpotVersion !== onDemandVersion, 'The Spot deploy published no new version.');
    const normalCapacityOnly = JSON.stringify([{ capacityProvider: 'FARGATE', base: 0, weight: 1 }]);
    // 3. Roll back to the release from before Spot.
    const rolledBack = await switchTo('rollback-to-before-spot', undefined, ['FARGATE', 'FARGATE'], {
      name: 'rollback',
      targetVersion: onDemandVersion
    });
    assert(
      !rolledBack.launchType && JSON.stringify(rolledBack.strategy) === normalCapacityOnly,
      `After the rollback the service runs with ${JSON.stringify(rolledBack)}.`
    );
    // 4. One instance on normal capacity, the other on Spot.
    await switchTo('spot-with-on-demand-base', { onDemandInstances: 1 }, ['FARGATE', 'FARGATE_SPOT']);
    // 5. Back to normal capacity: a strategy with FARGATE only, since going back to the launch type replaces a service.
    const back = await switchTo('on-demand-again', undefined, ['FARGATE', 'FARGATE']);
    assert(JSON.stringify(back.strategy) === normalCapacityOnly, `The service runs with ${JSON.stringify(back)}.`);
    // 6. On a stage marked production, a rollback to the all-Spot release must refuse before it changes anything.
    const versionBeforeRefusal = await deployedVersion();
    await writeFile(configPath, configSource(options.owner, undefined, 'production'));
    const refused = await runSourceCli(
      options,
      [...stackCommandArgs(options, 'rollback', configPath), '--targetVersion', allSpotVersion],
      `spot-canary-refused-rollback-${Date.now()}`,
      home,
      { expectFailure: true }
    );
    const afterRefusal = await readCapacity(clients, serviceArn);
    report['refused-rollback-on-production'] = { ...refused, version: await deployedVersion(), ...afterRefusal };
    await writeReport();
    assert(refused.code === 'ROLLBACK_SPOT_ON_PRODUCTION_STAGE', `The rollback failed with ${refused.code}.`);
    assert((await deployedVersion()) === versionBeforeRefusal, 'The refused rollback changed the stack.');
    assert(JSON.stringify(afterRefusal.tasks) === JSON.stringify(['FARGATE', 'FARGATE']), 'The tasks changed.');
    await probe.stop();
    report.probe = probe.windows;
    await writeReport();
  } catch (error) {
    bodyError = asError(error);
  } finally {
    await probe?.stop();
    if (probe) report.probe = probe.windows;
    if (deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, stackName, home);
      } catch (error) {
        cleanupError = asError(error);
      }
    }
    await rm(home, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();
    report.error = bodyError ? String(bodyError) : undefined;
    report.cleanupError = cleanupError ? String(cleanupError) : undefined;
    await writeReport();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  if (cleanupError) {
    console.error(
      `Cleanup did not finish. Run: ${Object.entries({
        DEPLOY: '1',
        EXPECTED_ACCOUNT_ID: options.expectedAccountId,
        PROFILE: options.profile,
        REGION: options.region,
        PROJECT_NAME: options.projectName,
        OWNER: options.owner,
        STATE_FILE: options.stateFile
      })
        .map(([name, value]) => `${PREFIX}${name}=${value}`)
        .join(' ')} pnpm --filter @stacktape/cli run test:real-aws-fargate-spot-canary -- --cleanup-only`
    );
  }
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  console.info(JSON.stringify(report, null, 2));
};

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
