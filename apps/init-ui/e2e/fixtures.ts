import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';

/**
 * What the scripted world around the wizard does. The JSON argument of
 * `apps/cli/scripts/init-wizard-fixture/server.ts`, which documents each field.
 */
export type WizardScenario = {
  /** Needed unless `factsFile` is given. */
  project?: 'saas-starter' | 'epic-stack' | 'go-clean-template' | 'full-stack-fastapi' | 'compose-app' | 'empty';
  /** Absolute paths of a recorded scan and its files, for a project not in `projects/`. */
  factsFile?: string;
  filesFile?: string;
  /** Absolute path of a recorded `stacktape deploy --agent` stream that every deploy replays. */
  deployRecording?: string;
  /** How many times faster than real time the session's clocks, and a recording, run. */
  speed?: number;
  /** `deploying`: the URL opens on a deploy that starts as the page opens, with nothing clicked. */
  startAt?: 'deploying';
  /** How long a `timed` rollback takes, in the session's seconds. */
  rollbackSeconds?: number;
  agents?: Array<'claude-code' | 'codex'>;
  /** The agent this computer used most lately. */
  mostUsedAgent?: 'claude-code' | 'codex';
  /** The scan finds everything by itself, so the chosen agent never runs. */
  agentSkipped?: boolean;
  /** Tests read instantly unless they ask for `paced`, the twelve-second scan a person sees. */
  scan?: 'paced' | 'instant' | 'held' | 'fail';
  existingConfig?: boolean;
  aws?: 'available' | 'no-credentials' | 'rejected' | 'invalid' | 'denied' | 'held';
  account?: 'signed-in' | 'signed-in-connected' | 'signed-in-unconnected' | 'signed-out' | 'no-page-sign-in';
  /** `false`: the configuration cannot be priced. */
  price?: boolean;
  target?: 'absent' | 'updateable' | 'blocked' | 'unverified' | 'held' | 'appears' | 'fails-later';
  targetReason?: 'foreign-stack' | 'identity-mismatch' | 'unsafe-status' | 'incomplete-stack-data';
  targetStatus?: string;
  /** What AWS does with a failed deploy: undone at once without it, or after `rollback` is released, or never. */
  rollback?: 'timed' | 'held' | 'fails';
  deploy?: 'succeed' | 'fail' | 'held';
  deployHolds?: Array<'starting' | 'preparing' | 'building' | 'uploading' | 'stack' | 'creating' | 'finishing'>;
  failsWhileBuilding?: boolean;
  failsAfterDeploy?: boolean;
  deployError?: string;
  deployWarnings?: boolean;
  repair?: 'fixed' | 'costs-more' | 'nothing' | 'fails-again';
  publicAddresses?: boolean;
  /** Tests deploy instantly unless they ask for `paced`, the half-minute deploy a person sees. */
  deployPace?: 'paced' | 'instant';
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  existingPipeline?: boolean;
  pipelineAccess?: 'succeed' | 'held' | 'denied';
  agentSetup?: 'succeed' | 'fail' | 'held';
  connect?: 'succeed' | 'fail' | 'held';
  consoleSignIn?: 'denied' | 'expired' | 'network' | 'exchange-failed' | 'organizations';
  signInWindow?: 'test-page' | 'cut-off' | 'unknown';
  connectedAccounts?: string[];
  projectName?: string;
  secrets?: 'succeed' | 'fail';
  awsKeys?: 'succeed' | 'fail' | 'not-accepted';
  docker?: boolean;
  singleProfile?: boolean;
  scanError?: string;
  nearbyApps?: Record<string, string>;
  uncertainties?: unknown[];
  cliCommand?: string;
  profileKind?: 'keys' | 'sso' | 'login';
  awsSignIn?: 'succeed' | 'fail' | 'held';
  awsSso?: 'succeed' | 'held' | 'bad-start-url' | 'one-account';
  awsBrowser?: 'succeed' | 'held' | 'denied' | 'timeout' | 'permission' | 'cross-device';
  existingSecrets?: string[] | 'denied';
  deployed?: Array<{ name: string; type: string }>;
};

