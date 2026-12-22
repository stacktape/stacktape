import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createPrivateKey } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginProfileName, writeLoginProfile } from '@utils/aws-config';
import { browse, startFakeSignIn, type FakeSignIn } from './login-sign-in.fixture';
import {
  loginTokenCachePath,
  refreshLoginSession,
  startLoginSignIn,
  type LoginSignInOutcome,
  type LoginSignInPrompt
} from './login-sign-in';
import { readAwsProfileSignIn } from './sso-sign-in';

const ARN = 'arn:aws:iam::111122223333:user/alice';

let home: string;
let fake: FakeSignIn;
const saved = { ...process.env };
const environment = () => ({
  AWS_CONFIG_FILE: join(home, 'config'),
  AWS_SHARED_CREDENTIALS_FILE: join(home, 'credentials'),
  AWS_LOGIN_CACHE_DIRECTORY: join(home, 'login-cache')
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'stp-login-'));
  Object.assign(process.env, { HOME: home, ...environment() });
  await writeFile(join(home, 'config'), '[profile keys]\nregion = us-east-1\n');
  await writeFile(join(home, 'credentials'), '[keys]\naws_access_key_id = AKIAFAKE\naws_secret_access_key = secret\n');
  fake = await startFakeSignIn();
});

afterEach(async () => {
  fake.stop();
  for (const key of ['HOME', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_LOGIN_CACHE_DIRECTORY']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(home, { recursive: true, force: true });
});

/** A sign-in whose browser is this test: it opens the page as soon as the address is known. */
const signIn = (options: Partial<Parameters<typeof startLoginSignIn>[0]> = {}) => {
  const prompts: LoginSignInPrompt[] = [];
  const pages: Promise<string>[] = [];
  const running = startLoginSignIn({
    region: 'eu-west-1',
    endpoints: { signIn: fake.url },
    environment: environment(),
    onPrompt: (prompt) => prompts.push(prompt),
    openBrowser: async (url) => {
      pages.push(browse(url).catch(() => ''));
    },
    ...options
  });
  return { running, prompts, pages };
};

const cacheFiles = async () => readdir(join(home, 'login-cache')).catch(() => [] as string[]);

describe('browser sign-in (same device)', () => {
  it('signs in, checks PKCE and DPoP, and writes the session where the AWS SDK reads it', async () => {
    const { running, prompts, pages } = signIn();
    const outcome = await running.completed;
    expect(outcome).toEqual({
      ok: true,
      loginSession: ARN,
      accountId: '111122223333',
      homeRegion: 'eu-west-1',
      signInRegion: 'eu-west-1'
    });
    expect(fake.problems).toEqual([]);
    expect(await pages[0]).toContain('Signed in to AWS');
    expect(prompts[0]?.needsCode).toBe(false);
    const authorize = new URL(prompts[0]!.url);
    expect(authorize.origin + authorize.pathname).toBe(`${fake.url}/v1/authorize`);
    expect(authorize.searchParams.get('client_id')).toBe('arn:aws:signin:::devtools/same-device');

    // Honest about who asks: Stacktape, not the AWS CLI.
    const token = fake.requests.find((request) => request.path === '/v1/token')!;
    expect(token.userAgent).toMatch(/^stacktape\//);
    expect(token.userAgent).not.toMatch(/aws-cli/i);

    const path = loginTokenCachePath(ARN, environment());
    const cached = JSON.parse(await readFile(path, 'utf8'));
    expect(Object.keys(cached).sort()).toEqual(
      ['accessToken', 'clientId', 'dpopKey', 'idToken', 'refreshToken', 'signInRegion', 'tokenType'].sort()
    );
    expect(cached.accessToken.accountId).toBe('111122223333');
    expect(cached.accessToken.expiresAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    // The DPoP key in the PEM (SEC1) form the AWS SDK reads back.
    expect(createPrivateKey({ key: cached.dpopKey, format: 'pem', type: 'sec1' }).asymmetricKeyDetails).toEqual({
      namedCurve: 'prime256v1'
    });
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    // The profile names the session, and the SDK's own chain uses the cached credentials.
    await writeLoginProfile({ profile: 'alice', loginSession: ARN, region: 'eu-west-1' });
    expect(await readFile(join(home, 'config'), 'utf8')).toContain(
      `[profile alice]\nlogin_session = ${ARN}\nregion = eu-west-1\n`
    );
    const profile = await readAwsProfileSignIn('alice', environment());
    expect(profile).toEqual({ kind: 'login', profile: 'alice', loginSession: ARN, region: 'eu-west-1' });
    const { fromIni } = await import('@aws-sdk/credential-providers');
    const credentials = await fromIni({ profile: 'alice', ignoreCache: true })();
    expect(credentials.accessKeyId).toBe(cached.accessToken.accessKeyId);
  });

  it('lets the AWS SDK renew expired credentials from the written cache, with the same DPoP key', async () => {
    const { running } = signIn();
    expect((await running.completed).ok).toBe(true);
    await writeLoginProfile({ profile: 'alice', loginSession: ARN, region: 'eu-west-1' });
    const path = loginTokenCachePath(ARN, environment());
    const cached = JSON.parse(await readFile(path, 'utf8'));
    cached.accessToken.expiresAt = new Date(Date.now() - 60_000).toISOString();
    await writeFile(path, JSON.stringify(cached));

    expect(
      await refreshLoginSession({
        profile: 'alice',
        loginSession: ARN,
        environment: environment(),
        endpoints: { signIn: fake.url }
      })
    ).toBe(true);
    const renewed = JSON.parse(await readFile(path, 'utf8'));
    expect(renewed.accessToken.accessKeyId).not.toBe(cached.accessToken.accessKeyId);
    expect(renewed.refreshToken).not.toBe(cached.refreshToken);
    expect(new Date(renewed.accessToken.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(fake.thumbprints.refresh).toEqual(fake.thumbprints.exchange);
    expect(fake.problems).toEqual([]);

    // A session AWS ended can't be renewed: the next command signs in again.
    renewed.accessToken.expiresAt = new Date(Date.now() - 60_000).toISOString();
    await writeFile(path, JSON.stringify(renewed));
    fake.behaviour.refresh = 'expired';
    expect(
      await refreshLoginSession({
        profile: 'alice',
        loginSession: ARN,
        environment: environment(),
        endpoints: { signIn: fake.url }
      })
    ).toBe(false);
  });

  it('says so when the person denies the sign-in, and saves nothing', async () => {
    fake.behaviour.authorize = 'deny';
    const { running, pages } = signIn();
    expect(await running.completed).toMatchObject({ ok: false, reason: 'denied' });
    expect(await pages[0]).toContain('sign in to AWS</h1>');
    expect(await cacheFiles()).toEqual([]);
    expect(fake.requests.some((request) => request.path === '/v1/token')).toBe(false);
  });

  it('stops waiting after the time limit, and when cancelled', async () => {
    fake.behaviour.authorize = 'hold';
    const timedOut = signIn({ timeoutMs: 300 });
    expect(await timedOut.running.completed).toMatchObject({ ok: false, reason: 'timeout' });

    const cancelled = signIn();
    setTimeout(() => cancelled.running.cancel(), 100);
    expect(await cancelled.running.completed).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(await cacheFiles()).toEqual([]);
  });

  it("refuses an answer for another sign-in's state without asking AWS for a token", async () => {
    fake.behaviour.authorize = 'wrong-state';
    const { running } = signIn();
    expect(await running.completed).toMatchObject({ ok: false, reason: 'mismatch' });
    expect(fake.requests.some((request) => request.path === '/v1/token')).toBe(false);
    expect(await cacheFiles()).toEqual([]);
  });

  it('names the missing permission when AWS answers INSUFFICIENT_PERMISSIONS', async () => {
    fake.behaviour.token = 'insufficient-permissions';
    const { running } = signIn();
    const outcome = await running.completed;
    expect(outcome).toMatchObject({ ok: false, reason: 'permission' });
    expect(outcome.ok === false && outcome.detail).toContain('signin:CreateOAuth2Token');
    expect(await cacheFiles()).toEqual([]);
  });

  it('fails clearly when the callback port is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = (blocker.address() as { port: number }).port;
    try {
      const { running, prompts } = signIn({ callbackPort: port });
      const outcome = await running.completed;
      expect(outcome).toMatchObject({ ok: false, reason: 'port' });
      expect(outcome.ok === false && outcome.detail).toContain(String(port));
      expect(prompts).toEqual([]);
    } finally {
      blocker.close();
    }
  });

  it('shares one sign-in between two requests for the same profile', async () => {
    fake.behaviour.authorize = 'hold';
    const first = signIn({ joinKey: 'alice' });
    const second = signIn({ joinKey: 'alice' });
    expect(second.running.joined).toBe(true);
    first.running.cancel();
    expect((await second.running.completed).ok).toBe(false);
  });
});

describe('browser sign-in (cross device)', () => {
  it('takes the code the AWS page shows, and refuses one that is not it', async () => {
    const { running, prompts } = signIn({ crossDevice: true, openBrowser: undefined });
    await waitFor(() => prompts.length > 0);
    expect(prompts[0]!.needsCode).toBe(true);
    const authorize = new URL(prompts[0]!.url);
    expect(authorize.searchParams.get('client_id')).toBe('arn:aws:signin:::devtools/cross-device');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${fake.url}/v1/sessions/confirmation`);
    // The person opens the address on another computer and copies the code it shows.
    await browse(prompts[0]!.url);
    expect(await running.submitCode('not a code')).toMatchObject({ ok: false });
    expect(await running.submitCode(fake.confirmationCode!)).toEqual({ ok: true });
    expect(await running.completed).toMatchObject({ ok: true, loginSession: ARN });
    const token = fake.requests.find((request) => request.path === '/v1/token')!;
    expect(token.redirectUri).toBe(`${fake.url}/v1/sessions/confirmation`);
    expect(fake.problems).toEqual([]);
  });
});

describe('profiles for a browser sign-in', () => {
  it('never puts a sign-in into a profile that has keys', async () => {
    await expect(writeLoginProfile({ profile: 'keys', loginSession: ARN })).rejects.toThrow(/access key/);
    expect(await readFile(join(home, 'config'), 'utf8')).not.toContain('login_session');
  });

  it('reuses the profile of the same person, and names a new one after them', async () => {
    expect(await loginProfileName({ loginSession: ARN, label: 'alice' })).toBe('alice');
    await writeLoginProfile({ profile: 'alice', loginSession: ARN });
    expect(await loginProfileName({ loginSession: ARN, label: 'alice' })).toBe('alice');
    expect(await loginProfileName({ loginSession: 'arn:aws:iam::111122223333:user/alice2', label: 'alice' })).toBe(
      'alice-2'
    );
  });
});

describe('secrets', () => {
  it('never returns, prints or logs a credential, refresh token, code or DPoP key', async () => {
    const printed: string[] = [];
    const original = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    const capture = (...args: unknown[]) => printed.push(args.map(String).join(' '));
    Object.assign(console, { log: capture, error: capture, warn: capture, info: capture });
    let outcome: LoginSignInOutcome;
    let prompts: LoginSignInPrompt[];
    try {
      const started = signIn();
      prompts = started.prompts;
      outcome = await started.running.completed;
    } finally {
      Object.assign(console, original);
    }
    const cached = await readFile(loginTokenCachePath(ARN, environment()), 'utf8');
    const dpopKey = (JSON.parse(cached) as { dpopKey: string }).dpopKey;
    const visible = JSON.stringify({ outcome, prompts, printed });
    for (const secret of [...fake.issued, dpopKey]) expect(visible).not.toContain(secret);
  });
});

const waitFor = async (condition: () => boolean) => {
  for (let index = 0; index < 100 && !condition(); index += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};
