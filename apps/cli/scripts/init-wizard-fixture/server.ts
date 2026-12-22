/**
 * The `stacktape init` wizard with a scripted world around it, for browser tests and UI review.
 *
 * The real wizard server and session run here, serving the built `apps/init-ui` bundle, so the page goes through the
 * real handshake, CSRF checks, event stream, recomposition and file writes. Only what lies outside this machine or
 * would spend money is scripted: the scan replays facts recorded from a real repository (`projects/*.json`), with the
 * files it read recorded beside them (`projects/*.files.json`, written into the fixture's repository so the page can
 * show them, with the rest of the recorded tree as empty files), and the
 * coding agent, AWS identity, Stacktape sign-in, target check, deploy child and `stacktape connect` answer
 * from the scenario below. Prices are the real local estimate from the copy bundled with the CLI. Every network
 * request that is not loopback is refused (run with the network guard).
 *
 *   bun --preload scripts/network-guard-preload.ts scripts/init-wizard-fixture/server.ts '<scenario JSON>'
 *
 * The first stdout line is `{"url": "...", "consoleOrigin": "...", "clock": {"origin": ..., "speed": ...}}`, with
 * `"origin"` (the wizard's own) too when `url` is the address of `startAt`. Held steps wait for a line on stdin: `scan`
 * finishes a held scan, `deploy` lets a held deploy finish. Closing stdin stops the server.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ConnectedAwsAccount } from '../../src/init/deploy/stacktape-account';
import type { WizardServer } from '../../src/init/server/wizard-server';
import { createInterface } from 'node:readline';
import type { CompositionResult } from '@stacktape/config-inference/compose';
import type { ProjectFacts } from '@stacktape/config-inference/facts';
import { clockShimSource, installVirtualClock, type VirtualClock } from './clock-shim';
import { replayDeploy, type DeployHoldPoint } from './deploy-replay';
import { addressesIn, replayRecording } from './recording-replay';
import { createTestSignIn } from './test-sign-in';
import { isRecord } from '@utils/misc';
import { valueAt } from '../../tests/value-at';

export type WizardFixtureScenario = {
  /** A recorded scan in `projects/`, e.g. `saas-starter`. Needed unless `factsFile` is given. */
  project?: string;
  /**
   * Absolute paths of a recorded scan and the files it read, in place of `projects/<project>.json` and
   * `projects/<project>.files.json`: a project that is not in this repository. The configuration is composed from these
   * facts, so a `deployRecording` of that project names the same resources.
   */
  factsFile?: string;
  filesFile?: string;
  /**
   * Absolute path of a recorded deploy: the stdout of `stacktape deploy --agent`, one JSON record per line. Every deploy
   * of the session replays it at its recorded pace (see `speed`), and its `result` record is the outcome, as the wizard
   * reads it from the real child. Lines that are not JSON reach the page as raw output. Public addresses come from the
   * result's stack info, else they are made up as for any fixture deploy. A recording of an update needs
   * `target: 'updateable'`, so the wizard deploys to an existing stack.
   */
  deployRecording?: string;
  /**
   * How many times faster than real time the session runs: `Date` in this process and on the page (the fixture serves
   * the page with `clock-shim.ts` loaded first) runs this much faster, and a `deployRecording` plays this much faster,
   * so every time the page shows is the recording's. Waits of this fixture and AWS polling stay real. Defaults to 1.
   */
  speed?: number;
  /**
   * `deploying`: opening `url` shows the deploy already running from its first record. The fixture reads the project
   * (instantly), writes the configuration, saves every secret it reads with a placeholder value and checks the target,
   * signed out of Stacktape unless `account` says otherwise; the deploy starts when a browser opens `url`, which then
   * leads it to the wizard, signed in to its session.
   */
  startAt?: 'deploying';
  /** Coding agents this machine offers besides "Files only". */
  agents?: Array<'claude-code' | 'codex'>;
  /** The agent this computer used most lately, as if its session files said so. */
  mostUsedAgent?: 'claude-code' | 'codex';
  /** The scan finds everything by itself, so the chosen agent never runs. */
  agentSkipped?: boolean;
  /**
   * `paced` (the default) reads one file after another, about 12 s in all, the way an agent run looks. `instant` reports
   * everything at once, for tests. `held` stays in progress until `scan` arrives on stdin; `fail` ends the way an agent
   * crash does.
   */
  scan?: 'paced' | 'instant' | 'held' | 'fail';
  /** A configuration already in the repository, which makes the wizard write beside it. */
  existingConfig?: boolean;
  /**
   * `rejected` is an expired session of the default profile, `invalid` a key AWS does not know, `denied` one that may
   * not even ask who it is. `held` answers once `aws` arrives on stdin.
   */
  aws?: 'available' | 'no-credentials' | 'rejected' | 'invalid' | 'denied' | 'held';
  /**
   * `signed-in-unconnected`: signed in to an organization the AWS account is not connected to, as everyone is right
   * after signing up on the page; the Deploy button connects it first. `signed-in-connected`: the organization lists the
   * default profile's AWS account as connected. Plain `signed-in` does not say which accounts are connected.
   *
   * The page's form signs in `dev@acme.io` (password `correct horse battery`), refuses to without a second factor for
   * `2fa@acme.io`, and signs any other address up with the emailed code `424242`. The password `password1234` is
   * refused as leaked, and the third wrong code asks for a new one.
   */
  account?: 'signed-in' | 'signed-in-connected' | 'signed-in-unconnected' | 'signed-out' | 'no-page-sign-in';
  /** `false`: the configuration cannot be priced, so the page shows no price. */
  price?: boolean;
  /**
   * `unverified` fails the check; `held` answers once `target` arrives on stdin; `appears` is absent on the first
   * check and there from the second, as when someone else deploys meanwhile; `fails-later` passes only the first check.
   */
  target?: 'absent' | 'updateable' | 'blocked' | 'unverified' | 'held' | 'appears' | 'fails-later';
  /** Why a `blocked` stack is. Defaults to a failed first deploy (`unsafe-status`, `ROLLBACK_COMPLETE`). */
  targetReason?: 'foreign-stack' | 'identity-mismatch' | 'unsafe-status' | 'incomplete-stack-data';
  targetStatus?: string;
  /**
   * What AWS does with a deploy that failed: without it the attempt is undone at once. `timed` takes `rollbackSeconds`,
   * `held` waits until `rollback` arrives on stdin, and `fails` takes three seconds and then cannot undo it.
   */
  rollback?: 'timed' | 'held' | 'fails';
  /** How long a `timed` rollback takes, in the session's (virtual, see `speed`) seconds. Defaults to 8. */
  rollbackSeconds?: number;
  /**
   * `held` stops before the slowest AWS resource (a database, usually) is created, until `deploy` arrives on stdin,
   * then succeeds.
   */
  deploy?: 'succeed' | 'fail' | 'held';
  /** Where the first attempt of a deploy waits, each time until `deploy` arrives on stdin. */
  deployHolds?: DeployHoldPoint[];
  /** A failing deploy already stops while it builds, so nothing is created. */
  failsWhileBuilding?: boolean;
  /** Whether the failed deploy fails in the hook after it, with the app already running. */
  failsAfterDeploy?: boolean;
  /** What a failing deploy reports as its result, instead of an app that looks for its database on localhost. */
  deployError?: string;
  /** Whether the deploy logs warnings on the way. */
  deployWarnings?: boolean;
  /**
   * An agent looks into the failed deploy, until `repair` arrives on stdin: it fixes it, fixes it with bigger
   * instances (which waits for a click), or finds nothing to change.
   */
  repair?: 'fixed' | 'costs-more' | 'nothing' | 'fails-again';
  /** Whether the deploy has public addresses to show. Defaults to true. */
  publicAddresses?: boolean;
  /**
   * `paced` (the default) plays a first deploy in about half a minute, each AWS resource in its turn; `instant` as
   * fast as the page takes it, for tests. See `deploy-replay.ts`.
   */
  deployPace?: 'paced' | 'instant';
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  /** The repository already deploys from that host. */
  existingPipeline?: boolean;
  /**
   * What creating the pipeline's AWS access does, against an IAM kept in memory: `held` waits for `pipeline-access` on
   * stdin, `denied` is refused for want of IAM permission. Defaults to `succeed`.
   */
  pipelineAccess?: 'succeed' | 'held' | 'denied';
  /** What connecting the coding agent to Stacktape does after a successful deploy. */
  agentSetup?: 'succeed' | 'fail' | 'held';
  /**
   * What `stacktape connect` does: before the deploy of a signed-in person whose AWS account is not connected, or when
   * the Console is accepted after an account-free deploy. `held` answers once `connect` arrives on stdin.
   */
  connect?: 'succeed' | 'fail' | 'held';
  /** How signing in to Stacktape goes wrong, or that the account has several organizations. */
  consoleSignIn?: 'denied' | 'expired' | 'network' | 'exchange-failed' | 'organizations';
  /**
   * The window that signs in. `test-page` (the default) shows the "Test sign-in" page, with a button per outcome;
   * `cut-off` is that page on a provider that separates the window from the wizard; `unknown` is a Console older than
   * the window, so the sign-in is a code to approve.
   */
  signInWindow?: 'test-page' | 'cut-off' | 'unknown';
  /**
   * Names of the AWS accounts connected to the organization that Stacktape hands short-lived credentials out for, so a
   * deploy reaches them with `--aws-account` and no AWS credentials on this machine. Defaults to none.
   */
  connectedAccounts?: string[];
  /** A project name other than the recorded scan's, e.g. a long one for heavy-data captures. */
  projectName?: string;
  /** What saving a secret from the Deploy step does. */
  secrets?: 'succeed' | 'fail';
  /** What saving pasted AWS keys does; after a success the identity check finds the account, or AWS refuses the keys. */
  awsKeys?: 'succeed' | 'fail' | 'not-accepted';
  /** Whether Docker answers on this machine (the release command of an SSR site needs it). Defaults to true. */
  docker?: boolean;
  /**
   * How the default AWS profile signs in. Defaults to access keys; `sso` has a session that can expire, and `login` is a
   * browser sign-in as a root or IAM user whose session can end too.
   */
  profileKind?: 'keys' | 'sso' | 'login';
  /**
   * What signing in for the first time on AWS's own sign-in page does: `held` waits for `aws-browser` on stdin before
   * it is finished; `denied`, `timeout` and `permission` fail as AWS would; `cross-device` shows the address and waits
   * for the code `QUJDREVGR0g=` to be pasted on the page.
   */
  awsBrowser?: 'succeed' | 'held' | 'denied' | 'timeout' | 'permission' | 'cross-device';
  /** What signing in to AWS from the page does: `held` waits for `aws-sign-in` on stdin. */
  awsSignIn?: 'succeed' | 'fail' | 'held';
  /**
   * What setting up a company (IAM Identity Center) sign-in from the page does: `held` waits for `aws-sso` on stdin
   * before it is approved; `bad-start-url` is refused by AWS; `one-account` has one account with one role.
   */
  awsSso?: 'succeed' | 'held' | 'bad-start-url' | 'one-account';
  /** Secrets that already exist in AWS; `denied` when these credentials may not list them. Defaults to none. */
  existingSecrets?: string[] | 'denied';
  /** What an `updateable` stack runs now. Defaults to what the configuration declares. */
  deployed?: Array<{ name: string; type: string }>;
  /** Only the `default` profile on this machine, instead of three to switch between. */
  singleProfile?: boolean;
  /** What a failed scan (`scan: 'fail'`) says; by default Claude Code without credit. */
  scanError?: string;
  /** The app folders below an `empty` project, by what they are written in. Two by default. */
  nearbyApps?: Record<string, string>;
  /** Open questions added to the recorded scan's own, for each decision Review can show. */
  uncertainties?: unknown[];
  /** How Stacktape commands are typed on this machine, e.g. `npx stacktape`. Defaults to `stacktape`. */
  cliCommand?: string;
};

