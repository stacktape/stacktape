import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request } from 'node:http';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildStartupMessage,
  describeBatchFailureCause,
  getAgentTokenFile,
  getDeployedResources,
  getNotReadyReasons,
  setDeployedFunctionClient,
  setFunctionsNotInSession,
  setPublicUrlCandidates,
  setPublicUrlPasswordMatcher,
  setPublicUrlsPasswordProtected,
  type DeployedFunctionClient,
  startAgentServer,
  stopAgentServer,
  updateAgentState,
  type WorkloadStatus
} from '../agent-server';
import { agentLog } from '../agent-logger';
import { spawnAgentDaemon } from '../agent-daemon';
import { configManager } from '@domain-services/config-manager';
import { getWorkloadEnvVars, getWorkloadSecretEnvNames } from '../parallel-runner';
import { getRequestedPublicUrls, reportRunningAgent } from '../index';

// The dev agent runs SQL, rebuilds and stops dev mode, and reads workload environments. These scenarios run the real
// agent server and call it the way a web page, a DNS-rebinding page, another program on the network and the
// developer's own tools would.
const CLI_DIRECTORY = join(import.meta.dir, '..', '..', '..', '..');

const SECRETS = ['hunter2-db-password', 'sk_live_51HxExampleSecretKey00', 'whsec-plain-webhook-value', 'IQoJb3JpZ2lu'];

const startRealAgent = async (directory: string) => {
  const driver = join(directory, 'agent.ts');
  await writeFile(
    driver,
    `
import { createServer } from 'node:net';
import { applicationManager } from ${JSON.stringify(join(CLI_DIRECTORY, 'src/app/application-manager/index.ts'))};
import { startAgentServer, updateAgentState, getAgentTokenFile, registerAgentCleanupHook } from ${JSON.stringify(join(CLI_DIRECTORY, 'src/commands/dev/agent-server.ts'))};
await applicationManager.init();
registerAgentCleanupHook();
const probe = createServer();
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const environment = {
  STP_DB_CONNECTION_STRING: 'postgresql://postgres:${SECRETS[0]}@localhost:5432/app',
  STRIPE_KEY: '${SECRETS[1]}',
  PAYMENT_WEBHOOK: '${SECRETS[2]}',
  AWS_SESSION_TOKEN: '${SECRETS[3]}',
  STP_DB_HOST: 'localhost',
  PORT: '3000'
};
await startAgentServer(port, ${JSON.stringify(directory)}, {
  getEnvVars: (name) => (name === 'api' ? environment : null),
  getSecretEnvNames: () => new Set(['PAYMENT_WEBHOOK'])
});
updateAgentState({
  phase: 'ready',
  workloads: [
    { name: 'api', type: 'container', status: 'running' },
    { name: 'worker', type: 'container', status: 'error', error: 'Stack update failed: MainTableGlobalTable' }
  ]
});
console.log(JSON.stringify({ port, tokenFile: getAgentTokenFile() }));
`
  );
  const agent = spawn(
    process.execPath,
    ['--no-env-file', '--preload', join(CLI_DIRECTORY, 'scripts/test-preload.ts'), driver],
    {
      cwd: CLI_DIRECTORY,
      env: { PATH: process.env.PATH, HOME: directory, SKIP_LOADING_ENV: '1', STP_DISABLE_TELEMETRY: '1' }
    }
  );
  let output = '';
  const started = new Promise<{ port: number; tokenFile: string }>((resolve, reject) => {
    agent.stdout.on('data', (data) => {
      output += data;
      const line = output.split('\n').find((candidate) => candidate.startsWith('{"port"'));
      if (line) resolve(JSON.parse(line));
    });
    agent.stderr.on('data', (data) => (output += data));
    agent.once('exit', (code) => reject(new Error(`agent exited early (${code}): ${output}`)));
  });
  return { agent, ...(await started) };
};

type RawResponse = { status: number; body: { ok?: boolean; code?: string; message?: string; data?: unknown } };

/** A raw HTTP request, so the test controls the Host, Origin and content-type headers a browser or attacker sends. */
const send = (
  port: number,
  {
    method = 'GET',
    path,
    headers = {},
    body
  }: { method?: string; path: string; headers?: Record<string, string>; body?: string }
) =>
  new Promise<RawResponse>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(text) }));
    });
    req.once('error', reject);
    req.end(body);
  });

