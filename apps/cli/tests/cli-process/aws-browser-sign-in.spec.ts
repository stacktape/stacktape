/**
 * Browser sign-in profiles (a root or IAM user signed in on AWS's own page, `login_session`) through the CLI itself:
 * `aws login` renewing them, the automatic renewal a command needs, and what happens where no one can sign in. The
 * source CLI runs as a child process; AWS Sign-In points at a local fake (`AWS_ENDPOINT_URL_SIGNIN`), which the AWS SDK's
 * own refresh reads too. No browser opens: the one sign-in the setup needs is played by the test.
 */
import { afterAll, afterEach, beforeAll, expect, test as bunTest } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildOperationsCli } from '../../scripts/operations/cli-process';
import { browse, startFakeSignIn, type FakeSignIn } from '../../src/aws/login-sign-in.fixture';
import { loginTokenCachePath, startLoginSignIn } from '../../src/aws/login-sign-in';

const test = (name: string, fn: () => Promise<void>) => bunTest(name, fn, 120_000);
const cliRoot = resolve(import.meta.dir, '..', '..');
const ARN = 'arn:aws:iam::111122223333:user/alice';
const CONFIG = `# Written by hand; the CLI must keep it.
[profile web]
login_session = ${ARN}
region = eu-west-1
`;

let cli: Awaited<ReturnType<typeof buildOperationsCli>>;
let fake: FakeSignIn;
let home: string;
beforeAll(async () => {
  cli = await buildOperationsCli();
}, 120_000);
afterAll(() => cli?.close());

const cacheEnvironment = () => ({ AWS_LOGIN_CACHE_DIRECTORY: join(home, '.aws', 'login', 'cache') });

/** A machine where `web` signed in once, and its credentials have since expired. */
const setUp = async () => {
  fake = await startFakeSignIn();
  home = await mkdtemp(join(tmpdir(), 'stacktape-aws-browser-'));
  await mkdir(join(home, '.aws'), { recursive: true });
  await mkdir(join(home, 'work', '__stacktape-dist', 'dev', 'helper-lambdas'), { recursive: true });
  await writeFile(join(home, '.aws', 'config'), CONFIG);
  await writeFile(join(home, '.aws', 'credentials'), '');
  const first = startLoginSignIn({
    region: 'eu-west-1',
    endpoints: { signIn: fake.url },
    environment: cacheEnvironment(),
    onPrompt: () => {},
    openBrowser: (url) => browse(url)
  });
  expect((await first.completed).ok).toBe(true);
  const path = loginTokenCachePath(ARN, cacheEnvironment());
  const cached = JSON.parse(await readFile(path, 'utf8'));
  cached.accessToken.expiresAt = new Date(Date.now() - 60_000).toISOString();
  await writeFile(path, JSON.stringify(cached));
};
afterEach(async () => {
  fake?.stop();
  if (home) await rm(home, { recursive: true, force: true });
});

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
        AWS_ENDPOINT_URL_SIGNIN: fake.url,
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
  for (const secret of fake.issued) expect(output).not.toContain(secret);
  // `stacktape aws login` is Stacktape's own command, and "aws login completed" its own result line.
  expect(output).not.toMatch(/(?<!stacktape )\baws (sso|configure|login)\b(?! completed)/);
  expect(output).not.toMatch(/AWS CLI/);
};

test('aws login renews a browser sign-in through the AWS SDK while its session lasts', async () => {
  await setUp();
  const { exitCode, output } = await run(['aws:login', '--profile', 'web']);
  expect(output).toContain('You\'re signed in to AWS with profile "web".');
  expect(exitCode).toBe(0);
  expect(fake.requests.filter((request) => request.grantType === 'refresh_token')).toHaveLength(1);
  expect(fake.problems).toEqual([]);
  expectClean(output);
});

test('without a terminal, an ended browser sign-in fails with stacktape aws login', async () => {
  await setUp();
  fake.behaviour.refresh = 'expired';
  const command = await run(['info:stacks', '--profile', 'web', '--region', 'eu-west-1']);
  expect(command.output).toContain('The AWS sign-in for profile "web" expired.');
  expect(command.output).toContain('stacktape aws login --profile web');
  expect(command.exitCode).not.toBe(0);
  expect(fake.requests.filter((request) => request.path === '/v1/authorize')).toHaveLength(1);
  expectClean(command.output);

  // `--no-browser` means a code to paste, which needs a terminal.
  const login = await run(['aws:login', '--profile', 'web', '--no-browser']);
  expect(login.output).toContain('needs a terminal to paste the code into');
  expect(login.exitCode).not.toBe(0);
  expectClean(login.output);
});

test('aws-profile create --browser-sign-in never writes a sign-in into a profile with keys', async () => {
  await setUp();
  await writeFile(
    join(home, '.aws', 'credentials'),
    '[keys]\naws_access_key_id = AKIAFAKE\naws_secret_access_key = fake\n'
  );
  const { exitCode, output } = await run([
    'aws-profile:create',
    '--profile',
    'keys',
    '--browser-sign-in',
    '--no-browser'
  ]);
  expect(exitCode).not.toBe(0);
  expect(await readFile(join(home, '.aws', 'config'), 'utf8')).toBe(CONFIG);
  expectClean(output);
});
