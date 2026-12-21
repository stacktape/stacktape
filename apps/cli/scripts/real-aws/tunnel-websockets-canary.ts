/**
 * Live canary of `stacktape tunnel --websockets` (scenario `tunnel-websockets`). It runs the source CLI without a
 * Stacktape account (an empty home, AWS credentials from the profile) in its own dev network
 * (`STACKTAPE_DEV_NETWORK_SUFFIX`), so it never touches a network other tests or developers use, and measures:
 *
 * 1. first-time setup (dev network, tunnel gateway, distribution) and the connect time of a later run, with the box
 *    running and with the box stopped; the address never changes;
 * 2. HTTP through CloudFront: the app sees `Host: localhost:<port>` and `X-Forwarded-*`; latency p50/p95;
 * 3. a WebSocket held both ways: text, binary, a message the app sends first, the app's close code, round trip p50/p95;
 * 4. 50 MB down and 50 MB up, in MB/s;
 * 5. `--take-over` moves the tunnel and stops the first session; `STACKTAPE_TUNNEL_PASSWORD` protects pages, scripts and
 *    WebSocket handshakes;
 * 6. Ctrl+C makes the address answer the offline page; a stopped box makes it answer the unreachable page within
 *    seconds;
 * 7. `stacktape tunnel delete` and `stacktape dev network delete` remove everything, which AWS then confirms: the
 *    stacks, the distribution, the VPC origin, the parameters and the box.
 *
 * Usage (see README.md):
 *   STP_AWS_TUNNEL_WS_CANARY_DEPLOY=1 STP_AWS_TUNNEL_WS_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_TUNNEL_WS_CANARY_PROFILE=<name> STP_AWS_TUNNEL_WS_CANARY_OWNER=<run id>
 *   STP_AWS_TUNNEL_WS_CANARY_STATE_FILE=<absolute path> [STP_AWS_TUNNEL_WS_CANARY_REPORT=<absolute path>]
 *   pnpm --filter @stacktape/cli run test:real-aws-tunnel-websockets-canary [-- --cleanup-only]
 */
import { CloudFormationClient, DeleteStackCommand, waitUntilStackDeleteComplete } from '@aws-sdk/client-cloudformation';
import { CloudFrontClient, GetDistributionCommand, GetVpcOriginCommand } from '@aws-sdk/client-cloudfront';
import {
  DescribeInstancesCommand,
  EC2Client,
  StopInstancesCommand,
  waitUntilInstanceStopped
} from '@aws-sdk/client-ec2';
import {
  DeleteParameterCommand,
  GetParameterCommand,
  GetParametersByPathCommand,
  SSMClient
} from '@aws-sdk/client-ssm';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import {
  getDevNetworkGatewayKeyParameterName,
  getDevNetworkGatewayParameterName,
  getDevNetworkGatewayStackName,
  getDevNetworkStackName,
  getTunnelStackName
} from '@stacktape/naming/shared-stacks';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { asError } from './caught-error';

const PREFIX = 'STP_AWS_TUNNEL_WS_CANARY_';
const SCRIPT = 'test:real-aws-tunnel-websockets-canary';
/** Never create anything here: the account also hosts production. */
const FORBIDDEN_ACCOUNT = '977946299200';
/**
 * eu-west-1 list prices, December 2026: the dev box (t4g.nano on demand), its public IPv4 address, and CloudFront's
 * European requests and data out.
 */
const PRICES = {
  boxHour: 0.0046,
  publicIpv4Hour: 0.005,
  cloudFrontHttpsRequest: 1.2 / 1e6,
  cloudFrontGbOut: 0.085
};
const MB = 1024 * 1024;
const BIG = randomBytes(50 * MB);

type State = {
  accountId: string;
  region: string;
  owner: string;
  tunnelName: string;
  networkSuffix: string;
  startedAt: string;
  boxInstanceId?: string;
  distributionId?: string;
  vpcOriginId?: string;
  cleanupVerifiedAt?: string;
};

const resolveOptions = () => resolveCanaryOptions(process.env, { prefix: PREFIX, projectPrefix: 'stp-tws-' });

const createClients = ({ profile, region }: CanaryOptions) => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudFront: new CloudFrontClient({ ...config, region: 'us-east-1' }),
    ec2: new EC2Client(config),
    ssm: new SSMClient(config),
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

