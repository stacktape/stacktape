/**
 * The deploy-repair loop.
 *
 * Driven through the real session over HTTP, because every interesting decision here is about
 * *when* to try again, and those conditions live in the session: how many attempts have been made,
 * whether the failure was one our code could be wrong about, whether the agent actually changed
 * anything, and whether the user consented to an agent at all. A test of an extracted helper would
 * prove none of it.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { composeConfig } from '@stacktape/config-inference/compose';
import { PROJECT_FACTS_SCHEMA_VERSION, projectFactsSchema, type ProjectFacts } from '@stacktape/config-inference/facts';
import type { GreenfieldResult } from '../missions/greenfield';
import { startWizardSession, type WizardSession } from './wizard-session';

let session: WizardSession | undefined;

afterEach(async () => {
  await session?.close();
  session = undefined;
});

const factsFor = (startCommand: string): ProjectFacts =>
  projectFactsSchema.parse({
    schemaVersion: PROJECT_FACTS_SCHEMA_VERSION,
    services: [
      {
        name: 'api',
        path: '.',
        language: 'javascript',
        exposesHttp: true,
        executionModel: 'long-running',
        startCommand,
        evidence: [],
        source: 'probe'
      }
    ]
  });

const resultFor = (facts: ProjectFacts): GreenfieldResult => ({
  facts,
  composition: composeConfig({ facts, projectName: 'demo' }),
  verification: [],
  completeness: []
});

type Outcome = { ok: boolean; code: string; message: string };

/** One planned attempt: its outcome, and which CloudFormation action it visibly performed. */
type Attempt = { outcome: Outcome; action?: 'create' | 'update' };

type Deployment = {
  status: string;
  rollback?: 'running' | 'done' | 'failed';
  repairs?: Array<{
    attempt: number;
    applied: boolean;
    needsApproval?: true;
    changedResources?: string[];
    changes?: Array<{ line: number; removed: string[]; added: string[] }>;
    price?: Record<
      'before' | 'after',
      { monthly: string; flatMonthly: number; byResource: Record<string, string>; region: string }
    >;
  }>;
};

/** What the repair below changes in the file. */
const CHANGES = [
  { line: 10, removed: ['          startCommand: npm start'], added: ['          startCommand: node server.js'] }
];

type Client = {
  origin: string;
  cookie: string;
  headers: Record<string, string>;
};

const connectClient = async (server: WizardSession['server']): Promise<Client> => {
  const origin = `http://127.0.0.1:${server.port}`;
  const token = new URL(server.url).hash.replace('#token=', '');
  const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
    method: 'POST',
    headers: { Origin: origin }
  });
  const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
  const { csrfToken } = (await handshake.json()) as { csrfToken: string };
  return {
    origin,
    cookie,
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }
  };
};

const stateOf = async (client: Client): Promise<{ phase?: string; deployment?: Deployment }> =>
  (await (
    await fetch(`${client.origin}/api/state`, { headers: { Origin: client.origin, Cookie: client.cookie } })
  ).json()) as {
    phase?: string;
    deployment?: Deployment;
  };