/** The address on the stand-in API that starts the deploy of `startAt` and leads the browser to it. */
const OPEN_WIZARD_PATH = '/open-wizard';

const scenarioArgument = JSON.parse(process.argv[2] ?? '{}') as WizardFixtureScenario;
/** The session's clock, put in place before any session code runs, so every time it takes is on it. */
const clock: VirtualClock = { origin: Date.now(), speed: scenarioArgument.speed ?? 1 };
if (!(clock.speed > 0)) throw new Error('The scenario speed must be a positive number.');
if (clock.speed !== 1) installVirtualClock(clock);

/**
 * The page's bundle with the virtual clock loaded before anything else, for a session that runs faster than real time:
 * the files are linked, only `index.html` is new. The page's strict CSP allows only its own scripts, so the clock is a
 * file beside them.
 */
const bundleOnClock = async (bundle: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-wizard-bundle-'));
  for (const name of await readdir(bundle)) {
    if (name !== 'index.html') await symlink(join(bundle, name), join(directory, name));
  }
  await writeFile(join(directory, 'clock-shim.js'), clockShimSource(clock, { timers: true }));
  const page = await readFile(join(bundle, 'index.html'), 'utf8');
  if (!page.includes('<head>')) throw new Error('The wizard bundle has no <head> to load the clock in.');
  await writeFile(
    join(directory, 'index.html'),
    page.replace('<head>', '<head><script src="/clock-shim.js"></script>')
  );
  return directory;
};

/** How a scripted deploy ends this time: a repaired deploy works the second time. */
const deployOutcomeOf = (scenario: WizardFixtureScenario, attempt: number) =>
  scenario.deploy === 'fail' && (scenario.repair === 'fixed' || scenario.repair === 'costs-more') && attempt > 1
    ? 'succeed'
    : (scenario.deploy ?? 'succeed');

/** The scenario's variations of a scripted deploy. Holds apply to the first attempt only. */
const deployVariationsOf = (scenario: WizardFixtureScenario, attempt: number) => ({
  ...(attempt === 1 && scenario.deployHolds !== undefined ? { holds: scenario.deployHolds } : {}),
  ...(scenario.failsWhileBuilding === true ? { failsWhileBuilding: true } : {}),
  ...(scenario.failsAfterDeploy === true ? { failsAfterDeploy: true } : {}),
  ...(scenario.target === 'updateable' ? { updates: true } : {}),
  ...(scenario.deployWarnings === true ? { warnings: true } : {})
});

const connectedAccountsOf = ({ connectedAccounts = [] }: WizardFixtureScenario): ConnectedAwsAccount[] =>
  connectedAccounts.map((name, index) => ({
    name,
    awsAccountId: ['604218837745', '938172650413', '115790264388'][index] ?? `00000000000${index}`,
    isManaged: true
  }));

/** A fix that changes neither the price nor a database: one more environment variable on the first workload with any. */
const withDatabaseUrl = (composition: CompositionResult): CompositionResult => {
  const { resources } = composition.config;
  const name = Object.keys(resources).find((key) => Array.isArray(resources[key]!.properties.environment));
  if (name === undefined) return composition;
  const resource = resources[name]!;
  const environment = [
    { name: 'DATABASE_URL', value: "$ResourceParam('mainDatabase', 'connectionString')" },
    ...(resource.properties.environment as unknown[])
  ];
  return {
    ...composition,
    config: {
      ...composition.config,
      resources: { ...resources, [name]: { ...resource, properties: { ...resource.properties, environment } } }
    }
  };
};

