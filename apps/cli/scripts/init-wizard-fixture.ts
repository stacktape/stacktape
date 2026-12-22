/**
 * The wizard, filled with canned data, for working on it without doing anything real.
 *
 * Every screen after the first needs something expensive to reach: an agent run for the questions,
 * a written file for the review, and an actual AWS deploy for the progress view. Iterating on the
 * last one by deploying is neither fast nor free, so this opens a session whose mission, writer and
 * deploy are all fakes that emit the same shapes the real ones do.
 *
 *   bun scripts/init-wizard-fixture.ts               # the deploy, mid-flight
 *   bun scripts/init-wizard-fixture.ts --failed      # the deploy, gone wrong
 *   bun scripts/init-wizard-fixture.ts --signed-out  # the sign-in panel, against a fake account service
 *
 * `--signed-out` starts without a Stacktape account, so the Deploy step shows the sign-in panel. What
 * each input does is printed when the fixture starts; see `fixtureSignIn` below.
 *
 * Development tooling. Nothing here ships, and nothing here talks to AWS or the Stacktape API.
 */

import { createServer } from 'node:http';

import { composeConfig } from '@stacktape/config-inference/compose';
import { PROJECT_FACTS_SCHEMA_VERSION, projectFactsSchema } from '@stacktape/config-inference/facts';
import { startWizardSession } from '../src/init/server/wizard-session';
import { findWizardBundle } from '../src/init/run-init';
import { INIT_TARGET_SCHEMA_VERSION } from '../src/init/deploy/stack-expectation';
import { createWizardSignInDependencies } from '../src/commands/init/wizard-sign-in';
import { createTestSignIn } from './init-wizard-fixture/test-sign-in';
import type { SignInFailure, WizardSignInDependencies } from '../src/init/server/wizard-sign-in';

const failed = process.argv.includes('--failed');
const signedOut = process.argv.includes('--signed-out');

const SIGN_IN_CHEAT_SHEET = `
Sign-in fixture. Nothing leaves this machine.
  Continue with Google or GitHub opens a small "Test sign-in" window, with a button for each way it can end.
`;

/**
 * A stand-in for the sign-in window's pages, the Stacktape API and the CLI's persisted state.
 *
 * Shaped like the real dependencies and slow enough that every waiting state can be seen. The account check below
 * reads `signedInAs`, the way the real one reads the key `saveApiKey` wrote.
 */
const fixtureSignIn = () => {
  const answerWindow = createTestSignIn({ sessionToken: (outcome) => (outcome === 'organizations' ? 'three' : 'one') });
  let signedInAs: { email: string; organization: string } | undefined;

  const pause = () => new Promise((settle) => setTimeout(settle, 500));
  const failure = (code: SignInFailure['code'], detail?: string): SignInFailure => ({
    ok: false,
    code,
    ...(detail === undefined ? {} : { detail })
  });
  const organizationsBySession: Record<string, string[]> = {
    one: ['dev-personal-org'],
    three: ['dev-personal-org', 'Acme', 'Globex Engineering']
  };

  const dependencies: WizardSignInDependencies = {
    // The wizard's real window flow, against the stand-in page below.
    startWindow: async (input) => {
      await pause();
      const server = createServer((request, response) => {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          if (!answerWindow(request, response, Buffer.concat(chunks).toString('utf8'))) response.writeHead(404).end();
        })();
      });
      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', () => listening()));
      // It serves one attempt, and must not keep the fixture running.
      server.unref();
      const address = server.address();
      const endpoint = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
      return createWizardSignInDependencies({ endpoint }).startWindow(input);
    },
    start: async () => failure('failed', 'This fixture has no code sign-in. Open it on 127.0.0.1'),
    exchange: async (sessionToken) => {
      await pause();
      const organizations = organizationsBySession[sessionToken] ?? [];
      const issue = (organization: string) => {
        signedInAs = { email: 'dev@example.com', organization };
        return { ok: true as const, apiKey: 'fixture' };
      };
      if (organizations.length === 0) return failure('exchange-failed', 'No organization found.');
      if (organizations.length === 1) return issue(organizations[0]!);
      return {
        ok: true,
        organizations: organizations.map((name) => ({ id: name, name })),
        choose: async (organizationId) => {
          await pause();
          return issue(organizationId);
        }
      };
    },
    saveApiKey: async () => {}
  };

  return {
    dependencies,
    stacktapeAccount: async () => {
      await pause();
      return signedInAs === undefined
        ? { signedIn: false, detail: 'Not signed in.' }
        : { signedIn: true, detail: 'Signed in for the local fixture.', ...signedInAs };
    }
  };
};

const facts = projectFactsSchema.parse({
  schemaVersion: PROJECT_FACTS_SCHEMA_VERSION,
  services: [
    {
      name: 'api',
      path: '.',
      language: 'javascript',
      framework: 'express',
      exposesHttp: true,
      port: 3000,
      executionModel: 'long-running',
      startCommand: 'node index.js',
      evidence: [{ file: 'package.json', line: 7, quote: '"start": "node index.js"' }],
      source: 'probe'
    }
  ],
  dependencies: [
    {
      name: 'cache',
      kind: 'redis',
      extensions: [],
      consumedBy: ['api'],
      evidence: [{ file: 'package.json', line: 13, quote: '"ioredis": "^5.3.2"' }],
      source: 'probe'
    }
  ]
});