export type ScriptedWizard = {
  /** The URL the CLI would open, with the one-time token in its fragment; with `startAt`, the address that opens it. */
  url: string;
  origin: string;
  /** Where the pages of the sign-in window come from. */
  consoleOrigin: string;
  /** Lets a held step continue. */
  release: (
    step:
      | 'scan'
      | 'deploy'
      | 'aws'
      | 'aws-sign-in'
      | 'aws-browser'
      | 'aws-sso'
      | 'pipeline-access'
      | 'target'
      | 'rollback'
      | 'repair'
      | 'connect'
      | 'agent'
  ) => void;
  /** Stops the CLI side, as Ctrl+C in the terminal would. */
  stop: () => Promise<void>;
};

const cliDirectory = fileURLToPath(new URL('../../cli/', import.meta.url));
const bundle = fileURLToPath(new URL('../dist/', import.meta.url));

const startScriptedWizard = async (
  scenario: WizardScenario
): Promise<{ wizard: ScriptedWizard; child: ChildProcessWithoutNullStreams }> => {
  if (!existsSync(`${bundle}index.html`)) {
    throw new Error('The wizard bundle is not built. Run `pnpm --filter @stacktape/init-ui build` first.');
  }
  const child = spawn(
    'bun',
    [
      '--no-env-file',
      '--preload',
      './scripts/network-guard-preload.ts',
      'scripts/init-wizard-fixture/server.ts',
      JSON.stringify({ scan: 'instant', deployPace: 'instant', ...scenario })
    ],
    { cwd: cliDirectory, env: { ...process.env, STACKTAPE_WIZARD_BUNDLE: bundle }, stdio: 'pipe' }
  );
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const started = await new Promise<{ url: string; origin?: string; consoleOrigin: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The wizard fixture did not start.\n${stderr}`)), 20_000);
    createInterface({ input: child.stdout }).once('line', (line) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(line) as { url: string; origin?: string; consoleOrigin: string });
      } catch {
        reject(new Error(`Unexpected fixture output: ${line}\n${stderr}`));
      }
    });
    child.once('exit', (code) => reject(new Error(`The wizard fixture exited with ${code}.\n${stderr}`)));
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return {
    child,
    wizard: {
      url: started.url,
      // `startAt` hands out an address of its own, which leads to the wizard's.
      origin: started.origin ?? new URL(started.url).origin,
      consoleOrigin: new URL(started.consoleOrigin).origin,
      release: (step) => child.stdin.write(`${step}\n`),
      stop: async () => {
        if (child.exitCode === null) {
          child.stdin.end();
          await exited;
        }
      }
    }
  };
};

export const test = base.extend<{
  /** The scan stays on the page long enough to be read. Off in tests, where nobody reads along. */
  hasReadingTime: boolean;
  startWizard: (scenario: WizardScenario) => Promise<ScriptedWizard>;
}>({
  hasReadingTime: [false, { option: true }],
  startWizard: async ({ context, hasReadingTime }, use) => {
    if (!hasReadingTime) {
      await context.addInitScript(() => {
        Object.assign(window, { stacktapeSkipsReadingTime: true });
      });
    }
    const children: ChildProcessWithoutNullStreams[] = [];
    const allowedOrigins = new Set<string>();
    const unexpectedOrigins = new Set<string>();
    // The wizard works offline; anything leaving loopback is a regression, not a flaky dependency.
    await context.route('**/*', async (route) => {
      const origin = new URL(route.request().url()).origin;
      if (allowedOrigins.has(origin)) {
        await route.continue();
      } else {
        unexpectedOrigins.add(origin);
        await route.abort('blockedbyclient');
      }
    });
    await use(async (scenario) => {
      const { wizard, child } = await startScriptedWizard(scenario);
      children.push(child);
      allowedOrigins.add(wizard.origin);
      allowedOrigins.add(wizard.consoleOrigin);
      return wizard;
    });
    await Promise.all(
      children
        .filter((child) => child.exitCode === null)
        .map((child) => {
          const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
          child.stdin.end();
          return exited;
        })
    );
    if (unexpectedOrigins.size > 0) {
      throw new Error(`The wizard attempted external traffic: ${[...unexpectedOrigins].join(', ')}`);
    }
  }
});