type CliRecord = { ts?: string; type?: string; message?: string; eventType?: string; status?: string };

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

const startCli = (
  options: CanaryOptions,
  home: string,
  state: State,
  args: string[],
  extraEnv: Record<string, string> = {}
) => {
  const startedAt = Date.now();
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
    SKIP_LOADING_ENV: '1',
    STP_DEV_REUSE_BUILD: '1',
    STACKTAPE_DEV_NETWORK_SUFFIX: state.networkSuffix,
    ...extraEnv
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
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
    env,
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
  let exitCode: number | undefined;
  // A process the CLI started may keep its output open after it exited: read what is there for 2 s at most.
  const exited = child.exited.then(async (code) => {
    await Promise.race([reading.catch(() => {}), sleep(2000)]);
    exitCode = code;
    for (const waiter of waiters) waiter();
    return code;
  });
  const waitFor = <T>(find: () => T | undefined, timeoutMs: number, what: string) =>
    new Promise<T>((resolve, reject) => {
      const check = () => {
        const found = find();
        if (found !== undefined) {
          done();
          resolve(found);
        } else if (exitCode !== undefined) {
          done();
          reject(new Error(`The CLI exited (${exitCode}) before ${what}:\n${text.slice(-3000)}`));
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error(`Timed out waiting for ${what}:\n${text.slice(-3000)}`));
      }, timeoutMs);
      const done = () => {
        waiters.delete(check);
        clearTimeout(timer);
      };
      waiters.add(check);
      check();
    });
  const ready = (timeoutMs = 10 * 60_000) =>
    waitFor(() => records.find((record) => record.event?.event === 'ready'), timeoutMs, 'the tunnel to be ready').then(
      (record) => {
        const credentials = records.find(
          (candidate) => candidate.eventType === 'LOAD_AWS_CREDENTIALS' && candidate.status === 'completed'
        );
        return {
          url: record.event!.url as string,
          transport: record.event!.transport as string,
          created: Boolean(record.event!.created),
          wallMs: record.receivedAt - startedAt,
          tunnelMs: credentials?.ts && record.ts ? Date.parse(record.ts) - Date.parse(credentials.ts) : undefined
        };
      }
    );
  return {
    records,
    text: () => text,
    exited,
    ready,
    stop: async (signal: 'SIGINT' | 'SIGKILL' = 'SIGINT') => {
      if (exitCode === undefined) child.kill(signal);
      return exited;
    }
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// The local app: HTTP, a WebSocket echo and large bodies
// ---------------------------------------------------------------------------------------------------------------------

const startApp = () =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === '/ws') {
        if (server.upgrade(request)) return undefined;
        return new Response('not a WebSocket handshake', { status: 400 });
      }
      if (url.pathname === '/ping') return new Response('pong');
      if (url.pathname === '/big')
        return new Response(BIG, { headers: { 'content-type': 'application/octet-stream' } });
      if (url.pathname === '/sink') {
        let bytes = 0;
        for await (const chunk of request.body ?? []) bytes += (chunk as Uint8Array).length;
        return Response.json({ bytes });
      }
      return Response.json({
        host: request.headers.get('host'),
        forwardedFor: request.headers.get('x-forwarded-for'),
        forwardedProto: request.headers.get('x-forwarded-proto'),
        forwardedHost: request.headers.get('x-forwarded-host')
      });
    },
    websocket: {
      open: (socket) => void socket.send('hello from the app'),
      message: (socket, message) => {
        if (message === 'close please') socket.close(4001, 'bye');
        else socket.send(message);
      }
    }
  });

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

const waitForStatus = async (url: string, accept: (status: number, body: string) => boolean, timeoutMs: number) => {
  const startedAt = Date.now();
  for (;;) {
    const response = await timed(url).catch(() => undefined);
    if (response && accept(response.status, response.body.toString('utf8'))) return Date.now() - startedAt;
    assert(Date.now() - startedAt < timeoutMs, `${url} did not answer as expected within ${timeoutMs} ms.`);
    await sleep(500);
  }
};

