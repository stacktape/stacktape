import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIdentityCenter, type FakeIdentityCenter } from './sso-sign-in.fixture';
import {
  listSsoAccountRoles,
  listSsoAccounts,
  normalizeSsoStartUrl,
  readAwsProfileSignIn,
  readCachedSsoToken,
  refreshSsoSession,
  ssoTokenCachePath,
  startSsoSignIn,
  type SsoSession,
  type SsoSignInPrompt
} from './sso-sign-in';
import { upsertIniSections } from '@utils/aws-config';

const CONFIG = `[default]
region = eu-west-1

# The company's sign-in
[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile prod]
sso_session = acme
sso_account_id = 111111111111
sso_role_name = AdministratorAccess

[profile dev]
sso_session = acme
sso_account_id = 222222222222
sso_role_name = Developer

[profile legacy]
sso_start_url = https://old.awsapps.com/start
sso_region = us-east-1
sso_account_id = 111111111111
sso_role_name = ReadOnly

[profile deploy-role]
role_arn = arn:aws:iam::333333333333:role/deploy
source_profile = prod

[profile keys]
region = us-east-1
`;

let home: string;
let fake: FakeIdentityCenter;
const originalHome = process.env.HOME;
const environment = () => ({
  AWS_CONFIG_FILE: join(home, 'config'),
  AWS_SHARED_CREDENTIALS_FILE: join(home, 'credentials')
});
const endpoints = () => ({ oidc: fake.url, portal: fake.url });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'stp-sso-'));
  process.env.HOME = home;
  await writeFile(join(home, 'config'), CONFIG);
  await writeFile(join(home, 'credentials'), '[keys]\naws_access_key_id = AKIAFAKE\naws_secret_access_key = secret\n');
  fake = startFakeIdentityCenter();
});

afterEach(async () => {
  fake.stop();
  process.env.HOME = originalHome;
  await rm(home, { recursive: true, force: true });
});

const sessionOf = async (profile: string): Promise<SsoSession> => {
  const signIn = await readAwsProfileSignIn(profile, environment());
  if (signIn.kind !== 'sso') throw new Error(`${profile} is ${signIn.kind}`);
  return signIn.session;
};

const writeToken = async (session: SsoSession, token: Record<string, unknown>) => {
  await mkdir(join(home, '.aws', 'sso', 'cache'), { recursive: true });
  await writeFile(ssoTokenCachePath(session.cacheKey), JSON.stringify(token));
};

describe('readAwsProfileSignIn', () => {
  it('reads both profile styles, follows a role to the profile it signs in with, and names the others', async () => {
    expect(await readAwsProfileSignIn('prod', environment())).toEqual({
      kind: 'sso',
      profile: 'prod',
      session: {
        cacheKey: 'acme',
        sessionName: 'acme',
        startUrl: 'https://acme.awsapps.com/start',
        region: 'eu-west-1',
        scopes: ['sso:account:access']
      },
      accountId: '111111111111',
      roleName: 'AdministratorAccess'
    });
    expect(await readAwsProfileSignIn('legacy', environment())).toMatchObject({
      kind: 'sso',
      session: { cacheKey: 'https://old.awsapps.com/start', region: 'us-east-1', scopes: [] }
    });
    expect(await readAwsProfileSignIn('deploy-role', environment())).toMatchObject({
      kind: 'sso',
      profile: 'deploy-role',
      session: { cacheKey: 'acme' }
    });
    expect((await readAwsProfileSignIn('keys', environment())).kind).toBe('keys');
    expect((await readAwsProfileSignIn('nope', environment())).kind).toBe('missing');
  });
});