/**
 * Takes a session to the Deploy button through its own HTTP API, as the page would: reads the project, writes the
 * configuration, saves each secret it reads with a placeholder value and checks the target. Spends the session's
 * one-time token, so the browser gets the session's cookie from the returned answer of `OPEN_WIZARD_PATH` instead: the
 * first request there starts the deploy, every request is led to the wizard, which opens on the deploy's progress.
 */
/** Spends the session's one-time token: its cookie, and `post` to its API as the page posts. */
const openSession = async (wizard: WizardServer) => {
  const address = new URL(wizard.url);
  const { origin } = address;
  const token = /token=([^&]+)/.exec(address.hash)?.[1] ?? '';
  const handshake = await fetch(`${origin}/api/handshake?token=${token}`, { method: 'POST', headers: { origin } });
  if (!handshake.ok) throw new Error(`startAt: the handshake answered ${handshake.status}.`);
  const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
  const csrfToken = String(valueAt(await handshake.json(), 'csrfToken'));
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`startAt: ${path} answered ${response.status}: ${await response.text()}`);
  };
  return { origin, cookie, post };
};

/**
 * The secrets the configuration reads that the page asks for. Database passwords (`$Secret('name.password')`) are made
 * by the deploy. The state's composition is the page's to read; only its text matters here.
 */
