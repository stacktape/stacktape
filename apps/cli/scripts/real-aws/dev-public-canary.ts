/**
 * Live canary of `stacktape dev --public` (scenario `dev-public-urls`). It runs the source CLI without a Stacktape
 * account (an empty home, AWS credentials from the profile) on `_test-stacks/dev-public`: a container web service
 * `api`, a function `caller` behind an HTTP API that calls `api` at `$ResourceParam('api', 'url')`, and a hosting
 * bucket `web` whose dev server gets that URL injected.
 *
 * 1. Without `--public`, the start fails before it deploys anything: the dev stack references the local `api`, and
 *    the error says to start with `--public api`.
 * 2. `dev --public api` creates the dev stack with the endpoint of `api`.
 * 3. `dev --public all` adds the endpoint of `web` (the added start time of one endpoint). The URLs are in the ready
 *    result and `/status`; a request to the public URL of `api` reaches the container, `caller` reaches `api` through
 *    it, and `web` got the public URL of `api` injected.
 * 4. `dev stop`: every public URL answers with the offline page at once.
 * 5. A start without `--public` keeps the endpoints, does not update the dev stack, warns that `caller` calls an
 *    address nobody serves, and the URLs answer with the offline page.
 * 6. `dev --public all` again: no update, the same URLs, serving.
 * 7. A second session of the stage, from a copy of the project, is refused at its start while the first serves the
 *    URLs, and holds nothing afterwards; with `--take-over` it takes the URLs and the first session stops.
 * 8. `stacktape delete` removes the dev stack, and AWS confirms that its functions, queues, tables, log groups,
 *    bucket and repositories are gone.
 *
 * Usage (see README.md):
 *   STP_AWS_DEV_PUBLIC_CANARY_DEPLOY=1 STP_AWS_DEV_PUBLIC_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_DEV_PUBLIC_CANARY_PROFILE=<name> STP_AWS_DEV_PUBLIC_CANARY_OWNER=<run id>
 *   STP_AWS_DEV_PUBLIC_CANARY_STATE_FILE=<absolute path> [STP_AWS_DEV_PUBLIC_CANARY_REPORT=<absolute path>]
 *   pnpm --filter @stacktape/cli run test:real-aws-dev-public-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  ListStackResourcesCommand,
  waitUntilStackDeleteComplete,
  type StackResourceSummary
} from '@aws-sdk/client-cloudformation';
import {
  CloudWatchLogsClient,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand
} from '@aws-sdk/client-cloudwatch-logs';
import { DescribeTableCommand, DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { DescribeRepositoriesCommand, ECRClient } from '@aws-sdk/client-ecr';
import { GetFunctionCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { GetQueueUrlCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDevPublicEndpoints } from '../../src/domain/tunnel/dev-endpoints';
import { LEASE_KEY } from '../../src/domain/tunnel/protocol';
import {
  assert,
  type CanaryOptions,
  CLI_DIRECTORY,
  cleanupCommand,
  describeStack,
  gone,
  isRecord,
  OWNER_TAG,
  resolveCanaryOptions,
  sleep
} from './source-cli-canary';

const PREFIX = 'STP_AWS_DEV_PUBLIC_CANARY_';
const SCRIPT = 'test:real-aws-dev-public-canary';
/** Never create anything here: the account also hosts production. */
const FORBIDDEN_ACCOUNT = '977946299200';
const STAGE = 'dev';
const FIXTURE = join(CLI_DIRECTORY, '_test-stacks', 'dev-public');
const COMMAND_TIMEOUT_MS = 20 * 60 * 1000;

type State = {
  accountId: string;
  region: string;
  owner: string;
  projectName: string;
  stage: string;
  stackName: string;
  workDirectory: string;
  startedAt: string;
  stackId?: string;
  /** What the dev stack owned, recorded before its deletion so that the cleanup can prove each one gone. */
  ownedResources?: { type: string; physicalId: string }[];
  cleanupVerifiedAt?: string;
};

const resolveOptions = () => resolveCanaryOptions(process.env, { prefix: PREFIX, projectPrefix: 'stp-dpub-' });

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    logs: new CloudWatchLogsClient(config),
    dynamo: new DynamoDBClient(config),
    ecr: new ECRClient(config),
    lambda: new LambdaClient(config),
    s3: new S3Client(config),
    sqs: new SQSClient(config),
    sts: new STSClient(config)
  };
};
type Clients = ReturnType<typeof createClients>;

