import { hostname } from 'node:os';
import { afterEach, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import {
  developerIdentity,
  LOOPBACK_API_KEY,
  LOOPBACK_DEVICE_CODE,
  LOOPBACK_SESSION_TOKEN,
  LOOPBACK_USER_CODE,
  LOOPBACK_VERIFICATION_URI,
  scriptDeviceAuthorization,
  startLoopbackConsole,
  type DevicePollAnswer
} from '../../../scripts/operations/loopback-console';
import { createWizardSignInDependencies } from '../init/wizard-sign-in';
import { createMcpServer, serveStacktapeMcp } from './index';
import { createSignInTool } from './sign-in-tool';

// stacktape_sign_in as an agent calls it: an MCP client against the server, the sign-in's HTTP requests against a
// loopback stand-in for the Stacktape API (Better Auth's device routes and the key exchange). Only where the key is
// stored and the `whoami` child are substituted. The real process is covered by tests/cli-process/mcp-sign-in.spec.ts.

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

type Output = {
  ok: boolean;
  code: string;
  message: string;
  data?: {
    signIn?: { link?: string; code?: string; expiresInSeconds?: number; organizations?: unknown };
  } & Record<string, unknown>;
  nextActions?: string[];
};

const CONSOLE_ORIGIN = new URL(LOOPBACK_VERIFICATION_URI).origin;
const LINK = `${LOOPBACK_VERIFICATION_URI}?user_code=${LOOPBACK_USER_CODE}`;

/** The Console's exchange: a list of organizations first, then a CLI session key for the chosen one. */
const exchangeFor =
  (organizations: Array<{ id: string; name: string }>, { sessionExpired = false } = {}) =>
  (input: unknown) => {
    const { sessionToken, organizationId, listOrganizationsOnly } = input as Record<string, unknown>;
    if (sessionToken !== LOOPBACK_SESSION_TOKEN) return { success: false, error: 'Invalid session.' };
    if (listOrganizationsOnly === true) return { success: true, apiKeys: [], organizations };
    // The approval's session ran out between listing the organizations and the choice.
    if (sessionExpired) return { success: false, error: 'Session expired.' };
    const organization = organizations.find(({ id }) => id === organizationId);
    if (!organization) return { success: false, error: 'Not a member of that organization.' };
    return { success: true, apiKeys: [{ id: LOOPBACK_API_KEY, organizationId: organization.id }] };
  };

const connect = async ({
  answers,
  organizations = [{ id: 'org_operations', name: 'Operations Org' }],
  environmentApiKey = false,
  consoleOrigin = CONSOLE_ORIGIN,
  expiresIn,
  sessionExpired = false,
  cliFailureCode = 'CONSOLE_SIGN_IN_REQUIRED',
  beforeDeviceCode,
  beforeSave
}: {
  answers: DevicePollAnswer[];
  organizations?: Array<{ id: string; name: string }>;
  environmentApiKey?: boolean;
  consoleOrigin?: string;
  expiresIn?: number;
  sessionExpired?: boolean;
  cliFailureCode?: string;
  /** Holds the device-code request, as a slow API does. */
  beforeDeviceCode?: () => Promise<void>;
  /** Holds the write of the approved key, as a slow credential store does. */
  beforeSave?: () => Promise<void>;
}) => {
  const api = await startLoopbackConsole({ identity: developerIdentity({ projectName: 'sign-in' }) });
  cleanups.push(() => api.close());
  scriptDeviceAuthorization(api, { answers, ...(expiresIn === undefined ? {} : { expiresIn }) });
  api.on('exchangeTokenForApiKey', exchangeFor(organizations, { sessionExpired }));

  const saved: string[] = [];
  const runs: Array<{ command: string }> = [];
  const signIn = createSignInTool({
    // `whoami` succeeds exactly when a key was stored, as the child reading the credential store would.
    runWhoami: async () =>
      saved.length > 0
        ? {
            ok: true,
            message: 'whoami completed',
            data: { result: { user: { email: 'dev@example.com' }, organization: { name: 'Operations Org' } } }
          }
        : { ok: false, message: 'No Stacktape API key was specified.' },
    dependencies: {
      signIn: (() => {
        const real = createWizardSignInDependencies({
          endpoint: api.endpoint,
          saveApiKey: async (apiKey) => {
            await beforeSave?.();
            saved.push(apiKey);
          }
        });
        return {
          ...real,
          start: async () => {
            await beforeDeviceCode?.();
            return real.start();
          }
        };
      })(),
      hasEnvironmentApiKey: () => environmentApiKey,
      consoleOrigin: () => consoleOrigin
    }
  });
  cleanups.push(async () => signIn.close());

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStacktapeMcp(
    () =>
      createMcpServer(
        async () => {
          throw new Error('Docs index should not be loaded in this test.');
        },
        {
          signIn,
          runCli: async ({ command, cwd }) => {
            runs.push({ command });
            return {
              ok: false,
              code: cliFailureCode,
              message: 'stacktape whoami needs the Stacktape Console.',
              cliReportedResult: true,
              events: [],
              logEvents: [],
              outputEvents: [],
              resolvedContext: { cwd: cwd || process.cwd() }
            };
          }
        }
      ),
    serverTransport
  );
  const client = new Client(
    { name: 'stacktape-sign-in-test', version: '1.0.0' },
    { supportedProtocolVersions: ['2025-11-25'], versionNegotiation: { mode: 'legacy' }, capabilities: {} }
  );
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await handle.close();
  });

  const outputs: string[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    outputs.push(JSON.stringify(result));
    return result.structuredContent as Output;
  };
  return {
    api,
    saved,
    runs,
    outputs,
    signIn: (args: Record<string, unknown>) => call('stacktape_sign_in', args),
    cli: (args: Record<string, unknown>) => call('stacktape_cli', args)
  };
};

