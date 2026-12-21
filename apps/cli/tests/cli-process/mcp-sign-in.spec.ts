import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { buildOperationsCli } from '../../scripts/operations/cli-process';
import {
  developerIdentity,
  LOOPBACK_API_KEY,
  LOOPBACK_DEVICE_CODE,
  LOOPBACK_SESSION_TOKEN,
  LOOPBACK_USER_CODE,
  LOOPBACK_VERIFICATION_URI,
  scriptDeviceAuthorization,
  startLoopbackConsole
} from '../../scripts/operations/loopback-console';

/**
 * Signing in to the Console from an agent session. The source CLI runs `stacktape mcp` as a process, an MCP client
 * talks to it over stdio as a coding agent does, and the Stacktape API is a loopback stand-in (Better Auth's device
 * routes, the key exchange and `currentUserAndOrgData`). The key lives in the temporary home's state file
 * (`STACKTAPE_CREDENTIAL_STORE=file`), so the machine's credential store is never touched.
 */

let cli: Awaited<ReturnType<typeof buildOperationsCli>>;
beforeAll(async () => {
  cli = await buildOperationsCli();
}, 60_000);
afterAll(async () => {
  await cli?.close();
});
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

type Output = {
  ok: boolean;
  code: string;
  message: string;
  data?: Record<string, unknown>;
  rawTail?: string;
  nextActions?: string[];
};

const startSession = async ({ environment = {} }: { environment?: Record<string, string> } = {}) => {
  const api = await startLoopbackConsole({ identity: developerIdentity({ projectName: 'mcp-sign-in' }) });
  cleanups.push(() => api.close());
  scriptDeviceAuthorization(api, { answers: ['authorization_pending', 'approve'] });
  api.on('exchangeTokenForApiKey', (input) => {
    const { sessionToken, listOrganizationsOnly } = input as Record<string, unknown>;
    if (sessionToken !== LOOPBACK_SESSION_TOKEN) return { success: false, error: 'Invalid session.' };
    const organizations = [{ id: 'org_operations', name: 'Operations Org' }];
    return listOrganizationsOnly === true
      ? { success: true, apiKeys: [], organizations }
      : { success: true, apiKeys: [{ id: LOOPBACK_API_KEY, organizationId: 'org_operations' }] };
  });

  const home = await mkdtemp(join(tmpdir(), 'stacktape-mcp-sign-in-'));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  // Nothing here invokes helper Lambdas. An empty artifact directory satisfies the startup inventory.
  await mkdir(join(home, '__stacktape-dist/dev/helper-lambdas'), { recursive: true });

  let stderr = '';
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli.path, 'mcp'],
    cwd: home,
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      USERPROFILE: home,
      NO_COLOR: '1',
      SKIP_LOADING_ENV: '1',
      STP_DISABLE_TELEMETRY: '1',
      STP_DEV_MODE: 'true',
      AWS_EC2_METADATA_DISABLED: 'true',
      STACKTAPE_CREDENTIAL_STORE: 'file',
      STP_CUSTOM_TRPC_API_ENDPOINT: api.endpoint,
      STACKTAPE_CONSOLE_URL: new URL(LOOPBACK_VERIFICATION_URI).origin,
      ...environment
    }
  });
  transport.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const client = new Client({ name: 'stacktape-mcp-sign-in-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport, { timeout: 60_000 });
  cleanups.push(() => client.close());

  const outputs: string[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, { timeout: 90_000 });
    outputs.push(JSON.stringify(result));
    return result.structuredContent as Output;
  };
  return { api, home, call, outputs, stderr: () => stderr };
};

/** Every file the CLI wrote under the temporary home, so a token written anywhere is found. */
const everythingWritten = async (home: string): Promise<string> => {
  const contents: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) contents.push(await readFile(path, 'utf8'));
    }
  };
  await walk(home);
  return contents.join('\n');
};

test('an agent signs the machine in from the conversation, and the command that needed the Console then works', async () => {
  const session = await startSession();

  // Not signed in: the Console command fails, and the result offers the sign-in without starting one.
  const refused = await session.call('stacktape_cli', { action: 'run', command: 'whoami' });
  expect(refused, session.stderr()).toMatchObject({ ok: false, code: 'CONSOLE_SIGN_IN_REQUIRED' });
  expect(refused.nextActions?.join(' ')).toContain('stacktape_sign_in action=start');
  expect(session.api.authCalls).toEqual([]);

  const started = await session.call('stacktape_sign_in', { action: 'start' });
  expect(started, session.stderr()).toMatchObject({ ok: true, code: 'SIGN_IN_PENDING' });
  expect(started.data?.signIn).toMatchObject({
    link: `${LOOPBACK_VERIFICATION_URI}?user_code=${LOOPBACK_USER_CODE}`,
    code: LOOPBACK_USER_CODE
  });

  // The loopback Console approves on the second poll. The status call waits for it and for the account check.
  const finished = await session.call('stacktape_sign_in', { action: 'status' });
  expect(finished, session.stderr()).toMatchObject({ ok: true, code: 'SIGNED_IN' });
  expect(finished.data?.signIn).toEqual({
    status: 'signed-in',
    email: 'operations@example.test',
    organization: 'Operations Org'
  });

  const whoami = await session.call('stacktape_cli', { action: 'run', command: 'whoami' });
  expect(whoami, session.stderr()).toMatchObject({ ok: true });

  const state = JSON.parse(await readFile(join(session.home, '.stacktape/persisted-state.json'), 'utf8')) as {
    authentication?: { apiKeysByEndpoint?: Record<string, string> };
  };
  expect(state.authentication?.apiKeysByEndpoint?.[session.api.endpoint]).toBe(LOOPBACK_API_KEY);

  // The key is in the state file and nowhere else; the short-lived secrets are nowhere at all.
  const shown = session.outputs.join('\n') + session.stderr();
  for (const secret of [LOOPBACK_API_KEY, LOOPBACK_SESSION_TOKEN, LOOPBACK_DEVICE_CODE]) {
    expect(shown).not.toContain(secret);
  }
  const written = await everythingWritten(session.home);
  expect(written).not.toContain(LOOPBACK_SESSION_TOKEN);
  expect(written).not.toContain(LOOPBACK_DEVICE_CODE);
  expect(written.split(LOOPBACK_API_KEY)).toHaveLength(2);
  expect(session.api.unexpected).toEqual([]);
}, 180_000);

test('a server started with STACKTAPE_API_KEY keeps using that key and refuses to sign in over it', async () => {
  const session = await startSession({ environment: { STACKTAPE_API_KEY: LOOPBACK_API_KEY } });

  const refused = await session.call('stacktape_sign_in', { action: 'start' });

  expect(refused, session.stderr()).toMatchObject({ ok: false, code: 'ENVIRONMENT_API_KEY_IN_USE' });
  expect(session.api.authCalls).toEqual([]);
  expect(await session.call('stacktape_cli', { action: 'run', command: 'whoami' })).toMatchObject({ ok: true });
  expect(session.outputs.join('\n')).not.toContain(LOOPBACK_API_KEY);
}, 180_000);
