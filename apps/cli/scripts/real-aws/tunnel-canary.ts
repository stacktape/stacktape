/**
 * Live canary of `stacktape tunnel` (scenario `tunnel-public-endpoint`). It runs the source CLI without a Stacktape
 * account (an empty home, AWS credentials from the profile) against a small local server and measures what the
 * feature promises:
 *
 * 1. the first run creates the endpoint; later runs connect in seconds, and the address never changes;
 * 2. latency against a trivial handler (p50, p95) and against the offline page, a 5 MB response, a server-sent-events
 *    response that must arrive event by event, and 100 concurrent requests;
 * 3. Ctrl+C takes the tunnel offline at once; a killed session's lease ends within about 45 s;
 * 4. a second session is refused and names the holder; `--take-over` moves the tunnel and stops the first session;
 * 5. `STACKTAPE_TUNNEL_PASSWORD` refuses requests without the password;
 * 6. an endpoint created by an older CLI (an older contract version and ingress code) is updated in place: same URL,
 *    same function URL resource, new code;
 * 7. the AWS requests of 1,000 requests, from CloudWatch, priced per million requests;
 * 8. `stacktape tunnel delete` removes the stack, and AWS confirms that the function, log group, queue and table are
 *    gone.
 *
 * Usage (see README.md):
 *   STP_AWS_TUNNEL_CANARY_DEPLOY=1 STP_AWS_TUNNEL_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_TUNNEL_CANARY_PROFILE=<name> STP_AWS_TUNNEL_CANARY_OWNER=<run id>
 *   STP_AWS_TUNNEL_CANARY_STATE_FILE=<absolute path> [STP_AWS_TUNNEL_CANARY_REPORT=<absolute path>]
 *   pnpm --filter @stacktape/cli run test:real-aws-tunnel-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStackResourceCommand,
  GetTemplateCommand,
  UpdateStackCommand,
  waitUntilStackDeleteComplete,
  waitUntilStackUpdateComplete
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetFunctionCommand, GetFunctionUrlConfigCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetQueueUrlCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { getTunnelFunctionName, getTunnelStackName } from '@stacktape/naming/shared-stacks';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { TUNNEL_INGRESS_SOURCE } from '../../src/domain/tunnel/ingress-source';
import { TUNNEL_CONTRACT_VERSION } from '../../src/domain/tunnel/template';
import {
  assert,
  type CanaryOptions,
  CLI_DIRECTORY,
  cleanupCommand,
  describeStack,
  gone,
  resolveCanaryOptions,
  sleep
} from './source-cli-canary';

const PREFIX = 'STP_AWS_TUNNEL_CANARY_';
const SCRIPT = 'test:real-aws-tunnel-canary';
/** Never create anything here: the account also hosts production. */
const FORBIDDEN_ACCOUNT = '977946299200';
/** eu-west-1 list prices from the AWS Price List API, December 2026: Lambda arm64, SQS standard, DynamoDB on demand. */
const PRICES = {
  lambdaRequest: 0.2 / 1e6,
  lambdaGbSecondArm: 0.0000133334,
  sqsRequest: 0.4 / 1e6,
  dynamoWriteUnit: 0.705 / 1e6,
  dynamoReadUnit: 0.1415 / 1e6
};

type State = {
  accountId: string;
  region: string;
  owner: string;
  tunnelName: string;
  stackName: string;
  functionName: string;
  startedAt: string;
  stackId?: string;
  tableName?: string;
  cleanupVerifiedAt?: string;
};

const resolveOptions = () => resolveCanaryOptions(process.env, { prefix: PREFIX, projectPrefix: 'stp-tun-' });

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    logs: new CloudWatchLogsClient(config),
    dynamo: new DynamoDBClient(config),
    lambda: new LambdaClient(config),
    sqs: new SQSClient(config),
    sts: new STSClient(config)
  };
};
type Clients = ReturnType<typeof createClients>;

const writeState = (options: CanaryOptions, state: State) =>
  writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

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
  return identity.Account;
};