describe('startSsoSignIn', () => {
  it('signs in through the browser and writes the token where the AWS SDK and CLI read it', async () => {
    const session = await sessionOf('prod');
    const prompts: SsoSignInPrompt[] = [];
    const opened: string[] = [];
    const signIn = startSsoSignIn({
      session,
      endpoints: endpoints(),
      onPrompt: (prompt) => prompts.push(prompt),
      openBrowser: async (url) => opened.push(url)
    });
    await Bun.sleep(300);
    fake.setApproval('approved');
    expect(await signIn.completed).toEqual({ ok: true });
    expect(prompts).toEqual([
      { url: 'https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH', code: 'ABCD-EFGH' }
    ]);
    expect(opened).toEqual([prompts[0]!.url]);

    // The file the SDK's token provider reads: sha1 of the session name, the fields it refreshes with, private.
    const path = join(
      home,
      '.aws',
      'sso',
      'cache',
      `${new Bun.CryptoHasher('sha1').update('acme').digest('hex')}.json`
    );
    expect(path).toBe(ssoTokenCachePath('acme'));
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written).toMatchObject({
      startUrl: 'https://acme.awsapps.com/start',
      region: 'eu-west-1',
      accessToken: 'fake-access-token-1',
      clientSecret: 'fake-client-secret',
      refreshToken: 'fake-refresh-token-1'
    });
    expect(new Date(written.expiresAt).getTime()).toBeGreaterThan(Date.now() + 3_000_000);
    expect(new Date(written.registrationExpiresAt).getTime()).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    // The AWS SDK's own provider reads the file as written and gets the role's credentials with it.
    const { fromSSO } = await import('@aws-sdk/credential-providers');
    const credentials = await fromSSO({
      profile: 'prod',
      configFilepath: environment().AWS_CONFIG_FILE,
      filepath: environment().AWS_SHARED_CREDENTIALS_FILE,
      clientConfig: { endpoint: fake.url }
    })();
    expect(credentials.accessKeyId).toBe('ASIAFAKE');
  });

  it('writes what the AWS CLI writes for an old-style profile: no registration, no refresh token', async () => {
    const session = await sessionOf('legacy');
    const signIn = startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {} });
    fake.setApproval('approved');
    expect(await signIn.completed).toEqual({ ok: true });
    const written = JSON.parse(await readFile(ssoTokenCachePath('https://old.awsapps.com/start'), 'utf8'));
    expect(Object.keys(written).sort()).toEqual(['accessToken', 'expiresAt', 'region', 'startUrl']);
    expect(fake.calls.filter((call) => call === '/client/register')).toHaveLength(1);
  });

  it('says when the person denies the sign-in or lets the code expire', async () => {
    const session = await sessionOf('prod');
    fake.setApproval('denied');
    expect(await startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {} }).completed).toEqual({
      ok: false,
      reason: 'denied',
      detail: 'The sign-in was denied in the browser.'
    });
    fake.setApproval('expired');
    expect(await startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {} }).completed).toMatchObject({
      ok: false,
      reason: 'expired'
    });
  });

  it('gives up after its time limit', async () => {
    const session = await sessionOf('prod');
    const outcome = await startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {}, timeoutMs: 1_500 })
      .completed;
    expect(outcome).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('stops polling at once when cancelled', async () => {
    const session = await sessionOf('prod');
    const signIn = startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {} });
    await Bun.sleep(1_300);
    const polls = fake.calls.filter((call) => call === '/token').length;
    const startedAt = Date.now();
    signIn.cancel();
    expect(await signIn.completed).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(Date.now() - startedAt).toBeLessThan(200);
    await Bun.sleep(1_500);
    expect(fake.calls.filter((call) => call === '/token').length).toBe(polls);
    expect(await readCachedSsoToken(session)).toBeUndefined();
  });

  it('joins a sign-in already running for the same session instead of opening a second browser tab', async () => {
    // Two profiles that share one sso-session share one sign-in.
    const [prod, dev] = await Promise.all([sessionOf('prod'), sessionOf('dev')]);
    const opened: string[] = [];
    const joinedPrompts: SsoSignInPrompt[] = [];
    const first = startSsoSignIn({
      session: prod,
      endpoints: endpoints(),
      onPrompt: () => {},
      openBrowser: async (url) => opened.push(url)
    });
    await Bun.sleep(300);
    const second = startSsoSignIn({
      session: dev,
      endpoints: endpoints(),
      onPrompt: (prompt) => joinedPrompts.push(prompt),
      openBrowser: async (url) => opened.push(url)
    });
    expect(second.joined).toBe(true);
    expect(joinedPrompts).toHaveLength(1);
    fake.setApproval('approved');
    expect(await Promise.all([first.completed, second.completed])).toEqual([{ ok: true }, { ok: true }]);
    expect(opened).toHaveLength(1);
    expect(fake.calls.filter((call) => call === '/device_authorization')).toHaveLength(1);
    expect((await readCachedSsoToken(dev))?.accessToken).toBe('fake-access-token-1');
  });

  it('replaces a cache file it cannot read', async () => {
    const session = await sessionOf('prod');
    await writeToken(session, {});
    await writeFile(ssoTokenCachePath('acme'), '{ not json');
    expect(await readCachedSsoToken(session)).toBeUndefined();
    expect(await refreshSsoSession(session, { endpoints: endpoints() })).toBe(false);
    const signIn = startSsoSignIn({ session, endpoints: endpoints(), onPrompt: () => {} });
    fake.setApproval('approved');
    expect(await signIn.completed).toEqual({ ok: true });
    expect((await readCachedSsoToken(session))?.accessToken).toBe('fake-access-token-1');
  });
});