const writeState = (options: CanaryOptions, state: State) =>
  writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

const readState = async (options: CanaryOptions): Promise<State> => {
  const state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
  assert(state.accountId === options.expectedAccountId, 'The state file belongs to another AWS account.');
  assert(state.owner === options.owner, 'The state file belongs to another run.');
  return state;
};

const verifyAccount = async (clients: Clients, options: CanaryOptions) => {
  const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
  assert(
    identity.Account !== FORBIDDEN_ACCOUNT,
    `Refusing to run in account ${FORBIDDEN_ACCOUNT}: it hosts production.`
  );
  assert(
    identity.Account === options.expectedAccountId,
    `The profile ${options.profile} is account ${identity.Account}, not the expected ${options.expectedAccountId}.`
  );
  assert((await clients.sts.config.region()) === options.region, `The AWS client region is not ${options.region}.`);
};

// ---------------------------------------------------------------------------------------------------------------------
// The source CLI, without the Console
// ---------------------------------------------------------------------------------------------------------------------

type CliRecord = Record<string, unknown> & {
  type?: string;
  eventType?: string;
  status?: string;
  message?: string;
  ok?: boolean;
  code?: string;
  data?: Record<string, any>;
  receivedAt: number;
};

const homeOf = (state: State) => join(state.workDirectory, 'home');
const projectOf = (state: State) => join(state.workDirectory, 'project');
/** A copy of the project: a session there is another developer's session of the same stage. */
const secondProjectOf = (state: State) => join(state.workDirectory, 'project2');

const cliEnvironment = (options: CanaryOptions, state: State) => {
  const developerHome = process.env.HOME ?? homedir();
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: homeOf(state),
    USERPROFILE: homeOf(state),
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials'),
    AWS_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    STP_DISABLE_TELEMETRY: '1',
    // A developer's `apps/cli/.env.local` may hold an API key; dev mode must work without one.
    SKIP_LOADING_ENV: '1',
    // The first command builds the CLI from this checkout; the others reuse that build, so start times leave the build
    // out. A build left from another checkout would run other code.
    ...(cliBuilt ? { STP_DEV_REUSE_BUILD: '1' } : {})
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  return env;
};

const stackArgs = (options: CanaryOptions, state: State, project = projectOf(state)) => [
  '--currentWorkingDirectory',
  project,
  '--configPath',
  'stacktape.yml',
  '--projectName',
  options.projectName,
  '--stage',
  state.stage,
  '--region',
  options.region,
  '--profile',
  options.profile
];

const activeChildren = new Set<ReturnType<typeof Bun.spawn>>();
let cliBuilt = false;