const deviceCodeRequests = (api: Awaited<ReturnType<typeof connect>>['api']) =>
  api.authCalls.filter(({ path }) => path === '/device/code').length;

const expectNoSecrets = (outputs: string[]) => {
  const everything = outputs.join('\n');
  for (const secret of [LOOPBACK_API_KEY, LOOPBACK_SESSION_TOKEN, LOOPBACK_DEVICE_CODE]) {
    expect(everything).not.toContain(secret);
  }
};

test('start returns the link and the code at once, and status reports the sign-in once the browser approves', async () => {
  const server = await connect({ answers: ['authorization_pending', 'authorization_pending', 'approve'] });

  const started = await server.signIn({ action: 'start' });
  expect(started).toMatchObject({ ok: true, code: 'SIGN_IN_PENDING' });
  expect(started.data?.signIn).toMatchObject({
    status: 'waiting-for-approval',
    link: LINK,
    code: LOOPBACK_USER_CODE
  });
  expect(started.data?.signIn?.expiresInSeconds).toBeGreaterThan(60);
  expect(started.nextActions?.join(' ')).toContain('approve only if you asked to sign in here');
  expect(server.saved).toEqual([]);

  const finished = await server.signIn({ action: 'status', waitSeconds: 20 });
  expect(finished).toMatchObject({
    ok: true,
    code: 'SIGNED_IN',
    message: 'This machine is signed in to Stacktape as dev@example.com, organization Operations Org.'
  });
  expect(server.saved).toEqual([LOOPBACK_API_KEY]);
  // Reported again for an agent that asks twice, and nothing is signed in a second time.
  expect(await server.signIn({ action: 'status' })).toMatchObject({ code: 'SIGNED_IN' });
  expect(server.saved).toHaveLength(1);
  expectNoSecrets(server.outputs);
});

test('a second start while the first one waits shows the same link instead of a second code', async () => {
  const server = await connect({ answers: ['authorization_pending'] });

  // Agents call tools in parallel: two starts at once, then one more.
  const [first, second] = await Promise.all([server.signIn({ action: 'start' }), server.signIn({ action: 'start' })]);
  const third = await server.signIn({ action: 'start' });

  expect(first.data?.signIn?.link).toBe(LINK);
  expect(second.data?.signIn?.link).toBe(LINK);
  expect(third.data?.signIn?.link).toBe(LINK);
  expect(deviceCodeRequests(server.api)).toBe(1);
  // Still waiting after a bounded wait: the call returns instead of holding the agent until the code expires.
  expect(await server.signIn({ action: 'status', waitSeconds: 0.2 })).toMatchObject({ code: 'SIGN_IN_PENDING' });

  expect(await server.signIn({ action: 'cancel' })).toMatchObject({ ok: true, code: 'SIGN_IN_CANCELLED' });
  expect(await server.signIn({ action: 'status' })).toMatchObject({ ok: false, code: 'NO_SIGN_IN_IN_PROGRESS' });
  expect(server.saved).toEqual([]);
});