const secretsAskedFor = (composition: unknown) => {
  const yaml = valueAt(composition, 'configText.yaml');
  const names = new Set(
    [...(typeof yaml === 'string' ? yaml : '').matchAll(/\$Secret\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
      (match) => match[1] ?? ''
    )
  );
  return [...names].filter((name) => !name.endsWith('.password'));
};

const prepareDeploy = async (wizard: WizardServer) => {
  const { origin, cookie, post } = await openSession(wizard);
  type State = ReturnType<WizardServer['current']>;
  const reach = async (what: string, isThere: (state: State) => boolean) => {
    const giveUpAt = performance.now() + 20_000;
    while (!isThere(wizard.current())) {
      if (performance.now() > giveUpAt) throw new Error(`startAt: the session never got to ${what}.`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  // The agent the Start step offers first.
  const agent =
    wizard.current().agents?.find((option) => option.recommended === true && option.installed !== false) ??
    wizard.current().agents?.find((option) => option.id === 'none');
  await post('/api/start', { agentId: agent?.id ?? 'none', modelId: agent?.models[0]?.id ?? 'default' });
  await reach('Review', (state) => state.phase === 'reviewing' && state.composition !== undefined);
  await post('/api/write', { format: 'yaml' });
  await reach('a written configuration', (state) => state.configFile !== undefined);
  for (const name of secretsAskedFor(wizard.current().composition)) {
    await post('/api/secret', { name, value: 'replayed-placeholder', replace: true });
  }
  const stage = 'dev';
  const region = wizard.current().configFile?.region ?? wizard.current().region ?? 'eu-west-1';
  await post('/api/deploy', { stage, region, expected: { kind: 'check' } });
  const target = wizard.current().deployTarget;
  if (target?.status !== 'absent' && target?.status !== 'updateable') {
    throw new Error(
      `startAt: the target check found ${JSON.stringify(target)}; set \`target\` to absent or updateable.`
    );
  }
  const expected =
    target.status === 'updateable' ? { kind: 'update', stackId: target.stackId } : ({ kind: 'create' } as const);

  let deployStarted = false;
  return async (response: import('node:http').ServerResponse) => {
    if (!deployStarted) {
      deployStarted = true;
      await post('/api/deploy', { stage, region, expected });
    }
    if (wizard.current().deployment === undefined) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('The session did not start the deploy. See the fixture output.');
      return;
    }
    response.writeHead(302, {
      // Cookies are kept by host, not port: this one reaches the wizard's own port.
      'set-cookie': `${cookie}; Path=/; HttpOnly; SameSite=Strict`,
      location: `${origin}/#run`,
      'cache-control': 'no-store'
    });
    response.end();
  };
};

// Wrapped rather than top-level awaits: the CLI's TypeScript settings do not allow them in scripts.
const main = async (
  scenario: WizardFixtureScenario
): Promise<{ server: WizardServer; close: () => Promise<void>; consoleOrigin: string }> => {
  const fixtureDirectory = import.meta.dir;
  const builtBundle =
    process.env.STACKTAPE_WIZARD_BUNDLE ?? join(fixtureDirectory, '..', '..', '..', 'init-ui', 'dist');
  const bundle = clock.speed === 1 ? builtBundle : await bundleOnClock(builtBundle);
  if (scenario.startAt === 'deploying') {
    // Nothing to watch before the deploy: the scan is instant, and the deploy runs without a Stacktape account.
    scenario.scan = 'instant';
    scenario.account ??= 'signed-out';
  }

  const stdinLines = createInterface({ input: process.stdin });
  const waiting = new Map<string, Array<() => void>>();
  // A release that arrives before the step reaches its wait is kept, so a quick test cannot lose it.
  const released = new Set<string>();
  const waitFor = (command: string) =>
    released.delete(command)
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiting.set(command, [...(waiting.get(command) ?? []), resolve]));
  stdinLines.on('line', (line) => {
    const command = line.trim();
    const resolvers = waiting.get(command) ?? [];
    if (resolvers.length === 0) released.add(command);
    for (const resolve of resolvers) resolve();
    waiting.delete(command);
  });

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Who is signed in: the scenario's person, or whoever signed in from the page's form. */
  const person = { email: 'dev@acme.io', organization: 'Acme' };
  let wrongCodes = 0;

  /** The device sign-in the stand-in API is waiting on: approved from its `/device` page. */
  const deviceSignIn = { userCode: 'WDJB-MJHT', approved: false };

  /** The person of the sign-in window chose an account with several organizations there. */
  let hasSeveralOrganizations = scenario.consoleSignIn === 'organizations';
  const answerWindow = createTestSignIn({
    isCutOff: scenario.signInWindow === 'cut-off',
    sessionToken: () => 'fixture-session-token',
    onOutcome: (outcome) => {
      hasSeveralOrganizations = outcome === 'organizations' || scenario.consoleSignIn === 'organizations';
    }
  });

  /**
   * The Stacktape API's anonymous surface as the wizard uses it: Better Auth's device routes
   * (`/auth/device/*`) and the key exchange. `/device` stands in for the Console's approval page.
   */
  const startStacktapeApi = async () => {
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      if (path === OPEN_WIZARD_PATH && openWizard !== undefined) {
        await openWizard(response);
        return;
      }
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };

      if (scenario.signInWindow !== 'unknown') {
        if (path === '/auth/cli/authorize' && scenario.consoleSignIn === 'network') {
          request.socket.destroy();
          return;
        }
        if (answerWindow(request, response, Buffer.concat(chunks).toString('utf8'))) return;
      } else if (path.startsWith('/auth/cli/')) {
        json(404, {});
        return;
      }
      if (path === '/auth/device/code' && request.method === 'POST') {
        if (scenario.consoleSignIn === 'network') {
          request.socket.destroy();
          return;
        }
        deviceSignIn.approved = false;
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        json(200, {
          device_code: 'fixture-device-code',
          user_code: deviceSignIn.userCode,
          verification_uri: `${origin}/device`,
          verification_uri_complete: `${origin}/device?user_code=${deviceSignIn.userCode}`,
          expires_in: 600,
          interval: 0.2
        });
        return;
      }
      if (path === '/auth/device/token' && request.method === 'POST') {
        if (scenario.consoleSignIn === 'denied' || scenario.consoleSignIn === 'expired') {
          json(400, { error: scenario.consoleSignIn === 'denied' ? 'access_denied' : 'expired_token' });
          return;
        }
        json(
          deviceSignIn.approved ? 200 : 400,
          deviceSignIn.approved ? { access_token: 'fixture-session-token' } : { error: 'authorization_pending' }
        );
        return;
      }
      // Better Auth's email routes, then the approval of the device code by the session they sign in.
      if (path.startsWith('/auth/') && path !== '/auth/device/code' && path !== '/auth/device/token') {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed: unknown = text === '' ? {} : JSON.parse(text);
        const fields = isRecord(parsed) ? parsed : {};
        const refuse = (status: number, code: string, message = code) => json(status, { code, message });
        const signIn = () => {
          person.email = String(fields.email);
          // A new account has only the organization made for it.
          person.organization = fields.email === 'dev@acme.io' ? 'Acme' : "Ada's organization";
          response.setHeader('set-cookie', 'stacktape.session_token=fixture; Path=/; HttpOnly');
          json(200, { user: { email: fields.email } });
        };
        await sleep(400);
        switch (path) {
          case '/auth/sign-in/email':
            if (fields.email === '2fa@acme.io') return json(200, { twoFactorRedirect: true });
            if (fields.email === 'dev@acme.io' && fields.password === 'correct horse battery') return signIn();
            return refuse(401, 'INVALID_EMAIL_OR_PASSWORD');
          case '/auth/sign-up/email':
            wrongCodes = 0;
            if (fields.password === 'password1234') {
              return refuse(
                400,
                'PASSWORD_COMPROMISED',
                'This password appears in known data breaches. Choose a different one, such as a long passphrase.'
              );
            }
            return json(200, { token: null });
          case '/auth/email-otp/send-verification-otp':
            wrongCodes = 0;
            return json(200, { success: true });
          case '/auth/email-otp/verify-email':
            if (wrongCodes >= 3) return refuse(403, 'TOO_MANY_ATTEMPTS');
            if (fields.otp === '424242') return signIn();
            wrongCodes += 1;
            return refuse(400, 'INVALID_OTP');
          case '/auth/device/approve':
            deviceSignIn.approved = true;
            return json(200, { success: true });
          default:
            return json(200, {});
        }
      }
      if (path === '/device') {
        if (request.method === 'POST') deviceSignIn.approved = true;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          deviceSignIn.approved
            ? '<!doctype html><title>Approved</title><p>Approved. Return to the wizard.</p>'
            : `<!doctype html><title>Approve sign-in</title><p>Code: <strong>${url.searchParams.get('user_code') ?? ''}</strong></p>` +
                '<form method="post"><button type="submit">Approve</button></form>'
        );
        return;
      }

      // The client batches concurrent calls into one request: `/a,a,a` with inputs keyed "0", "1", ...
      const procedures = path.slice(1).split(',');
      if (request.method === 'POST' && procedures.length === 1 && procedures[0] === 'exchangeTokenForApiKey') {
        const input = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, Record<string, unknown>>)[
          '0'
        ]!;
        if (input.sessionToken !== 'fixture-session-token') {
          json(200, [{ result: { data: { success: false, error: 'Invalid session.' } } }]);
          return;
        }
        if (scenario.consoleSignIn === 'exchange-failed') {
          json(200, [{ result: { data: { success: false, error: 'You are not a member of any organization.' } } }]);
          return;
        }
        json(200, [
          {
            result: {
              data:
                input.listOrganizationsOnly === true
                  ? {
                      success: true,
                      apiKeys: [],
                      organizations: [
                        { id: 'org_acme', name: 'Acme' },
                        ...(hasSeveralOrganizations
                          ? [
                              { id: 'org_side', name: 'Northwind Commerce' },
                              { id: 'org_dev', name: "dev's organization" }
                            ]
                          : [])
                      ]
                    }
                  : {
                      success: true,
                      apiKeys: [
                        {
                          id: 'fixture-api-key',
                          createdAt: '2026-10-28T00:00:00.000Z',
                          updatedAt: '2026-10-28T00:00:00.000Z',
                          lastUsed: null,
                          name: 'CLI login',
                          userId: 'user_dev',
                          organizationId: 'org_acme',
                          organizationName: 'Acme'
                        }
                      ]
                    }
            }
          }
        ]);
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('[]');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('The Stacktape API stand-in has no port.');
    return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
  };

  /** Answers the address of `startAt`, once the session is ready for it. */
  let openWizard: ((response: import('node:http').ServerResponse) => Promise<void>) | undefined;
  const stacktapeApi = await startStacktapeApi();
  // Read once at module load by the API client, so it is set before anything below imports it.
  process.env.STP_CUSTOM_TRPC_API_ENDPOINT = stacktapeApi.url;

  const { startWizardSession } = await import('../../src/init/server/wizard-session');
  const { createWizardSignInDependencies } = await import('../../src/commands/init/wizard-sign-in');
  const { AGENT_SKIPPED_NOTE, agentOptions, chooseAgent, isChosenByUse } = await import('../../src/init/run-init');
  const { writeComposedConfig } = await import('../../src/init/write-config');
  const { writePipeline } = await import('../../src/init/cicd/write-pipeline');
  const { setUpPipelineAccess } = await import('../../src/init/cicd/pipeline-access');
  const { fakeIam } = await import('../../src/init/cicd/pipeline-access.fixture');
  const iam = fakeIam(scenario.pipelineAccess === 'denied' ? { deny: 'CreateRoleCommand' } : {});
  const { deployCommandLine } = await import('../../src/init/deploy/run-deploy');
  const { compileTemplatePreview } = await import('../../src/init/template-preview/compile');
  const { composeConfig } = await import('@stacktape/config-inference/compose');
  const { checkFactsCompleteness, projectFactsSchema } = await import('@stacktape/config-inference/facts');
  const { getStackName } = await import('@stacktape/naming/stacks');
  const { INIT_TARGET_SCHEMA_VERSION } = await import('../../src/init/deploy/stack-expectation');
  const { CONFIG_SCHEMA_PATH } = await import('../../src/config/project-paths');
  const versionJson = (await import('@generated/db-engine-versions/versions.json', { with: { type: 'json' } })).default;

  // Parsed like a submitted scan, so a recording made before a field was added gets that field's default.
  if (scenario.project === undefined && scenario.factsFile === undefined) {
    throw new Error('The scenario names neither a project nor a factsFile.');
  }
  const recordedFacts = JSON.parse(
    readFileSync(scenario.factsFile ?? join(fixtureDirectory, 'projects', `${scenario.project}.json`), 'utf8')
  ) as { uncertainties?: unknown[] };
  const facts: ProjectFacts = projectFactsSchema.parse({
    ...recordedFacts,
    uncertainties: [...(recordedFacts.uncertainties ?? []), ...(scenario.uncertainties ?? [])]
  });
  // Without a project, the scenario names a facts file (checked above).
  const projectName = scenario.projectName ?? scenario.project ?? basename(scenario.factsFile ?? '', '.json');
  const repositoryRoot = await mkdtemp(join(tmpdir(), `stacktape-wizard-${projectName}-`));
  const repositoryPath = `/home/dev/code/${projectName}`;
  if (scenario.existingConfig === true) {
    await Bun.write(join(repositoryRoot, 'stacktape.yml'), 'resources: {}\n');
  }
  if (scenario.existingPipeline === true && scenario.gitHost !== undefined) {
    const path = {
      github: '.github/workflows/deploy.yml',
      gitlab: '.gitlab-ci.yml',
      bitbucket: 'bitbucket-pipelines.yml'
    };
    await Bun.write(join(repositoryRoot, path[scenario.gitHost]), 'name: Deploy\n');
  }
  /** The files the recorded scan read and cited, from `record-files.ts`. Absent for a project with nothing to show. */
  const recordedFiles = (() => {
    try {
      const path = scenario.filesFile ?? join(fixtureDirectory, 'projects', `${scenario.project}.files.json`);
      return JSON.parse(readFileSync(path, 'utf8')) as {
        timeline: Array<{ kind: string; label: string }>;
        files: Record<string, string[]>;
        /**
         * Files whose real text the session reads, recorded by hand over their masked copy in `files`: the template's
         * own `.env`, which the Deploy step offers to import. Public example values only (`changethis`, `localhost`);
         * the code window still shows them masked.
         */
        localValues?: Record<string, string[]>;
        /** Every file name in the recorded repository, as the tree route lists it. */
        tree?: string[];
      };
    } catch {
      return undefined;
    }
  })();
  const recordedText = { ...recordedFiles?.files, ...recordedFiles?.localValues };
  // The rest of the recorded tree as empty files, so the real tree route draws the real project. The page never shows
  // their text: only files the scan read or cited can be opened.
  for (const path of recordedFiles?.tree ?? []) {
    if (recordedText[path] !== undefined) continue;
    await mkdir(dirname(join(repositoryRoot, path)), { recursive: true });
    await writeFile(join(repositoryRoot, path), '');
  }
  for (const [path, lines] of Object.entries(recordedText)) {
    await mkdir(dirname(join(repositoryRoot, path)), { recursive: true });
    await writeFile(join(repositoryRoot, path), lines.join('\n'));
  }

  // Recordings carry the account ID that stands in for every real one, so the page shows one account throughout.
  const ACCOUNT_ID = scenario.deployRecording === undefined ? '481516234200' : '123456789012';
  /** The AWS profiles on this machine: each its own account, as a developer with a work and a personal login has. */
  const PROFILES = [
    {
      name: 'default',
      kind: 'keys',
      region: 'eu-west-1',
      accountId: ACCOUNT_ID,
      accountAlias: 'acme-dev',
      arn: `arn:aws:iam::${ACCOUNT_ID}:user/dev`
    },
    {
      name: 'acme-prod',
      kind: 'sso',
      region: 'us-east-1',
      accountId: '270988120451',
      accountAlias: 'acme-production',
      arn: 'arn:aws:sts::270988120451:assumed-role/AWSReservedSSO_AdministratorAccess_5f3c2a1b/dev@acme.io'
    },
    {
      name: 'personal',
      kind: 'keys',
      accountId: '112233445566',
      arn: 'arn:aws:iam::112233445566:user/sam'
    }
  ] as const;
  /** Plain `signed-in` without connected accounts leaves open which accounts are connected. */
  const connectedAccountsInput = (): { connectedAwsAccounts?: ConnectedAwsAccount[] } => {
    const managed = connectedAccountsOf(scenario);
    if (scenario.account === 'signed-in-connected') {
      // The default profile's account, connected without access for Stacktape: a deploy there uses that profile.
      return { connectedAwsAccounts: [{ name: 'acme', awsAccountId: ACCOUNT_ID, isManaged: false }, ...managed] };
    }
    return managed.length === 0 && scenario.account !== 'signed-in-unconnected'
      ? {}
      : { connectedAwsAccounts: managed };
  };
  const profileNamed = (name: string | undefined) =>
    PROFILES.find((entry) => entry.name === name) ??
    // A browser sign-in saved from the page signs in as the IAM user who signed in.
    (name !== undefined && name === savedProfile && savedProfileKind === 'login'
      ? { ...PROFILES[0], name, arn: `arn:aws:iam::${ACCOUNT_ID}:user/alice` }
      : PROFILES[0]);
  /** The profile that keys pasted on the page were saved as. */
  let savedProfile: string | undefined;
  /** How the profile saved from the page signs in. */
  let savedProfileKind: 'keys' | 'login' = 'keys';
  const AGENT_VERSIONS = { 'claude-code': '2.1.296 (Claude Code)', codex: 'codex-cli 0.98.0' } as const;
  /** Timeline entries as `toTimelineEntry` labels a Claude Code session's tool calls: the tool, then its path or pattern. */
  const SCAN_TIMELINE: Array<{ kind: string; label: string }> = recordedFiles?.timeline ?? [
    { kind: 'tool', label: 'get_project_brief get_project_brief' },
    { kind: 'tool', label: 'list_dir .' },
    { kind: 'tool', label: 'submit_facts submit_facts' }
  ];
  /**
   * How long each kind of tool call takes in a paced scan, relative to the others: opening a file and reading it is the
   * slow part. Scaled so the whole scan takes `PACED_SCAN_MS`. Reading without an agent is the probe alone, under a
   * second on a real project.
   */
  const PACED_SCAN_MS = 12_000;
  const PACED_PROBE_MS = 700;
  const TOOL_WEIGHTS: Readonly<Record<string, number>> = {
    read_file: 3,
    list_dir: 1.5,
    grep: 2,
    get_project_brief: 2,
    submit_facts: 2.5
  };
  const pacing = (timeline: Array<{ kind: string; label: string }>) => {
    const weights = timeline.map((entry) => TOOL_WEIGHTS[entry.label.split(' ')[0]!] ?? 2);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return weights.map((weight) => Math.round((weight / total) * PACED_SCAN_MS));
  };

  const detected = (scenario.agents ?? ['claude-code']).map((id) => ({
    id,
    executable: `/usr/local/bin/${id === 'claude-code' ? 'claude' : 'codex'}`,
    version: AGENT_VERSIONS[id],
    capabilities: {
      canDisableBuiltInTools: true,
      enforcesTurnLimit: true,
      acceptsSystemPrompt: true,
      emitsStructuredTranscript: true,
      isolatedMcpConfig: true
    }
  }));
  const agents = agentOptions(detected, chooseAgent(detected, 'auto', scenario.mostUsedAgent), {
    isMostUsed: isChosenByUse(detected, 'auto', scenario.mostUsedAgent)
  });

  /** What each recorded tool call adds to the token count, roughly as a real run on a project of this size does. */
  const TOKENS_PER_CALL = 2_350;

  let targetChecks = 0;
  let deployAttempts = 0;
  /** When the last deploy failed at its stack, which AWS then undoes; undefined while none has. */
  let stackFailedAt: number | undefined;
  let rollbackReleased = false;
  if (scenario.rollback === 'held') void waitFor('rollback').then(() => (rollbackReleased = true));
  const session = await startWizardSession({
    projectName,
    // A rollback is looked at every ten seconds for real; a preview should not wait that long to see it end.
    deployTargetPollMs: 1500,
    repositoryPath,
    repositoryRoot,
    ...(scenario.existingConfig === true ? { existingConfig: 'stacktape.yml' } : {}),
    ...(scenario.cliCommand === undefined ? {} : { cliCommand: scenario.cliCommand }),
    ...(scenario.price === false ? { estimateCost: async () => undefined } : {}),
    agents,
    timeline: [],
    start: async (choice, onProgress, { onDraft, onScanned, onTokens }) => {
      // Without an agent there are no tool calls to report.
      const isAgentRun = choice.agentId !== 'none' && scenario.agentSkipped !== true;
      const timeline = isAgentRun ? SCAN_TIMELINE : [];
      const isPaced = (scenario.scan ?? 'paced') === 'paced';
      // Each entry is reported when the agent starts it, then takes its share of the scan.
      const delays = pacing(timeline);
      const report = async (from: number, to: number) => {
        for (let index = from; index < Math.min(to, timeline.length); index += 1) {
          onProgress(timeline[index]!);
          // Claude Code says what it used on every message. Codex says it only at the end.
          if (choice.agentId === 'claude-code') onTokens((index + 1) * TOKENS_PER_CALL + 137 * index);
          if (isPaced) await sleep(delays[index]!);
        }
      };
      // What the scan finds by itself is there at once; an agent then takes its time.
      onScanned(Object.keys(recordedFiles?.files ?? {}));
      if (isAgentRun) onDraft(facts);
      await report(0, 3);
      if (scenario.scan === 'held') await waitFor('scan');
      await report(3, timeline.length);
      if (isAgentRun && choice.agentId === 'codex') onTokens(41_280);
      if (scenario.agentSkipped === true && choice.agentId !== 'none') {
        onProgress({ kind: 'note', label: AGENT_SKIPPED_NOTE });
      }
      if (isPaced && timeline.length === 0) await sleep(PACED_PROBE_MS);
      if (scenario.scan === 'fail') {
        throw new Error(
          scenario.scanError ?? 'Claude Code exited before it finished (exit code 1): Credit balance is too low.'
        );
      }
      const composition = composeConfig({ facts, projectName, engineVersions: versionJson.rds });
      return { facts, composition, verification: [], completeness: checkFactsCompleteness(facts) };
    },
    write: ({ composition, format, region, contents, replaces }) =>
      writeComposedConfig({
        repositoryRoot,
        composition,
        format,
        ...(region === undefined ? {} : { region }),
        ...(contents === undefined ? {} : { contents }),
        ...(replaces === undefined ? {} : { replaces })
      }),
    configSchemaPath: CONFIG_SCHEMA_PATH,
    // The real offline compile, in a child under Bun with the same network guard: a template needs nothing scripted.
    templatePreview: (request) =>
      compileTemplatePreview(request, {
        command: process.execPath,
        args: [
          '--preload',
          join(fixtureDirectory, '..', 'network-guard-preload.ts'),
          join(fixtureDirectory, '..', '..', 'src', 'init', 'template-preview', 'child.ts')
        ]
      }),
    ...(scenario.project === 'empty'
      ? (() => {
          const nearbyAppKinds = scenario.nearbyApps ?? { web: 'Node.js', 'services/api': 'Go' };
          return {
            nearbyApps: Object.keys(nearbyAppKinds),
            nearbyAppKinds,
            // The folder's own run, which reads a project with an app.
            openFolder: async () =>
              (await main({ ...scenario, project: 'saas-starter', factsFile: undefined, filesFile: undefined })).server
          };
        })()
      : {}),
    setSecret: async ({ name }) => {
      await sleep(250);
      return scenario.secrets === 'fail'
        ? {
            ok: false,
            detail: `User: arn:aws:iam::${ACCOUNT_ID}:user/dev is not authorized to perform: secretsmanager:CreateSecret on ${name}.`
          }
        : { ok: true, detail: 'Saved in AWS Secrets Manager.' };
    },
    findSecrets: async ({ names }) => {
      await sleep(150);
      if (scenario.existingSecrets === 'denied') return undefined;
      return names.filter((name) => scenario.existingSecrets?.includes(name));
    },
    awsSsoSetup: {
      signIn: ({ onPrompt }) => {
        let stop: () => void = () => {};
        const cancelled = new Promise<{ ok: false; detail: string }>((resolve) => {
          stop = () => resolve({ ok: false, detail: 'The sign-in was cancelled.' });
        });
        const finished = (async () => {
          await sleep(150);
          if (scenario.awsSso === 'bad-start-url') {
            return {
              ok: false as const,
              field: 'startUrl' as const,
              detail:
                'AWS refused the sign-in. Check the start URL https://acme.awsapps.com/start and region eu-west-1.'
            };
          }
          onPrompt({ url: 'https://device.sso.eu-west-1.amazonaws.com/?user_code=WDJB-MJHT', code: 'WDJB-MJHT' });
          if (scenario.awsSso === 'held') await waitFor('aws-sso');
          else await sleep(800);
          return {
            ok: true as const,
            accounts:
              scenario.awsSso === 'one-account'
                ? [{ id: ACCOUNT_ID, name: 'Acme production' }]
                : [
                    { id: '210987654321', name: 'Acme development' },
                    { id: ACCOUNT_ID, name: 'Acme production' },
                    { id: '333344445555', name: 'Acme sandbox' }
                  ]
          };
        })();
        return { finished: Promise.race([finished, cancelled]), cancel: stop };
      },
      roles: async ({ accountId }) => {
        await sleep(200);
        return scenario.awsSso === 'one-account' || accountId !== ACCOUNT_ID
          ? ['AdministratorAccess']
          : ['AdministratorAccess', 'PowerUserAccess', 'ReadOnlyAccess'];
      },
      save: async () => {
        await sleep(250);
        const profile = savedProfile ?? (scenario.aws === 'no-credentials' ? 'default' : 'acme-production');
        savedProfile = profile;
        if (scenario.aws === 'no-credentials') scenario.aws = 'available';
        return profile;
      }
    },
    awsBrowserSignIn: ({ onPrompt }) => {
      let stop: () => void = () => {};
      let pasted: (code: string) => void = () => {};
      const cancelled = new Promise<{ ok: false; reason: 'cancelled'; detail: string }>((resolve) => {
        stop = () => resolve({ ok: false, reason: 'cancelled', detail: 'The sign-in was cancelled.' });
      });
      const codePasted = new Promise<string>((resolve) => {
        pasted = resolve;
      });
      const url =
        'https://eu-west-1.signin.aws.amazon.com/v1/authorize?response_type=code&client_id=arn%3Aaws%3Asignin%3A%3A%3Adevtools%2Fsame-device';
      const finished = (async () => {
        await sleep(150);
        const isCrossDevice = scenario.awsBrowser === 'cross-device';
        onPrompt({ url, needsCode: isCrossDevice });
        if (isCrossDevice) await codePasted;
        else if (scenario.awsBrowser === 'held') await waitFor('aws-browser');
        else await sleep(800);
        if (scenario.awsBrowser === 'denied') {
          return {
            ok: false as const,
            reason: 'denied' as const,
            detail: 'The sign-in was denied or cancelled in the browser.'
          };
        }
        if (scenario.awsBrowser === 'timeout') {
          return { ok: false as const, reason: 'timeout' as const, detail: "The sign-in wasn't finished in time." };
        }
        if (scenario.awsBrowser === 'permission') {
          return {
            ok: false as const,
            reason: 'permission' as const,
            detail: 'This IAM user may not sign in to developer tools with the browser.'
          };
        }
        const profile = savedProfile ?? (scenario.aws === 'no-credentials' ? 'default' : 'alice');
        savedProfile = profile;
        savedProfileKind = 'login';
        if (scenario.aws === 'no-credentials') scenario.aws = 'available';
        return { ok: true as const, profile };
      })();
      return {
        finished: Promise.race([finished, cancelled]),
        cancel: stop,
        submitCode: async (code: string) => {
          await sleep(100);
          if (code !== 'QUJDREVGR0g=')
            return { ok: false as const, detail: "That isn't the code AWS showed. Copy all of it." };
          pasted(code);
          return { ok: true as const };
        }
      };
    },
    signInToAws: ({ onPrompt }) => {
      let stop: () => void = () => {};
      const cancelled = new Promise<{ ok: boolean; detail: string }>((resolve) => {
        stop = () => resolve({ ok: false, detail: 'Stopped.' });
      });
      const finished = (async () => {
        await sleep(150);
        // A profile from a browser sign-in signs in again on AWS's own page, which shows no code.
        onPrompt(
          scenario.profileKind === 'login'
            ? {
                url: 'https://eu-west-1.signin.aws.amazon.com/v1/authorize?response_type=code&client_id=arn%3Aaws%3Asignin%3A%3A%3Adevtools%2Fsame-device'
              }
            : { url: 'https://device.sso.eu-west-1.amazonaws.com/?user_code=WDJB-MJHT', code: 'WDJB-MJHT' }
        );
        if (scenario.awsSignIn === 'held') await waitFor('aws-sign-in');
        else await sleep(800);
        if (scenario.awsSignIn === 'fail') {
          return { ok: false, detail: 'Error when retrieving token from sso: Token has expired and refresh failed' };
        }
        scenario.aws = 'available';
        return { ok: true, detail: 'Signed in to AWS.' };
      })();
      return { finished: Promise.race([finished, cancelled]), cancel: stop };
    },
    createAwsProfile: async () => {
      await sleep(250);
      if (scenario.awsKeys === 'fail') return { ok: false, detail: 'Could not write ~/.aws/credentials.' };
      // A machine with profiles keeps them: the keys become a profile of their own.
      const profile = savedProfile ?? (scenario.aws === 'no-credentials' ? 'default' : 'stacktape');
      savedProfile = profile;
      if (scenario.aws === 'no-credentials') scenario.aws = 'available';
      return { ok: true, profile, detail: `Saved as AWS profile ${profile} in ~/.aws/credentials.` };
    },
    // A machine without credentials has no AWS files either, so no profiles.
    awsProfiles: async () => {
      if (scenario.aws === 'no-credentials') return [];
      const listed: Array<{ name: string; kind: 'keys' | 'sso' | 'login'; region?: string }> = (
        scenario.singleProfile === true ? PROFILES.slice(0, 1) : PROFILES
      ).map(({ name, kind, ...rest }) => ({
        name,
        kind: name === 'default' ? (scenario.profileKind ?? kind) : kind,
        ...('region' in rest ? { region: rest.region } : {})
      }));
      return savedProfile === undefined || listed.some((entry) => entry.name === savedProfile)
        ? listed
        : [...listed, { name: savedProfile, kind: savedProfileKind }];
    },
    dockerAvailable: async () => scenario.docker !== false,
    awsIdentity: async ({ profile }) => {
      await sleep(150);
      if (scenario.aws === 'held') await waitFor('aws');
      if (scenario.aws === 'no-credentials') {
        return { available: false, reason: 'no-credentials', detail: 'No AWS credentials were found on this machine.' };
      }
      if (
        scenario.awsKeys === 'not-accepted' &&
        savedProfile !== undefined &&
        (profile ?? 'default') === savedProfile
      ) {
        return {
          available: false,
          reason: 'rejected',
          detail: 'The security token included in the request is invalid.',
          profile: savedProfile
        };
      }
      // Only the default profile's session expired; another profile still works.
      if (scenario.aws === 'rejected' && (profile === undefined || profile === 'default')) {
        return {
          available: false,
          reason: 'rejected',
          detail: 'The security token included in the request is expired.',
          profile: 'default'
        };
      }
      if (
        (scenario.aws === 'invalid' || scenario.aws === 'denied') &&
        (profile === undefined || profile === 'default')
      ) {
        return {
          available: false,
          reason: 'rejected',
          detail:
            scenario.aws === 'invalid'
              ? 'The security token included in the request is invalid.'
              : `User: arn:aws:iam::${ACCOUNT_ID}:user/dev is not authorized to perform: sts:GetCallerIdentity with an explicit deny in a service control policy.`,
          profile: 'default'
        };
      }
      const picked = profileNamed(profile);
      return {
        available: true,
        accountId: picked.accountId,
        arn: picked.arn,
        region: 'eu-west-1',
        profile: profile ?? picked.name,
        ...('accountAlias' in picked ? { accountAlias: picked.accountAlias } : {})
      };
    },
    stacktapeAccount: async () => {
      await sleep(150);
      return scenario.account === 'signed-out' || scenario.account === 'no-page-sign-in'
        ? { signedIn: false, detail: 'This machine is not signed in to Stacktape.' }
        : {
            signedIn: true,
            detail: 'Signed in.',
            ...person,
            ...connectedAccountsInput()
          };
    },
    connectConsole: async () => {
      // Long enough to see "Connecting…"; the real one waits for a CloudFormation stack.
      await sleep(1200);
      if (scenario.connect === 'held') await waitFor('connect');
      if (scenario.connect !== 'fail') scenario.account = 'signed-in';
      return scenario.connect === 'fail'
        ? {
            ok: false,
            detail: 'User: arn:aws:iam::481516234200:user/dev is not authorized to perform: cloudformation:CreateStack.'
          }
        : { ok: true, detail: `Connected AWS account ${ACCOUNT_ID} to Acme.` };
    },
    ...(scenario.account === 'no-page-sign-in'
      ? {}
      : {
          // The real sign-in window and key exchange, against the stand-in API above; only saving is scripted.
          signIn: createWizardSignInDependencies({
            saveApiKey: async () => {
              scenario.account = 'signed-in-unconnected';
            }
          })
        }),
    ...(scenario.gitHost === undefined
      ? {}
      : {
          gitHost: scenario.gitHost,
          gitRepository: `acme/${projectName}`,
          writePipeline: async ({ configFile, stage, region }) => {
            const written = await writePipeline({
              repositoryRoot,
              host: scenario.gitHost!,
              inputs: { configPath: configFile.filename, stage, region, projectName, cliVersion: '4.0.0' }
            });
            return {
              filename: written.filename,
              host: written.host,
              authSummary: written.authSummary,
              requiredSecrets: written.requiredSecrets
            };
          },
          setUpPipelineAccess: async ({ plan, profile, awsAccount, newKey }) => {
            await sleep(400);
            if (scenario.pipelineAccess === 'held') await waitFor('pipeline-access');
            return setUpPipelineAccess({
              plan,
              newKey,
              client: iam.client,
              ...(awsAccount === undefined ? {} : { awsAccount }),
              ...(profile === undefined ? {} : { profile })
            });
          }
        }),
    codingAgentSetup: {
      describe: (agentId) =>
        agentId === 'claude-code' || agentId === 'codex'
          ? {
              label: agentId === 'claude-code' ? 'Claude Code' : 'Codex',
              command: `stacktape mcp:add --codingAgents ${agentId}`
            }
          : undefined,
      setUp: async () => {
        await sleep(300);
        if (scenario.agentSetup === 'held') await waitFor('agent');
        return scenario.agentSetup === 'fail'
          ? {
              ok: false,
              detail:
                'Claude Code refused the change: ~/.claude.json is not valid JSON. To set it up by hand: claude mcp add stacktape -- stacktape mcp'
            }
          : { ok: true, detail: 'Restart Claude Code so it loads the Stacktape tools.' };
      }
    },
    inspectDeployTarget: async ({ stage, region, profile, awsAccount }) => {
      await sleep(250);
      targetChecks += 1;
      if (scenario.target === 'held') await waitFor('target');
      if (scenario.target === 'unverified' || (scenario.target === 'fails-later' && targetChecks > 1)) return undefined;
      const identity = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        accountId:
          connectedAccountsOf(scenario).find(({ name }) => name === awsAccount)?.awsAccountId ??
          profileNamed(profile).accountId,
        stackName: getStackName(projectName, stage),
        projectName,
        stage,
        region,
        configSha256: 'fixture'
      };
      const stackId = `arn:aws:cloudformation:${region}:${identity.accountId}:stack/${identity.stackName}/0b6f7a10-5d2e-11f1-9c1e-0a1b2c3d4e5f`;
      // AWS undoes a failed deploy: it deletes a first one and puts an update back, and refuses a deploy meanwhile.
      if (stackFailedAt !== undefined && scenario.rollback !== undefined) {
        const sinceFailure = Date.now() - stackFailedAt;
        const isUndoing =
          scenario.rollback === 'held'
            ? !rollbackReleased
            : sinceFailure < (scenario.rollback === 'timed' ? (scenario.rollbackSeconds ?? 8) * 1000 : 3000);
        const update = scenario.target === 'updateable';
        if (isUndoing || scenario.rollback === 'fails') {
          return {
            ...identity,
            status: 'blocked',
            reason: 'unsafe-status',
            stackId,
            stackStatus: isUndoing
              ? update
                ? 'UPDATE_ROLLBACK_IN_PROGRESS'
                : 'DELETE_IN_PROGRESS'
              : update
                ? 'UPDATE_ROLLBACK_FAILED'
                : 'DELETE_FAILED'
          };
        }
      }
      if (scenario.target === 'updateable' || (scenario.target === 'appears' && targetChecks > 1)) {
        return {
          ...identity,
          status: 'updateable',
          stackId,
          stackStatus: stackFailedAt === undefined ? 'UPDATE_COMPLETE' : 'UPDATE_ROLLBACK_COMPLETE',
          resources:
            scenario.deployed ??
            Object.entries(composeConfig({ facts, projectName, engineVersions: versionJson.rds }).config.resources).map(
              ([name, resource]) => ({ name, type: resource.type })
            )
        };
      }
      if (scenario.target === 'blocked') {
        return {
          ...identity,
          status: 'blocked',
          reason: scenario.targetReason ?? 'unsafe-status',
          stackStatus: scenario.targetStatus ?? 'ROLLBACK_COMPLETE'
        };
      }
      return { ...identity, status: 'absent' };
    },
    deploy: async ({
      configFile,
      stage,
      region,
      profile,
      awsAccount,
      accountFreeRun,
      urlResourceNames,
      onEvent,
      onLine,
      onCommand
    }) => {
      // Signed out, or with the AWS account not connected, the deploy runs on AWS credentials alone and gets AWS
      // addresses, not Stacktape default domains.
      const accountFree =
        scenario.account === 'signed-out' || scenario.account === 'no-page-sign-in' || accountFreeRun?.() !== undefined;
      onCommand(
        deployCommandLine({
          repositoryRoot,
          configPath: configFile.filename,
          stage,
          region,
          projectName,
          ...(profile === undefined ? {} : { profile }),
          ...(awsAccount === undefined ? {} : { awsAccount })
        })
      );
      const resources = Object.entries(
        composeConfig({ facts, projectName, engineVersions: versionJson.rds }).config.resources
      );
      // One address per public resource, as the CLI reads them from the deployed stack.
      const madeUpAddresses = () =>
        resources
          .filter(([, resource]) => /^(web-service|hosting-bucket|[a-z-]+-web)$/.test(resource.type))
          .map(([resourceName], index) => ({
            resourceName,
            url: accountFree
              ? `https://${['d3k9x2a7b1c4qe', 'd1f6m0zr8t5wyb', 'd2p4h7ns3c9kvu'][index % 3]}.cloudfront.net`
              : `https://${projectName}-dev-${['7f3a9c', '2b81e4', 'c05d17'][index % 3]}.stacktape-app.com`
          }));
      if (scenario.deployRecording !== undefined) {
        const recorded = await replayRecording({
          path: scenario.deployRecording,
          speed: clock.speed,
          emit: onEvent,
          onLine
        });
        stackFailedAt = recorded.code === 'STACK_ERROR' ? Date.now() : undefined;
        // The wizard reads addresses after a success, and after a hook that failed with the app already running.
        const isUp = recorded.ok || recorded.code === 'AFTER_DEPLOY_HOOK_FAILED';
        const carried = addressesIn(recorded.data, urlResourceNames);
        return {
          ok: recorded.ok,
          code: recorded.code,
          message: recorded.message,
          ...(isUp && scenario.publicAddresses !== false
            ? { urls: carried.length > 0 ? carried : madeUpAddresses() }
            : {})
        };
      }
      const resourceNames = resources.map(([name]) => name);
      // The app container is what fails to start; the bucket or database beside it never does.
      const failedResource =
        resources.find(([, resource]) => /^(web-service|worker-service|[a-z-]+-web)$/.test(resource.type))?.[0] ??
        resourceNames[0]!;
      deployAttempts += 1;
      const outcome = deployOutcomeOf(scenario, deployAttempts);
      const result = await replayDeploy({
        resources: resources.map(([name, resource]) => [name, resource.type]),
        accountId: ACCOUNT_ID,
        accountFree,
        pace: scenario.deployPace ?? 'paced',
        outcome,
        ...deployVariationsOf(scenario, deployAttempts),
        failedResource,
        failureMessage: {
          log: `Service ${failedResource} failed to start\n\nEssential container in task exited (exit code 1). Last lines it printed:\n  Error: connect ECONNREFUSED 127.0.0.1:5432\n      at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n  Server exited with code 1`,
          // The result message the CLI emits for a container that cannot start: the CloudFormation summary with the
          // container's exit and its last log lines.
          result:
            scenario.deployError ??
            `Stack action create failed.\n\n1. ${failedResource}\n   Service ${failedResource} failed to start\n\n   Exited with code 1 (Essential container in task exited)\n\n   Last logs before exit:\n     12:00:01 Error: connect ECONNREFUSED 127.0.0.1:5432\n     12:00:01     at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n`
        },
        release: () => waitFor('deploy'),
        emit: onEvent
      });
      stackFailedAt = result.code === 'STACK_ERROR' ? Date.now() : undefined;
      return {
        ok: result.ok,
        code: result.code,
        message: result.message,
        ...((result.ok || result.code === 'AFTER_DEPLOY_HOOK_FAILED') && scenario.publicAddresses !== false
          ? { urls: madeUpAddresses() }
          : {})
      };
    },
    ...(scenario.repair === undefined
      ? {}
      : {
          repair: async ({ facts: current, decisions, preferences }) => {
            await waitFor('repair');
            const composition = composeConfig({
              facts: current,
              projectName,
              preferences: scenario.repair === 'costs-more' ? { ...preferences, capacity: 'performance' } : preferences,
              decisions,
              engineVersions: versionJson.rds
            });
            return {
              facts: current,
              composition:
                scenario.repair === 'fixed' || scenario.repair === 'fails-again'
                  ? withDatabaseUrl(composition)
                  : composition,
              changed: scenario.repair !== 'nothing'
            };
          }
        }),
    staticRoot: bundle
  });

  if (scenario.startAt === 'deploying') openWizard = await prepareDeploy(session.server);

  const close = async () => {
    await session.close();
    stacktapeApi.close();
    await rm(repositoryRoot, { recursive: true, force: true });
    if (bundle !== builtBundle) await rm(bundle, { recursive: true, force: true });
  };
  stdinLines.on('close', () => void close().then(() => process.exit(0)));
  return { server: session.server, close, consoleOrigin: stacktapeApi.url };
};

void main(scenarioArgument).then(({ server, close, consoleOrigin }) => {
  // The stand-in API also serves the pages the sign-in window shows.
  console.log(
    JSON.stringify(
      scenarioArgument.startAt === undefined
        ? { url: server.url, consoleOrigin, clock }
        : { url: `${consoleOrigin}${OPEN_WIZARD_PATH}`, origin: new URL(server.url).origin, consoleOrigin, clock }
    )
  );
  process.on('SIGTERM', () => void close().then(() => process.exit(0)));
  process.on('SIGINT', () => void close().then(() => process.exit(0)));
});