/** The event stream a real deploy produces, in the order and shapes the CLI emits them. */
const CANNED_EVENTS = [
  { type: 'event', phase: 'INITIALIZE', eventType: 'LOAD_CONFIG', status: 'started', message: 'Loading stacktape.yml' },
  {
    type: 'event',
    phase: 'INITIALIZE',
    eventType: 'LOAD_AWS_CREDENTIALS',
    status: 'completed',
    message: 'Using profile default'
  },
  { type: 'event', phase: 'BUILD_AND_PACKAGE', eventType: 'BUILD_CODE', status: 'started', message: 'Building api' },
  { type: 'output', eventType: 'BUILD_CODE', lines: ['> npm run build', 'built in 1.2s'] },
  {
    type: 'event',
    phase: 'UPLOAD',
    eventType: 'UPLOAD_ARTIFACTS',
    status: 'completed',
    message: 'Uploaded 2 artifacts'
  },
  {
    type: 'log',
    level: 'warn',
    source: 'cli',
    message: 'Redis in a single availability zone. Fine for dev, not for production.'
  },
  {
    type: 'event',
    phase: 'DEPLOY',
    eventType: 'UPDATE_STACK',
    status: 'running',
    message: 'Creating resources',
    detail: {
      kind: 'cloudformation-progress',
      stackAction: 'create',
      percent: 46,
      completedCount: 11,
      totalPlanned: 24,
      inProgressResources: ['ApiEcsService', 'CacheReplicationGroup', 'ApiLoadBalancer'],
      changeCounts: { created: 24, updated: 0, deleted: 0 }
    }
  }
];

const FAILURE_EVENTS = [
  {
    type: 'log',
    level: 'error',
    source: 'cli',
    message: 'CacheReplicationGroup: CREATE_FAILED — cache.t4g.micro is not available in eu-west-1c'
  },
  { type: 'result', ok: false, code: 'DEPLOY_FAILED', message: 'The stack was rolled back.' }
];

const start = async () => {
  const signIn = signedOut ? fixtureSignIn() : undefined;
  const session = await startWizardSession({
    projectName: 'stacktape-init-demo',
    repositoryPath: process.cwd(),
    result: { facts, composition: composeConfig({ facts, projectName: 'demo' }), verification: [], completeness: [] },
    write: async ({ region }) => ({
      path: `${process.cwd()}/stacktape.yml`,
      filename: 'stacktape.yml',
      ...(region === undefined ? {} : { region })
    }),
    awsIdentity: async () => ({
      available: true,
      accountId: '123456789012',
      arn: 'arn:aws:iam::123456789012:user/fixture',
      region: 'eu-west-1'
    }),
    ...(signIn === undefined
      ? { stacktapeAccount: async () => ({ signedIn: true, detail: 'Signed in for the local fixture.' }) }
      : { stacktapeAccount: signIn.stacktapeAccount, signIn: signIn.dependencies }),
    gitHost: 'github',
    writePipeline: async () => ({
      filename: '.github/workflows/deploy.yml',
      host: 'github',
      authSummary: "Assumes an IAM role through GitHub's OIDC provider, so no AWS key is stored in your repository.",
      requiredSecrets: [
        {
          name: 'AWS_DEPLOY_ROLE_ARN',
          description:
            'Create an IAM role with GitHub as an OIDC provider that trusts this repository, and use its ARN.'
        }
      ]
    }),
    inspectDeployTarget: async ({ stage, region }) => ({
      schemaVersion: INIT_TARGET_SCHEMA_VERSION,
      status: 'absent',
      accountId: '123456789012',
      stackName: `stacktape-init-demo-${stage}`,
      projectName: 'stacktape-init-demo',
      stage,
      region,
      configSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    }),
    deploy: async ({ onEvent, onCommand }) => {
      onCommand('stacktape deploy --configPath stacktape.yml --stage dev --region eu-west-1');
      for (const event of CANNED_EVENTS) {
        onEvent(event);
        // Paced like a real deploy so the progress view can be watched rather than only inspected.
        await new Promise((settle) => setTimeout(settle, 700));
      }
      if (!failed) {
        return { ok: true, code: 'OK', message: 'Deployed.' };
      }
      for (const event of FAILURE_EVENTS) {
        onEvent(event);
        await new Promise((settle) => setTimeout(settle, 400));
      }
      return { ok: false, code: 'DEPLOY_FAILED', message: 'The stack was rolled back.' };
    },
    ...(findWizardBundle() === undefined ? {} : { staticRoot: findWizardBundle()! }),
    watchStatic: true
  });

  process.stdout.write(`
Wizard fixture (${failed ? 'failing' : 'succeeding'} deploy${signedOut ? ', signed out' : ''}): ${session.server.url}
${signedOut ? SIGN_IN_CHEAT_SHEET : ''}`);
  process.on('SIGINT', () => void session.close().then(() => process.exit(0)));
};

// Not top-level `await`: this file belongs to the CLI's TypeScript project, whose target predates it.
void start();