describe('refreshSsoSession', () => {
  const expired = {
    startUrl: 'https://acme.awsapps.com/start',
    region: 'eu-west-1',
    accessToken: 'old',
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    clientId: 'client-1',
    clientSecret: 'fake-client-secret',
    registrationExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    refreshToken: 'still-valid'
  };

  it('renews an expired session with its refresh token, without a browser', async () => {
    const session = await sessionOf('prod');
    await writeToken(session, expired);
    fake.validRefreshTokens.add('still-valid');
    expect(await refreshSsoSession(session, { endpoints: endpoints() })).toBe(true);
    const token = await readCachedSsoToken(session);
    expect(token).toMatchObject({ accessToken: 'fake-access-token-1', refreshToken: 'fake-refresh-token-1' });
    expect(fake.calls).toEqual(['/token']);
  });

  it('asks nothing of AWS while the token is fresh', async () => {
    const session = await sessionOf('prod');
    await writeToken(session, { ...expired, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await refreshSsoSession(session, { endpoints: endpoints() })).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it('needs the browser when the refresh token expired, or for an old-style profile', async () => {
    const session = await sessionOf('prod');
    await writeToken(session, { ...expired, refreshToken: 'expired-refresh-token' });
    expect(await refreshSsoSession(session, { endpoints: endpoints() })).toBe(false);
    expect((await readCachedSsoToken(session))?.accessToken).toBe('old');

    const legacy = await sessionOf('legacy');
    await writeToken(legacy, { accessToken: 'old', expiresAt: expired.expiresAt });
    expect(await refreshSsoSession(legacy, { endpoints: endpoints() })).toBe(false);
  });
});

describe('the accounts and roles of a session', () => {
  it('lists the accounts by name and the roles in one of them', async () => {
    const session = await sessionOf('prod');
    await writeToken(session, { accessToken: 'token', expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await listSsoAccounts(session, { endpoints: endpoints() })).toEqual([
      { accountId: '222222222222', accountName: 'Development', emailAddress: 'dev@example.com' },
      { accountId: '111111111111', accountName: 'Production', emailAddress: 'prod@example.com' }
    ]);
    expect(await listSsoAccountRoles(session, '111111111111', { endpoints: endpoints() })).toEqual([
      'AdministratorAccess',
      'ReadOnly'
    ]);
  });
});

describe('normalizeSsoStartUrl', () => {
  it.each([
    ['acme.awsapps.com', 'https://acme.awsapps.com/start'],
    ['https://acme.awsapps.com/start/#/', 'https://acme.awsapps.com/start'],
    ['https://d-1234567890.awsapps.com/start', 'https://d-1234567890.awsapps.com/start'],
    ['https://identitycenter.amazonaws.com/ssoins-123', 'https://identitycenter.amazonaws.com/ssoins-123'],
    ['http://acme.awsapps.com/start', undefined],
    ['acme', undefined],
    ['', undefined]
  ])('%s', (input, expected) => {
    expect(normalizeSsoStartUrl(input)).toBe(expected);
  });
});

describe('upsertIniSections', () => {
  it('changes only the keys it sets, and appends what is missing', () => {
    const text =
      '# mine\n[default]\nregion = eu-west-1\n\n[profile a]\noutput = json\nregion = us-east-1\n\n# next\n[profile b]\nregion = x\n';
    expect(
      upsertIniSections(text, [
        { header: 'profile a', values: { region: 'eu-central-1', sso_session: 'acme' } },
        { header: 'sso-session acme', values: { sso_start_url: 'https://acme.awsapps.com/start' } }
      ])
    ).toBe(
      '# mine\n[default]\nregion = eu-west-1\n\n[profile a]\noutput = json\nregion = eu-central-1\nsso_session = acme\n\n# next\n[profile b]\nregion = x\n\n[sso-session acme]\nsso_start_url = https://acme.awsapps.com/start\n'
    );
    expect(upsertIniSections('', [{ header: 'default', values: { region: 'x' } }])).toBe('[default]\nregion = x\n');
  });
});