test('an account in several organizations is signed in to the one the user chose, and to no other', async () => {
  const server = await connect({
    answers: ['approve'],
    organizations: [
      { id: 'org_acme', name: 'Acme' },
      { id: 'org_personal', name: 'dev-personal-org' }
    ]
  });

  await server.signIn({ action: 'start' });
  const choose = await server.signIn({ action: 'status', waitSeconds: 20 });
  expect(choose).toMatchObject({ ok: true, code: 'SIGN_IN_CHOOSE_ORGANIZATION' });
  expect(choose.data?.signIn?.organizations).toEqual([
    { id: 'org_acme', name: 'Acme' },
    { id: 'org_personal', name: 'Personal organization' }
  ]);
  expect(choose.nextActions?.join(' ')).toContain('Do not choose for them');

  expect(await server.signIn({ action: 'organization', organizationId: 'org_other' })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR'
  });
  expect(await server.signIn({ action: 'organization' })).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(server.saved).toEqual([]);

  expect(await server.signIn({ action: 'organization', organizationId: 'org_acme' })).toMatchObject({
    ok: true,
    code: 'SIGNED_IN'
  });
  expect(server.saved).toEqual([LOOPBACK_API_KEY]);
  expect(
    server.api.calls.filter(({ procedure }) => procedure === 'exchangeTokenForApiKey').map(({ input }) => input)
  ).toEqual([
    { sessionToken: LOOPBACK_SESSION_TOKEN, listOrganizationsOnly: true },
    { sessionToken: LOOPBACK_SESSION_TOKEN, organizationId: 'org_acme', machineName: hostname() }
  ]);
  expectNoSecrets(server.outputs);
});

test.each([
  ['access_denied', 'SIGN_IN_DENIED'],
  ['expired_token', 'SIGN_IN_EXPIRED']
] as const)('a sign-in that ends with %s stores nothing and says why', async (answer, code) => {
  const server = await connect({ answers: [answer] });

  await server.signIn({ action: 'start' });
  const ended = await server.signIn({ action: 'status', waitSeconds: 20 });

  expect(ended).toMatchObject({ ok: false, code });
  expect(ended.message).toContain('Nothing changed on this machine');
  expect(server.saved).toEqual([]);
});

test('a server started with STACKTAPE_API_KEY refuses to sign in, because that key would still be the one used', async () => {
  const server = await connect({ answers: ['approve'], environmentApiKey: true });

  const refused = await server.signIn({ action: 'start' });

  expect(refused).toMatchObject({ ok: false, code: 'ENVIRONMENT_API_KEY_IN_USE' });
  expect(refused.nextActions?.join(' ')).toContain('outside this conversation');
  expect(deviceCodeRequests(server.api)).toBe(0);
});

test('a sign-in address outside the Console is never shown', async () => {
  const server = await connect({ answers: ['approve'], consoleOrigin: 'https://console.stacktape.com' });

  const refused = await server.signIn({ action: 'start' });

  expect(refused).toMatchObject({ ok: false, code: 'SIGN_IN_FAILED' });
  expect(server.outputs.join('\n')).not.toContain(LOOPBACK_VERIFICATION_URI);
  expect(server.outputs.join('\n')).not.toContain(LOOPBACK_USER_CODE);
  // The attempt is dropped: an approval of the hidden code signs nothing in.
  await Bun.sleep(300);
  expect(server.saved).toEqual([]);
});

test('a command that needs the Console offers the sign-in, and never starts one', async () => {
  const server = await connect({ answers: ['approve'] });

  const failed = await server.cli({ action: 'run', command: 'whoami' });
  expect(failed).toMatchObject({ ok: false, code: 'CONSOLE_SIGN_IN_REQUIRED' });
  expect(failed.nextActions?.[0]).toContain('ask whether they want to sign in now');
  expect(failed.nextActions?.[1]).toContain('stacktape_sign_in action=start');

  const login = await server.cli({ action: 'run', command: 'login' });
  expect(login).toMatchObject({ ok: false, code: 'UNSUPPORTED_COMMAND' });
  expect(login.message).toContain('stacktape_sign_in');
  expect(login.nextActions?.[0]).toContain('stacktape_sign_in action=start');

  expect(server.runs).toEqual([{ command: 'info:whoami' }]);
  expect(deviceCodeRequests(server.api)).toBe(0);
});