// ---------------------------------------------------------------------------------------------------------------------
// The source CLI, without the Console
// ---------------------------------------------------------------------------------------------------------------------

type CliRecord = {
  ts?: string;
  type?: string;
  message?: string;
  code?: string;
  ok?: boolean;
  eventType?: string;
  status?: string;
};

const cliEnvironment = (options: CanaryOptions, home: string, extra: Record<string, string> = {}) => {
  const developerHome = process.env.HOME ?? homedir();
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials'),
    AWS_PROFILE: options.profile,
    STP_DISABLE_TELEMETRY: '1',
    // A developer's `apps/cli/.env.local` may hold an API key; the tunnel must work without one.
    SKIP_LOADING_ENV: '1',
    STP_DEV_REUSE_BUILD: '1',
    ...extra
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  return env;
};

/** A running `stacktape … --agent` process and its JSON lines. */
/** The JSON event a log record carries in its message, if it carries one. */
const logEventOf = (record: CliRecord) => {
  if (record.type !== 'log' || !record.message?.startsWith('{')) return undefined;
  try {
    return JSON.parse(record.message);
  } catch {
    // A log message that is not JSON is kept without an event.
    return undefined;
  }
};

const startCli = (options: CanaryOptions, home: string, args: string[], extraEnv: Record<string, string> = {}) => {
  const startedAt = Date.now();
  const child = Bun.spawn({
    cmd: [
      'bun',
      join(CLI_DIRECTORY, 'scripts', 'dev.ts'),
      ...args,
      '--region',
      options.region,
      '--profile',
      options.profile,
      '--agent'
    ],
    cwd: home,
    env: cliEnvironment(options, home, extraEnv),
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const records: Array<CliRecord & { receivedAt: number; event?: Record<string, unknown> }> = [];
  let text = '';
  const waiters = new Set<() => void>();
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        text += `${line}\n`;
        try {
          const record = JSON.parse(line) as CliRecord;
          const event: Record<string, unknown> | undefined = logEventOf(record);
          records.push({ ...record, receivedAt: Date.now(), ...(event ? { event } : {}) });
        } catch {
          // Not JSON: kept only in the text.
        }
        for (const waiter of waiters) waiter();
        newline = buffer.indexOf('\n');
      }
    }
  };
  const reading = Promise.all([read(child.stdout), read(child.stderr)]);
  const exited = child.exited.then(async (code) => {
    await reading.catch(() => {});
    for (const waiter of waiters) waiter();
    return code;
  });
  let exitCode: number | undefined;
  // Recorded whenever the process ends; `exited` never rejects.
  void exited.then((code) => (exitCode = code));
  const waitFor = <T>(find: () => T | undefined, timeoutMs: number, what: string) =>
    new Promise<T>((resolve, reject) => {
      const check = () => {
        const found = find();
        if (found !== undefined) {
          cleanup();
          resolve(found);
        } else if (exitCode !== undefined) {
          cleanup();
          reject(new Error(`The CLI exited (${exitCode}) before ${what}:\n${text.slice(-3000)}`));
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${what}:\n${text.slice(-3000)}`));
      }, timeoutMs);
      const cleanup = () => {
        waiters.delete(check);
        clearTimeout(timer);
      };
      waiters.add(check);
      check();
    });
  const ready = () =>
    waitFor(() => records.find((record) => record.event?.event === 'ready'), 5 * 60_000, 'the tunnel to be ready').then(
      (record) => {
        const credentials = records.find(
          (candidate) => candidate.eventType === 'LOAD_AWS_CREDENTIALS' && candidate.status === 'completed'
        );
        return {
          url: record.event!.url as string,
          created: Boolean(record.event!.created),
          /** From the process start, the CLI's own start-up included. */
          wallMs: record.receivedAt - startedAt,
          /** From loaded credentials to the ready line: the tunnel's own work. */
          tunnelMs: credentials?.ts && record.ts ? Date.parse(record.ts) - Date.parse(credentials.ts) : undefined
        };
      }
    );
  return {
    child,
    records,
    text: () => text,
    exited,
    ready,
    result: () => records.find((record) => record.type === 'result'),
    stop: async (signal: 'SIGINT' | 'SIGKILL' = 'SIGINT') => {
      if (exitCode === undefined) child.kill(signal);
      return exited;
    }
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// The local app
// ---------------------------------------------------------------------------------------------------------------------

const BIG_BINARY = randomBytes(5 * 1024 * 1024);
const BIG_TEXT = Buffer.from(
  Array.from({ length: 120_000 }, (_, index) => `{"index":${index},"name":"item ${index}"}\n`)
    .join('')
    .slice(0, 5 * 1024 * 1024)
);

const startApp = async () => {
  const hits = new Map<string, number>();
  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    for await (const _ of request) {
      // drain
    }
    if (url.pathname === '/ping') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('pong');
    } else if (url.pathname === '/big') {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(BIG_BINARY);
    } else if (url.pathname === '/big-text') {
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      response.end(BIG_TEXT);
    } else if (url.pathname === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for (let index = 0; index < 5; index++) {
        response.write(`data: ${index}\n\n`);
        await sleep(1000);
      }
      response.end();
    } else if (url.pathname === '/slow') {
      await sleep(Number(url.searchParams.get('ms') ?? 100));
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(`slow ${url.searchParams.get('id')}`);
    } else {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ host: request.headers.host, forwardedFor: request.headers['x-forwarded-for'] }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as { port: number }).port, hits };
};

// ---------------------------------------------------------------------------------------------------------------------
// Measurements
// ---------------------------------------------------------------------------------------------------------------------

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((left, right) => left - right);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]);
};

const timed = async (url: string, init?: RequestInit) => {
  const startedAt = performance.now();
  const response = await fetch(url, { redirect: 'manual', ...init });
  const body = Buffer.from(await response.arrayBuffer());
  return { status: response.status, body, headers: response.headers, ms: performance.now() - startedAt };
};

const latency = async (url: string, count: number) => {
  for (let index = 0; index < 5; index++) await timed(url);
  const samples: number[] = [];
  const statuses = new Map<number, number>();
  for (let index = 0; index < count; index++) {
    const { ms, status } = await timed(url);
    samples.push(ms);
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
  }
  return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95), statuses: Object.fromEntries(statuses) };
};

const waitForStatus = async (url: string, status: number, timeoutMs: number) => {
  const startedAt = Date.now();
  for (;;) {
    const response = await timed(url).catch(() => undefined);
    if (response?.status === status) return Date.now() - startedAt;
    assert(Date.now() - startedAt < timeoutMs, `${url} did not answer ${status} within ${timeoutMs} ms.`);
    await sleep(250);
  }
};

const sumMetric = async (
  clients: Clients,
  {
    namespace,
    metric,
    dimension,
    value,
    start,
    end
  }: { namespace: string; metric: string; dimension: string; value: string; start: Date; end: Date }
) => {
  const { Datapoints } = await clients.cloudWatch.send(
    new GetMetricStatisticsCommand({
      Namespace: namespace,
      MetricName: metric,
      Dimensions: [{ Name: dimension, Value: value }],
      StartTime: start,
      EndTime: end,
      Period: 60,
      Statistics: ['Sum']
    })
  );
  return (Datapoints ?? []).reduce((total, point) => total + (point.Sum ?? 0), 0);
};

// ---------------------------------------------------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------------------------------------------------

const cleanup = async ({
  clients,
  options,
  state,
  home
}: {
  clients: Clients;
  options: CanaryOptions;
  state: State;
  home: string;
}) => {
  const failures: string[] = [];
  const stack = await describeStack(clients.cloudFormation, state.stackName);
  if (stack) {
    // The tag is there from the create on; the output only once the create succeeded.
    const ownership = stack.Tags?.find(({ Key }) => Key === 'stacktape:shared-resource-ownership-key')?.Value;
    assert(
      ownership === state.tunnelName && (!state.stackId || stack.StackId === state.stackId),
      `Refusing to delete ${state.stackName}: it is not this run's tunnel (${ownership}).`
    );
    state.stackId ??= stack.StackId;
    // The table has a generated name: read it before the delete, so the deletion can be verified.
    state.tableName ??= (
      await clients.cloudFormation
        .send(new DescribeStackResourceCommand({ StackName: stack.StackId, LogicalResourceId: 'TunnelTable' }))
        .catch(() => undefined)
    )?.StackResourceDetail?.PhysicalResourceId;
    await writeState(options, state);
    const cli = startCli(options, home, ['tunnel', 'delete', '--name', state.tunnelName, '--yes', '--force']);
    const code = await cli.exited;
    if (code !== 0) {
      failures.push(`tunnel delete exited ${code}: ${cli.text().slice(-1500)}`);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      await waitUntilStackDeleteComplete(
        { client: clients.cloudFormation, maxWaitTime: 900 },
        { StackName: stack.StackId! }
      );
    }
  }
  const verification = {
    stack: state.stackId
      ? (await describeStack(clients.cloudFormation, state.stackId))?.StackStatus === 'DELETE_COMPLETE'
      : !(await describeStack(clients.cloudFormation, state.stackName)),
    function: await gone(
      () => clients.lambda.send(new GetFunctionCommand({ FunctionName: state.functionName })),
      ['ResourceNotFoundException']
    ),
    logGroup: !(
      await clients.logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: `/aws/lambda/${state.functionName}` }))
    ).logGroups?.some(({ logGroupName }) => logGroupName === `/aws/lambda/${state.functionName}`),
    queue: await gone(
      () => clients.sqs.send(new GetQueueUrlCommand({ QueueName: state.functionName })),
      ['QueueDoesNotExist', 'AWS.SimpleQueueService.NonExistentQueue']
    ),
    table: state.tableName
      ? await gone(
          () => clients.dynamo.send(new DescribeTableCommand({ TableName: state.tableName })),
          ['ResourceNotFoundException']
        )
      : true
  };
  for (const [resource, isGone] of Object.entries(verification)) if (!isGone) failures.push(`${resource} still exists`);
  assert(!failures.length, `Cleanup failed: ${failures.join('; ')}`);
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