const reachable = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port, timeout: 2000 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('the dev agent refuses web pages, foreign hosts and callers without its token, and masks secret values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-security-'));
  const { agent, port, tokenFile } = await startRealAgent(directory);
  try {
    const token = await readFile(tokenFile, 'utf8');
    expect(token.length).toBeGreaterThanOrEqual(40);
    // Every client finds it by port in the user's state directory, which only that user can read.
    expect(tokenFile).toBe(join(directory, '.stacktape', 'dev-agent-tokens', `${port}.token`));
    if (process.platform !== 'win32') {
      expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
      expect(statSync(join(directory, '.stacktape', 'dev-agent-tokens')).mode & 0o777).toBe(0o700);
    }
    const host = `127.0.0.1:${port}`;
    const auth = { authorization: `Bearer ${token}` };

    // Programs on the network: the agent listens on loopback only.
    const lanAddress = Object.values(networkInterfaces())
      .flat()
      .find((address) => address?.family === 'IPv4' && !address.internal)?.address;
    if (lanAddress) expect(await reachable(lanAddress, port)).toBeFalse();

    const refusals: Array<[string, Parameters<typeof send>[1], number, string]> = [
      ['no token', { path: '/status', headers: { host } }, 401, 'UNAUTHORIZED'],
      [
        'a wrong token',
        { path: '/status', headers: { host, authorization: `Bearer ${'x'.repeat(token.length)}` } },
        401,
        'UNAUTHORIZED'
      ],
      ['no token on the documentation route', { path: '/?compact=true', headers: { host } }, 401, 'UNAUTHORIZED'],
      // DNS rebinding: a page on evil.example resolves its own name to 127.0.0.1; the browser sends its Host.
      [
        'a rebound host name',
        { path: '/env/api', headers: { ...auth, host: `evil.example:${port}` } },
        403,
        'FORBIDDEN'
      ],
      [
        'a browser Origin',
        { path: '/env/api', headers: { ...auth, host, origin: 'https://evil.example' } },
        403,
        'FORBIDDEN'
      ],
      // A "simple" cross-site POST needs no preflight: text/plain with a JSON-looking body.
      [
        'a text/plain stop request',
        { method: 'POST', path: '/stop', headers: { ...auth, host, 'content-type': 'text/plain' }, body: '{}' },
        415,
        'UNSUPPORTED_MEDIA_TYPE'
      ],
      [
        'an unauthenticated JSON stop request',
        { method: 'POST', path: '/stop', headers: { host, 'content-type': 'application/json' }, body: '{}' },
        401,
        'UNAUTHORIZED'
      ]
    ];
    for (const [name, requestOptions, status, code] of refusals) {
      const response = await send(port, requestOptions);
      expect({ name, status: response.status, code: response.body.code, data: response.body.data }).toEqual({
        name,
        status,
        code,
        data: undefined
      });
    }
    // The refusal tells a local tool where the token is, never the token itself.
    const unauthorized = await send(port, { path: '/status', headers: { host } });
    expect(unauthorized.body.message).toContain(tokenFile);
    expect(JSON.stringify(unauthorized.body)).not.toContain(token);

    // None of the refused stop requests stopped the agent.
    expect(isRunning(agent.pid!)).toBeTrue();
    const status = await send(port, { path: '/status', headers: { ...auth, host: `localhost:${port}` } });
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({
      phase: 'ready',
      ready: false,
      failedWorkloads: [{ name: 'worker', error: 'Stack update failed: MainTableGlobalTable' }]
    });

    const environment = await send(port, { path: '/env/api', headers: { ...auth, host } });
    expect(environment.status).toBe(200);
    const serialized = JSON.stringify(environment.body);
    for (const secret of SECRETS) expect(serialized).not.toContain(secret);
    expect(environment.body.data).toMatchObject({
      envVars: {
        STP_DB_CONNECTION_STRING: 'postgresql://[redacted:credentials]@localhost:5432/app',
        STRIPE_KEY: '[redacted]',
        PAYMENT_WEBHOOK: '[redacted]',
        AWS_SESSION_TOKEN: '[redacted]',
        STP_DB_HOST: 'localhost',
        PORT: '3000'
      }
    });

    // r2ll: a workload that failed before dev mode prepared its environment answered INTERNAL_ERROR, with a hint that
    // named workload types whose environments are tracked.
    const notStarted = await send(port, { path: '/env/worker', headers: { ...auth, host } });
    expect(notStarted.body).toMatchObject({ ok: false, code: 'WORKLOAD_NOT_STARTED' });
    expect(notStarted.body.message).toContain('Stack update failed: MainTableGlobalTable');

    // The developer's own tool, with the token and a JSON body, stops the agent; the token goes with it.
    const stop = await send(port, {
      method: 'POST',
      path: '/stop',
      headers: { ...auth, host, 'content-type': 'application/json' },
      body: '{}'
    });
    expect(stop.status).toBe(200);
    const deadline = Date.now() + 15_000;
    while (isRunning(agent.pid!) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isRunning(agent.pid!)).toBeFalse();
    expect(existsSync(tokenFile)).toBeFalse();
  } finally {
    if (agent.exitCode === null && agent.signalCode === null) agent.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

const freePort = async () => {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
};

test('the dev agent is ready only when dev mode started and every selected workload runs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-ready-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  // Token files left by agents that were killed: one whose port is free again, one whose port another program uses.
  const deadAgentPort = await freePort();
  const busy = createServer();
  await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', resolve));
  const busyPort = (busy.address() as AddressInfo).port;
  await mkdir(join(directory, 'tokens'), { recursive: true });
  const earlier = new Date(Date.now() - 60_000);
  for (const stalePort of [deadAgentPort, busyPort]) {
    await writeFile(join(directory, 'tokens', `${stalePort}.token`), 'stale');
    await utimes(join(directory, 'tokens', `${stalePort}.token`), earlier, earlier);
  }
  const port = await freePort();
  await startAgentServer(port, directory);
  try {
    // A starting agent removes the token files of dead agents, but cannot tell a live agent from another program.
    expect(existsSync(join(directory, 'tokens', `${deadAgentPort}.token`))).toBeFalse();
    expect(existsSync(join(directory, 'tokens', `${busyPort}.token`))).toBeTrue();

    const token = await readFile(getAgentTokenFile()!, 'utf8');
    const status = async () =>
      (
        (await (
          await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { data: { ready: boolean; failedWorkloads: unknown[]; workloads: Record<string, string> } }
      ).data;
    const api: WorkloadStatus = { name: 'api', type: 'container', status: 'running', url: 'http://localhost:3000' };
    const crashed: WorkloadStatus = {
      name: 'worker',
      type: 'container',
      status: 'error',
      error: 'Container stopped unexpectedly: Error: Cannot find module dist/index.js'
    };

    updateAgentState({ phase: 'ready', workloads: [api, crashed] });
    expect(await status()).toMatchObject({
      ready: false,
      failedWorkloads: [{ name: 'worker', error: crashed.error }],
      workloads: { api: 'http://localhost:3000', worker: `error: ${crashed.error}` }
    });

    updateAgentState({ phase: 'starting', workloads: [api, { ...crashed, status: 'starting', error: undefined }] });
    expect(await status()).toMatchObject({ ready: false, failedWorkloads: [] });

    updateAgentState({ phase: 'ready', workloads: [api, { ...crashed, status: 'running', error: undefined }] });
    expect(await status()).toMatchObject({ ready: true, failedWorkloads: [] });

    // A session that runs only local databases has no workloads and is ready once dev mode started.
    updateAgentState({ phase: 'ready', workloads: [] });
    expect((await status()).ready).toBeTrue();
  } finally {
    stopAgentServer();
    busy.close();
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

// Fifth dogfood (r2cc): an agent had to guess the dead-letter queue's name to check it with `aws`.
test('status lists the deployed resources by AWS name, ARN and URL, and never a connection string', () => {
  const param = (value: string) => ({ value });
  expect(
    getDeployedResources({
      deadLetterQueue: {
        resourceType: 'sqs-queue',
        referencableParams: {
          name: param('shop-dev-deadLetterQueue'),
          arn: param('arn:aws:sqs:us-west-1:123456789012:shop-dev-deadLetterQueue'),
          url: param('https://sqs.us-west-1.amazonaws.com/123456789012/shop-dev-deadLetterQueue')
        }
      },
      stats: {
        resourceType: 'function',
        referencableParams: { arn: param('arn:aws:lambda:us-west-1:123456789012:function:shop-dev-stats') }
      },
      // A remote database: its address only.
      orders: {
        resourceType: 'relational-database',
        referencableParams: {
          connectionString: param('postgresql://app:hunter2-db-password@orders.example:5432/app'),
          host: param('orders.example')
        }
      },
      // A container that runs on this machine; status lists it under workloads.
      api: { resourceType: 'web-service', referencableParams: { url: param('http://127.0.0.1:8000') } }
    })
  ).toEqual([
    {
      name: 'deadLetterQueue',
      type: 'sqs-queue',
      awsName: 'shop-dev-deadLetterQueue',
      arn: 'arn:aws:sqs:us-west-1:123456789012:shop-dev-deadLetterQueue',
      url: 'https://sqs.us-west-1.amazonaws.com/123456789012/shop-dev-deadLetterQueue'
    },
    { name: 'stats', type: 'function', arn: 'arn:aws:lambda:us-west-1:123456789012:function:shop-dev-stats' }
  ]);
});

// Seventh dogfood (r2ll): the report job failed in AWS Batch before its container ran, and status said nothing about it.
// A failed run's cause is the job description as JSON; status shows the reason AWS Batch gives.
test('status explains why the last batch job run failed', () => {
  expect(
    describeBatchFailureCause(
      JSON.stringify({ JobName: 'report', StatusReason: 'Container.image contains invalid characters.', Container: {} })
    )
  ).toBe('Container.image contains invalid characters.');
  expect(
    describeBatchFailureCause(
      JSON.stringify({
        StatusReason: 'Essential container in task exited',
        Container: { Reason: 'CannotPullContainerError: pull access denied', ExitCode: 1 }
      })
    )
  ).toBe('Essential container in task exited; CannotPullContainerError: pull access denied; exit code 1');
  expect(describeBatchFailureCause('States.Timeout')).toBe('States.Timeout');
});

// r2rr: status said ready while a local database had failed, or while deployed functions could not reach the databases.
test('a failed local database or an unconnected dev box makes the session not ready, with the reason', () => {
  const running: WorkloadStatus = { name: 'api', type: 'container', status: 'running' };
  const base = { phase: 'ready' as const, workloads: [running], localResources: [] };
  expect(getNotReadyReasons(base)).toEqual([]);
  expect(
    getNotReadyReasons({
      ...base,
      localResources: [{ name: 'db', type: 'postgres', status: 'error', error: 'port 5432 is in use' }]
    })
  ).toEqual(['local database db is error: port 5432 is in use']);
  expect(
    getNotReadyReasons({ ...base, localResources: [{ name: 'db', type: 'postgres', status: 'starting' }] })
  ).toEqual(['local database db is starting']);
  expect(getNotReadyReasons({ ...base, devBox: { phase: 'reconnecting', reason: 'SSM is unavailable' } })).toEqual([
    'deployed functions cannot reach the local databases yet: the dev box connection is reconnecting (SSM is unavailable)'
  ]);
  expect(
    getNotReadyReasons({
      ...base,
      devBox: { phase: 'ready', relay: { controlHost: '127.0.0.1', controlPort: 1, relayHost: '10.0.0.5' } }
    })
  ).toEqual([]);
  expect(getNotReadyReasons({ ...base, phase: 'starting' })).toEqual(['dev mode is starting']);
});

test('a malformed percent-encoded route parameter is a validation error, not an unhandled exception', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-encoding-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  const port = await freePort();
  await startAgentServer(port, directory);
  try {
    const token = await readFile(getAgentTokenFile()!, 'utf8');
    const response = await fetch(`http://127.0.0.1:${port}/env/%ZZ`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    // The agent keeps answering.
    const status = await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${token}` } });
    expect(status.status).toBe(200);
  } finally {
    stopAgentServer();
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

// A repeated `dev --agent` start reports the running session only when it serves what the start asks of the public
// URLs: every workload `--public all` selects, and the same password, which only the agent compares.
test('a repeated start reuses the session only with all its public workloads and the same password', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-public-reuse-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  const port = await freePort();
  await startAgentServer(port, directory);
  const compared: string[] = [];
  try {
    updateAgentState({
      phase: 'ready',
      workloads: [
        { name: 'api', type: 'container', status: 'running', url: 'http://api.localhost', publicUrl: 'https://a.test' },
        { name: 'web', type: 'frontend', status: 'running', url: 'http://web.localhost' }
      ]
    });
    setPublicUrlCandidates(['api', 'web']);
    setPublicUrlsPasswordProtected(true);
    setPublicUrlPasswordMatcher((candidate) => {
      compared.push(candidate);
      return candidate === 'right-password';
    });
    const lock = {
      pid: process.pid,
      port,
      phase: 'ready' as const,
      projectName: 'shop',
      stage: 'dev',
      region: 'eu-west-1',
      startedAt: new Date().toISOString(),
      workloads: ['api', 'web'],
      databases: []
    };
    const reuse = (args: { public: string; password?: string }) =>
      reportRunningAgent(lock, getRequestedPublicUrls(args)).then(
        () => undefined,
        (error: { code?: string; message?: string }) => error
      );
    const mismatch = 'DEV_SESSION_PUBLIC_URLS_MISMATCH';
    // The verbose status a repeated start reads says that the public URLs have a password.
    const token = await readFile(getAgentTokenFile()!, 'utf8');
    const verbose = await fetch(`http://127.0.0.1:${port}/status?verbose=true`, {
      headers: { authorization: `Bearer ${token}` }
    }).then((response) => response.json() as Promise<{ data: Record<string, unknown> }>);
    expect(verbose.data).toMatchObject({ publicUrlsPasswordProtected: true, publicUrlCandidates: ['api', 'web'] });

    // The identical command: the password matches, so no public URL mismatch.
    expect((await reuse({ public: 'api', password: 'right-password' }))?.code).not.toBe(mismatch);
    const wrong = await reuse({ public: 'api', password: 'wrong-password' });
    expect(wrong).toMatchObject({ code: mismatch });
    expect(wrong?.message).toContain('another password');
    expect(JSON.stringify(wrong)).not.toContain('right-password');
    expect(JSON.stringify(wrong)).not.toContain('wrong-password');
    expect(compared).toEqual(['right-password', 'wrong-password']);
    // `all` selects web too, which is private there.
    const all = await reuse({ public: 'all', password: 'right-password' });
    expect(all).toMatchObject({ code: mismatch });
    expect(all?.message).toContain('does not serve `web` at a public URL');
    const log = await readFile(String(verbose.data.logFile), 'utf8');
    expect(log).not.toContain('right-password');
  } finally {
    setPublicUrlCandidates([]);
    setPublicUrlsPasswordProtected(false);
    setPublicUrlPasswordMatcher(undefined);
    stopAgentServer();
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

// r2xx: workload output in the agent log, which MCP returns to agents, carried the workloads' secret values.
test('the agent log masks the secret values of every workload environment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-log-masking-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  const port = await freePort();
  const environments: Record<string, Record<string, string>> = {
    api: { DB_PASSWORD: 'r2zz-fabricated-Xk29fQ7v', PORT: '3000' },
    worker: { WEBHOOK: 'r2zz-opaque-webhook-9fQ7' }
  };
  await startAgentServer(port, directory, {
    getEnvVars: (name) => environments[name] ?? null,
    getSecretEnvNames: (name) => new Set(name === 'worker' ? ['WEBHOOK'] : [])
  });
  try {
    updateAgentState({
      workloads: [
        { name: 'api', type: 'container', status: 'running' },
        { name: 'worker', type: 'container', status: 'running' }
      ]
    });
    // The worker prints the api's password, the api the worker's secret: every environment counts.
    agentLog('worker', 'connecting with r2zz-fabricated-Xk29fQ7v');
    agentLog('api', 'signing with r2zz-opaque-webhook-9fQ7 on port 3000');
    const log = await readFile(join(directory, `${port}-logs.txt`), 'utf8');
    expect(log).not.toContain('r2zz-fabricated-Xk29fQ7v');
    expect(log).not.toContain('r2zz-opaque-webhook-9fQ7');
    expect(log).toContain('on port 3000');
  } finally {
    stopAgentServer();
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

// #386 re-review: an aws call with another region read resources of that region, outside the session's stack.
test("the dev agent's AWS reads stay in the session's region", async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-region-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  const { globalStateManager } = await import('@application-services/global-state-manager');
  const originalArgs = globalStateManager.rawArgs;
  globalStateManager.rawArgs = { ...originalArgs, region: 'eu-north-1' };
  const port = await freePort();
  await startAgentServer(port, directory);
  try {
    const token = await readFile(getAgentTokenFile()!, 'utf8');
    const response = await fetch(`http://127.0.0.1:${port}/aws/sdk`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        service: 'batch',
        command: 'ListJobs',
        input: { jobQueue: 'shelf-dev-batch-onDemand--job-queue' },
        region: 'us-east-1'
      })
    });
    expect(await response.json()).toMatchObject({ ok: false, code: 'OPERATION_NOT_ALLOWED' });
  } finally {
    stopAgentServer();
    globalStateManager.rawArgs = originalArgs;
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

// r2ab dogfood, finding 3: two MCP starts at the same time chose the same automatic agent port, because the port check
// closes its probe before the daemon listens, and one start failed with "Port 7333 is already in use". The daemons are
// stand-ins that start the real agent server the way `stacktape dev --agent-child` does, with the variable the
// starting process passes.
test('dev sessions that start at the same moment on one automatic port each get a port; an explicit port still fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-port-race-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  const pids: number[] = [];
  try {
    const driver = join(directory, 'daemon.ts');
    await writeFile(
      driver,
      `
import { applicationManager } from ${JSON.stringify(join(CLI_DIRECTORY, 'src/app/application-manager/index.ts'))};
import { getAgentTokenFile, startAgentServer } from ${JSON.stringify(join(CLI_DIRECTORY, 'src/commands/dev/agent-server.ts'))};
const [requested, logDir, startAt] = process.argv.slice(2);
await applicationManager.init();
// Every daemon binds at the same moment, after each starting process checked the port.
await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(startAt) - Date.now())));
const port = await startAgentServer(Number(requested), logDir, undefined, undefined, {
  automaticPort: process.env.STACKTAPE_AGENT_PORT_AUTOMATIC === '1'
});
process.stdout.write('AGENT_READY ' + JSON.stringify({ port, projectName: 'p', stage: 's', region: 'r', workloads: [], databases: [], logFile: '', tokenFile: getAgentTokenFile() }) + '\\n');
setInterval(() => {}, 1000);
`
    );
    const port = await freePort();
    const startAt = Date.now() + 4000;
    const start = (automaticAgentPort: boolean) =>
      spawnAgentDaemon({
        explicitArgs: {},
        customArgs: [],
        agentPort: port,
        automaticAgentPort,
        timeoutMs: 30_000,
        command: {
          executable: process.execPath,
          args: [
            '--no-env-file',
            '--preload',
            join(CLI_DIRECTORY, 'scripts/test-preload.ts'),
            driver,
            String(port),
            directory,
            String(startAt)
          ],
          cwd: CLI_DIRECTORY
        }
      }).then((result) => {
        if (result.pid) pids.push(result.pid);
        return result;
      });
    const [first, second] = await Promise.all([start(true), start(true)]);
    expect(first.success && second.success, `${first.error} ${second.error}`).toBeTrue();
    const ports = [first.port!, second.port!];
    expect(ports).toContain(port);
    expect(new Set(ports).size).toBe(2);
    for (const result of [first, second]) {
      const tokenFile = result.readyPayload?.tokenFile;
      if (!tokenFile) throw new Error('The agent reported no token file.');
      const token = (await readFile(tokenFile, 'utf8')).trim();
      expect(tokenFile).toEndWith(`${result.port}.token`);
      const reply = await send(result.port!, { path: '/status', headers: { authorization: `Bearer ${token}` } });
      expect(reply.status).toBe(200);
    }

    // `--agent-port` names the port: it is not replaced.
    const explicit = await spawnAgentDaemon({
      explicitArgs: {},
      customArgs: [],
      agentPort: port,
      automaticAgentPort: false,
      timeoutMs: 30_000,
      command: {
        executable: process.execPath,
        args: [
          '--no-env-file',
          '--preload',
          join(CLI_DIRECTORY, 'scripts/test-preload.ts'),
          driver,
          String(port),
          directory,
          '0'
        ],
        cwd: CLI_DIRECTORY
      }
    });
    expect(explicit.success).toBeFalse();
    expect(explicit.error).toContain(`Port ${port} is already in use. Choose a different --agent-port.`);
  } finally {
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // The process has already exited.
      }
    }
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

/**
 * Lambda as the agent sees it, for a stack whose functions run `handler` with their deployed environment. Only AWS is
 * replaced: the agent reads the function, then invokes it by ARN.
 */
const fakeLambda = (
  environments: Record<string, Record<string, string>>,
  handler: (event: Record<string, unknown>, env: Record<string, string>) => unknown
) => {
  const invoked: { functionArn: string; event: unknown }[] = [];
  const client: DeployedFunctionClient = {
    describe: async (name) =>
      environments[name]
        ? {
            functionName: `shop-dev-${name}`,
            functionArn: `arn:aws:lambda:eu-west-1:123456789012:function:shop-dev-${name}`,
            environment: environments[name]
          }
        : null,
    invoke: async ({ functionArn, event }) => {
      invoked.push({ functionArn, event });
      const name = functionArn.split(':function:shop-dev-')[1]!;
      try {
        return {
          statusCode: 200,
          payload: JSON.stringify(handler(event as Record<string, unknown>, environments[name]!))
        };
      } catch (error) {
        return {
          statusCode: 200,
          functionError: 'Unhandled',
          payload: JSON.stringify({ errorType: 'Error', errorMessage: (error as Error).message })
        };
      }
    }
  };
  return { client, invoked };
};

/** The agent as `stacktape dev` starts it, with the runner's environment callbacks and `config` as the configuration. */
const startInvokeSession = async (config: unknown, sessionId = 'session-a') => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-agent-invoke-'));
  const originalTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  const originalConfig = configManager.config;
  process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = join(directory, 'tokens');
  configManager.config = config as typeof configManager.config;
  configManager.setStackContext({
    accountId: '123456789012',
    command: 'dev',
    globallyUniqueStackHash: 'invoke-test',
    invocationId: 'invocation',
    projectName: 'shop',
    region: 'eu-west-1',
    stackName: 'shop-dev',
    stage: 'dev',
    workingDir: directory
  });
  const port = await freePort();
  await startAgentServer(
    port,
    directory,
    { getEnvVars: getWorkloadEnvVars, getSecretEnvNames: getWorkloadSecretEnvNames },
    { sessionId, projectDirectory: directory, projectName: 'shop', stage: 'dev', region: 'eu-west-1' }
  );
  const token = await readFile(getAgentTokenFile()!, 'utf8');
  /** A request as the MCP server sends it: bound to this session, its stage and the function's ARN, unless `bind` is false. */
  const invoke = async (name: string, body: Record<string, unknown>, { bind = true } = {}) =>
    (await (
      await fetch(`http://127.0.0.1:${port}/functions/${name}/invoke`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(bind
            ? {
                expectedSessionId: sessionId,
                expectedStage: 'dev',
                expectedFunctionArn: `arn:aws:lambda:eu-west-1:123456789012:function:shop-dev-${name}`
              }
            : {}),
          ...body
        })
      })
    ).json()) as { ok: boolean; code: string; message: string; data: Record<string, unknown> };
  const close = async () => {
    setDeployedFunctionClient(undefined);
    setFunctionsNotInSession([]);
    stopAgentServer();
    configManager.config = originalConfig;
    if (originalTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = originalTokenDirectory;
    await rm(directory, { recursive: true, force: true });
  };
  return { invoke, close };
};

const functionConfig = (environment: { name: string; value: string }[]) => ({
  resources: {
    report: {
      type: 'function',
      properties: {
        packaging: { type: 'js-bundle', properties: { entryfilePath: 'report.ts' } },
        environment
      }
    }
  }
});

// r2p: an agent could not test a scheduled or topic-triggered function: the agent had no way to invoke it, and the aws
// endpoint refuses Lambda Invoke because it changes things.
test("invoke runs only a running function of this session, after confirmation, and reports the function's failure", async () => {
  const { client, invoked } = fakeLambda({ report: { REGION: 'eu-west-1' } }, (event) => {
    if (event.fail) throw new Error('report bucket missing');
    return { sent: 3 };
  });
  setDeployedFunctionClient(client);
  const session = await startInvokeSession(functionConfig([{ name: 'REGION', value: 'eu-west-1' }]));
  try {
    const { invoke } = session;
    updateAgentState({
      phase: 'ready',
      workloads: [
        { name: 'report', type: 'function', status: 'running' },
        { name: 'web', type: 'nextjs-web', status: 'running', url: 'http://web.localhost' },
        { name: 'broken', type: 'function', status: 'error', error: 'Build failed: Unexpected ;' },
        { name: 'echo', type: 'function', status: 'starting' }
      ]
    });
    setFunctionsNotInSession([{ name: 'legacy', message: 'runs code deployed on 28 October' }]);
    const event = { source: 'aws.events', 'detail-type': 'Scheduled Event' };

    expect(await invoke('report', { event })).toMatchObject({ ok: false, code: 'CONFIRMATION_REQUIRED' });
    expect(await invoke('web', { event, confirm: true })).toMatchObject({
      ok: false,
      code: 'NOT_FOUND',
      data: { available: ['report', 'broken', 'echo'] }
    });
    expect(await invoke('orders', { event, confirm: true })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await invoke('legacy', { event, confirm: true })).toMatchObject({ ok: false, code: 'NOT_IN_SESSION' });
    expect(await invoke('broken', { event, confirm: true })).toMatchObject({ ok: false, code: 'WORKLOAD_NOT_RUNNING' });
    // r2bc: watch mode was rebuilding the function; the answer said to fix it.
    expect(await invoke('echo', { event, confirm: true })).toMatchObject({
      ok: false,
      code: 'WORKLOAD_REBUILDING',
      message: 'echo is being rebuilt and redeployed; nothing was invoked.',
      data: { hint: 'Wait until status reports echo running, then invoke it again.' }
    });
    updateAgentState({ phase: 'starting' });
    expect(await invoke('echo', { event, confirm: true })).toMatchObject({ ok: false, code: 'WORKLOAD_STARTING' });
    updateAgentState({ phase: 'ready' });
    expect(invoked).toEqual([]);

    const invoked1 = await invoke('report', { event, confirm: true });
    expect(invoked1).toMatchObject({
      ok: true,
      data: { function: 'report', functionName: 'shop-dev-report', statusCode: 200, payload: '{"sent":3}' }
    });
    expect(await invoke('report', { event: { fail: true }, confirm: true })).toMatchObject({
      ok: false,
      code: 'FUNCTION_ERROR',
      data: { functionError: 'Unhandled', payload: '{"errorType":"Error","errorMessage":"report bucket missing"}' }
    });
    expect(invoked.map(({ event: sent }) => sent)).toEqual([event, { fail: true }]);

    setDeployedFunctionClient({
      ...client,
      invoke: async () => {
        throw new Error('User is not authorized to perform: lambda:InvokeFunction');
      }
    });
    expect(await invoke('report', { event, confirm: true })).toMatchObject({ ok: false, code: 'INVOKE_FAILED' });
  } finally {
    await session.close();
  }
});

// Review of #422: function workloads have no local environment, so invoke masked with nothing, and a handler that
// returned a $Secret value sent it to the agent's conversation.
test("invoke masks the function's secret-sourced values in what it returns, and invokes nothing without them", async () => {
  const webhook = SECRETS[2];
  const { client, invoked } = fakeLambda({ report: { PAYMENT_WEBHOOK: webhook } }, (_event, env) => ({
    echo: env.PAYMENT_WEBHOOK
  }));
  setDeployedFunctionClient(client);
  const session = await startInvokeSession(
    functionConfig([{ name: 'PAYMENT_WEBHOOK', value: "$Secret('payment-webhook')" }])
  );
  try {
    updateAgentState({ phase: 'ready', workloads: [{ name: 'report', type: 'function', status: 'running' }] });
    const result = await session.invoke('report', { event: {}, confirm: true });
    expect(result).toMatchObject({ ok: true, data: { statusCode: 200 } });
    expect(JSON.stringify(result)).not.toContain(webhook);
    expect(String(result.data.payload)).toStartWith('{"echo":"');

    // The function's environment cannot be read: nothing is invoked, so nothing unmasked can come back.
    setDeployedFunctionClient({
      ...client,
      describe: async () => {
        throw new Error('AccessDeniedException: lambda:GetFunctionConfiguration');
      }
    });
    expect(await session.invoke('report', { event: {}, confirm: true })).toMatchObject({
      ok: false,
      code: 'MASKING_UNAVAILABLE'
    });
    expect(invoked).toHaveLength(1);
  } finally {
    await session.close();
  }
});

// Review of #422: a client that checked session A could reach session B, which took the port over meanwhile.
test('invoke refuses a request that names another session, stage or function than this agent runs', async () => {
  const { client, invoked } = fakeLambda({ report: {} }, () => ({ ok: true }));
  setDeployedFunctionClient(client);
  const session = await startInvokeSession(functionConfig([]), 'session-b');
  try {
    updateAgentState({ phase: 'ready', workloads: [{ name: 'report', type: 'function', status: 'running' }] });
    const confirmed = { event: {}, confirm: true };
    for (const expected of [
      { expectedSessionId: 'session-a' },
      { expectedSessionId: 'session-b', expectedStage: 'prod' },
      { expectedSessionId: 'session-b', expectedFunctionArn: 'arn:aws:lambda:eu-west-1:123456789012:function:old' }
    ]) {
      expect(await session.invoke('report', { ...confirmed, ...expected })).toMatchObject({
        ok: false,
        code: 'DEV_SESSION_CHANGED'
      });
    }
    expect(invoked).toEqual([]);
    expect(
      await session.invoke('report', {
        ...confirmed,
        expectedSessionId: 'session-b',
        expectedStage: 'dev',
        expectedFunctionArn: 'arn:aws:lambda:eu-west-1:123456789012:function:shop-dev-report'
      })
    ).toMatchObject({ ok: true });
  } finally {
    await session.close();
  }
});

// Review of #422: a secret with `"` or `\` was escaped in the serialized payload, so masking the text missed it, in a
// successful result and in a function error.
test('invoke masks a secret that JSON escapes, in a result and in a function error', async () => {
  const secret = 'demo"secret\\material-42';
  const { client } = fakeLambda({ report: { WEBHOOK_SIGNING: secret } }, (event, env) => {
    if (event.fail) throw new Error(`signature check failed with ${env.WEBHOOK_SIGNING}`);
    return { echo: env.WEBHOOK_SIGNING, nested: [{ again: `x${env.WEBHOOK_SIGNING}y` }] };
  });
  setDeployedFunctionClient(client);
  const session = await startInvokeSession(
    functionConfig([{ name: 'WEBHOOK_SIGNING', value: "$Secret('webhook-signing')" }])
  );
  try {
    updateAgentState({ phase: 'ready', workloads: [{ name: 'report', type: 'function', status: 'running' }] });
    const escaped = JSON.stringify(secret).slice(1, -1);
    const result = await session.invoke('report', { event: {}, confirm: true });
    expect(result).toMatchObject({ ok: true });
    expect(JSON.parse(String(result.data.payload))).toEqual({
      echo: '[redacted]',
      nested: [{ again: 'x[redacted]y' }]
    });
    const failed = await session.invoke('report', { event: { fail: true }, confirm: true });
    expect(failed).toMatchObject({ ok: false, code: 'FUNCTION_ERROR' });
    for (const response of [result, failed]) {
      const serialized = JSON.stringify(response);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain(escaped);
      expect(serialized).not.toContain('secret\\\\material');
    }
  } finally {
    await session.close();
  }
});

// Review of #422: Lambda's `Environment.Error` became an empty environment, and the function was invoked unmasked.
test('invoke invokes nothing when Lambda returns an environment error or no environment for a configured one', async () => {
  const { client, invoked } = fakeLambda({ report: { TOKEN: 'abc' } }, () => ({ ok: true }));
  const session = await startInvokeSession(functionConfig([{ name: 'PAYMENT_WEBHOOK', value: "$Secret('w')" }]));
  try {
    updateAgentState({ phase: 'ready', workloads: [{ name: 'report', type: 'function', status: 'running' }] });
    const describe = async (name: string) => (await client.describe(name))!;
    for (const deployed of [
      async (name: string) => ({
        ...(await describe(name)),
        environment: undefined,
        environmentError: 'KMSAccessDeniedException: Lambda was unable to decrypt the environment variables'
      }),
      async (name: string) => ({ ...(await describe(name)), environment: undefined })
    ]) {
      setDeployedFunctionClient({ ...client, describe: deployed });
      expect(await session.invoke('report', { event: {}, confirm: true })).toMatchObject({
        ok: false,
        code: 'MASKING_UNAVAILABLE'
      });
    }
    expect(invoked).toEqual([]);
  } finally {
    await session.close();
  }
});

// Review of #422: the session binding was optional, so an older or a direct client could leave it out.
test('invoke refuses a request without the session binding', async () => {
  const { client, invoked } = fakeLambda({ report: {} }, () => ({ ok: true }));
  setDeployedFunctionClient(client);
  const session = await startInvokeSession(functionConfig([]));
  try {
    updateAgentState({ phase: 'ready', workloads: [{ name: 'report', type: 'function', status: 'running' }] });
    const unbound = await session.invoke('report', { event: {}, confirm: true }, { bind: false });
    expect(unbound).toMatchObject({ ok: false, code: 'SESSION_BINDING_REQUIRED' });
    expect(unbound.message).toContain('expectedSessionId, expectedStage, expectedFunctionArn');
    const partly = await session.invoke(
      'report',
      { event: {}, confirm: true, expectedSessionId: 'session-a', expectedStage: 'dev' },
      { bind: false }
    );
    expect(partly).toMatchObject({ ok: false, code: 'SESSION_BINDING_REQUIRED' });
    expect(invoked).toEqual([]);
  } finally {
    await session.close();
  }
});

// r2bd: on Windows the startup summary proposed `TOKEN=$(cat ...)`, `tail` and `grep`, which the default Windows shells
// do not run. The Windows examples are PowerShell; this runs them as printed against a stand-in agent that checks the
// token and the content type, with paths that contain a space and a quote.
test('the startup examples run as printed: PowerShell on Windows, Bash elsewhere', async () => {
  const directory = await mkdtemp(join(tmpdir(), "stp agent's examples-"));
  const previousTokenDirectory = process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
  const requests: string[] = [];
  const server = createHttpServer((incoming, response) => {
    const authorized = incoming.headers.authorization === 'Bearer example-token';
    const json = incoming.method !== 'POST' || incoming.headers['content-type'] === 'application/json';
    requests.push(`${incoming.method} ${incoming.url} ${authorized && json ? 'accepted' : 'refused'}`);
    response.writeHead(authorized && json ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: authorized && json }));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = directory;
    await writeFile(join(directory, `${port}.token`), 'example-token\n');
    const logFile = join(directory, 'agent.jsonl');
    await writeFile(
      logFile,
      [
        { ts: '2026-10-31T10:00:00Z', source: 'api', level: 'info', msg: 'listening' },
        { ts: '2026-10-31T10:00:01Z', source: 'web', level: 'error', msg: 'build failed' }
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n'
    );
    const message = (platform: NodeJS.Platform) =>
      buildStartupMessage({
        projectName: 'shop',
        stage: 'dev',
        region: 'eu-north-1',
        workloads: [{ name: 'api', type: 'web-service' }],
        databases: [],
        port,
        logFile,
        platform
      });
    // The indented lines below each "Examples:" heading.
    const examples = (text: string) => {
      const commands: string[] = [];
      let inExamples = false;
      for (const line of text.split('\n')) {
        if (line.trim() === 'Examples:') inExamples = true;
        else if (inExamples && line.startsWith('    ')) commands.push(line.trim());
        else inExamples = false;
      }
      return commands;
    };

    for (const platform of ['linux', 'darwin'] as const) {
      expect(message(platform)).toContain("TOKEN=$(cat '");
      expect(message(platform)).toContain(`tail -n 50 '${logFile}'`);
    }
    expect(message('win32')).not.toMatch(/\b(cat|curl|tail|grep) |TOKEN=/);
    // The authentication and log examples; the AWS SDK examples after them are request bodies.
    const windows = examples(message('win32')).slice(0, 6);
    expect(windows[0]).toStartWith('$headers = ');
    expect(windows[5]).toStartWith('Select-String ');

    if (!Bun.which('pwsh')) return;
    const run = (commands: string[]) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '-'], { stdio: 'pipe' });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(`$ErrorActionPreference = 'Stop'\n${commands.join('\n')}\n`);
      });
    const authentication = await run(windows.slice(0, 3));
    expect(authentication.code, authentication.stderr).toBe(0);
    expect(requests).toEqual(['GET /status accepted', 'POST /rebuild/all accepted']);
    const [tail, errors, source] = await Promise.all(windows.slice(3).map((command) => run([command])));
    expect(tail!.stdout).toContain('"msg":"listening"');
    expect(tail!.stdout).toContain('"msg":"build failed"');
    expect(errors!.stdout).toContain('"msg":"build failed"');
    expect(errors!.stdout).not.toContain('"msg":"listening"');
    expect(source!.stdout).toContain('"msg":"listening"');
    expect(source!.stdout).not.toContain('"msg":"build failed"');
  } finally {
    if (previousTokenDirectory === undefined) delete process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR;
    else process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR = previousTokenDirectory;
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
