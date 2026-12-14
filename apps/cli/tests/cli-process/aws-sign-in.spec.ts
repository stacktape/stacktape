/**
 * Signing in to AWS IAM Identity Center with the CLI itself: `aws login`, `aws-profile create` with SSO flags, and the
 * automatic sign-in a command needs when the session expired. The source CLI runs as a child process; the SSO OIDC and
 * portal endpoints point at a local fake (`AWS_ENDPOINT_URL_SSO_OIDC`, `AWS_ENDPOINT_URL_SSO`), the way the AWS SDK
 * selects any endpoint. No browser opens: every run passes `--no-browser` or has nothing to open.
 */
import { afterAll, afterEach, beforeAll, expect, test as bunTest } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildOperationsCli } from '../../scripts/operations/cli-process';
import { startFakeIdentityCenter, type FakeIdentityCenter } from '../../src/aws/sso-sign-in.fixture';

const test = (name: string, fn: () => Promise<void>) => bunTest(name, fn, 120_000);
const cliRoot = resolve(import.meta.dir, '..', '..');

const CONFIG = `# Written by hand; the CLI must keep it.
[default]
region = eu-west-1

[profile keys]
region = us-east-1

[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile sso]
sso_session = acme
sso_account_id = 111111111111
sso_role_name = AdministratorAccess
`;

let cli: Awaited<ReturnType<typeof buildOperationsCli>>;
let fake: FakeIdentityCenter;
let home: string;
beforeAll(async () => {
  cli = await buildOperationsCli();
}, 120_000);
afterAll(() => cli?.close());

const setUp = async () => {
  fake = startFakeIdentityCenter();
  home = await mkdtemp(join(tmpdir(), 'stacktape-aws-sign-in-'));
  await mkdir(join(home, '.aws'), { recursive: true });
  await mkdir(join(home, 'work', '__stacktape-dist', 'dev', 'helper-lambdas'), { recursive: true });
  await writeFile(join(home, '.aws', 'config'), CONFIG);
  await writeFile(
    join(home, '.aws', 'credentials'),
    '[keys]\naws_access_key_id = AKIAFAKE\naws_secret_access_key = fake\n'
  );
};
afterEach(async () => {
  fake?.stop();
  if (home) await rm(home, { recursive: true, force: true });
});

const cachePath = (key: string) =>
  join(home, '.aws', 'sso', 'cache', `${createHash('sha1').update(key).digest('hex')}.json`);

const writeExpiredToken = (refreshToken: string) =>
  mkdir(join(home, '.aws', 'sso', 'cache'), { recursive: true }).then(() =>
    writeFile(
      cachePath('acme'),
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
    )
  );

const run = async (args: string[]) => {
  const child = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '--preload',
      join(cliRoot, 'scripts', 'network-guard-preload.ts'),
      cli.path,
      ...args
    ],
    {
      cwd: join(home, 'work'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_CACHE_HOME: join(home, '.cache'),
        TMPDIR: tmpdir(),
        CI: '1',
        NO_COLOR: '1',
        STP_DEV_MODE: 'true',
        STP_DISABLE_TELEMETRY: '1',
        STP_SKIP_COST_DISCOVERY: '1',
        STACKTAPE_CREDENTIAL_STORE: 'file',
        AWS_EC2_METADATA_DISABLED: 'true',
        AWS_ENDPOINT_URL_SSO_OIDC: fake.url,
        AWS_ENDPOINT_URL_SSO: fake.url,
        // Anything else the CLI sends to AWS goes nowhere.
        AWS_ENDPOINT_URL: 'http://127.0.0.1:9'
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe'
    }
  );
  const timeout = setTimeout(() => child.kill('SIGKILL'), 100_000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]);
  clearTimeout(timeout);
  return { exitCode, output: stdout + stderr };
};

/** No secret and no `aws` command reach the output. */
const expectClean = (output: string) => {
  expect(output).not.toMatch(
    /fake-access-token|fake-refresh-token|fake-client-secret|expired-refresh-token|still-valid/
  );
  expect(output).not.toMatch(/\baws (sso|configure)\b/);
};

test('aws login signs in through the browser and writes the token the AWS SDK and CLI read', async () => {
  await setUp();
  fake.setApproval('approved');
  const { exitCode, output } = await run(['aws:login', '--profile', 'sso', '--no-browser']);
  expect(output).toContain('Sign in to AWS with profile "sso" in your browser.');
  expect(output).toContain('https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH');
  expect(output).toContain('ABCD-EFGH');
  expect(output).toContain('Signed in to AWS with profile "sso".');
  expect(exitCode).toBe(0);
  expectClean(output);
  const token = JSON.parse(await readFile(cachePath('acme'), 'utf8'));
  expect(token).toMatchObject({ accessToken: 'fake-access-token-1', refreshToken: 'fake-refresh-token-1' });
});

test('aws login renews a session silently while its refresh token is valid', async () => {
  await setUp();
  await writeExpiredToken('still-valid');
  fake.validRefreshTokens.add('still-valid');
  const { exitCode, output } = await run(['aws:login', '--profile', 'sso', '--no-browser']);
  expect(output).toContain('You\'re signed in to AWS with profile "sso".');
  expect(exitCode).toBe(0);
  expect(fake.calls).toEqual(['/token']);
  expectClean(output);
});

test('aws login says what a profile is when it needs no sign-in, and which command creates a missing one', async () => {
  await setUp();
  const keys = await run(['aws:login', '--profile', 'keys']);
  expect(keys.output).toContain('Profile "keys" uses an access key, so it needs no sign-in.');
  expect(keys.exitCode).toBe(0);
  const missing = await run(['aws:login', '--profile', 'nope']);
  expect(missing.output).toContain('There\'s no AWS profile "nope" on this machine.');
  expect(missing.output).toContain('stacktape aws-profile create');
  expect(missing.exitCode).not.toBe(0);
  expectClean(keys.output + missing.output);
});

test('aws-profile create sets up an SSO profile from flags alone and keeps the rest of the config file', async () => {
  await setUp();
  fake.setApproval('approved');
  const { exitCode, output } = await run([
    'aws-profile:create',
    '--profile',
    'work',
    '--sso-start-url',
    'https://corp.awsapps.com/start',
    '--sso-region',
    'eu-west-1',
    '--sso-account-id',
    '222222222222',
    '--sso-role-name',
    'Developer',
    '--no-browser'
  ]);
  expect(output).toContain('Saved AWS profile work: account Development (222222222222), role Developer.');
  expect(exitCode).toBe(0);
  expectClean(output);
  expect(await readFile(join(home, '.aws', 'config'), 'utf8')).toBe(`${CONFIG}
[sso-session corp]
sso_start_url = https://corp.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile work]
sso_session = corp
sso_account_id = 222222222222
sso_role_name = Developer
`);
  expect(fake.calls).toContain('/assignment/accounts');
  expect(fake.calls).toContain('/assignment/roles');
});

test('a command without a terminal fails on an expired sign-in with stacktape aws login, not the aws command', async () => {
  await setUp();
  await writeExpiredToken('expired-refresh-token');
  const { exitCode, output } = await run(['info:stacks', '--profile', 'sso', '--region', 'eu-west-1']);
  expect(output).toContain('The AWS sign-in for profile "sso" expired.');
  expect(output).toContain('stacktape aws login --profile sso');
  expect(exitCode).not.toBe(0);
  expect(fake.calls).not.toContain('/device_authorization');
  expectClean(output);
});
