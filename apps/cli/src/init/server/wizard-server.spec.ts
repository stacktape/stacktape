import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { startWizardServer, type WizardServer, type WizardServerHooks, type WizardState } from './wizard-server';
import type { WizardSignInAction } from './wizard-sign-in';

let server: WizardServer | undefined;

const baseState: WizardState = {
  phase: 'analysing',
  projectName: 'orders',
  timeline: [],
  answers: {}
};

/** What the server passed to its hooks, in order. Both reset by each `start()`. */
let startedAnalyses: Array<{ agentId: string; modelId: string }> = [];
let deployed: Array<{
  stage: string;
  region: string;
  expected: { kind: 'check' | 'create' } | { kind: 'update'; stackId: string };
  connectAwsAccount?: boolean;
}> = [];
let signInActions: WizardSignInAction[] = [];
let consoleConnects = 0;

const start = async ({
  onAccountBoxShown,
  ...overrides
}: Partial<Parameters<typeof startWizardServer>[0]> & Pick<WizardServerHooks, 'onAccountBoxShown'> = {}) => {
  startedAnalyses = [];
  deployed = [];
  signInActions = [];
  consoleConnects = 0;
  server = await startWizardServer({
    initialState: baseState,
    hooks: {
      onAnswer: (id, value) => ({ ...baseState, answers: { [id]: value } }),
      onMode: () => baseState,
      onPreference: (change) => ({
        ...baseState,
        preferences: {
          capacity: change.key === 'capacity' ? change.value : 'balanced',
          availability: change.key === 'availability' ? change.value : 'single',
          dataProtection: change.key === 'dataProtection' ? change.value : 'protected',
          databaseAccess: change.key === 'databaseAccess' ? change.value : 'private'
        }
      }),
      onStart: (choice) => {
        startedAnalyses.push(choice);
      },
      onStopAnalysis: () => baseState,
      onWrite: () => {},
      onDeploy: (input) => {
        deployed.push(input);
      },
      onPipeline: () => {},
      onCodingAgentSetup: () => {},
      onRecheck: () => baseState,
      onSignIn: (action) => {
        signInActions.push(action);
      },
      onConnectConsole: () => {
        consoleConnects += 1;
      },
      onAccountBoxShown
    },
    ...overrides
  });
  const token = new URL(server.url).hash.replace('#token=', '');
  return { server, token, origin: `http://127.0.0.1:${server.port}` };
};

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const handshake = async (origin: string, token: string) => {
  const response = await fetch(`${origin}/api/handshake?token=${token}`, {
    method: 'POST',
    headers: { Origin: origin }
  });
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { response, cookie, body: (await response.json()) as { csrfToken?: string; error?: string } };
};

describe('binding', () => {
  it('listens on loopback only, on a random port', async () => {
    const { server: started } = await start();

    expect(started.port).toBeGreaterThan(0);
    expect(started.url.startsWith('http://127.0.0.1:')).toBe(true);
  });

  it('puts the one-time token in the fragment, which is never sent to a server', async () => {
    const { server: started } = await start();

    expect(started.url).toContain('/#token=');
    expect(new URL(started.url).search).toBe('');
  });
});

describe('handshake', () => {
  it('exchanges the token for a cookie and a CSRF token', async () => {
    const { origin, token } = await start();

    const { response, cookie, body } = await handshake(origin, token);

    expect(response.status).toBe(200);
    expect(cookie).toContain('stacktape_init=');
    expect(body.csrfToken).toBeTruthy();
  });

  it('spends the token, so a link left in shell history is useless', async () => {
    const { origin, token } = await start();
    await handshake(origin, token);

    const second = await handshake(origin, token);

    expect(second.response.status).toBe(401);
  });

  it('rejects a wrong token', async () => {
    const { origin } = await start();

    expect((await handshake(origin, 'not-the-token')).response.status).toBe(401);
  });
});

