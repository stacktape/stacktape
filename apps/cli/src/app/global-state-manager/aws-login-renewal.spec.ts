import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browse, startFakeSignIn, type FakeSignIn } from 'src/aws/login-sign-in.fixture';
import { loginTokenCachePath, startLoginSignIn } from 'src/aws/login-sign-in';
import { writeLoginProfile } from '@utils/aws-config';
import { CliError } from '@utils/errors';
import { ensureAwsSignIn, type AwsSignInTerminal } from './aws-sign-in';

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
  home = await mkdtemp(join(tmpdir(), 'stp-login-renew-'));
  Object.assign(process.env, { HOME: home, ...environment() });
  await writeFile(join(home, 'config'), '');
  await writeFile(join(home, 'credentials'), '');
  fake = await startFakeSignIn();
  // A profile signed in once, whose credentials have since expired.
  const first = startLoginSignIn({
    region: 'eu-west-1',
    endpoints: { signIn: fake.url },
    environment: environment(),
    onPrompt: () => {},
    openBrowser: (url) => browse(url)
  });
  expect((await first.completed).ok).toBe(true);
  await writeLoginProfile({ profile: 'alice', loginSession: ARN, region: 'eu-west-1' });
  const path = loginTokenCachePath(ARN, environment());
  const cached = JSON.parse(await readFile(path, 'utf8'));
  cached.accessToken.expiresAt = new Date(Date.now() - 60_000).toISOString();
  await writeFile(path, JSON.stringify(cached));
});

afterEach(async () => {
  fake.stop();
  for (const key of ['HOME', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_LOGIN_CACHE_DIRECTORY']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(home, { recursive: true, force: true });
});

const terminal = (interactive: boolean) => {
  const lines: string[] = [];
  const value: AwsSignInTerminal = {
    interactive,
    print: (line) => lines.push(line),
    openBrowser: (url) => browse(url)
  };
  return { value, lines };
};

describe('ensureAwsSignIn for a browser sign-in profile', () => {
  it('renews expired credentials silently with the refresh token', async () => {
    const { value, lines } = terminal(false);
    await ensureAwsSignIn({
      profile: 'alice',
      environment: environment(),
      terminal: value,
      loginEndpoints: { signIn: fake.url }
    });
    expect(lines).toEqual([]);
    expect(fake.requests.filter((request) => request.path === '/v1/authorize')).toHaveLength(1);
  });

  it('signs in again in the browser in a terminal once the session ended', async () => {
    fake.behaviour.refresh = 'expired';
    const { value, lines } = terminal(true);
    await ensureAwsSignIn({
      profile: 'alice',
      environment: environment(),
      terminal: value,
      loginEndpoints: { signIn: fake.url }
    });
    expect(lines[0]).toBe('The AWS sign-in for profile "alice" expired. Sign in again in your browser to continue.');
    expect(lines[1]).toStartWith("If the browser didn't open, go to ");
    expect(lines.at(-1)).toBe('Signed in to AWS with profile "alice".');
    expect(fake.requests.filter((request) => request.path === '/v1/authorize')).toHaveLength(2);
    expect(fake.problems).toEqual([]);
  });

  it('fails without a terminal and names the Stacktape command, never an aws command', async () => {
    fake.behaviour.refresh = 'expired';
    const { value } = terminal(false);
    const failure = await ensureAwsSignIn({
      profile: 'alice',
      environment: environment(),
      terminal: value,
      loginEndpoints: { signIn: fake.url }
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CliError);
    expect((failure as CliError).message).toBe('The AWS sign-in for profile "alice" expired.');
    expect((failure as CliError).hints).toEqual([
      'Run "stacktape aws login --profile alice" to sign in, then run this command again.'
    ]);
    expect(JSON.stringify({ message: (failure as CliError).message, hints: (failure as CliError).hints })).not.toMatch(
      /\baws (login|sso|configure)\b(?! --profile)/
    );
  });
});