/** A WebSocket through the tunnel: what the app sent first, text and binary echoes, round trips, and the close. */
const exerciseWebSocket = (url: string) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = new WebSocket(`${url.replace(/^https/, 'wss')}/ws`);
    socket.binaryType = 'arraybuffer';
    const openedAt = performance.now();
    const received: Array<string | Buffer> = [];
    const roundTrips: number[] = [];
    let waiting: ((message: string | Buffer) => void) | undefined;
    const next = () => new Promise<string | Buffer>((done) => (waiting = done));
    const timer = setTimeout(() => reject(new Error('The WebSocket test took longer than 60 s.')), 60_000);
    socket.addEventListener('error', () => reject(new Error('The WebSocket failed.')));
    socket.addEventListener('message', ({ data }) => {
      const message = typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer);
      received.push(message);
      const resolveWaiting = waiting;
      waiting = undefined;
      resolveWaiting?.(message);
    });
    socket.addEventListener('open', async () => {
      try {
        const connectMs = Math.round(performance.now() - openedAt);
        const greeting = received.length ? received[0] : await next();
        const binary = randomBytes(100_000);
        socket.send(binary);
        const binaryEcho = (await next()) as Buffer;
        for (let index = 0; index < 50; index++) {
          const sentAt = performance.now();
          socket.send(`ping ${index}`);
          const echo = await next();
          assert(echo === `ping ${index}`, `The WebSocket echoed ${String(echo)} instead of ping ${index}.`);
          roundTrips.push(performance.now() - sentAt);
        }
        socket.addEventListener('close', ({ code }) => {
          clearTimeout(timer);
          resolve({
            connectMs,
            greeting,
            binaryEchoed: Buffer.compare(binaryEcho, binary) === 0,
            roundTripP50: percentile(roundTrips, 0.5),
            roundTripP95: percentile(roundTrips, 0.95),
            closeCode: code
          });
        });
        socket.send('close please');
      } catch (error) {
        reject(asError(error));
      }
    });
  });