describe('origin checking', () => {
  it('rejects a request from another origin even with a valid cookie', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    // The DNS-rebinding case: an attacker can point a hostname at loopback but cannot forge Origin.
    const response = await fetch(`${origin}/api/state`, {
      headers: { Origin: 'http://evil.test', Cookie: cookie }
    });

    expect(response.status).toBe(403);
  });
});

describe('authorisation', () => {
  it('refuses the API without a session cookie', async () => {
    const { origin } = await start();

    const response = await fetch(`${origin}/api/state`, { headers: { Origin: origin } });

    expect(response.status).toBe(401);
  });

  it('serves state once authorised', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } });

    expect(response.status).toBe(200);
    expect(((await response.json()) as WizardState).projectName).toBe('orders');
  });

  it('sets a deny-by-default content security policy on every response', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } });

    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('x-frame-options')).toBe('DENY');
  });
});

describe('serving the interface', () => {
  it('sends a file that the release stores compressed as the original', async () => {
    const staticRoot = await mkdtemp(join(tmpdir(), 'stacktape-wizard-static-'));
    try {
      await writeFile(join(staticRoot, 'index.html'), '<script src="/app.js"></script>');
      await writeFile(join(staticRoot, 'app.js.br'), brotliCompressSync('console.info("wizard")'));
      const { origin } = await start({ staticRoot });
      const load = (path: string) =>
        fetch(`${origin}${path}`, { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' } });

      const script = await load('/app.js');

      expect(await script.text()).toBe('console.info("wizard")');
      expect(script.headers.get('content-type')).toContain('javascript');
      expect(script.headers.get('content-encoding')).toBeNull();
      expect(await (await load('/')).text()).toContain('/app.js');
    } finally {
      await rm(staticRoot, { recursive: true, force: true });
    }
  });
});

describe('showing a repository file', () => {
  const requested: string[] = [];
  const startWithFiles = () =>
    start({
      hooks: {
        onAnswer: () => baseState,
        onMode: () => baseState,
        onPreference: () => baseState,
        onStart: () => {},
        onStopAnalysis: () => baseState,
        onWrite: () => {},
        onDeploy: () => {},
        onPipeline: () => {},
        onCodingAgentSetup: () => {},
        onRecheck: () => baseState,
        onSignIn: () => {},
        onConnectConsole: () => {},
        onFile: async (path) => {
          requested.push(path);
          return { path, status: 'not-shown', reason: 'not-seen' };
        }
      }
    });

  it('needs the session cookie and the CSRF token, and leaves the path to the file rules', async () => {
    const { origin, token } = await startWithFiles();
    const { cookie, body } = await handshake(origin, token);
    const url = `${origin}/api/file?path=${encodeURIComponent('../.ssh/id_rsa')}`;

    expect((await fetch(url, { headers: { Origin: origin } })).status).toBe(401);
    expect((await fetch(url, { headers: { Origin: origin, Cookie: cookie } })).status).toBe(403);
    expect(
      (await fetch(url, { headers: { Origin: 'http://evil.test', Cookie: cookie, 'x-csrf-token': body.csrfToken! } }))
        .status
    ).toBe(403);
    expect(requested).toEqual([]);

    const response = await fetch(url, { headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': body.csrfToken! } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ path: '../.ssh/id_rsa', status: 'not-shown', reason: 'not-seen' });
    expect(requested).toEqual(['../.ssh/id_rsa']);
  });
});

describe('listing the repository tree', () => {
  let calls = 0;
  const startWithTree = () =>
    start({
      hooks: {
        onAnswer: () => baseState,
        onMode: () => baseState,
        onPreference: () => baseState,
        onStart: () => {},
        onStopAnalysis: () => baseState,
        onWrite: () => {},
        onDeploy: () => {},
        onPipeline: () => {},
        onCodingAgentSetup: () => {},
        onRecheck: () => baseState,
        onSignIn: () => {},
        onConnectConsole: () => {},
        onTree: async () => {
          calls += 1;
          return { files: ['package.json', 'src/index.ts'], truncated: false };
        }
      }
    });

  /** A request with a Host header of our choosing, which `fetch` does not allow. */
  const withHost = (origin: string, host: string, headers: Record<string, string>) =>
    new Promise<number>((resolveStatus, reject) => {
      const { port } = new URL(origin);
      const outgoing = request(
        { host: '127.0.0.1', port, path: '/api/tree', headers: { ...headers, Host: host } },
        (incoming) => {
          incoming.resume();
          resolveStatus(incoming.statusCode ?? 0);
        }
      );
      outgoing.on('error', reject);
      outgoing.end();
    });

  it('needs the session cookie, the page origin and host, and the CSRF token', async () => {
    const { origin, token } = await startWithTree();
    const { cookie, body } = await handshake(origin, token);
    const url = `${origin}/api/tree`;
    const csrf = body.csrfToken!;

    expect((await fetch(url, { headers: { Origin: origin } })).status).toBe(401);
    expect((await fetch(url, { headers: { Origin: origin, Cookie: 'stacktape_init=guess' } })).status).toBe(401);
    expect((await fetch(url, { headers: { Origin: origin, Cookie: cookie } })).status).toBe(403);
    expect(
      (await fetch(url, { headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': 'not-the-token' } })).status
    ).toBe(403);
    expect(
      (await fetch(url, { headers: { Origin: 'http://evil.test', Cookie: cookie, 'x-csrf-token': csrf } })).status
    ).toBe(403);
    // DNS rebinding: a page on another name resolved to loopback sends its own Host.
    expect(await withHost(origin, `evil.test:${new URL(origin).port}`, { Cookie: cookie, 'x-csrf-token': csrf })).toBe(
      403
    );
    expect(calls).toBe(0);

    const response = await fetch(url, { headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': csrf } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ files: ['package.json', 'src/index.ts'], truncated: false });
    expect(calls).toBe(1);
  });

  it('is only a read: other methods are not the tree', async () => {
    const { origin, token } = await startWithTree();
    const { cookie, body } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/tree`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': body.csrfToken! }
    });
    expect(response.status).toBe(404);
    expect(calls).toBe(1);
  });
});

describe("reading the project's .env values", () => {
  let calls = 0;
  const startWithValues = () =>
    start({
      hooks: {
        onAnswer: () => baseState,
        onMode: () => baseState,
        onPreference: () => baseState,
        onStart: () => {},
        onStopAnalysis: () => baseState,
        onWrite: () => {},
        onDeploy: () => {},
        onPipeline: () => {},
        onCodingAgentSetup: () => {},
        onRecheck: () => baseState,
        onSignIn: () => {},
        onConnectConsole: () => {},
        onEnvironmentValues: async () => {
          calls += 1;
          return { file: '.env', values: [{ name: 'DOMAIN', value: 'example.org' }] };
        }
      }
    });

  it('needs the session cookie, the page origin and the CSRF token', async () => {
    const { origin, token } = await startWithValues();
    const { cookie, body } = await handshake(origin, token);
    const url = `${origin}/api/environment-values`;

    expect((await fetch(url, { headers: { Origin: origin } })).status).toBe(401);
    expect((await fetch(url, { headers: { Origin: origin, Cookie: cookie } })).status).toBe(403);
    expect(
      (await fetch(url, { headers: { Origin: 'http://evil.test', Cookie: cookie, 'x-csrf-token': body.csrfToken! } }))
        .status
    ).toBe(403);
    expect(calls).toBe(0);

    const response = await fetch(url, { headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': body.csrfToken! } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ file: '.env', values: [{ name: 'DOMAIN', value: 'example.org' }] });
  });
});

describe('resuming after a reload', () => {
  it('continues on the cookie once the token has been spent', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    // The page cleared the token from its address bar, so a reload has only the cookie.
    const resumed = await fetch(`${origin}/api/session`, { headers: { Origin: origin, Cookie: cookie } });

    expect(resumed.status).toBe(200);
    const body = (await resumed.json()) as { csrfToken: string; state: WizardState };
    expect(body.csrfToken).toBeTruthy();
    expect(body.state.projectName).toBe('orders');
  });

  it('refuses to resume without a session cookie', async () => {
    const { origin } = await start();

    expect((await fetch(`${origin}/api/session`, { headers: { Origin: origin } })).status).toBe(401);
  });
});

describe('problems for the session summary', () => {
  it('takes a page crash with the CSRF token only, and passes on a few of many', async () => {
    const crashes: string[] = [];
    const {
      server: running,
      origin,
      token
    } = await start({
      hooks: { onPageCrash: (crash: { type: string }) => crashes.push(crash.type) } as never
    });
    const { cookie, body } = await handshake(origin, token);
    const report = (csrfToken: string) =>
      fetch(`${origin}/api/page-crash`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({
          name: 'TypeError',
          stack: `TypeError: x\n    at Review (${origin}/assets/index.js:1:2)`
        })
      });
    expect((await report('wrong')).status).toBe(403);
    expect(crashes).toEqual([]);
    for (let crash = 0; crash < 7; crash += 1) expect((await report(body.csrfToken ?? '')).status).toBe(200);
    expect(crashes).toHaveLength(5);
    expect(running.problems()).toEqual({ failedActions: [], pageCrashes: 7 });
  });

  it('names the actions that failed, and not the ones refused at the door', async () => {
    const {
      server: running,
      origin,
      token
    } = await start({
      hooks: {
        onWrite: () => {
          throw new Error('/home/jane/orders is read-only');
        }
      } as never
    });
    const { cookie, body } = await handshake(origin, token);
    const post = (path: string, csrfToken: string) =>
      fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ format: 'yaml' })
      });
    await (await post('/api/deploy', 'wrong')).text();
    await (await post('/api/orders-api', body.csrfToken ?? '')).text();
    expect(running.problems().failedActions).toEqual([]);
    await (await post('/api/write', body.csrfToken ?? '')).text();
    await (await post('/api/write', body.csrfToken ?? '')).text();
    running.publish({ ...baseState, phase: 'failed' });
    expect(running.problems().failedActions).toEqual(['analysis', 'write']);
  });

  it('names a sign-in or a connection that failed after its request was answered, and nothing of why', async () => {
    const { server: running } = await start();
    const why = 'jane@acme.io may not do that';
    running.publish({ ...baseState, awsSignIn: { status: 'failed', detail: why } });
    running.publish({ ...baseState, awsKeys: { status: 'failed', detail: why } });
    running.publish({ ...baseState, consoleConnection: { status: 'failed', detail: why } });
    running.publish({ ...baseState, signIn: { step: 'signed-out', error: { code: 'failed', message: why } } });
    expect(running.problems().failedActions).toEqual(['aws-keys', 'aws-sign-in', 'console-connection', 'sign-in']);
  });
});

describe('answering a question', () => {
  it('requires the CSRF token, not just the cookie', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    // A cookie alone would let any other open tab answer questions on the user's behalf.
    const response = await fetch(`${origin}/api/answer`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'stage-intent', value: 'trial' })
    });

    expect(response.status).toBe(403);
  });

  it('records an answer when the CSRF token is present', async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/answer`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': body.csrfToken ?? ''
      },
      body: JSON.stringify({ id: 'stage-intent', value: 'trial' })
    });

    expect(response.status).toBe(200);
    expect(((await response.json()) as WizardState).answers['stage-intent']).toBe('trial');
  });

  it('rejects a malformed body', async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/answer`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': body.csrfToken ?? ''
      },
      body: JSON.stringify({ id: 42 })
    });

    expect(response.status).toBe(400);
  });
});

describe('changing an infrastructure preference', () => {
  const change = async (payload: unknown, withCsrf = true) => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);
    return fetch(`${origin}/api/preferences`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        ...(withCsrf ? { 'x-csrf-token': body.csrfToken ?? '' } : {})
      },
      body: JSON.stringify(payload)
    });
  };

  it('accepts only a closed preference key and value pair', async () => {
    const response = await change({ key: 'databaseAccess', value: 'public' });

    expect(response.status).toBe(200);
    expect(((await response.json()) as WizardState).preferences?.databaseAccess).toBe('public');
  });

  it('rejects a missing CSRF token and mismatched or unknown values', async () => {
    expect((await change({ key: 'capacity', value: 'performance' }, false)).status).toBe(403);
    expect((await change({ key: 'capacity', value: 'private' })).status).toBe(400);
    expect((await change({ key: 'notifications', value: 'everything' })).status).toBe(400);
  });
});

describe('state versioning', () => {
  it('numbers every state it serves, so the page can drop a stale reply', async () => {
    const { origin, token, server: started } = await start();
    const { cookie, body } = await handshake(origin, token);

    const first = (body as unknown as { state: WizardState }).state.revision;
    started.publish({ ...baseState, phase: 'reviewing' });
    const second = (
      (await (
        await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } })
      ).json()) as WizardState
    ).revision;

    expect(first).toBeGreaterThan(0);
    // Strictly increasing is the whole contract: the page compares these and keeps the larger.
    expect(second).toBeGreaterThan(first!);
  });
});

describe('starting the analysis', () => {
  it('requires the CSRF token, because starting spends the user’s subscription', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/start`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude-code', modelId: 'claude-opus-5-5' })
    });

    expect(response.status).toBe(403);
  });

  it('passes the chosen agent and model through', async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/start`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': body.csrfToken ?? ''
      },
      body: JSON.stringify({ agentId: 'claude-code', modelId: 'claude-sonnet-5-5' })
    });

    expect(response.status).toBe(200);
    expect(startedAnalyses).toEqual([{ agentId: 'claude-code', modelId: 'claude-sonnet-5-5' }]);
  });

  it('rejects a body that is not two strings', async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/start`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': body.csrfToken ?? ''
      },
      body: JSON.stringify({ agentId: { toString: 'claude-code' } })
    });

    expect(response.status).toBe(400);
  });
});