/** A promise a test settles when it wants the held step to go on. */
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return {
    open,
    waiting,
    pass: async () => {
      reached();
      await opened;
    }
  };
};

test('a cancel that arrives while the approved key is being stored does not claim that nothing changed', async () => {
  const save = gate();
  const server = await connect({ answers: ['approve'], beforeSave: save.pass });

  await server.signIn({ action: 'start' });
  await save.waiting;
  const tooLate = await server.signIn({ action: 'cancel' });
  save.open();

  expect(tooLate).toMatchObject({ ok: false, code: 'SIGN_IN_ALREADY_APPROVED' });
  expect(await server.signIn({ action: 'status', waitSeconds: 20 })).toMatchObject({ ok: true, code: 'SIGNED_IN' });
  expect(server.saved).toEqual([LOOPBACK_API_KEY]);
});

test('a cancel while the sign-in is starting also stops a second start that was waiting behind it', async () => {
  const deviceCode = gate();
  const server = await connect({ answers: ['approve'], beforeDeviceCode: deviceCode.pass });

  const starts = [server.signIn({ action: 'start' }), server.signIn({ action: 'start' })];
  await deviceCode.waiting;
  // Asked meanwhile, the server knows a sign-in is under way.
  expect(await server.signIn({ action: 'status', waitSeconds: 0 })).toMatchObject({ code: 'SIGN_IN_PENDING' });
  const cancelled = await server.signIn({ action: 'cancel' });
  deviceCode.open();

  expect(cancelled).toMatchObject({ ok: true, code: 'SIGN_IN_CANCELLED' });
  for (const started of await Promise.all(starts)) {
    expect(started).toMatchObject({ code: 'SIGN_IN_CANCELLED' });
    expect(started.data?.signIn).toBeUndefined();
  }
  expect(deviceCodeRequests(server.api)).toBe(1);
  // The one code that was issued is abandoned: its approval signs nothing in.
  await Bun.sleep(300);
  expect(await server.signIn({ action: 'status' })).toMatchObject({ code: 'NO_SIGN_IN_IN_PROGRESS' });
  expect(server.saved).toEqual([]);
});

test('an organization choice that outlived its approval can be replaced by a new sign-in', async () => {
  const server = await connect({
    answers: ['approve'],
    sessionExpired: true,
    organizations: [
      { id: 'org_acme', name: 'Acme' },
      { id: 'org_other', name: 'Other' }
    ]
  });

  await server.signIn({ action: 'start' });
  await server.signIn({ action: 'status', waitSeconds: 20 });
  const failed = await server.signIn({ action: 'organization', organizationId: 'org_acme' });
  expect(failed).toMatchObject({ ok: false, code: 'SIGN_IN_CHOOSE_ORGANIZATION' });
  expect(failed.message).toContain('Session expired');
  expect(failed.nextActions?.join(' ')).toContain('stacktape_sign_in action=start');

  // Not the same unusable list again: a new code to approve.
  expect(await server.signIn({ action: 'start' })).toMatchObject({ ok: true, code: 'SIGN_IN_PENDING' });
  expect(deviceCodeRequests(server.api)).toBe(2);
  expect(server.saved).toEqual([]);
});

test('a rejected key is reported as rejected, not as a command that needs the Console', async () => {
  const server = await connect({ answers: ['approve'], cliFailureCode: 'STACKTAPE_API_KEY_REVOKED' });

  const failed = await server.cli({ action: 'run', command: 'whoami' });

  expect(failed).toMatchObject({ ok: false, code: 'STACKTAPE_API_KEY_REVOKED' });
  expect(failed.nextActions?.[0]).toContain('was rejected');
  expect(failed.nextActions?.[0]).not.toContain('needs a Stacktape Console sign-in');
  expect(failed.nextActions?.[1]).toContain('stacktape_sign_in action=start');
});