/** The deploy is deliberately not awaited by its request, so poll until the loop settles. */
const settledDeployment = async (client: Client): Promise<Deployment> => {
  const started = Date.now();
  for (;;) {
    const { deployment } = await stateOf(client);
    if (deployment !== undefined && deployment.status !== 'running' && deployment.status !== 'repairing') {
      return deployment;
    }
    if (Date.now() - started > 5000) throw new Error('Timed out waiting for the deploy loop to settle.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** Runs one session to a finished deploy and reports what happened along the way. */
const runDeploy = async ({
  plan,
  repairs
}: {
  /** One per attempt, in order. */
  plan: readonly Attempt[];
  /** What the agent finds, per repair call. Omit entirely to model "no agent installed". */
  repairs?: ReadonlyArray<{ changed: boolean }>;
}) => {
  const attempts: boolean[] = [];
  let repairCalls = 0;

  session = await startWizardSession({
    projectName: 'demo',
    result: resultFor(factsFor('npm start')),
    write: async () => ({ path: '/tmp/stacktape.yml', filename: 'stacktape.yml' }),
    deploy: async ({ keepPartialProgress, onEvent }) => {
      const step = plan[attempts.length];
      attempts.push(keepPartialProgress === true);
      if (step?.action !== undefined) {
        // The one part of the stream the retry decision reads: which action the stack was under.
        onEvent({ type: 'stack', id: 'stack-operation', action: step.action, status: 'started', resources: [] });
      }
      return step?.outcome ?? { ok: false, code: 'DEPLOY_FAILED', message: 'Deployment failed' };
    },
    ...(repairs === undefined
      ? {}
      : {
          repair: async ({ facts }) => {
            const changed = repairs[repairCalls]?.changed === true;
            repairCalls += 1;
            const next = changed ? factsFor(`node server.js ${repairCalls}`) : facts;
            return { facts: next, composition: composeConfig({ facts: next, projectName: 'demo' }), changed };
          }
        })
  });

  const client = await connectClient(session.server);

  // There has to be a file before there can be a deploy, exactly as in the browser.
  await fetch(`${client.origin}/api/write`, {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify({ format: 'yaml' })
  });
  await fetch(`${client.origin}/api/deploy`, {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
  });

  const deployment = await settledDeployment(client);
  return { attempts, repairCalls, deployment };
};

const FAILED: Outcome = { ok: false, code: 'DEPLOY_FAILED', message: 'Deployment failed' };
const DEPLOYED: Outcome = { ok: true, code: 'OK', message: 'Deployed' };

describe('deploying with repairs', () => {
  it('deploys once when the deploy works', async () => {
    const run = await runDeploy({ plan: [{ outcome: DEPLOYED }], repairs: [] });

    expect(run.attempts).toHaveLength(1);
    expect(run.repairCalls).toBe(0);
    expect(run.deployment.status).toBe('succeeded');
  });

  it('keeps partial progress on retry only when the failed attempt was an update', async () => {
    const run = await runDeploy({
      plan: [{ outcome: FAILED, action: 'update' }, { outcome: DEPLOYED }],
      repairs: [{ changed: true }]
    });

    // A failed update stops at UPDATE_FAILED, which `deploy` runs over — so the retry may keep
    // whatever the failed attempt managed to create. The repair entry also names what it rewrote,
    // diffed from the compositions, so the page can say where the deployed file differs.
    expect(run.attempts).toEqual([false, true]);
    expect(run.deployment.status).toBe('succeeded');
    expect(run.deployment.repairs).toMatchObject([{ attempt: 1, applied: true, changedResources: ['api'] }]);
  });

  it('never disables rollback while the stack is still being created', async () => {
    const run = await runDeploy({
      plan: [{ outcome: FAILED, action: 'create' }, { outcome: DEPLOYED }],
      repairs: [{ changed: true }]
    });

    // A no-rollback create that fails strands the stack in CREATE_FAILED, which the deploy gate
    // refuses to touch — the retry would die on a state error and the stack would stay stuck until
    // someone ran cf:rollback by hand. So a failed create always rolls back before the retry.
    expect(run.attempts).toEqual([false, false]);
    expect(run.deployment.status).toBe('succeeded');
  });

  it('stops after two repairs rather than trying forever', async () => {
    const run = await runDeploy({
      plan: [{ outcome: FAILED }, { outcome: FAILED }, { outcome: FAILED }],
      repairs: [{ changed: true }, { changed: true }, { changed: true }]
    });

    expect(run.attempts).toHaveLength(3);
    expect(run.repairCalls).toBe(2);
    expect(run.deployment.status).toBe('failed');
  });

  it('stops as soon as the agent has nothing to change', async () => {
    const run = await runDeploy({
      plan: [{ outcome: FAILED }, { outcome: DEPLOYED }],
      repairs: [{ changed: false }]
    });

    // Redeploying an unchanged configuration fails identically, after another few minutes of wait.
    expect(run.attempts).toHaveLength(1);
    expect(run.deployment.status).toBe('failed');
    expect(run.deployment.repairs).toEqual([{ attempt: 1, applied: false }]);
  });

  it('does not ask an agent about a problem with the AWS account', async () => {
    const run = await runDeploy({
      plan: [
        {
          outcome: {
            ok: false,
            code: 'DEPLOY_FAILED',
            message: 'The security token included in the request is expired'
          }
        }
      ],
      repairs: [{ changed: true }]
    });

    expect(run.attempts).toHaveLength(1);
    expect(run.repairCalls).toBe(0);
    expect(run.deployment.status).toBe('failed');
  });

  it('does not retry at all when there is no agent', async () => {
    const run = await runDeploy({ plan: [{ outcome: FAILED }] });

    expect(run.attempts).toHaveLength(1);
    expect(run.deployment.status).toBe('failed');
  });

  it('ignores a second deploy request while a repair is thinking', async () => {
    let deployCalls = 0;
    let releaseRepair: (() => void) | undefined;
    const repairGate = new Promise<void>((resolve) => {
      releaseRepair = resolve;
    });

    session = await startWizardSession({
      projectName: 'demo',
      result: resultFor(factsFor('npm start')),
      write: async () => ({ path: '/tmp/stacktape.yml', filename: 'stacktape.yml' }),
      deploy: async () => {
        deployCalls += 1;
        return FAILED;
      },
      repair: async ({ facts }) => {
        await repairGate;
        return { facts, composition: composeConfig({ facts, projectName: 'demo' }), changed: false };
      }
    });

    const client = await connectClient(session.server);
    await fetch(`${client.origin}/api/write`, {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ format: 'yaml' })
    });
    const deployBody = JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
    await fetch(`${client.origin}/api/deploy`, { method: 'POST', headers: client.headers, body: deployBody });

    // Wait until the failure has been handed to the (blocked) repair, then press Deploy again.
    const started = Date.now();
    while ((await stateOf(client)).deployment?.status !== 'repairing') {
      if (Date.now() - started > 5000) throw new Error('The session never entered the repairing state.');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await fetch(`${client.origin}/api/deploy`, { method: 'POST', headers: client.headers, body: deployBody });
    releaseRepair!();

    const deployment = await settledDeployment(client);
    // One loop, one attempt. The second click must not start a competing deploy underneath it.
    expect(deployCalls).toBe(1);
    expect(deployment.status).toBe('failed');
  });

  it('never repairs when the user chose to keep agents away from their code', async () => {
    let repairCalls = 0;

    session = await startWizardSession({
      projectName: 'demo',
      agents: [
        {
          id: 'none',
          label: 'Files only, no agent',
          description: 'Static analysis only.',
          models: [{ id: 'default', label: 'No model', description: 'Nothing is sent to a model.' }]
        }
      ],
      start: async () => resultFor(factsFor('npm start')),
      write: async () => ({ path: '/tmp/stacktape.yml', filename: 'stacktape.yml' }),
      deploy: async () => FAILED,
      repair: async ({ facts }) => {
        repairCalls += 1;
        return { facts, composition: composeConfig({ facts, projectName: 'demo' }), changed: true };
      }
    });

    const client = await connectClient(session.server);
    await fetch(`${client.origin}/api/start`, {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ agentId: 'none', modelId: 'default' })
    });
    const started = Date.now();
    while ((await stateOf(client)).phase !== 'reviewing') {
      if (Date.now() - started > 5000) throw new Error('The session never reached review.');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await fetch(`${client.origin}/api/write`, {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ format: 'yaml' })
    });
    await fetch(`${client.origin}/api/deploy`, {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
    });

    const deployment = await settledDeployment(client);
    // "Files only" was an explicit decision that no agent reads this code. A failed deploy does
    // not revoke it — the deploy just fails, plainly.
    expect(repairCalls).toBe(0);
    expect(deployment.status).toBe('failed');
  });

  /** A session whose deploys go to a target the user approved, as the real wizard's do. */
  const runApproved = async ({
    prices,
    targets = []
  }: {
    /** The estimate of the reviewed file and of the repaired one. */
    prices: [number, number];
    /** What AWS says about the target after the failed attempt, look by look; nothing there once they run out. */
    targets?: string[];
  }) => {
    const writes: Array<string | undefined> = [];
    const expected: string[] = [];
    let repaired = false;
    const target = () => ({
      schemaVersion: 'stacktape.init-target.v2' as const,
      accountId: '123456789012',
      stackName: 'demo-dev',
      projectName: 'demo',
      stage: 'dev',
      region: 'eu-west-1',
      configSha256: (repaired ? 'b' : 'a').repeat(64)
    });

    session = await startWizardSession({
      projectName: 'demo',
      result: resultFor(factsFor('npm start')),
      deployTargetPollMs: 1,
      estimateCost: async (yaml) => {
        const flatMonthly = prices[yaml.includes('server.js') ? 1 : 0];
        return { monthly: `$${flatMonthly}`, flatMonthly, byResource: {}, region: 'eu-west-1' };
      },
      write: async ({ replaces }) => {
        writes.push(replaces);
        return { path: '/tmp/stacktape.yml', filename: 'stacktape.yml' };
      },
      inspectDeployTarget: async () => {
        const stackStatus = repaired ? targets.shift() : undefined;
        return stackStatus === undefined
          ? { ...target(), status: 'absent' as const }
          : { ...target(), status: 'blocked' as const, reason: 'unsafe-status' as const, stackStatus };
      },
      deploy: async ({ targetExpectation }) => {
        expected.push(targetExpectation!.configSha256[0]!);
        return expected.length === 1 ? FAILED : DEPLOYED;
      },
      repair: async () => {
        repaired = true;
        const facts = factsFor('node server.js');
        return { facts, composition: composeConfig({ facts, projectName: 'demo' }), changed: true };
      }
    });

    const client = await connectClient(session.server);
    const post = (path: string, body: unknown) =>
      fetch(`${client.origin}${path}`, { method: 'POST', headers: client.headers, body: JSON.stringify(body) });
    await post('/api/write', { format: 'yaml' });
    await post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' } });
    await post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
    return { deployment: await settledDeployment(client), expected, writes };
  };

  it('rewrites the file it wrote and deploys it once AWS has cleared the failed attempt', async () => {
    const { deployment, expected, writes } = await runApproved({
      prices: [31, 31],
      targets: ['DELETE_IN_PROGRESS', 'DELETE_IN_PROGRESS']
    });

    // The second deploy is bound to the repaired file, which the deploy child checks.
    expect(expected).toEqual(['a', 'b']);
    expect(deployment.status).toBe('succeeded');
    expect(deployment.repairs).toEqual([{ attempt: 1, applied: true, changedResources: ['api'], changes: CHANGES }]);
    expect(writes).toEqual([undefined, '/tmp/stacktape.yml']);
  });

  it('leaves a repair that raises the price to the user', async () => {
    const { deployment, expected } = await runApproved({ prices: [31, 56] });

    expect(expected).toEqual(['a']);
    expect(deployment.status).toBe('failed');
    expect(deployment.repairs).toEqual([
      {
        attempt: 1,
        applied: true,
        needsApproval: true,
        changedResources: ['api'],
        changes: CHANGES,
        price: {
          before: { monthly: '$31', flatMonthly: 31, byResource: {}, region: 'eu-west-1' },
          after: { monthly: '$56', flatMonthly: 56, byResource: {}, region: 'eu-west-1' }
        }
      }
    ]);
  });

  it('leaves a stack other than the one the user approved to the user', async () => {
    const { deployment, expected } = await runApproved({ prices: [31, 31], targets: ['ROLLBACK_COMPLETE'] });

    expect(expected).toEqual(['a']);
    expect(deployment.status).toBe('failed');
    expect(deployment.repairs).toEqual([
      { attempt: 1, applied: true, needsApproval: true, changedResources: ['api'], changes: CHANGES }
    ]);
  });
});