describe('deploying', () => {
  /** One server, one handshake, many requests — so what reached the hook can be asserted at the end. */
  const opened = async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);
    const csrfToken = body.csrfToken ?? '';
    return {
      post: (payload: unknown, withCsrf = true) =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers: {
            Origin: origin,
            Cookie: cookie,
            'Content-Type': 'application/json',
            ...(withCsrf ? { 'x-csrf-token': csrfToken } : {})
          },
          body: JSON.stringify(payload)
        })
    };
  };

  it('requires the CSRF token, because this one spends money', async () => {
    const { post } = await opened();
    expect((await post({ stage: 'dev', region: 'eu-west-1' }, false)).status).toBe(403);
    expect(deployed).toEqual([]);
  });

  it('passes a valid stage and region through', async () => {
    const { post } = await opened();
    expect((await post({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' } })).status).toBe(200);
    expect(deployed).toEqual([
      { stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' }, connectAwsAccount: false }
    ]);
  });

  it('connects the AWS account first only when the page asks with an explicit true', async () => {
    const { post } = await opened();
    await post({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' }, connectAwsAccount: true });
    await post({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' }, connectAwsAccount: 'yes' });
    expect(deployed.map(({ connectAwsAccount }) => connectAwsAccount)).toEqual([true, false]);
  });

  it('refuses anything that is not a stage and a region', async () => {
    const { post } = await opened();
    // Both of these end up on a command line. A stage is short and lowercase; a region looks like a
    // region. Neither is free text, and neither is left for the CLI downstream to notice.
    const rejected = [
      { stage: 'dev; rm -rf /', region: 'eu-west-1' },
      { stage: 'dev', region: '../../etc' },
      { stage: 'a-very-long-stage-name', region: 'eu-west-1' },
      { stage: 'Dev', region: 'eu-west-1' },
      { stage: 'dev' },
      { region: 'eu-west-1' }
    ];
    const statuses = await Promise.all(rejected.map(async (payload) => (await post(payload)).status));

    expect(statuses).toEqual(rejected.map(() => 400));
    expect(deployed).toEqual([]);
  });

  it('requires a closed target-confirmation shape', async () => {
    const { post } = await opened();
    const rejected = [
      { stage: 'dev', region: 'eu-west-1' },
      { stage: 'dev', region: 'eu-west-1', expected: { kind: 'anything' } },
      { stage: 'dev', region: 'eu-west-1', expected: { kind: 'update' } },
      { stage: 'dev', region: 'eu-west-1', expected: { kind: 'update', stackId: '' } },
      { stage: 'dev', region: 'eu-west-1', expected: { kind: 'update', stackId: 'x'.repeat(2_049) } }
    ];

    expect(await Promise.all(rejected.map(async (payload) => (await post(payload)).status))).toEqual(
      rejected.map(() => 400)
    );
    expect(deployed).toEqual([]);
  });
});

describe('signing in from the page', () => {
  const ROUTES = ['start', 'organization', 'cancel', 'sign-up', 'sign-in', 'code', 'resend'];

  const opened = async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);
    const csrfToken = body.csrfToken ?? '';
    return {
      post: (route: string, payload: unknown, { withCookie = true, withCsrf = true } = {}) =>
        fetch(`${origin}/api/sign-in/${route}`, {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...(withCookie ? { Cookie: cookie } : {}),
            ...(withCsrf ? { 'x-csrf-token': csrfToken } : {})
          },
          body: JSON.stringify(payload)
        })
    };
  };

  it('requires the session cookie and the CSRF token on every step', async () => {
    const { post } = await opened();

    for (const route of ROUTES) {
      expect((await post(route, { organizationId: 'org_1' }, { withCookie: false })).status).toBe(401);
      // A cookie alone would let any other open tab start or cancel a sign-in.
      expect((await post(route, { organizationId: 'org_1' }, { withCsrf: false })).status).toBe(403);
    }
    expect(signInActions).toEqual([]);
  });

  it('passes each step through as a closed action', async () => {
    const { post } = await opened();

    expect((await post('start', {})).status).toBe(200);
    expect((await post('start', { provider: 'google' })).status).toBe(200);
    expect((await post('organization', { organizationId: 'org_1' })).status).toBe(200);
    expect((await post('cancel', {})).status).toBe(200);
    expect((await post('sign-up', { email: 'dev@example.com', password: 'correct horse' })).status).toBe(200);
    expect((await post('sign-in', { email: 'dev@example.com', password: 'correct horse' })).status).toBe(200);
    expect((await post('code', { code: '123456' })).status).toBe(200);
    expect((await post('resend', {})).status).toBe(200);

    expect(signInActions).toEqual([
      { kind: 'start' },
      {
        kind: 'start',
        window: { provider: 'google', returnAddress: `http://127.0.0.1:${server!.port}/sign-in/return` }
      },
      { kind: 'organization', organizationId: 'org_1' },
      { kind: 'cancel' },
      { kind: 'sign-up', email: 'dev@example.com', password: 'correct horse' },
      { kind: 'sign-in', email: 'dev@example.com', password: 'correct horse' },
      { kind: 'code', code: '123456' },
      { kind: 'resend' }
    ]);
  });

  it('refuses anything that is not exactly one of those shapes', async () => {
    const { post } = await opened();
    const rejected: Array<[string, unknown]> = [
      ['sign-up', { email: 'dev@example.com' }],
      ['sign-up', { email: 'not an address', password: 'correct horse' }],
      ['sign-in', { email: 'dev@example.com', password: '' }],
      ['sign-in', { email: 'dev@example.com', password: ['correct horse'] }],
      ['code', { code: '12345' }],
      ['code', { code: 123456 }],
      ['google', {}],
      ['start', { provider: 'gitlab' }],
      ['start', { provider: ['google'] }],
      ['organization', { organizationId: '' }],
      ['organization', { organizationId: ['org_1'] }],
      ['organization', { organizationId: 'x'.repeat(201) }],
      ['api-key', { apiKey: 'anything' }]
    ];

    const statuses = await Promise.all(rejected.map(async ([route, payload]) => (await post(route, payload)).status));

    expect(statuses).toEqual(rejected.map(() => 400));
    expect(signInActions).toEqual([]);
  });
});

describe('a sign-in window coming back', () => {
  const arrive = (port: number, host: string, path = '/sign-in/return?code=the-code&state=the-state') =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      request(
        {
          host: '127.0.0.1',
          port,
          path,
          headers: { Host: host, Accept: 'text/html', 'Sec-Fetch-Site': 'cross-site' }
        },
        (response) => {
          let body = '';
          response.on('data', (chunk) => (body += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
        }
      )
        .on('error', reject)
        .end();
    });

  it('is taken from another site at one path, for this server only, and never repeats what it carried', async () => {
    const returned: string[] = [];
    const { port } = (
      await start({
        hooks: {
          ...({} as WizardServerHooks),
          onSignInReturn: (parameters) => {
            returned.push(parameters.toString());
            return parameters.get('state') === 'the-state';
          }
        }
      })
    ).server;
    const own = await arrive(port, `127.0.0.1:${port}`);
    expect(own.status).toBe(200);
    expect(own.body).toContain('You can close this window.');
    expect(own.body).not.toContain('the-code');
    expect((await arrive(port, `localhost:${port}`)).status).toBe(200);
    const unknown = await arrive(port, `127.0.0.1:${port}`, '/sign-in/return?code=x&state=%3Cscript%3E');
    expect(unknown.body).toContain('This sign-in is over.');
    expect(unknown.body).not.toContain('<script>x');

    // A name that was pointed at this machine, another port, and every other path stay closed to other sites.
    for (const host of [`attacker.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1']) {
      expect((await arrive(port, host)).status).toBe(403);
    }
    expect((await arrive(port, `127.0.0.1:${port}`, '/sign-in/return/more?code=x')).status).toBe(403);
    expect((await arrive(port, `127.0.0.1:${port}`, '/api/state')).status).toBe(403);
    expect(returned).toHaveLength(3);
  });
});

describe('the sign-up box', () => {
  it('says which screen showed it, and nothing without the CSRF token', async () => {
    const shown: string[] = [];
    const { origin, token } = await start({ onAccountBoxShown: (screen) => shown.push(screen) });
    const { cookie, body } = await handshake(origin, token);
    const post = (screen: string, withCsrf = true) =>
      fetch(`${origin}/api/account-box/${screen}`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, ...(withCsrf ? { 'x-csrf-token': body.csrfToken ?? '' } : {}) }
      });

    expect((await post('deploy', false)).status).toBe(403);
    expect((await post('elsewhere')).status).toBe(404);
    expect(shown).toEqual([]);

    expect((await post('deploy')).status).toBe(200);
    expect((await post('deploy_failed')).status).toBe(200);
    expect(shown).toEqual(['deploy', 'deploy_failed']);
  });
});

describe('the Console offer after a deploy', () => {
  it('passes connect through, and nothing without the CSRF token', async () => {
    const { origin, token } = await start();
    const { cookie, body } = await handshake(origin, token);
    const post = (action: string, withCsrf = true) =>
      fetch(`${origin}/api/console-connection/${action}`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, ...(withCsrf ? { 'x-csrf-token': body.csrfToken ?? '' } : {}) }
      });

    expect((await post('connect', false)).status).toBe(403);
    expect((await post('disconnect')).status).toBe(404);
    expect(consoleConnects).toBe(0);

    expect((await post('connect')).status).toBe(200);
    expect(consoleConnects).toBe(1);
  });
});

describe('live reload', () => {
  it('sends a named reload event, distinct from a state update', async () => {
    const { origin, token, server: started } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/events`, { headers: { Origin: origin, Cookie: cookie } });
    const reader = response.body!.getReader();
    await reader.read();

    started.publishReload();
    const frame = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    // Named, so the page can tell "reload yourself" from "here is new state" without parsing the
    // payload to find out which it got.
    expect(frame).toContain('event: reload');
  });

  it('does not watch anything unless asked to', async () => {
    // A released CLI serves a bundle that cannot change underneath it; watching would hold a file
    // handle open waiting for something that never happens.
    const { server: started } = await start();

    expect(typeof started.publishReload).toBe('function');
  });
});

describe('event stream', () => {
  it('sends the current state immediately, so a late page is never blank', async () => {
    const { origin, token } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/events`, { headers: { Origin: origin, Cookie: cookie } });
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    expect(first.startsWith('data: ')).toBe(true);
    expect(first).toContain('"projectName":"orders"');
  });

  it('pushes later updates to a connected page', async () => {
    const { origin, token, server: started } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/events`, { headers: { Origin: origin, Cookie: cookie } });
    const reader = response.body!.getReader();
    await reader.read();

    started.publish({ ...baseState, phase: 'reviewing' });
    const update = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    expect(update).toContain('"phase":"reviewing"');
  });

  it('says goodbye when the CLI ends, so the page does not wait for it', async () => {
    const { origin, token, server: started } = await start();
    const { cookie } = await handshake(origin, token);

    const response = await fetch(`${origin}/api/events`, { headers: { Origin: origin, Cookie: cookie } });
    const reader = response.body!.getReader();
    await reader.read();

    const closing = started.close();
    const last = new TextDecoder().decode((await reader.read()).value);
    await closing;

    expect(last).toContain('event: closed');
  });
});

describe('idle shutdown', () => {
  const quietState: WizardState = { ...baseState, phase: 'reviewing' };

  it('closes itself when nothing is connected and nothing is running', async () => {
    const { server: started } = await start({ initialState: quietState, idleTimeoutMs: 50 });

    expect(await started.whenClosed).toBe('idle');
  });

  it('resolves whenClosed with explicit when closed on purpose', async () => {
    const { server: started } = await start({ initialState: quietState, idleTimeoutMs: 60_000 });

    await started.close();

    expect(await started.whenClosed).toBe('explicit');
  });

  it('stays up while a page is connected, and idles out once it leaves', async () => {
    const { origin, token, server: started } = await start({ initialState: quietState, idleTimeoutMs: 50 });
    const { cookie } = await handshake(origin, token);

    // Aborted rather than politely cancelled below, because only an abort reliably closes the
    // socket — a cancelled reader can leave the connection pooled, which a real page never does.
    const leave = new AbortController();
    const events = await fetch(`${origin}/api/events`, {
      headers: { Origin: origin, Cookie: cookie },
      signal: leave.signal
    });
    await events.body!.getReader().read();

    // Three idle periods with the stream open: the timer must keep deciding not to close.
    await new Promise((resolveWait) => setTimeout(resolveWait, 160));
    const alive = await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } });
    expect(alive.status).toBe(200);

    leave.abort();
    expect(await started.whenClosed).toBe('idle');
  });

  it('stays up while a deploy is running, with no page connected at all', async () => {
    const { origin, server: started } = await start({ initialState: quietState, idleTimeoutMs: 50 });
    const running = {
      status: 'running' as const,
      stage: 'test',
      region: 'eu-west-1',
      commandLine: 'stacktape deploy',
      events: [],
      lines: []
    };
    started.publish({ ...quietState, deployment: running });

    await new Promise((resolveWait) => setTimeout(resolveWait, 160));
    const alive = await fetch(`${origin}/api/state`, { headers: { Origin: origin } });
    expect(alive.status).toBe(401);

    started.publish({ ...quietState, deployment: { ...running, status: 'succeeded' as const } });
    expect(await started.whenClosed).toBe('idle');
  });
});