/** One source-built CLI command in agent mode, with every JSON line and when it arrived. */
const runCli = async (options: CanaryOptions, state: State, args: string[]) => {
  const startedAt = Date.now();
  const child = Bun.spawn({
    cmd: ['bun', join(CLI_DIRECTORY, 'scripts', 'dev.ts'), ...args, '--agent'],
    cwd: CLI_DIRECTORY,
    env: cliEnvironment(options, state),
    stdout: 'pipe',
    stderr: 'pipe'
  });
  activeChildren.add(child);
  const timer = setTimeout(() => child.kill('SIGKILL'), COMMAND_TIMEOUT_MS);
  const records: CliRecord[] = [];
  const read = async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('{')) {
          try {
            const value: unknown = JSON.parse(line);
            if (isRecord(value)) records.push({ ...value, receivedAt: Date.now() } as CliRecord);
          } catch {}
        }
        newline = buffer.indexOf('\n');
      }
    }
  };
  const [, stderr, exitCode] = await Promise.all([read(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  activeChildren.delete(child);
  cliBuilt = true;
  const result = records.find(({ type }) => type === 'result');
  return { exitCode, records, result, stderr, startedAt, durationMs: Date.now() - startedAt };
};
type CliRun = Awaited<ReturnType<typeof runCli>>;

const expectOk = (run: CliRun, what: string) => {
  assert(
    run.exitCode === 0 && run.result?.ok === true,
    `${what} failed (${run.exitCode}): ${String(run.result?.code)}: ${String(run.result?.message)}\n${run.stderr.trim().slice(-1500)}`
  );
  return run;
};

/** How long the dev stack deployment of a start took, or `undefined` when the start did not deploy it. */
const devStackDeployMs = (run: CliRun) => {
  const events = run.records.filter(
    ({ type, eventType, key }) => type === 'event' && eventType === 'DEV_STACK' && !key
  );
  const started = events.find(({ status }) => status === 'started');
  const completed = events.find(({ status }) => status === 'completed');
  return started && completed ? completed.receivedAt - started.receivedAt : undefined;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

type ReadyWorkload = { name: string; type: string; url?: string; publicUrl?: string };
type Ready = { port: number; tokenFile?: string; logFile?: string; workloads: ReadyWorkload[]; notices?: string[] };

const startDev = async (options: CanaryOptions, state: State, extraArgs: string[], project = projectOf(state)) => {
  const agentPort = await freePort();
  const run = await runCli(options, state, [
    'dev',
    ...stackArgs(options, state, project),
    '--resources',
    'all',
    '--agentPort',
    String(agentPort),
    '--autoConfirmOperation',
    ...extraArgs
  ]);
  const ready = (run.result?.ok === true && isRecord(run.result.data) && run.result.data.result) as Ready | undefined;
  return { run, ready: ready || undefined, agentPort };
};

const stopDev = async (options: CanaryOptions, state: State, agentPort: number) =>
  expectOk(await runCli(options, state, ['dev:stop', '--agentPort', String(agentPort)]), 'dev stop');

const agentRequest = async (ready: Ready, path: string) => {
  assert(ready.tokenFile, 'The agent reported no token file.');
  const token = (await readFile(ready.tokenFile, 'utf8')).trim();
  const response = await fetch(`http://127.0.0.1:${ready.port}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000)
  });
  return (await response.json()) as { ok: boolean; data?: Record<string, any> };
};

/** GET with retries while the answer is not `expectedStatus`: an address is served a moment after the session starts. */
const fetchUntil = async (url: string, expectedStatus: number, timeoutMs = 60_000) => {
  const startedAt = Date.now();
  let last = '';
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      const body = await response.text();
      if (response.status === expectedStatus) return { body, ms: Date.now() - startedAt };
      last = `${response.status} ${body.slice(0, 200)}`;
    } catch (error) {
      last = String(error);
    }
    await sleep(1_000);
  }
  throw new Error(`${url} did not answer ${expectedStatus} within ${timeoutMs / 1000} s; last: ${last}`);
};

/** The label of the session that holds each endpoint's lease (its user, machine and project directory), if any. */
const leaseHolders = async (clients: Clients, state: State) => {
  const endpoints = readDevPublicEndpoints(await stackOutputs(clients, state));
  return Object.fromEntries(
    await Promise.all(
      [...endpoints.values()].map(async ({ resourceName, tableName }) => {
        const { Item } = await clients.dynamo.send(
          new GetItemCommand({ TableName: tableName, Key: { pk: { S: LEASE_KEY } }, ConsistentRead: true })
        );
        const live = Item && Number(Item.exp?.N) > Date.now();
        return [resourceName, live ? Item.label?.S : undefined] as const;
      })
    )
  );
};

const agentResponds = (port: number) =>
  fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) }).then(
    () => true,
    () => false
  );

/** Whether each endpoint's lease is held, read consistently: a stopped session must have released it. */
const readLeases = async (clients: Clients, state: State) => {
  const endpoints = readDevPublicEndpoints(await stackOutputs(clients, state));
  return Object.fromEntries(
    await Promise.all(
      [...endpoints.values()].map(async ({ resourceName, tableName }) => {
        const { Item } = await clients.dynamo.send(
          new GetItemCommand({ TableName: tableName, Key: { pk: { S: LEASE_KEY } }, ConsistentRead: true })
        );
        return [resourceName, Item ? `held, expires in ${Number(Item.exp?.N) - Date.now()} ms` : 'released'] as const;
      })
    )
  );
};

const stackOutputs = async (clients: Clients, state: State) => {
  const stack = await describeStack(clients.cloudFormation, state.stackName);
  assert(stack, `${state.stackName} does not exist.`);
  return Object.fromEntries((stack.Outputs ?? []).map(({ OutputKey, OutputValue }) => [OutputKey!, OutputValue]));
};

const gatewayUrl = async (clients: Clients, state: State) => {
  const outputs = await stackOutputs(clients, state);
  // The stack info map, in the `StpStackInfoMap` output, holds the URL of `gateway`.
  const info = JSON.parse(outputs.StpStackInfoMap ?? '{}') as {
    resources?: Record<string, { referencableParams?: Record<string, { value?: string }> }>;
  };
  const url = info.resources?.gateway?.referencableParams?.url?.value;
  assert(url?.startsWith('https://'), `The dev stack has no URL of gateway: ${url}`);
  return url.replace(/\/+$/, '');
};

/** What `caller` got back from `api`, through the HTTP API. */
const callThroughLambda = async (clients: Clients, state: State, expectedStatus: number, timeoutMs = 90_000) => {
  const url = `${await gatewayUrl(clients, state)}/call`;
  const startedAt = Date.now();
  let last = '';
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(40_000) });
      const text = await response.text();
      if (response.status === 200) {
        const body = JSON.parse(text) as { apiUrl: string; status: number; body: string };
        if (body.status === expectedStatus) return body;
      }
      last = `${response.status} ${text.slice(0, 300)}`;
    } catch (error) {
      last = `${String(error)} ${String((error as { cause?: unknown }).cause ?? '')}`;
    }
    await sleep(2_000);
  }
  throw new Error(
    `caller did not get ${expectedStatus} from api within ${timeoutMs / 1000} s; last: ${last}; ${await describeCaller(clients, state, startedAt)}`
  );
};

/** The environment and recent log lines of `caller`, for a failed check. */
const describeCaller = async (clients: Clients, state: State, since: number) => {
  const functionName = `${state.stackName}-caller`;
  const fn = await clients.lambda
    .send(new GetFunctionCommand({ FunctionName: functionName }))
    .then((result) => JSON.stringify(result.Configuration?.Environment?.Variables ?? {}))
    .catch((error: unknown) => String(error));
  const logs = await clients.logs
    .send(new FilterLogEventsCommand({ logGroupName: `/aws/lambda/${functionName}`, startTime: since - 60_000 }))
    .then((result) =>
      (result.events ?? [])
        .map(({ message }) => message?.trim())
        .join(' | ')
        .slice(-2_000)
    )
    .catch((error: unknown) => String(error));
  return `caller environment ${fn}; caller logs: ${logs || 'none'}`;
};

// ---------------------------------------------------------------------------------------------------------------------
// The journey
// ---------------------------------------------------------------------------------------------------------------------

type Step = { step: string; ok: boolean; ms: number; detail?: unknown; error?: string };

const runJourney = async ({
  options,
  clients,
  state,
  steps
}: {
  options: CanaryOptions;
  clients: Clients;
  state: State;
  steps: Step[];
}) => {
  const step = async <Result>(name: string, run: () => Promise<Result>) => {
    const startedAt = Date.now();
    try {
      const detail = await run();
      steps.push({ step: name, ok: true, ms: Date.now() - startedAt, detail });
      console.info(`✓ ${name} (${Date.now() - startedAt} ms)${detail ? ` ${JSON.stringify(detail)}` : ''}`);
      return detail;
    } catch (error) {
      steps.push({ step: name, ok: false, ms: Date.now() - startedAt, error: String(error) });
      console.error(`✗ ${name}: ${String(error)}`);
      throw error;
    }
  };
  let agentPort: number | undefined;
  let sessionLogFile: string | undefined;
  const stopRunning = async () => {
    if (agentPort === undefined) return;
    const port = agentPort;
    agentPort = undefined;
    await stopDev(options, state, port);
  };

  try {
    await step('without --public, the reference of the dev stack to api fails and names --public', async () => {
      const { run } = await startDev(options, state, []);
      assert(run.result?.ok === false, 'The start succeeded.');
      assert(
        run.result.code === 'DEV_LOCAL_RESOURCE_REFERENCED',
        `Code ${String(run.result.code)}: ${String(run.result.message)}`
      );
      const text = JSON.stringify(run.result);
      assert(text.includes('--public api'), `The error does not say to use --public api: ${text.slice(0, 800)}`);
      assert(!(await describeStack(clients.cloudFormation, state.stackName)), 'The failed start created the stack.');
      return { code: run.result.code, ms: run.durationMs };
    });

    const first = await step('dev --public api creates the dev stack with the endpoint of api', async () => {
      const started = await startDev(options, state, ['--public', 'api']);
      expectOk(started.run, 'dev --public api');
      agentPort = started.agentPort;
      const stack = await describeStack(clients.cloudFormation, state.stackName);
      state.stackId = stack?.StackId;
      await writeState(options, state);
      const api = started.ready?.workloads.find(({ name }) => name === 'api');
      assert(api?.publicUrl, `api has no public URL: ${JSON.stringify(started.ready?.workloads)}`);
      await fetchUntil(`${api.publicUrl}/ping`, 200);
      return {
        startMs: started.run.durationMs,
        devStackDeployMs: devStackDeployMs(started.run),
        apiUrl: api.publicUrl
      };
    });
    await stopRunning();

    const urls = await step('dev --public all adds the endpoint of web and reports both URLs', async () => {
      const started = await startDev(options, state, ['--public', 'all']);
      expectOk(started.run, 'dev --public all');
      agentPort = started.agentPort;
      const ready = started.ready!;
      const byName = Object.fromEntries(ready.workloads.map((workload) => [workload.name, workload]));
      assert(byName.api?.publicUrl === first.apiUrl, `The URL of api changed: ${byName.api?.publicUrl}`);
      assert(byName.web?.publicUrl, 'web has no public URL.');
      const status = await agentRequest(ready, '/status');
      assert(
        status.data?.publicUrls?.api === first.apiUrl && status.data.publicUrls.web === byName.web.publicUrl,
        `/status publicUrls: ${JSON.stringify(status.data?.publicUrls)}`
      );
      const verbose = await agentRequest(ready, '/status?verbose=true');
      const verboseApi = (verbose.data?.workloads as ReadyWorkload[]).find(({ name }) => name === 'api');
      assert(verboseApi?.publicUrl === first.apiUrl, `verbose /status: ${JSON.stringify(verboseApi)}`);
      const startup = started.run.records.filter(
        ({ type, eventType, message }) =>
          type === 'event' && eventType === 'DEV_WORKLOAD' && String(message).includes(byName.web!.publicUrl!)
      );
      assert(startup.length, 'No startup event names the public URL of web.');
      const notice = (ready.notices ?? []).find((text) => text.startsWith('Public URLs:'));
      assert(notice?.includes('Anyone who has an address'), `The start line: ${JSON.stringify(ready.notices)}`);
      sessionLogFile = ready.logFile;
      return {
        api: first.apiUrl,
        web: byName.web.publicUrl,
        startMs: started.run.durationMs,
        // The update that added one endpoint.
        addedEndpointDeployMs: devStackDeployMs(started.run)
      };
    });

    await step('a request to the public URL of api reaches the container', async () => {
      const { body, ms } = await fetchUntil(`${urls.api}/hello?x=1`, 200);
      const answer = JSON.parse(body) as { service: string; path: string; host: string; forwardedHost: string };
      assert(answer.service === 'api' && answer.path === '/hello?x=1', body);
      assert(answer.host.startsWith('localhost:'), `The container saw host ${answer.host}.`);
      assert(answer.forwardedHost === new URL(urls.api).host, `x-forwarded-host ${answer.forwardedHost}.`);
      return { firstAnswerMs: ms };
    });

    await step('the deployed caller reaches api at its public URL', async () => {
      const reply = await callThroughLambda(clients, state, 200);
      assert(reply.apiUrl === urls.api, `caller got API_URL ${reply.apiUrl}.`);
      assert(reply.body.includes('"service":"api"') && reply.body.includes('/from-lambda'), reply.body);
      return { apiUrl: reply.apiUrl };
    });

    await step('web got the public URL of api injected and serves it publicly', async () => {
      const { body } = await fetchUntil(`${urls.web}/config`, 200);
      assert((JSON.parse(body) as { apiUrl: string }).apiUrl === urls.api, `web /config: ${body}`);
      const page = await fetchUntil(urls.web, 200);
      assert(page.body.includes(`${urls.api}/from-page`), 'The page does not call the public URL of api.');
      const envFile = await readFile(join(projectOf(state), '.env.local'), 'utf8').catch(() => '');
      assert(envFile.includes(`API_URL=${urls.api}`), '.env.local does not hold the public URL of api.');
      return undefined;
    });

    await step('dev stop takes every public URL offline at once', async () => {
      const stoppedAt = Date.now();
      await stopRunning();
      const stopMs = Date.now() - stoppedAt;
      const leasesAfterStop = await readLeases(clients, state);
      const publicUrlLog = sessionLogFile
        ? (await readFile(sessionLogFile, 'utf8').catch(() => ''))
            .split('\n')
            .filter((line) => /public|lease|cleanup/i.test(line))
            .slice(-15)
            .map((line) => line.slice(0, 300))
        : [];
      console.info(JSON.stringify({ leasesAfterStop, publicUrlLog }));
      const api = await fetchUntil(`${urls.api}/ping`, 503, 30_000);
      const web = await fetchUntil(urls.web, 503, 30_000);
      assert(api.body.includes('offline'), 'api does not answer with the offline page.');
      const reply = await callThroughLambda(clients, state, 503, 60_000);
      assert(
        Object.values(leasesAfterStop).every((lease) => lease === 'released'),
        `dev stop left a lease: ${JSON.stringify(leasesAfterStop)}`
      );
      return {
        stopMs,
        leasesAfterStop,
        apiOfflineAfterStopMs: api.ms,
        webOfflineAfterStopMs: web.ms,
        callerGets: reply.status
      };
    });

    await step('a start without --public keeps the endpoints, updates nothing and warns about caller', async () => {
      const before = readDevPublicEndpoints(await stackOutputs(clients, state));
      const started = await startDev(options, state, []);
      expectOk(started.run, 'dev without --public');
      agentPort = started.agentPort;
      assert(devStackDeployMs(started.run) === undefined, 'The start updated the dev stack.');
      const after = readDevPublicEndpoints(await stackOutputs(clients, state));
      assert(
        after.get('api')?.url === urls.api && after.get('web')?.url === urls.web && after.size === before.size,
        `The endpoints changed: ${JSON.stringify([...after.values()].map(({ url }) => url))}`
      );
      const ready = started.ready!;
      assert(!ready.workloads.some(({ publicUrl }) => publicUrl), 'A workload reports a public URL.');
      const status = await agentRequest(ready, '/status');
      assert(!status.data?.publicUrls, `/status has publicUrls: ${JSON.stringify(status.data?.publicUrls)}`);
      const warning = (ready.notices ?? []).find((text) => text.includes('caller') && text.includes('offline page'));
      assert(warning?.includes('--public api'), `No warning about caller: ${JSON.stringify(ready.notices)}`);
      await fetchUntil(`${urls.api}/ping`, 503, 30_000);
      await callThroughLambda(clients, state, 503, 60_000);
      return { startMs: started.run.durationMs, warning };
    });
    await stopRunning();

    await step('dev --public all again serves the same URLs without an update', async () => {
      const started = await startDev(options, state, ['--public', 'all']);
      expectOk(started.run, 'dev --public all (again)');
      agentPort = started.agentPort;
      assert(devStackDeployMs(started.run) === undefined, 'The start updated the dev stack.');
      const byName = Object.fromEntries(started.ready!.workloads.map((workload) => [workload.name, workload]));
      assert(byName.api?.publicUrl === urls.api && byName.web?.publicUrl === urls.web, 'The URLs changed.');
      const api = await fetchUntil(`${urls.api}/ping`, 200);
      await fetchUntil(`${urls.web}/config`, 200);
      await callThroughLambda(clients, state, 200);
      return { startMs: started.run.durationMs, apiServingAfterReadyMs: api.ms };
    });

    // A label ends with the session's project directory.
    const heldFrom = (holders: Record<string, string | undefined>, project: string) =>
      Object.values(holders).length > 0 && Object.values(holders).every((label) => label?.endsWith(`${project})`));

    await step('a second session of the stage is refused at its start and holds nothing', async () => {
      await cp(projectOf(state), secondProjectOf(state), {
        recursive: true,
        filter: (source) => !source.split(/[\\/]/).includes('.stacktape')
      });
      const second = await startDev(options, state, ['--public', 'all'], secondProjectOf(state));
      assert(second.run.result?.ok !== true, 'The second session started.');
      const code = String(second.run.result?.code);
      assert(code === 'DEV_PUBLIC_URL_IN_USE', `The second session failed with ${code}: ${second.run.result?.message}`);
      const message = String(second.run.result?.message);
      assert(message.includes(`${projectOf(state)})`), `The refusal does not name the first session: ${message}`);
      const holders = await leaseHolders(clients, state);
      assert(heldFrom(holders, projectOf(state)), `Leases after the refusal: ${JSON.stringify(holders)}`);
      assert(!(await agentResponds(second.agentPort)), 'The refused session left its agent running.');
      await fetchUntil(`${urls.api}/ping`, 200);
      return { refusedAfterMs: second.run.durationMs, code };
    });

    await step('--take-over moves the public URLs to the second session, and the first one stops', async () => {
      const firstAgentPort = agentPort!;
      const second = await startDev(options, state, ['--public', 'all', '--take-over'], secondProjectOf(state));
      expectOk(second.run, 'dev --public all --take-over');
      agentPort = second.agentPort;
      const startedAt = Date.now();
      while ((await agentResponds(firstAgentPort)) && Date.now() - startedAt < 90_000) await sleep(1_000);
      assert(!(await agentResponds(firstAgentPort)), 'The first session still runs 90 s after the take-over.');
      const firstStoppedMs = Date.now() - startedAt;
      const holders = await leaseHolders(clients, state);
      assert(heldFrom(holders, secondProjectOf(state)), `Leases after the take-over: ${JSON.stringify(holders)}`);
      await fetchUntil(`${urls.api}/ping`, 200);
      await callThroughLambda(clients, state, 200);
      return { takeOverStartMs: second.run.durationMs, firstStoppedAfterMs: firstStoppedMs };
    });
  } finally {
    await stopRunning().catch((error: unknown) => console.error(`dev stop failed: ${String(error)}`));
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------------------------------------------------

const listStackResources = async (clients: Clients, stackName: string) => {
  const resources: StackResourceSummary[] = [];
  let NextToken: string | undefined;
  do {
    const page = await clients.cloudFormation.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
    resources.push(...(page.StackResourceSummaries ?? []));
    NextToken = page.NextToken;
  } while (NextToken);
  return resources;
};

const VERIFIED_TYPES = new Set([
  'AWS::Lambda::Function',
  'AWS::SQS::Queue',
  'AWS::DynamoDB::Table',
  'AWS::Logs::LogGroup',
  'AWS::S3::Bucket',
  'AWS::ECR::Repository'
]);

const verifyGone = async (clients: Clients, resource: { type: string; physicalId: string }) => {
  assert(await isGone(clients, resource), `${resource.type} ${resource.physicalId} still exists.`);
};

const isGone = async (clients: Clients, { type, physicalId }: { type: string; physicalId: string }) => {
  if (type === 'AWS::Lambda::Function') {
    return gone(
      () => clients.lambda.send(new GetFunctionCommand({ FunctionName: physicalId })),
      ['ResourceNotFoundException']
    );
  }
  if (type === 'AWS::SQS::Queue') {
    const name = physicalId.split('/').at(-1)!;
    return gone(
      () => clients.sqs.send(new GetQueueUrlCommand({ QueueName: name })),
      ['QueueDoesNotExist', 'AWS.SimpleQueueService.NonExistentQueue']
    );
  }
  if (type === 'AWS::DynamoDB::Table') {
    return gone(
      () => clients.dynamo.send(new DescribeTableCommand({ TableName: physicalId })),
      ['ResourceNotFoundException']
    );
  }
  if (type === 'AWS::S3::Bucket') {
    return gone(() => clients.s3.send(new HeadBucketCommand({ Bucket: physicalId })), ['NotFound', 'NoSuchBucket']);
  }
  if (type === 'AWS::ECR::Repository') {
    return gone(
      () => clients.ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [physicalId] })),
      ['RepositoryNotFoundException']
    );
  }
  if (type === 'AWS::Logs::LogGroup') {
    const groups = await clients.logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: physicalId }));
    return !groups.logGroups?.some(({ logGroupName }) => logGroupName === physicalId);
  }
  return true;
};

const cleanup = async (clients: Clients, options: CanaryOptions) => {
  const state = await readState(options);
  for (const child of activeChildren) child.kill('SIGKILL');
  const stack = await describeStack(clients.cloudFormation, state.stackName);
  const verification: Record<string, unknown> = {};
  if (stack) {
    const owner = stack.Tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(owner === state.owner, `Refusing to delete ${state.stackName}: its owner tag is ${owner ?? 'missing'}.`);
    assert(!state.stackId || state.stackId === stack.StackId, `Refusing to delete ${state.stackName}: its id changed.`);
    state.stackId = stack.StackId;
    state.ownedResources = (await listStackResources(clients, state.stackName))
      .filter(({ ResourceType, PhysicalResourceId }) => VERIFIED_TYPES.has(ResourceType!) && PhysicalResourceId)
      .map(({ ResourceType, PhysicalResourceId }) => ({ type: ResourceType!, physicalId: PhysicalResourceId! }));
    await writeState(options, state);
    const deletedAt = Date.now();
    const run = await runCli(options, state, ['delete', ...stackArgs(options, state), '--autoConfirmOperation']);
    if (run.exitCode === 0 && run.result?.ok === true) verification.deletedBy = 'stacktape delete';
    else {
      verification.cliDeleteError = `${String(run.result?.code)}: ${String(run.result?.message)}`.slice(0, 600);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId! }
    );
    assert(
      waited.state === 'SUCCESS',
      `CloudFormation did not confirm deletion of ${state.stackName}: ${waited.state}.`
    );
    verification.deleteMs = Date.now() - deletedAt;
  }
  assert(!(await describeStack(clients.cloudFormation, state.stackName)), `${state.stackName} still exists.`);
  // The functions may write their log groups once more while they are deleted; Lambda's own log groups are verified
  // with the rest.
  const owned = state.ownedResources ?? [];
  const functions = owned.filter(({ type }) => type === 'AWS::Lambda::Function').map(({ physicalId }) => physicalId);
  const toVerify = [
    ...owned,
    ...functions.map((name) => ({ type: 'AWS::Logs::LogGroup', physicalId: `/aws/lambda/${name}` }))
  ];
  for (const resource of toVerify) await verifyGone(clients, resource);
  const counts = new Map<string, number>();
  for (const { type } of toVerify) counts.set(type, (counts.get(type) ?? 0) + 1);
  verification.verifiedGone = [...counts].map(([type, count]) => `${count} ${type}`);
  await rm(state.workDirectory, { recursive: true, force: true });
  await writeState(options, { ...state, cleanupVerifiedAt: new Date().toISOString() });
  return verification;
};

// ---------------------------------------------------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------------------------------------------------

export const runDevPublicCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const steps: Step[] = [];
  const report: Record<string, unknown> = {
    projectName: options.projectName,
    region: options.region,
    startedAt: new Date().toISOString(),
    steps
  };
  let bodyError: unknown;
  let cleanupError: unknown;
  let created = false;
  const signalHandler = () => {
    for (const child of activeChildren) child.kill('SIGKILL');
  };
  process.once('SIGINT', signalHandler);
  process.once('SIGTERM', signalHandler);
  try {
    await verifyAccount(clients, options);
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options);
      return report;
    }
    const stackName = `${options.projectName}-${STAGE}`;
    assert(
      !(await describeStack(clients.cloudFormation, stackName)),
      `${stackName} already exists; choose a new project.`
    );
    const workDirectory = join(tmpdir(), `stacktape-dev-public-canary-${options.projectName}`);
    await rm(workDirectory, { recursive: true, force: true });
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      owner: options.owner,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      workDirectory,
      startedAt: new Date().toISOString()
    };
    // Recovery state before anything is created.
    await writeState(options, state);
    created = true;
    await mkdir(homeOf(state), { recursive: true });
    await cp(FIXTURE, projectOf(state), { recursive: true });
    const configPath = join(projectOf(state), 'stacktape.yml');
    const config = await readFile(configPath, 'utf8');
    await writeFile(configPath, config.replace(/value: local$/m, `value: ${options.owner}`));
    await runJourney({ options, clients, state, steps });
  } catch (error) {
    bodyError = error;
  } finally {
    if (!cleanupOnly && created) {
      try {
        report.cleanup = await cleanup(clients, options);
      } catch (error) {
        cleanupError = error;
        report.cleanup = { failed: String(error), recoveryCommand: cleanupCommand(options, PREFIX, SCRIPT) };
      }
    }
    process.off('SIGINT', signalHandler);
    process.off('SIGTERM', signalHandler);
    report.result = bodyError || cleanupError ? 'failed' : 'passed';
    report.finishedAt = new Date().toISOString();
    if (options.reportFile) await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (cleanupError) {
    console.error(
      `Cleanup did not finish. Keep ${options.stateFile} and run:\n${cleanupCommand(options, PREFIX, SCRIPT)}`
    );
  }
  if (bodyError && cleanupError)
    throw new AggregateError([bodyError, cleanupError], 'The canary and its cleanup failed.');
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  return report;
};

if (import.meta.main) {
  runDevPublicCanary({ cleanupOnly: process.argv.includes('--cleanup-only') })
    .then((report) =>
      console.info(`Dev public URL canary ${String(report.result)}.\n${JSON.stringify(report, null, 2)}`)
    )
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