/** The status of a WebSocket handshake, without following it: for the password check. */
const handshakeStatus = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve, reject) => {
    const target = new URL(`${url}/ws`);
    const request = httpsRequest({
      hostname: target.hostname,
      path: target.pathname,
      headers: {
        ...headers,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64')
      }
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    request.on('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('error', reject);
    request.end();
  });

const throughput = async (url: string) => {
  const downStartedAt = performance.now();
  const down = await timed(`${url}/big`);
  const downSeconds = (performance.now() - downStartedAt) / 1000;
  assert(
    down.status === 200 && Buffer.compare(down.body, BIG) === 0,
    `The 50 MB download came back wrong (${down.status}).`
  );
  const upStartedAt = performance.now();
  const up = await timed(`${url}/sink`, { method: 'POST', body: BIG });
  const upSeconds = (performance.now() - upStartedAt) / 1000;
  const bytes = (JSON.parse(up.body.toString('utf8')) as { bytes: number }).bytes;
  assert(up.status === 200 && bytes === BIG.length, `The 50 MB upload arrived with ${bytes} bytes (${up.status}).`);
  return {
    downloadMBps: Math.round((BIG.length / MB / downSeconds) * 10) / 10,
    uploadMBps: Math.round((BIG.length / MB / upSeconds) * 10) / 10
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------------------------------------------------

const deleteStackDirectly = async (clients: Clients, stackName: string) => {
  const stack = await describeStack(clients.cloudFormation, stackName);
  if (!stack) return;
  await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
  await waitUntilStackDeleteComplete(
    { client: clients.cloudFormation, maxWaitTime: 2400 },
    { StackName: stack.StackId! }
  );
};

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
  const networkName = getDevNetworkStackName(state.networkSuffix);
  const ownedNetwork = await describeStack(clients.cloudFormation, networkName);
  if (ownedNetwork) {
    assert(
      ownedNetwork.Tags?.find(({ Key }) => Key === 'stacktape:shared-resource-ownership-key')?.Value === networkName,
      `Refusing to delete ${networkName}: it is not this run's network.`
    );
  }
  const tunnelStack = await describeStack(clients.cloudFormation, getTunnelStackName(state.tunnelName));
  if (tunnelStack) {
    state.distributionId ??= tunnelStack.Outputs?.find(({ OutputKey }) => OutputKey === 'DistributionId')?.OutputValue;
    await writeState(options, state);
    const cli = startCli(options, home, state, ['tunnel', 'delete', '--name', state.tunnelName, '--yes', '--force']);
    const code = await cli.exited;
    if (code !== 0) {
      failures.push(`tunnel delete exited ${code}: ${cli.text().slice(-1500)}`);
      await deleteStackDirectly(clients, getTunnelStackName(state.tunnelName));
    }
  }
  const gatewayStack = await describeStack(clients.cloudFormation, getDevNetworkGatewayStackName(networkName));
  state.vpcOriginId ??= gatewayStack?.Outputs?.find(({ OutputKey }) => OutputKey === 'VpcOriginId')?.OutputValue;
  state.boxInstanceId ??= ownedNetwork?.Outputs?.find(({ OutputKey }) => OutputKey === 'BoxInstanceId')?.OutputValue;
  await writeState(options, state);
  if (ownedNetwork || gatewayStack) {
    const cli = startCli(options, home, state, ['dev', 'network', 'delete', '--yes', '--force']);
    const code = await cli.exited;
    if (code !== 0) {
      failures.push(`dev network delete exited ${code}: ${cli.text().slice(-1500)}`);
      await deleteStackDirectly(clients, getDevNetworkGatewayStackName(networkName));
      await deleteStackDirectly(clients, networkName);
    }
  }
  await clients.ssm
    .send(new DeleteParameterCommand({ Name: getDevNetworkGatewayKeyParameterName(networkName) }))
    .catch(() => {});
  const parameterGone = (name: string) =>
    gone(() => clients.ssm.send(new GetParameterCommand({ Name: name })), ['ParameterNotFound']);
  const verification: Record<string, boolean> = {
    tunnelStack: !(await describeStack(clients.cloudFormation, getTunnelStackName(state.tunnelName))),
    gatewayStack: !(await describeStack(clients.cloudFormation, getDevNetworkGatewayStackName(networkName))),
    networkStack: !(await describeStack(clients.cloudFormation, networkName)),
    gatewayKey: await parameterGone(getDevNetworkGatewayKeyParameterName(networkName)),
    // Every part, however many the gateway took.
    gatewayParameters: !(
      await clients.ssm.send(
        new GetParametersByPathCommand({ Path: getDevNetworkGatewayParameterName(networkName), Recursive: true })
      )
    ).Parameters?.length,
    distribution: state.distributionId
      ? await gone(
          () => clients.cloudFront.send(new GetDistributionCommand({ Id: state.distributionId })),
          ['NoSuchDistribution']
        )
      : true,
    vpcOrigin: state.vpcOriginId
      ? await gone(
          () => clients.cloudFront.send(new GetVpcOriginCommand({ Id: state.vpcOriginId })),
          ['EntityNotFound', 'NoSuchVpcOrigin']
        )
      : true,
    box: state.boxInstanceId
      ? await clients.ec2.send(new DescribeInstancesCommand({ InstanceIds: [state.boxInstanceId] })).then(
          ({ Reservations }) => Reservations?.[0]?.Instances?.[0]?.State?.Name === 'terminated',
          (error: Error) => error.name === 'InvalidInstanceID.NotFound'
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
  const home = await mkdtemp(join(tmpdir(), 'stp-tunnel-ws-canary-home-'));
  let state: State;
  if (cleanupOnly) {
    state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
    assert(state.accountId === accountId && state.owner === options.owner, 'The state file belongs to another run.');
    console.log(JSON.stringify({ cleanup: await cleanup({ clients, options, state, home }) }, null, 2));
    await rm(home, { recursive: true, force: true });
    return;
  }
  assert(!existsSync(options.stateFile), `The state file ${options.stateFile} exists: resume with --cleanup-only.`);
  const tunnelName = options.projectName;
  state = {
    accountId,
    region: options.region,
    owner: options.owner,
    tunnelName,
    // A dev network of this run alone: up to 16 lowercase letters and digits.
    networkSuffix: `tws${tunnelName.slice('stp-tws-'.length).replace(/[^a-z0-9]/g, '')}`.slice(0, 16),
    startedAt: new Date().toISOString()
  };
  const networkName = getDevNetworkStackName(state.networkSuffix);
  assert(!(await describeStack(clients.cloudFormation, networkName)), `${networkName} exists already.`);
  assert(
    !(await describeStack(clients.cloudFormation, getTunnelStackName(tunnelName))),
    `${getTunnelStackName(tunnelName)} exists already.`
  );
  await writeState(options, state);
  const report: Record<string, unknown> = { accountId, region: options.region, tunnelName, networkName, steps: {} };
  const steps = report.steps as Record<string, unknown>;
  const step = async <T>(name: string, run: () => Promise<T>) => {
    const startedAt = Date.now();
    console.log(`▶ ${name}`);
    const result = await run();
    steps[name] = result;
    console.log(`✔ ${name} (${Math.round((Date.now() - startedAt) / 1000)} s) ${JSON.stringify(result)}`);
    return result;
  };
  const app = startApp();
  const running = new Set<ReturnType<typeof startCli>>();
  const tunnel = (args: string[] = [], env: Record<string, string> = {}) => {
    const cli = startCli(
      options,
      home,
      state,
      ['tunnel', '--websockets', '--port', `${app.port}`, '--name', tunnelName, ...args],
      env
    );
    running.add(cli);
    // Forgotten whenever it ends; `exited` never rejects.
    void cli.exited.then(() => running.delete(cli));
    return cli;
  };
  const readBox = async () => {
    const network = await describeStack(clients.cloudFormation, networkName);
    const instanceId = network?.Outputs?.find(({ OutputKey }) => OutputKey === 'BoxInstanceId')?.OutputValue;
    assert(instanceId, `${networkName} has no box.`);
    return instanceId;
  };
  let failure: Error | undefined;
  try {
    await step('build the source CLI from the current sources', async () => {
      const build = startCli(options, home, state, ['tunnel', 'list'], { STP_DEV_REUSE_BUILD: '' });
      const exitCode = await build.exited;
      assert(exitCode === 0, `The source CLI did not build or run: ${build.text().slice(-2000)}`);
      return { exitCode };
    });

    let session = tunnel();
    const created = await step('first-time setup: dev network, gateway, distribution', () =>
      session.ready(40 * 60_000)
    );
    assert(created.created && created.transport === 'relay', `The first run did not create a relay tunnel.`);
    const url = created.url;
    state.boxInstanceId = await readBox();
    await writeState(options, state);

    await step('HTTP through CloudFront reaches localhost with forwarded headers', async () => {
      const answer = await timed(`${url}/headers`);
      const headers = JSON.parse(answer.body.toString('utf8')) as Record<string, string | null>;
      assert(answer.status === 200, `GET /headers answered ${answer.status}.`);
      assert(headers.host === `localhost:${app.port}`, `The app saw Host ${headers.host}.`);
      assert(headers.forwardedProto === 'https', `The app saw X-Forwarded-Proto ${headers.forwardedProto}.`);
      assert(headers.forwardedHost === new URL(url).host, `The app saw X-Forwarded-Host ${headers.forwardedHost}.`);
      assert(Boolean(headers.forwardedFor), 'The app saw no X-Forwarded-For.');
      return headers;
    });
    await step('HTTP latency through the tunnel (100 requests)', () => latency(`${url}/ping`, 100));
    await step('a WebSocket both ways', async () => {
      const result = await exerciseWebSocket(url);
      assert(result.greeting === 'hello from the app', `The first message was ${String(result.greeting)}.`);
      assert(result.binaryEchoed, 'The binary message came back changed.');
      assert(result.closeCode === 4001, `The close code was ${result.closeCode}, not 4001.`);
      return result;
    });
    await step('50 MB down and up', () => throughput(url));

    await step('--take-over with a password moves the tunnel and stops the first session', async () => {
      const password = randomBytes(12).toString('hex');
      const takeOverStartedAt = Date.now();
      const second = tunnel(['--take-over'], { STACKTAPE_TUNNEL_PASSWORD: password });
      const ready = await second.ready();
      assert(ready.url === url, `The take-over got another address: ${ready.url}.`);
      const firstExit = await Promise.race([session.exited, sleep(30_000).then(() => 'still running')]);
      assert(firstExit !== 0 && firstExit !== 'still running', `The first session did not stop (${firstExit}).`);
      assert(
        /TUNNEL_TAKEN_OVER|took the tunnel/.test(session.text()),
        'The first session did not say it was taken over.'
      );
      // Where a slow take-over spends its time: before the new session connects (`tunnelMs` covers the CLI from its
      // credentials to ready), or between the gateway telling the first session and confirming the second.
      const told = session.records.find((record) => /TUNNEL_TAKEN_OVER|took the tunnel/.test(JSON.stringify(record)));
      const firstToldMs = told ? told.receivedAt - takeOverStartedAt : undefined;
      session = second;
      const page = await timed(`${url}/ping`, { headers: { accept: 'text/html' } });
      const script = await timed(`${url}/ping`);
      const basic = await timed(`${url}/ping`, {
        headers: { authorization: `Basic ${Buffer.from(`any:${password}`).toString('base64')}` }
      });
      const handshake = await handshakeStatus(url);
      const handshakeWithPassword = await handshakeStatus(url, {
        authorization: `Basic ${Buffer.from(`any:${password}`).toString('base64')}`
      });
      assert(
        page.status === 401 && page.body.toString('utf8').includes('<form'),
        `The sign-in page answered ${page.status}.`
      );
      assert(script.status === 401 && script.headers.get('www-authenticate'), `A script got ${script.status}.`);
      assert(basic.status === 200 && basic.body.toString('utf8') === 'pong', `Basic credentials got ${basic.status}.`);
      assert(handshake === 401, `A WebSocket handshake without the password got ${handshake}.`);
      assert(handshakeWithPassword === 101, `A WebSocket handshake with the password got ${handshakeWithPassword}.`);
      return {
        takeOverMs: ready.wallMs,
        tunnelMs: ready.tunnelMs,
        firstToldMs,
        page: page.status,
        script: script.status,
        basic: basic.status,
        handshake
      };
    });

    await step('Ctrl+C makes the address offline', async () => {
      await session.stop('SIGINT');
      const offlineAfterMs = await waitForStatus(
        `${url}/ping`,
        (status, body) => status === 503 && body.includes('offline'),
        30_000
      );
      return { offlineAfterMs };
    });

    await step('a later run with the box running keeps the address', async () => {
      session = tunnel();
      const ready = await session.ready();
      assert(ready.url === url && !ready.created, `The later run got ${ready.url} (created ${ready.created}).`);
      return { connectMs: ready.wallMs, tunnelMs: ready.tunnelMs };
    });

    await step('a stopped box answers the unreachable page within seconds', async () => {
      await session.stop('SIGINT');
      await clients.ec2.send(new StopInstancesCommand({ InstanceIds: [state.boxInstanceId!] }));
      await waitUntilInstanceStopped(
        { client: clients.ec2, maxWaitTime: 600 },
        { InstanceIds: [state.boxInstanceId!] }
      );
      const answer = await timed(`${url}/ping`);
      const handshake = await handshakeStatus(url);
      assert(answer.status === 503, `A stopped box answered ${answer.status}.`);
      assert(
        answer.body.toString('utf8').includes('did not answer within 60 seconds'),
        'The page was not the unreachable page.'
      );
      return { status: answer.status, ms: Math.round(answer.ms), handshake };
    });

    await step('a later run with the box stopped starts it and keeps the address', async () => {
      session = tunnel();
      const ready = await session.ready();
      assert(ready.url === url && !ready.created, `The run after the stop got ${ready.url}.`);
      const answer = await timed(`${url}/ping`);
      assert(answer.status === 200, `After the start, /ping answered ${answer.status}.`);
      return { connectMs: ready.wallMs, tunnelMs: ready.tunnelMs };
    });

    await step('the WebSocket again after the box restarted', () => exerciseWebSocket(url));

    report.costPerHour = {
      connected: Math.round((PRICES.boxHour + PRICES.publicIpv4Hour) * 10_000) / 10_000,
      idle: 0,
      note: 'The box runs while a tunnel is connected and 30 minutes after; CloudFront adds per request and per GB.',
      cloudFrontPerMillionRequests: PRICES.cloudFrontHttpsRequest * 1e6,
      cloudFrontPerGb: PRICES.cloudFrontGbOut
    };
    await session.stop('SIGINT');
  } catch (error) {
    failure = asError(error);
  } finally {
    for (const cli of running) await cli.stop('SIGKILL');
    await app.stop(true);
    try {
      const startedAt = Date.now();
      report.cleanup = await cleanup({ clients, options, state, home });
      report.cleanupMs = Date.now() - startedAt;
    } catch (error) {
      console.error(`Cleanup did not finish. Resume it with:\n${cleanupCommand(options, PREFIX, SCRIPT)}`);
      failure ??= error;
    }
    await rm(home, { recursive: true, force: true });
  }
  report.ok = !failure;
  if (failure) report.error = (failure as Error).message;
  const json = JSON.stringify(report, null, 2);
  if (options.reportFile) await writeFile(options.reportFile, `${json}\n`);
  console.log(json);
  if (failure) throw failure;
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
