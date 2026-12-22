import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIdentityCenter, type FakeIdentityCenter } from 'src/aws/sso-sign-in.fixture';
import { readCachedSsoToken, ssoTokenCachePath } from 'src/aws/sso-sign-in';
import { CliError } from '@utils/errors';
import { createAwsSignInGuard, ensureAwsSignIn, profileToSignIn, type AwsSignInTerminal } from './aws-sign-in';

const CONFIG = `[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile prod]
sso_session = acme
sso_account_id = 111111111111
sso_role_name = AdministratorAccess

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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'stp-sso-auto-'));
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

const terminal = (interactive: boolean) => {
  const lines: string[] = [];
  const opened: string[] = [];
  const value: AwsSignInTerminal = {
    interactive,
    print: (line) => lines.push(line),
    openBrowser: async (url) => {
      opened.push(url);
      // The person approves in the browser a moment later.
      setTimeout(() => fake.setApproval('approved'), 200);
    }
  };
  return { value, lines, opened };
};

const expiredToken = async (refreshToken: string) => {
  await mkdir(join(home, '.aws', 'sso', 'cache'), { recursive: true });
  await writeFile(
    ssoTokenCachePath('acme'),
    JSON.stringify({
      startUrl: 'https://acme.awsapps.com/start',
      region: 'eu-west-1',
      accessToken: 'expired-access-token',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      clientId: 'client-1',
      clientSecret: 'fake-client-secret',
      registrationExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      refreshToken
    })
  );
};

describe('ensureAwsSignIn', () => {
  it('signs in through the browser in a terminal when the session expired, then lets the command go on', async () => {
    await expiredToken('expired-refresh-token');
    const { value, lines, opened } = terminal(true);
    await ensureAwsSignIn({
      profile: 'prod',
      environment: environment(),
      terminal: value,
      endpoints: { oidc: fake.url }
    });
    expect(lines).toEqual([
      'The AWS sign-in for profile "prod" expired. Sign in again in your browser to continue.',
      "If the browser didn't open, go to https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH",
      'Check that the page shows the code ABCD-EFGH, then approve it.',
      'Signed in to AWS with profile "prod".'
    ]);
    expect(opened).toHaveLength(1);
    expect((await readCachedSsoToken({ cacheKey: 'acme' }))?.accessToken).toBe('fake-access-token-1');
    // Nothing secret reaches the terminal.
    expect(lines.join('\n')).not.toMatch(
      /fake-access-token|fake-refresh-token|fake-client-secret|expired-refresh-token/
    );
  });

  it('renews silently when the refresh token is still valid', async () => {
    await expiredToken('still-valid');
    fake.validRefreshTokens.add('still-valid');
    const { value, lines, opened } = terminal(true);
    await ensureAwsSignIn({
      profile: 'prod',
      environment: environment(),
      terminal: value,
      endpoints: { oidc: fake.url }
    });
    expect(lines).toEqual([]);
    expect(opened).toEqual([]);
    expect(fake.calls).toEqual(['/token']);
  });

  it('fails without a terminal and names the Stacktape command, never the aws command', async () => {
    await expiredToken('expired-refresh-token');
    const { value, lines } = terminal(false);
    const error = await ensureAwsSignIn({
      profile: 'prod',
      environment: environment(),
      terminal: value,
      endpoints: { oidc: fake.url }
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toBe('The AWS sign-in for profile "prod" expired.');
    expect((error as CliError).hints).toEqual([
      'Run "stacktape aws login --profile prod" to sign in, then run this command again.'
    ]);
    expect(lines).toEqual([]);
    expect(fake.calls).not.toContain('/device_authorization');
  });

  it('says when a profile was never signed in, and when the sign-in was denied', async () => {
    const quiet = terminal(false);
    const never = await ensureAwsSignIn({ profile: 'prod', environment: environment(), terminal: quiet.value }).catch(
      (caught: CliError) => caught
    );
    expect(never).toMatchObject({ message: 'You\'re not signed in to AWS with profile "prod".' });

    fake.setApproval('denied');
    const denied = await ensureAwsSignIn({
      profile: 'prod',
      environment: environment(),
      terminal: { interactive: true, print: () => {} },
      endpoints: { oidc: fake.url }
    }).catch((caught: CliError) => caught);
    expect(denied).toMatchObject({
      code: 'AWS_SSO_SIGN_IN_FAILED',
      message: 'The sign-in was denied in the browser.',
      hints: ['Run "stacktape aws login --profile prod" to try again.']
    });
  });

  it('leaves profiles that are not SSO to the AWS SDK', async () => {
    const { value, lines } = terminal(false);
    await ensureAwsSignIn({ profile: 'keys', environment: environment(), terminal: value });
    await ensureAwsSignIn({ profile: 'missing', environment: environment(), terminal: value });
    expect(lines).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('asks the person once when several credential loads need the same sign-in', async () => {
    await expiredToken('expired-refresh-token');
    const { value, lines, opened } = terminal(true);
    const guard = createAwsSignInGuard({
      profile: 'prod',
      environment: environment(),
      terminal: value,
      endpoints: { oidc: fake.url }
    });
    await Promise.all([guard(), guard(), guard()]);
    await guard();
    expect(opened).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith('The AWS sign-in'))).toHaveLength(1);
    expect(fake.calls.filter((call) => call === '/device_authorization')).toHaveLength(1);
  });
});

describe('profileToSignIn', () => {
  it('is the selected profile, or default when nothing in the environment comes first', () => {
    expect(profileToSignIn('prod', {})).toBe('prod');
    expect(profileToSignIn(undefined, {})).toBe('default');
    expect(profileToSignIn(undefined, { AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'b' })).toBeUndefined();
  });
});