// ---------------------------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------------------------

const main = async () => {
  const options = resolveOptions();
  const cleanupOnly = process.argv.includes('--cleanup-only');
  const clients = createClients(options);
  const accountId = await verifyAccount(clients, options);
  const tunnelName = options.projectName;
  const home = await mkdtemp(join(tmpdir(), 'stp-tunnel-canary-home-'));
  let state: State;
  if (cleanupOnly) {
    state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
    assert(state.accountId === accountId && state.owner === options.owner, 'The state file belongs to another run.');
    console.log(JSON.stringify({ cleanup: await cleanup({ clients, options, state, home }) }, null, 2));
    await rm(home, { recursive: true, force: true });
    return;
  }
  assert(!existsSync(options.stateFile), `The state file ${options.stateFile} exists: resume with --cleanup-only.`);
  state = {
    accountId,
    region: options.region,
    owner: options.owner,
    tunnelName,
    stackName: getTunnelStackName(tunnelName),
    functionName: getTunnelFunctionName(tunnelName),
    startedAt: new Date().toISOString()
  };
  assert(!(await describeStack(clients.cloudFormation, state.stackName)), `${state.stackName} exists already.`);
  // The recovery identity, before anything is created.
  await writeState(options, state);
  const report: Record<string, unknown> = { accountId, region: options.region, tunnelName, steps: {} };
  const steps = report.steps as Record<string, unknown>;
  const step = async <T>(name: string, run: () => Promise<T>) => {
    const startedAt = Date.now();
    console.log(`▶ ${name}`);
    const result = await run();
    steps[name] = result;
    console.log(`✔ ${name} (${Math.round((Date.now() - startedAt) / 1000)} s) ${JSON.stringify(result)}`);
    return result;
  };
  const app = await startApp();
  const running = new Set<ReturnType<typeof startCli>>();
  const tunnel = (args: string[] = [], env: Record<string, string> = {}) => {
    const cli = startCli(options, home, ['tunnel', '--port', `${app.port}`, '--name', tunnelName, ...args], env);
    running.add(cli);
    // Forgotten whenever it ends; `exited` never rejects.
    void cli.exited.then(() => running.delete(cli));
    return cli;
  };
  let failure: unknown;
  try {
    await step('build the source CLI from the current sources', async () => {
      // Every later run reuses this build (STP_DEV_REUSE_BUILD), so it must not reuse an older one itself.
      const build = startCli(options, home, ['tunnel', 'list'], { STP_DEV_REUSE_BUILD: '' });
      const exitCode = await build.exited;
      assert(exitCode === 0, `The source CLI did not build or run: ${build.text().slice(-2000)}`);
      return { exitCode };
    });

    const first = tunnel();
    const created = await step('create the endpoint', () => first.ready());
    assert(created.created, 'The first run did not create the endpoint.');
    assert(
      /^https:\/\/[a-z0-9]+\.lambda-url\.[a-z0-9-]+\.on\.aws\/$/.test(created.url),
      `Unexpected URL ${created.url}`
    );
    const url = created.url.replace(/\/$/, '');
    const stack = await describeStack(clients.cloudFormation, state.stackName);
    state.stackId = stack?.StackId;
    state.tableName = stack?.Outputs?.find(({ OutputKey }) => OutputKey === 'TunnelTableName')?.OutputValue;
    await writeState(options, state);
    report.url = created.url;

    await step('a request reaches the app with the local host and the visitor', async () => {
      const response = await timed(`${url}/whoami`);
      const body = JSON.parse(response.body.toString()) as { host: string; forwardedFor: string };
      assert(response.status === 200 && body.host === `localhost:${app.port}`, `Unexpected answer ${response.body}`);
      return body;
    });
    await step('latency through the tunnel, trivial handler', () => latency(`${url}/ping`, 200));
    await step('5 MB response, random bytes', async () => {
      const response = await timed(`${url}/big`);
      assert(
        createHash('sha256').update(response.body).digest('hex') ===
          createHash('sha256').update(BIG_BINARY).digest('hex'),
        'The 5 MB response differs.'
      );
      return { ms: Math.round(response.ms) };
    });
    await step('5 MB response, compressible, visitor accepts gzip', async () => {
      const response = await timed(`${url}/big-text`, { headers: { 'accept-encoding': 'gzip' } });
      assert(response.body.equals(BIG_TEXT), 'The compressible 5 MB response differs.');
      return { ms: Math.round(response.ms), contentEncoding: response.headers.get('content-encoding') };
    });
    await step('server-sent events arrive as they are written', async () => {
      const startedAt = Date.now();
      const response = await fetch(`${url}/events`);
      const arrivals: number[] = [];
      for await (const chunk of response.body!) {
        const events = new TextDecoder().decode(chunk).match(/data: \d/g) ?? [];
        for (const _ of events) arrivals.push(Date.now() - startedAt);
      }
      assert(arrivals.length === 5, `Expected 5 events, got ${arrivals.length}.`);
      const gaps = arrivals.slice(1).map((at, index) => at - arrivals[index]);
      assert(
        gaps.every((gap) => gap > 600),
        `The events arrived together: ${arrivals.join(', ')} ms.`
      );
      return { arrivalsMs: arrivals, gapsMs: gaps };
    });
    await step('100 concurrent requests', async () => {
      const startedAt = Date.now();
      const results = await Promise.all(
        Array.from({ length: 100 }, (_, index) => timed(`${url}/slow?ms=100&id=${index}`))
      );
      const wrong = results.filter(({ status, body }, index) => status !== 200 || body.toString() !== `slow ${index}`);
      assert(!wrong.length, `${wrong.length} of 100 concurrent requests failed.`);
      return {
        totalMs: Date.now() - startedAt,
        p50: percentile(
          results.map(({ ms }) => ms),
          0.5
        ),
        max: Math.round(Math.max(...results.map(({ ms }) => ms)))
      };
    });
    const costWindow = await step('1,000 requests for the cost measurement', async () => {
      // A quiet minute before and after, so the CloudWatch minutes hold only this burst and the idle session.
      await sleep(70_000 - (Date.now() % 60_000));
      const start = new Date(Math.floor(Date.now() / 60_000) * 60_000);
      let next = 0;
      const statuses = new Map<number, number>();
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          while (next < 1000) {
            next++;
            const { status } = await timed(`${url}/ping`);
            statuses.set(status, (statuses.get(status) ?? 0) + 1);
          }
        })
      );
      const end = new Date(Math.ceil(Date.now() / 60_000) * 60_000);
      await sleep(end.getTime() - Date.now() + 5_000);
      return { start: start.toISOString(), end: end.toISOString(), statuses: Object.fromEntries(statuses) };
    });

    await step('Ctrl+C takes the tunnel offline at once', async () => {
      const stoppedAt = Date.now();
      await first.stop('SIGINT');
      const exitedMs = Date.now() - stoppedAt;
      const offlineMs = await waitForStatus(`${url}/ping`, 503, 10_000);
      return { exitedMs, offlineAfterExitMs: offlineMs };
    });
    await step('latency of the offline page (function URL and one lease read)', () => latency(`${url}/ping`, 200));

    const second = tunnel();
    const reconnected = await step('connect again', () => second.ready());
    assert(!reconnected.created && reconnected.url === created.url, 'The second run changed the address.');

    await step('a second session is refused and told who holds the tunnel', async () => {
      const refused = tunnel();
      const code = await refused.exited;
      const result = refused.result();
      assert(
        code !== 0 && result?.code === 'TUNNEL_IN_USE',
        `Expected TUNNEL_IN_USE, got ${code}: ${refused.text().slice(-800)}`
      );
      return { exitCode: code, message: result?.message };
    });

    const third = tunnel(['--take-over']);
    await step('--take-over moves the tunnel and stops the other session', async () => {
      await third.ready();
      const startedAt = Date.now();
      // Requests now go to the new session; the old one hands back any it receives and stops.
      const statuses = await Promise.all(
        Array.from({ length: 5 }, () => timed(`${url}/ping`).then(({ status }) => status))
      );
      const code = await Promise.race([second.exited, sleep(30_000).then(() => 'still running')]);
      assert(code !== 'still running', 'The first session did not stop after the take-over.');
      const result = second.result();
      assert(result?.code === 'TUNNEL_TAKEN_OVER', `The first session ended with ${result?.code}.`);
      assert(
        statuses.every((status) => status === 200),
        `Requests during the take-over: ${statuses.join(', ')}`
      );
      return { firstStoppedAfterMs: Date.now() - startedAt, statuses, message: result.message };
    });
    await third.stop('SIGINT');

    await step('a restart right after Ctrl+C: the first requests', async () => {
      // SQS may hand a request to a long poll of the stopped session; it then waits for the visibility timeout.
      const restarted = tunnel();
      const ready = await restarted.ready();
      const firstRequestsMs: number[] = [];
      for (let index = 0; index < 5; index++) {
        const response = await timed(`${url}/ping`);
        assert(response.status === 200, `A request after the restart answered ${response.status}.`);
        firstRequestsMs.push(Math.round(response.ms));
      }
      await restarted.stop('SIGINT');
      return { connectMs: ready.tunnelMs, wallMs: ready.wallMs, firstRequestsMs };
    });

    await step('a password from the environment', async () => {
      const guarded = tunnel([], { STACKTAPE_TUNNEL_PASSWORD: 'canary-secret' });
      await guarded.ready();
      const refused = await timed(`${url}/ping`);
      const allowed = await timed(`${url}/ping`, {
        headers: { authorization: `Basic ${Buffer.from('anyone:canary-secret').toString('base64')}` }
      });
      // A browser: the function URL renames WWW-Authenticate, so the tunnel shows a sign-in form and sets a cookie.
      const page = await timed(`${url}/ping`, { headers: { accept: 'text/html' } });
      const signIn = await timed(`${url}/__stacktape_tunnel/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'password=canary-secret&next=%2Fping'
      });
      const cookie = signIn.headers.getSetCookie()[0]?.split(';')[0] ?? '';
      const signedIn = await timed(`${url}/ping`, { headers: { cookie } });
      const webSocket = await timed(`${url}/ping`, {
        headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' }
      });
      await guarded.stop('SIGINT');
      assert(
        refused.status === 401 && refused.headers.get('x-amzn-remapped-www-authenticate')?.startsWith('Basic'),
        `Without the password: ${refused.status}.`
      );
      assert(allowed.status === 200, `The password was refused: ${allowed.status}.`);
      assert(page.status === 401 && page.body.toString().includes('/__stacktape_tunnel/sign-in'), 'No sign-in form.');
      assert(signIn.status === 303 && signIn.headers.get('location') === '/ping', `Sign-in answered ${signIn.status}.`);
      assert(signedIn.status === 200 && signedIn.body.toString() === 'pong', `With the cookie: ${signedIn.status}.`);
      assert(webSocket.status === 501, `A WebSocket handshake got ${webSocket.status}.`);
      return {
        withoutPassword: refused.status,
        withPassword: allowed.status,
        browserForm: page.status,
        signIn: signIn.status,
        withCookie: signedIn.status,
        webSocket: webSocket.status
      };
    });

    await step('a killed session loses the tunnel through its lease', async () => {
      const crashed = tunnel();
      await crashed.ready();
      assert((await timed(`${url}/ping`)).status === 200, 'The tunnel did not serve before the crash.');
      const killedAt = Date.now();
      await crashed.stop('SIGKILL');
      // Until the lease ends, requests are queued for the dead session and wait; they end with 503 once it is gone.
      await waitForStatus(`${url}/ping`, 503, 90_000);
      return { offlineAfterKillMs: Date.now() - killedAt };
    });

    await step('an endpoint of an older CLI is updated in place', async () => {
      const before = await clients.lambda.send(new GetFunctionUrlConfigCommand({ FunctionName: state.functionName }));
      const { TemplateBody } = await clients.cloudFormation.send(
        new GetTemplateCommand({ StackName: state.stackName })
      );
      const older = JSON.parse(TemplateBody!);
      older.Outputs.ContractVersion.Value = `${TUNNEL_CONTRACT_VERSION - 1}`;
      older.Resources.TunnelFunction.Properties.Code.ZipFile = `${TUNNEL_INGRESS_SOURCE}\n// An older ingress.\n`;
      await clients.cloudFormation.send(
        new UpdateStackCommand({
          StackName: state.stackName,
          TemplateBody: JSON.stringify(older),
          Capabilities: ['CAPABILITY_IAM']
        })
      );
      await waitUntilStackUpdateComplete(
        { client: clients.cloudFormation, maxWaitTime: 600 },
        { StackName: state.stackName }
      );
      const olderCode = (await clients.lambda.send(new GetFunctionCommand({ FunctionName: state.functionName })))
        .Configuration?.CodeSha256;
      const updating = tunnel();
      const ready = await updating.ready();
      const after = await clients.lambda.send(new GetFunctionUrlConfigCommand({ FunctionName: state.functionName }));
      const newCode = (await clients.lambda.send(new GetFunctionCommand({ FunctionName: state.functionName })))
        .Configuration?.CodeSha256;
      const status = (await timed(`${url}/ping`)).status;
      await updating.stop('SIGINT');
      assert(ready.url === created.url && after.FunctionUrl === before.FunctionUrl, 'The update changed the address.');
      assert(after.CreationTime === before.CreationTime, 'The update replaced the function URL.');
      assert(newCode && newCode !== olderCode, 'The update did not change the ingress code.');
      assert(status === 200, `The updated tunnel answered ${status}.`);
      return { url: ready.url, connectMs: ready.tunnelMs, urlCreationTime: after.CreationTime, codeChanged: true };
    });

    await step('tunnel list shows the tunnel offline', async () => {
      const list = startCli(options, home, ['tunnel', 'list']);
      await list.exited;
      const record = list.records.find(
        (candidate) => candidate.type === 'log' && candidate.message?.includes('"tunnels"')
      );
      const listed = JSON.parse(record!.message!) as { tunnels: Array<{ name: string; url: string; online: boolean }> };
      const ours = listed.tunnels.find(({ name }) => name === tunnelName);
      assert(ours?.url === created.url && ours.online === false, `tunnel list: ${record?.message}`);
      return ours;
    });

    await step('AWS requests of 1,000 requests (CloudWatch)', async () => {
      const window = { start: new Date(costWindow.start), end: new Date(costWindow.end) };
      // CloudWatch publishes these within a few minutes.
      await sleep(Math.max(0, window.end.getTime() + 4 * 60_000 - Date.now()));
      const metric = (namespace: string, name: string, dimension: string, value: string) =>
        sumMetric(clients, { namespace, metric: name, dimension, value, ...window });
      const queueName = state.functionName;
      const counts = {
        minutes: (window.end.getTime() - window.start.getTime()) / 60_000,
        lambdaInvocations: await metric('AWS/Lambda', 'Invocations', 'FunctionName', state.functionName),
        lambdaDurationMs: await metric('AWS/Lambda', 'Duration', 'FunctionName', state.functionName),
        sqsMessagesSent: await metric('AWS/SQS', 'NumberOfMessagesSent', 'QueueName', queueName),
        sqsMessagesReceived: await metric('AWS/SQS', 'NumberOfMessagesReceived', 'QueueName', queueName),
        sqsEmptyReceives: await metric('AWS/SQS', 'NumberOfEmptyReceives', 'QueueName', queueName),
        sqsMessagesDeleted: await metric('AWS/SQS', 'NumberOfMessagesDeleted', 'QueueName', queueName),
        dynamoReadUnits: await metric('AWS/DynamoDB', 'ConsumedReadCapacityUnits', 'TableName', state.tableName!),
        dynamoWriteUnits: await metric('AWS/DynamoDB', 'ConsumedWriteCapacityUnits', 'TableName', state.tableName!)
      };
      // Upper bound for SQS calls: every received or deleted message in its own call (they are batched up to 10).
      const sqsCalls =
        counts.sqsMessagesSent + counts.sqsMessagesReceived + counts.sqsEmptyReceives + counts.sqsMessagesDeleted;
      const cost = {
        lambda:
          counts.lambdaInvocations * PRICES.lambdaRequest +
          (counts.lambdaDurationMs / 1000) * 0.25 * PRICES.lambdaGbSecondArm,
        sqs: sqsCalls * PRICES.sqsRequest,
        dynamo: counts.dynamoReadUnits * PRICES.dynamoReadUnit + counts.dynamoWriteUnits * PRICES.dynamoWriteUnit
      };
      const total = cost.lambda + cost.sqs + cost.dynamo;
      const perMillion = (value: number) =>
        Math.round((value / Math.max(1, counts.lambdaInvocations)) * 1e6 * 100) / 100;
      return {
        counts,
        sqsCallsUpperBound: sqsCalls,
        dollarsPerMillionRequests: {
          lambda: perMillion(cost.lambda),
          sqs: perMillion(cost.sqs),
          dynamo: perMillion(cost.dynamo),
          total: perMillion(total)
        }
      };
    });
  } catch (error) {
    failure = error;
    console.error(error);
  } finally {
    for (const cli of running) await cli.stop('SIGKILL').catch(() => undefined);
    app.server.closeAllConnections();
    app.server.close();
    try {
      report.cleanup = await cleanup({ clients, options, state, home });
    } catch (error) {
      console.error(error);
      console.error(`Cleanup did not finish. Resume it with:\n${cleanupCommand(options, PREFIX, SCRIPT)}`);
      failure ??= error;
    }
    await rm(home, { recursive: true, force: true });
    report.ok = !failure;
    if (options.reportFile) await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
  }
  if (failure) process.exit(1);
};

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