describe('what AWS does with a failed attempt', () => {
  const STACK_FAILED: Outcome = { ok: false, code: 'STACK_ERROR', message: 'Stack action create failed.' };
  const STACK_ID = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/demo-dev/1';
  const target = {
    schemaVersion: 'stacktape.init-target.v2' as const,
    accountId: '123456789012',
    stackName: 'demo-dev',
    projectName: 'demo',
    stage: 'dev',
    region: 'eu-west-1',
    configSha256: 'a'.repeat(64)
  };
  const absent = { ...target, status: 'absent' as const };
  const deployed = (stackStatus: string) => ({
    ...target,
    status: 'updateable' as const,
    stackId: STACK_ID,
    stackStatus
  });
  const busy = (stackStatus: string) => ({
    ...target,
    status: 'blocked' as const,
    reason: 'unsafe-status' as const,
    stackId: STACK_ID,
    stackStatus
  });
  type Look = typeof absent | ReturnType<typeof deployed> | ReturnType<typeof busy>;

  /** Deploys once, fails, and returns what the page is told about the rollback, look by look. */
  const failAndWatch = async ({
    before,
    after,
    outcome = STACK_FAILED
  }: {
    /** What is there before the deploy. */
    before: Look;
    /** What AWS says about the target after the failed attempt, look by look; the last one stays. */
    after: Look[];
    outcome?: Outcome;
  }) => {
    let failed = false;
    let looksAfter = 0;
    session = await startWizardSession({
      projectName: 'demo',
      result: resultFor(factsFor('npm start')),
      deployTargetPollMs: 20,
      write: async () => ({ path: '/tmp/stacktape.yml', filename: 'stacktape.yml' }),
      inspectDeployTarget: async () => {
        if (!failed) return before;
        looksAfter += 1;
        return after.length > 1 ? after.shift()! : after[0]!;
      },
      deploy: async () => {
        failed = true;
        return outcome;
      }
    });
    const client = await connectClient(session.server);
    const post = (path: string, body: unknown) =>
      fetch(`${client.origin}${path}`, { method: 'POST', headers: client.headers, body: JSON.stringify(body) });
    const expected = before.status === 'absent' ? { kind: 'create' } : { kind: 'update', stackId: STACK_ID };
    await post('/api/write', { format: 'yaml' });
    await post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' } });
    await post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected });
    const said: Array<Deployment['rollback']> = [];
    const started = Date.now();
    for (;;) {
      const { deployment } = await stateOf(client);
      if (deployment?.status === 'failed' && said.at(-1) !== deployment.rollback) said.push(deployment.rollback);
      const isOver = deployment?.status === 'failed' && deployment.rollback !== 'running' && looksAfter >= after.length;
      if (isOver || Date.now() - started > 3000) return { said, looksAfter };
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it('says when AWS has deleted what a failed first deploy created', async () => {
    const { said } = await failAndWatch({
      before: absent,
      after: [busy('DELETE_IN_PROGRESS'), busy('DELETE_IN_PROGRESS'), absent]
    });
    expect(said).toEqual(['running', 'done']);
  });

  it('says when AWS has put a failed update back', async () => {
    const { said } = await failAndWatch({
      before: deployed('UPDATE_COMPLETE'),
      after: [busy('UPDATE_ROLLBACK_IN_PROGRESS'), deployed('UPDATE_ROLLBACK_COMPLETE')]
    });
    expect(said).toEqual(['running', 'done']);
  });

  it('says when AWS could not undo the attempt', async () => {
    expect(
      (await failAndWatch({ before: absent, after: [busy('DELETE_IN_PROGRESS'), busy('DELETE_FAILED')] })).said
    ).toEqual(['running', 'failed']);
    await session?.close();
    expect(
      (
        await failAndWatch({
          before: deployed('UPDATE_COMPLETE'),
          after: [busy('UPDATE_ROLLBACK_IN_PROGRESS'), busy('UPDATE_ROLLBACK_FAILED')]
        })
      ).said
    ).toEqual(['running', 'failed']);
  });

  it('says nothing when the stack is left in a state no rollback ends in', async () => {
    const { said } = await failAndWatch({ before: deployed('UPDATE_COMPLETE'), after: [deployed('UPDATE_COMPLETE')] });
    expect(said.at(-1)).toBeUndefined();
  });

  it('does not look at AWS after a failure that never reached the stack', async () => {
    const { said, looksAfter } = await failAndWatch({ before: absent, after: [absent], outcome: FAILED });
    expect(said).toEqual([undefined]);
    expect(looksAfter).toBe(0);
  });
});
