import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeConfig } from '@stacktape/config-inference/compose';
import { PROJECT_FACTS_SCHEMA_VERSION, projectFactsSchema, type ProjectFacts } from '@stacktape/config-inference/facts';
import type { GreenfieldResult } from '../missions/greenfield';
import type { ConnectedAwsAccount, StacktapeAccount } from '../deploy/stacktape-account';
import { INIT_TARGET_SCHEMA_VERSION } from '../deploy/stack-expectation';
import type { WizardState } from './wizard-server';
import { startWizardSession, toTimelineEntry, type WizardSession } from './wizard-session';
import {
  developerIdentity,
  LOOPBACK_DEVICE_CODE,
  LOOPBACK_EMAIL_CODE,
  LOOPBACK_SESSION_TOKEN,
  LOOPBACK_USER_CODE,
  LOOPBACK_VERIFICATION_URI,
  LOOPBACK_WINDOW_ADDRESS,
  LOOPBACK_WINDOW_CODE,
  scriptDeviceAuthorization,
  scriptEmailAccounts,
  scriptWindowSignIn,
  startLoopbackConsole,
  type DevicePollAnswer,
  type LoopbackConsole
} from '../../../scripts/operations/loopback-console';
import { createWizardSignInDependencies } from '../../commands/init/wizard-sign-in';
import { startFakeIdentityCenter } from '../../aws/sso-sign-in.fixture';
import { saveSsoSetupProfile, ssoSetupRoles, startSsoSetupSignIn, startWizardBrowserSignIn } from '../deploy/aws-sso';
import { browse, startFakeSignIn } from '../../aws/login-sign-in.fixture';
import { setUpPipelineAccess } from '../cicd/pipeline-access';
import { fakeIam } from '../cicd/pipeline-access.fixture';
import { valueAt } from '../../../tests/value-at';

let session: WizardSession | undefined;

const CONFIG_SHA256 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

afterEach(async () => {
  await session?.close();
  session = undefined;
});

const service = {
  name: 'api',
  path: '.',
  language: 'javascript',
  exposesHttp: true,
  executionModel: 'long-running' as const,
  startCommand: 'node index.js',
  evidence: [],
  source: 'probe' as const
};

const factsWith = (overrides: Record<string, unknown>): ProjectFacts =>
  projectFactsSchema.parse({ schemaVersion: PROJECT_FACTS_SCHEMA_VERSION, services: [service], ...overrides });

describe('startWizardSession', () => {
  const resultFor = (facts: ProjectFacts): GreenfieldResult => ({
    facts,
    composition: composeConfig({ facts, projectName: 'demo' }),
    verification: [],
    completeness: []
  });

  it('recomposes when a decision is changed, without editing the facts', async () => {
    const facts = factsWith({
      dependencies: [
        {
          name: 'mainDatabase',
          kind: 'postgres',
          extensions: [],
          consumedBy: ['api'],
          currentlyHostedOn: 'supabase',
          evidence: [],
          source: 'probe'
        }
      ]
    });
    const result = resultFor(facts);
    // Decided for them: keep the live database, create nothing.
    expect(result.composition.config.resources.mainDatabase).toBeUndefined();
    expect(result.composition.assumptions[0]).toMatchObject({ chosen: 'point-at-existing' });

    session = await startWizardSession({ projectName: 'demo', result });
    const origin = `http://127.0.0.1:${session.server.port}`;
    const token = new URL(session.server.url).hash.replace('#token=', '');

    const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
      method: 'POST',
      headers: { Origin: origin }
    });
    const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
    const { csrfToken } = (await handshake.json()) as { csrfToken: string };

    const answered = await fetch(`${origin}/api/answer`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ id: 'external-database:mainDatabase', value: 'create-new' })
    });

    const state = (await answered.json()) as {
      composition: { deployable: boolean; resources: Record<string, unknown> };
    };
    // Changing the decision changes the configuration, because everything is recomposed from the
    // original facts plus the decision — not patched on top of what was there.
    expect(state.composition.resources.mainDatabase).toMatchObject({ type: 'relational-database' });
  });

  it('a price estimate that throws leaves the page without a price, never an unhandled rejection (re-check)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let calls = 0;
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        estimateCost: async () => {
          calls++;
          throw new Error('the composition could not be priced');
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const state = async () =>
        (await (await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } })).json()) as {
          composition?: { priceUnavailable?: boolean; price?: unknown };
        };
      for (let attempt = 0; attempt < 100 && (await state()).composition?.priceUnavailable !== true; attempt++) {
        await Bun.sleep(10);
      }
      expect(calls).toBeGreaterThan(0);
      expect((await state()).composition).toMatchObject({ priceUnavailable: true });
      expect((await state()).composition?.price).toBeUndefined();
      await Bun.sleep(20);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('sends decisions as values, never as agent-written words', async () => {
    const facts = factsWith({
      uncertainties: [
        {
          kind: 'command-unknown',
          id: 'command-unknown:api',
          blocksDeploy: true,
          evidence: [],
          source: 'agent',
          serviceName: 'api',
          command: 'start',
          suggestions: []
        }
      ]
    });

    session = await startWizardSession({ projectName: 'demo', result: resultFor(facts) });
    const origin = `http://127.0.0.1:${session.server.port}`;
    const token = new URL(session.server.url).hash.replace('#token=', '');
    const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
      method: 'POST',
      headers: { Origin: origin }
    });
    const { state } = (await handshake.json()) as {
      state: { facts: { decisions: Array<{ kind: string; chosen: string; parameters: Record<string, unknown> }> } };
    };

    const decision = state.facts.decisions[0]!;
    expect(decision.kind).toBe('command-unknown');
    // Nobody was asked: the convention was assumed, and the parameters say what it was about.
    expect(decision.chosen).toBe('npm start');
    expect(decision.parameters).toMatchObject({ serviceName: 'api', command: 'start' });
    // The interface supplies every word; nothing the agent wrote reaches the page.
    expect(JSON.stringify(decision)).not.toContain('source');
  });

  describe('starting the analysis from the page', () => {
    const agents = [
      {
        id: 'claude-code',
        label: 'Claude Code',
        description: 'Reads your project locally.',
        models: [
          { id: 'claude-opus-5-5', label: 'Opus 5.5', description: '' },
          { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: '' }
        ]
      }
    ];

    const openSession = async (
      start: Parameters<typeof startWizardSession>[0]['start']
    ): Promise<{ origin: string; cookie: string; csrfToken: string; state: { phase: string } }> => {
      session = await startWizardSession({ projectName: 'demo', agents, ...(start === undefined ? {} : { start }) });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken, state } = (await handshake.json()) as { csrfToken: string; state: { phase: string } };
      return { origin, cookie, csrfToken, state };
    };

    const post = (
      where: { origin: string; cookie: string; csrfToken: string },
      body: Record<string, unknown>
    ): Promise<Response> =>
      fetch(`${where.origin}/api/start`, {
        method: 'POST',
        headers: {
          Origin: where.origin,
          Cookie: where.cookie,
          'Content-Type': 'application/json',
          'x-csrf-token': where.csrfToken
        },
        body: JSON.stringify(body)
      });

    it('waits on the user rather than reading anything, and reports what it will offer', async () => {
      const opened = await openSession(async () => resultFor(factsWith({})));

      // The whole point of the phase: the agent subscription is not spent until someone asks.
      expect(opened.state.phase).toBe('ready');
    });

    it('runs the mission for the chosen agent and publishes the result', async () => {
      const chosen: Array<{ agentId: string; modelId: string }> = [];
      const opened = await openSession(async (choice, onProgress) => {
        chosen.push(choice);
        onProgress({ kind: 'tool', label: 'read_file package.json' });
        return resultFor(factsWith({}));
      });

      const response = await post(opened, { agentId: 'claude-code', modelId: 'claude-sonnet-5-5' });
      expect(response.status).toBe(200);
      // The request does not wait for the run — a real one takes tens of seconds and reports over
      // the event stream. It answers with wherever the session has got to, which for a mission this
      // fast may already be past `analysing`; what matters is that it is no longer waiting to start.
      expect(((await response.json()) as { phase: string }).phase).not.toBe('ready');

      const finished = await Promise.race([
        (async () => {
          for (let attempt = 0; attempt < 50; attempt += 1) {
            const state = (await (
              await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
            ).json()) as { phase: string; timeline: unknown[] };
            if (state.phase !== 'analysing') return state;
            await new Promise((settle) => setTimeout(settle, 20));
          }
          return { phase: 'timed-out', timeline: [] };
        })(),
        new Promise<{ phase: string; timeline: unknown[] }>((settle) =>
          setTimeout(() => settle({ phase: 'timed-out', timeline: [] }), 5000)
        )
      ]);

      expect(chosen).toEqual([{ agentId: 'claude-code', modelId: 'claude-sonnet-5-5' }]);
      expect(finished.phase).toBe('reviewing');
      expect(finished.timeline).toHaveLength(1);
    });

    it('refuses an agent or model it never offered', async () => {
      const opened = await openSession(async () => resultFor(factsWith({})));

      expect((await post(opened, { agentId: 'something-else', modelId: 'claude-opus-5-5' })).status).toBe(400);
      expect((await post(opened, { agentId: 'claude-code', modelId: 'gpt-9' })).status).toBe(400);
    });

    it('refuses an agent it lists as not installed', async () => {
      session = await startWizardSession({
        projectName: 'demo',
        agents: [...agents, { ...agents[0]!, id: 'codex', label: 'Codex', installed: false }],
        start: async () => resultFor(factsWith({}))
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };

      expect((await post({ origin, cookie, csrfToken }, { agentId: 'codex', modelId: 'gpt-6.2-sol' })).status).toBe(
        400
      );
    });

    it('analyzes a project again when asked to, and keeps the proposal when that fails', async () => {
      const runs: string[] = [];
      const opened = await openSession(async (choice, onProgress) => {
        runs.push(choice.modelId);
        onProgress({ kind: 'tool', label: `read_file ${choice.modelId}.ts` });
        if (runs.length === 2) throw new Error('The agent crashed.');
        return resultFor(factsWith({ services: [{ ...service, name: `web-${choice.modelId}` }] }));
      });
      type Seen = {
        phase: string;
        error?: string;
        analysisStartedAt?: string;
        timeline: Array<{ label: string }>;
        composition?: { resources: Record<string, unknown> };
      };
      const settled = async (): Promise<Seen> => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = (await (
            await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
          ).json()) as Seen;
          if (state.phase !== 'analysing') return state;
          await new Promise((settle) => setTimeout(settle, 20));
        }
        throw new Error('The analysis did not end.');
      };
      const resourcesOf = (state: Seen) => Object.keys(state.composition?.resources ?? {}).join(' ');

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      const first = await settled();
      expect(resourcesOf(first)).toContain('web');
      expect(Number.isNaN(Date.parse(first.analysisStartedAt ?? ''))).toBe(false);

      // A second click that does not ask for another analysis starts none.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-sonnet-5-5' });
      expect(runs).toEqual(['claude-opus-5-5']);

      // One that fails leaves the proposal where it was.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-sonnet-5-5', again: true });
      const failed = await settled();
      expect(failed.error).toContain('crashed');
      expect(resourcesOf(failed)).toBe(resourcesOf(first));

      // One that succeeds replaces it, and tells only its own progress.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-sonnet-5-5', again: true });
      const second = await settled();
      expect(second.phase).toBe('reviewing');
      expect(second.timeline.map((entry) => entry.label)).toEqual(['read_file claude-sonnet-5-5.ts']);
      expect(resourcesOf(second)).not.toBe(resourcesOf(first));
    });

    it('stops an analysis, or drops it for another, and ignores what it still reports', async () => {
      type Run = {
        agentId: string;
        signal: AbortSignal;
        report: (label: string) => void;
        draft: (name: string) => void;
        scanned: (files: string[]) => void;
        tokens: (total: number) => void;
        finish: (name: string) => void;
      };
      const runs: Run[] = [];
      const opened = await openSession(
        (choice, onProgress, { signal, onDraft, onScanned, onTokens }) =>
          new Promise((resolve) => {
            runs.push({
              agentId: choice.agentId,
              signal,
              scanned: onScanned,
              tokens: onTokens,
              report: (label) => onProgress({ kind: 'tool', label }),
              draft: (name) => onDraft(factsWith({ services: [{ ...service, name }] })),
              finish: (name) => resolve(resultFor(factsWith({ services: [{ ...service, name }] })))
            });
          })
      );
      type Seen = {
        phase: string;
        choice?: { agentId: string };
        timeline: Array<{ label: string }>;
        draft?: { resources: Record<string, unknown> };
        composition?: { resources: Record<string, unknown> };
        scan?: { fileCount: number; files: string[] };
        analysisTokens?: number;
      };
      const seen = async (): Promise<Seen> =>
        (await (
          await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
        ).json()) as Seen;
      const until = async (phase: string): Promise<Seen> => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = await seen();
          if (state.phase === phase) return state;
          await new Promise((settle) => setTimeout(settle, 20));
        }
        throw new Error(`The session never got to ${phase}.`);
      };
      const stop = () =>
        fetch(`${opened.origin}/api/stop-analysis`, {
          method: 'POST',
          headers: { Origin: opened.origin, Cookie: opened.cookie, 'x-csrf-token': opened.csrfToken }
        });

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      runs[0]!.report('read_file a.ts');
      runs[0]!.scanned(Array.from({ length: 120 }, (_, index) => `src/file-${index}.ts`));
      runs[0]!.draft('web');
      runs[0]!.tokens(2400);
      const running = await seen();
      expect(Object.keys(running.draft?.resources ?? {}).join(' ')).toContain('web');
      // Every file counts, and the page gets the first ones by name. Naming one does not show its contents.
      expect(running.scan?.fileCount).toBe(120);
      expect(running.scan?.files).toHaveLength(100);
      expect(running.analysisTokens).toBe(2400);

      // Stopped: back to the first screen, as if it had never begun.
      const stopped = (await (await stop()).json()) as Seen;
      expect(runs[0]!.signal.aborted).toBe(true);
      expect(stopped).toMatchObject({ phase: 'ready', timeline: [] });
      expect(stopped.draft).toBeUndefined();
      expect(stopped.scan).toBeUndefined();
      expect(stopped.analysisTokens).toBeUndefined();
      runs[0]!.report('read_file late.ts');
      runs[0]!.tokens(9000);
      runs[0]!.finish('late');
      await new Promise((settle) => setTimeout(settle, 30));
      expect(await seen()).toMatchObject({ phase: 'ready', timeline: [] });
      expect((await seen()).analysisTokens).toBeUndefined();

      // A second click changes nothing; asking for another one drops the one that runs.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      expect(runs).toHaveLength(2);
      await post(opened, { agentId: 'claude-code', modelId: 'claude-sonnet-5-5', again: true });
      expect(runs[1]!.signal.aborted).toBe(true);
      runs[1]!.finish('dropped');
      runs[2]!.finish('kept');
      const reviewed = await until('reviewing');
      expect(Object.keys(reviewed.composition?.resources ?? {}).join(' ')).toContain('kept');

      // Stopping another analysis of a project that has a proposal keeps that proposal.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5', again: true });
      expect((await seen()).phase).toBe('analysing');
      const kept = (await (await stop()).json()) as Seen;
      expect(kept.phase).toBe('reviewing');
      expect(Object.keys(kept.composition?.resources ?? {}).join(' ')).toContain('kept');
    });

    it('lets a failed analysis be started again from the page', async () => {
      let attempts = 0;
      const opened = await openSession(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('The agent crashed.');
        return resultFor(factsWith({}));
      });

      const phaseAfter = async (until: (phase: string) => boolean): Promise<string> => {
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const state = (await (
            await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
          ).json()) as { phase: string };
          if (until(state.phase)) return state.phase;
          await new Promise((settle) => setTimeout(settle, 20));
        }
        return 'timed-out';
      };

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      expect(await phaseAfter((phase) => phase === 'failed')).toBe('failed');

      // The retry must clear the failure, or the page stays on `failed` forever with a run inside.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      expect(await phaseAfter((phase) => phase === 'reviewing')).toBe('reviewing');
      expect(attempts).toBe(2);
    });

    it('starts once, however many times the button is pressed', async () => {
      let runs = 0;
      const opened = await openSession(async () => {
        runs += 1;
        await new Promise((settle) => setTimeout(settle, 50));
        return resultFor(factsWith({}));
      });

      await Promise.all([
        post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' }),
        post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' })
      ]);

      expect(runs).toBe(1);
    });

    it('reads the project again when the first analysis found nothing to deploy', async () => {
      // The first read found no service; the page then offers to read the project again.
      const results = [factsWith({ services: [] }), factsWith({})];
      let runs = 0;
      const opened = await openSession(async () => {
        runs += 1;
        return resultFor(results[Math.min(runs, results.length) - 1]!);
      });
      const stateAfter = async (until: (state: { phase: string; composition?: { resources: object } }) => boolean) => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = (await (
            await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
          ).json()) as { phase: string; composition?: { resources: object } };
          if (until(state)) return state;
          await new Promise((settle) => setTimeout(settle, 20));
        }
        throw new Error('timed out');
      };

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      const empty = await stateAfter((state) => state.phase === 'reviewing');
      expect(Object.keys(empty.composition?.resources ?? {})).toHaveLength(0);

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      const found = await stateAfter(
        (state) => state.phase === 'reviewing' && Object.keys(state.composition?.resources ?? {}).length > 0
      );
      expect(runs).toBe(2);
      expect(Object.keys(found.composition?.resources ?? {})).toContain('api');

      // A composition with resources still starts only once, however often the button is pressed.
      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      await new Promise((settle) => setTimeout(settle, 60));
      expect(runs).toBe(2);
    });

    it('offers to connect the chosen coding agent after a successful deploy, and changes it only on the click', async () => {
      const setUpFor: string[] = [];
      session = await startWizardSession({
        projectName: 'demo',
        agents,
        start: async () => resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => ({
          schemaVersion: INIT_TARGET_SCHEMA_VERSION,
          status: 'absent' as const,
          accountId: '123456789012',
          stackName: 'demo-dev',
          projectName: 'demo',
          stage: 'dev',
          region: 'eu-west-1',
          configSha256: CONFIG_SHA256
        }),
        deploy: async () => ({ ok: true, code: 'OK', message: 'Deployed' }),
        codingAgentSetup: {
          describe: (agentId) =>
            agentId === 'claude-code'
              ? { label: 'Claude Code', command: 'stacktape mcp:add --codingAgents claude-code' }
              : undefined,
          setUp: async (agentId) => {
            setUpFor.push(agentId);
            return { ok: true, detail: 'Start a new Claude Code session to load it.' };
          }
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const where = {
        origin,
        cookie: handshake.headers.get('set-cookie')?.split(';')[0] ?? '',
        csrfToken: ((await handshake.json()) as { csrfToken: string }).csrfToken
      };
      const headers = {
        Origin: origin,
        Cookie: where.cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': where.csrfToken
      };
      const current = () => session!.server.current();
      const waitFor = async (condition: () => boolean) => {
        for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) {
          await new Promise((settle) => setTimeout(settle, 20));
        }
      };
      const connect = () => fetch(`${origin}/api/coding-agent-setup`, { method: 'POST', headers });

      await post(where, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      await waitFor(() => current().phase === 'reviewing');
      // Nothing is deployed yet: no offer, and a direct request changes nothing.
      expect(current().codingAgentSetup).toBeUndefined();
      expect((await connect()).status).toBe(400);
      expect(setUpFor).toEqual([]);

      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });
      const deploy = () =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
        });
      await deploy();
      await deploy();
      await waitFor(() => current().deployment?.status === 'succeeded');
      expect(current().codingAgentSetup).toMatchObject({ agentId: 'claude-code', status: 'offered' });
      expect(setUpFor).toEqual([]);

      const withoutCsrf = await fetch(`${origin}/api/coding-agent-setup`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: where.cookie }
      });
      expect(withoutCsrf.status).toBe(403);
      expect((await connect()).status).toBe(200);
      await waitFor(() => current().codingAgentSetup?.status === 'connected');
      expect(current().codingAgentSetup).toMatchObject({
        status: 'connected',
        detail: expect.stringContaining('Claude Code')
      });

      await connect();
      expect(setUpFor).toEqual(['claude-code']);
    });

    it('offers the agent chosen on the retry, not the status of the first one', async () => {
      let attempts = 0;
      session = await startWizardSession({
        projectName: 'demo',
        agents: [
          ...agents,
          {
            ...agents[0],
            id: 'codex',
            label: 'Codex',
            models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: '' }]
          }
        ],
        start: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('The analysis failed.');
          return resultFor(factsWith({}));
        },
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => ({
          schemaVersion: INIT_TARGET_SCHEMA_VERSION,
          status: 'absent' as const,
          accountId: '123456789012',
          stackName: 'demo-dev',
          projectName: 'demo',
          stage: 'dev',
          region: 'eu-west-1',
          configSha256: CONFIG_SHA256
        }),
        deploy: async () => ({ ok: true, code: 'OK', message: 'Deployed' }),
        codingAgentSetup: {
          describe: (agentId) => ({ label: agentId, command: `stacktape mcp:add --codingAgents ${agentId}` }),
          setUp: async () => ({ ok: true, detail: 'Loaded.' })
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const where = {
        origin,
        cookie: handshake.headers.get('set-cookie')?.split(';')[0] ?? '',
        csrfToken: ((await handshake.json()) as { csrfToken: string }).csrfToken
      };
      const headers = {
        Origin: origin,
        Cookie: where.cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': where.csrfToken
      };
      const current = () => session!.server.current();
      const waitFor = async (condition: () => boolean) => {
        for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) {
          await new Promise((settle) => setTimeout(settle, 20));
        }
      };

      await post(where, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      await waitFor(() => current().phase === 'failed');
      await post(where, { agentId: 'codex', modelId: 'gpt-6.2-sol' });
      await waitFor(() => current().phase === 'reviewing');
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });
      const deploy = () =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
        });
      await deploy();
      await deploy();
      await waitFor(() => current().deployment?.status === 'succeeded');

      expect(current().codingAgentSetup).toMatchObject({ agentId: 'codex', status: 'offered' });
    });

    it('writes the configuration the user is looking at, in the format they chose', async () => {
      const written: Array<{ format: string; resources: string[] }> = [];
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async ({ composition, format }) => {
          written.push({ format, resources: Object.keys(composition.config.resources) });
          return { path: `/repo/stacktape.${format === 'typescript' ? 'ts' : 'yml'}`, filename: 'stacktape.yml' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };

      const response = await fetch(`${origin}/api/write`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ format: 'typescript' })
      });

      expect(response.status).toBe(200);
      expect(written).toHaveLength(1);
      expect(written[0]!.format).toBe('typescript');
      // The file has to be the configuration on screen, which is the recomposed one the session
      // holds — not something re-derived after the fact.
      expect(written[0]!.resources).toEqual(Object.keys(resultFor(factsWith({})).composition.config.resources));
      expect(((await response.json()) as { configFile?: { format: string } }).configFile?.format).toBe('typescript');
    });

    it('declares the region in the written file and deploys only to that region', async () => {
      const declared: Array<string | undefined> = [];
      let deploys = 0;
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async ({ region }) => {
          declared.push(region);
          return { path: '/repo/stacktape.yml', filename: 'stacktape.yml', ...(region ? { region } : {}) };
        },
        deploy: async () => {
          deploys += 1;
          return new Promise(() => {});
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };

      const written = await fetch(`${origin}/api/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ format: 'yaml' })
      });
      expect(declared).toEqual(['eu-west-1']);
      expect(((await written.json()) as { configFile?: { region?: string } }).configFile?.region).toBe('eu-west-1');

      const deployTo = (region: string) =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region, expected: { kind: 'create' } })
        });
      // Later commands read the region from the file, so a stack elsewhere would be one they never find.
      await deployTo('us-east-1');
      expect(deploys).toBe(0);
      await deployTo('eu-west-1');
      expect(deploys).toBe(1);
    });

    type PageState = {
      region?: string;
      configFile?: { region?: string };
      composition?: { configText?: { yaml: string } };
      deployment?: { status: string };
    };
    const connect = async () => {
      const origin = `http://127.0.0.1:${session!.server.port}`;
      const token = new URL(session!.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken
      };
      const postJson = async (path: string, body: unknown = {}) =>
        (await (
          await fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
        ).json()) as PageState;
      const state = async () => (await (await fetch(`${origin}/api/state`, { headers })).json()) as PageState;
      return { postJson, state };
    };
    const until = async (condition: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 100 && !(await condition()); attempt++) await Bun.sleep(10);
    };

    describe('the region the file declares', () => {
      it('is decided when the file is written, after an identity check that answered late, and follows a recheck', async () => {
        const declared: Array<string | undefined> = [];
        const identityRegions = ['us-east-1', 'ap-southeast-2'];
        let answerIdentity: () => void = () => {};
        const identityAnswered = new Promise<void>((resolveAnswer) => {
          answerIdentity = resolveAnswer;
        });
        let checks = 0;
        session = await startWizardSession({
          projectName: 'demo',
          result: resultFor(factsWith({})),
          machineRegion: 'eu-central-1',
          awsIdentity: async () => {
            const region = identityRegions[checks++]!;
            if (checks === 1) await identityAnswered;
            return { available: true, accountId: '123456789012', arn: 'arn:aws:iam::123456789012:user/dev', region };
          },
          write: async ({ region }) => {
            declared.push(region);
            return { path: '/repo/stacktape.yml', filename: 'stacktape.yml', ...(region ? { region } : {}) };
          }
        });
        const { postJson, state } = await connect();

        // Before the identity answers, the machine's region is what the file would declare.
        expect((await state()).region).toBe('eu-central-1');
        expect((await state()).composition?.configText?.yaml).toContain('region: eu-central-1');

        answerIdentity();
        await until(async () => (await state()).region === 'us-east-1');
        expect((await state()).composition?.configText?.yaml).toContain('region: us-east-1');

        const rechecked = await postJson('/api/recheck');
        expect(rechecked.region).toBe('ap-southeast-2');
        expect(rechecked.composition?.configText?.yaml).toContain('region: ap-southeast-2');

        const written = await postJson('/api/write', { format: 'yaml' });
        expect(declared).toEqual(['ap-southeast-2']);
        expect(written.configFile?.region).toBe('ap-southeast-2');
      });

      it('is the region the user picks before writing, and stays the written file’s afterwards', async () => {
        const declared: Array<string | undefined> = [];
        session = await startWizardSession({
          projectName: 'demo',
          result: resultFor(factsWith({})),
          awsIdentity: async () => ({
            available: true,
            accountId: '123456789012',
            arn: 'arn:aws:iam::123456789012:user/dev',
            region: 'us-east-1'
          }),
          write: async ({ region }) => {
            declared.push(region);
            return { path: '/repo/stacktape.yml', filename: 'stacktape.yml', ...(region ? { region } : {}) };
          }
        });
        const { postJson, state } = await connect();
        await until(async () => (await state()).region === 'us-east-1');

        const picked = await postJson('/api/region', { region: 'eu-north-1' });
        expect(picked.region).toBe('eu-north-1');
        expect(picked.composition?.configText?.yaml).toContain('region: eu-north-1');
        // A region the CLI cannot deploy to is never written into the file.
        expect((await postJson('/api/region', { region: 'xx-nowhere-1' })).region).toBe('eu-north-1');

        await postJson('/api/write', { format: 'yaml' });
        expect(declared).toEqual(['eu-north-1']);
        // Changing it on the Deploy step drops the written file, which the page then writes again with the new region.
        const moved = await postJson('/api/region', { region: 'us-west-2' });
        expect(moved.region).toBe('us-west-2');
        expect(moved.configFile).toBeUndefined();
      });
    });

    it('starts a deploy that is pressed while the page still looks at the stack', async () => {
      let release: (() => void) | undefined;
      let isHeld = false;
      const absent = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        status: 'absent' as const,
        accountId: '123456789012',
        stackName: 'demo-dev',
        projectName: 'demo',
        stage: 'dev',
        region: 'eu-west-1',
        configSha256: CONFIG_SHA256
      };
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => {
          if (isHeld) {
            isHeld = false;
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return absent;
        },
        deploy: async () => ({ ok: true, code: 'OK', message: 'Deployed' })
      });
      const { postJson, state } = await connect();
      await postJson('/api/write', { format: 'yaml' });
      const where = { stage: 'dev', region: 'eu-west-1' };
      await postJson('/api/deploy', { ...where, expected: { kind: 'check' } });

      isHeld = true;
      const looking = postJson('/api/deploy', { ...where, expected: { kind: 'check' } });
      await until(async () => release !== undefined);
      const deploying = postJson('/api/deploy', { ...where, expected: { kind: 'create' } });
      await new Promise((resolve) => setTimeout(resolve, 50));
      release!();
      await Promise.all([looking, deploying]);
      await until(async () => (await state()).deployment?.status === 'succeeded');
    });

    it('streams a deploy to the page and ends with its outcome', async () => {
      let emit: ((event: unknown) => void) | undefined;
      let settle:
        | ((outcome: {
            ok: boolean;
            code: string;
            message: string;
            urls?: Array<{ resourceName: string; url: string }>;
          }) => void)
        | undefined;
      let requestedUrlResources: string[] = [];

      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        deploy: async ({ onEvent, onCommand, urlResourceNames }) => {
          onCommand('stacktape deploy --stage dev');
          emit = onEvent;
          requestedUrlResources = urlResourceNames;
          return new Promise((resolveDeploy) => {
            settle = resolveDeploy;
          });
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      const readState = async () =>
        (await (await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } })).json()) as {
          deployment?: {
            status: string;
            events: Array<{ type?: string; data?: unknown }>;
            commandLine: string;
            outcome?: { ok: boolean; urls?: unknown };
            urls?: Array<{ resourceName: string; url: string }>;
          };
        };

      // Nothing to deploy before the configuration is written.
      await fetch(`${origin}/api/deploy`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
      });
      expect((await readState()).deployment).toBeUndefined();

      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });
      await fetch(`${origin}/api/deploy`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
      });

      const running = await readState();
      expect(running.deployment?.status).toBe('running');
      expect(running.deployment?.commandLine).toBe('stacktape deploy --stage dev');
      expect(requestedUrlResources).toEqual(['api']);

      // A changed choice would drop the file the deploy is reading, so nothing changes until it ends.
      await fetch(`${origin}/api/preferences`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: 'availability', value: 'redundant' })
      });
      await fetch(`${origin}/api/answer`, { method: 'POST', headers, body: JSON.stringify({ id: 'x', value: 'y' }) });
      const locked = (await (
        await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } })
      ).json()) as {
        configFile?: unknown;
        answers: Record<string, string>;
        preferences?: { availability?: string };
      };
      expect(locked.configFile).toBeDefined();
      expect(locked.answers).toEqual({});
      expect(locked.preferences?.availability).toBe('single');

      emit!({ type: 'event', phase: 'DEPLOY', message: 'Creating resources' });
      emit!({ type: 'result', ok: true, code: 'OK', message: 'Done', data: { secret: 'do-not-publish' } });
      // Progress publishing is coalesced, so the page sees this a beat later rather than instantly.
      await new Promise((wait) => setTimeout(wait, 300));
      const streamed = (await readState()).deployment?.events ?? [];
      expect(streamed).toHaveLength(2);
      expect(streamed[1]).toMatchObject({ type: 'result', ok: true, code: 'OK' });
      expect(streamed[1]?.data).toBeUndefined();
      expect(JSON.stringify(streamed)).not.toContain('do-not-publish');

      settle!({
        ok: true,
        code: 'OK',
        message: 'Deployed',
        urls: [{ resourceName: 'api', url: 'https://api.example.com/' }]
      });
      await new Promise((wait) => setTimeout(wait, 50));

      const finished = await readState();
      expect(finished.deployment?.status).toBe('succeeded');
      expect(finished.deployment?.outcome?.ok).toBe(true);
      expect(finished.deployment?.outcome?.urls).toBeUndefined();
      expect(finished.deployment?.urls).toEqual([{ resourceName: 'api', url: 'https://api.example.com/' }]);
    });

    it('checks with deploy credentials, then binds update consent to the exact StackId', async () => {
      const stackId = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/demo-dev/one';
      const deployed: Array<{ targetExpectation?: { expected: string; stackId?: string } }> = [];
      let inspections = 0;
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => {
          inspections += 1;
          return {
            schemaVersion: INIT_TARGET_SCHEMA_VERSION,
            status: 'updateable',
            accountId: '123456789012',
            stackName: 'demo-dev',
            projectName: 'demo',
            stage: 'dev',
            region: 'eu-west-1',
            configSha256: CONFIG_SHA256,
            stackId,
            stackStatus: 'UPDATE_COMPLETE'
          };
        },
        deploy: async (input) => {
          deployed.push(input);
          return { ok: true, code: 'OK', message: 'Deployed' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      const postDeploy = (expected: { kind: string; stackId?: string }) =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected })
        });
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });

      await postDeploy({ kind: 'check' });
      expect(session.server.current().deployTarget).toMatchObject({ status: 'updateable', stackId });
      expect(deployed).toHaveLength(0);

      // Neither a create confirmation nor an update for a different physical stack widens consent.
      await postDeploy({ kind: 'create' });
      await postDeploy({ kind: 'update', stackId: `${stackId}-replacement` });
      expect(deployed).toHaveLength(0);

      await postDeploy({ kind: 'update', stackId });
      for (let attempt = 0; attempt < 50 && deployed.length === 0; attempt += 1) {
        await new Promise((wait) => setTimeout(wait, 10));
      }
      expect(inspections).toBe(4);
      expect(deployed[0]?.targetExpectation).toMatchObject({
        expected: 'update',
        accountId: '123456789012',
        stackName: 'demo-dev',
        stackId
      });
    });

    it('turns a direct create confirmation into a read-only check until that exact target was displayed', async () => {
      const deployed: unknown[] = [];
      const absent = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        status: 'absent' as const,
        accountId: '123456789012',
        stackName: 'demo-dev',
        projectName: 'demo',
        stage: 'dev',
        region: 'eu-west-1',
        configSha256: CONFIG_SHA256
      };
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => absent,
        deploy: async (input) => {
          deployed.push(input);
          return { ok: true, code: 'OK', message: 'Deployed' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      const postCreate = () =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
        });
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });

      await postCreate();
      expect(session.server.current().deployTarget).toEqual(absent);
      expect(deployed).toEqual([]);

      await postCreate();
      for (let attempt = 0; attempt < 50 && deployed.length === 0; attempt += 1) {
        await new Promise((wait) => setTimeout(wait, 10));
      }
      expect(deployed).toHaveLength(1);
    });

    it('returns to review when the authored config bytes change after the target was displayed', async () => {
      const observation = (configSha256: string) => ({
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        status: 'absent' as const,
        accountId: '123456789012',
        stackName: 'demo-dev',
        projectName: 'demo',
        stage: 'dev',
        region: 'eu-west-1',
        configSha256
      });
      let inspections = 0;
      const deployed: unknown[] = [];
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => observation(++inspections === 1 ? CONFIG_SHA256 : 'b'.repeat(64)),
        deploy: async (input) => {
          deployed.push(input);
          return { ok: true, code: 'OK', message: 'Deployed' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      const postCreate = () =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
        });
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });

      await postCreate();
      expect(session.server.current().deployTarget).toMatchObject({ configSha256: CONFIG_SHA256 });
      await postCreate();

      expect(deployed).toEqual([]);
      expect(session.server.current().deployTarget).toMatchObject({ configSha256: 'b'.repeat(64) });
    });

    it('allows only one exact-target inspection at a time', async () => {
      const absent = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        status: 'absent' as const,
        accountId: '123456789012',
        stackName: 'demo-dev',
        projectName: 'demo',
        stage: 'dev',
        region: 'eu-west-1',
        configSha256: CONFIG_SHA256
      };
      let inspections = 0;
      let announceStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        announceStarted = resolve;
      });
      let finishInspection: (result: typeof absent) => void = () => {};
      const deployed: unknown[] = [];
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => {
          inspections += 1;
          announceStarted();
          return new Promise((resolve) => {
            finishInspection = resolve;
          });
        },
        deploy: async (input) => {
          deployed.push(input);
          return { ok: true, code: 'OK', message: 'Deployed' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      const postDeploy = (expected: { kind: string }) =>
        fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected })
        });
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });

      const firstCheck = postDeploy({ kind: 'check' });
      await started;
      // A second tab cannot start another probe or turn its click into create consent while the
      // first read-only observation is unresolved.
      await postDeploy({ kind: 'create' });
      expect(inspections).toBe(1);
      expect(deployed).toEqual([]);

      finishInspection(absent);
      await firstCheck;
      expect(session.server.current().deployTarget).toMatchObject({ status: 'absent', accountId: '123456789012' });
      expect(deployed).toEqual([]);
    });

    it('drops an exact-target result when the reviewed configuration changes during the check', async () => {
      const absent = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        status: 'absent' as const,
        accountId: '123456789012',
        stackName: 'demo-dev',
        projectName: 'demo',
        stage: 'dev',
        region: 'eu-west-1',
        configSha256: CONFIG_SHA256
      };
      let announceStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        announceStarted = resolve;
      });
      let finishInspection: (result: typeof absent) => void = () => {};
      const deployed: unknown[] = [];
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        inspectDeployTarget: async () => {
          announceStarted();
          return new Promise((resolve) => {
            finishInspection = resolve;
          });
        },
        deploy: async (input) => {
          deployed.push(input);
          return { ok: true, code: 'OK', message: 'Deployed' };
        }
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };
      const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
      await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });
      expect(session.server.current().configFile).toBeDefined();

      const check = fetch(`${origin}/api/deploy`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'check' } })
      });
      await started;
      await fetch(`${origin}/api/preferences`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: 'capacity', value: 'performance' })
      });
      // Changing the composition also invalidates the previously written file. It must be reviewed
      // and written again before either a target check or a paid deploy is possible.
      expect(session.server.current().configFile).toBeUndefined();
      expect(session.server.current().preferences?.capacity).toBe('performance');
      expect(session.server.current().mode).toBeUndefined();

      finishInspection(absent);
      await check;
      expect(session.server.current().deployTarget).toBeUndefined();
      expect(session.server.current().deployment).toBeUndefined();
      expect(deployed).toEqual([]);
    });

    it('enforces composition and AWS identity gates on the server', async () => {
      type GateState = {
        composition?: { deployable: boolean };
        awsIdentity?: { available: boolean };
        stacktapeAccount?: { signedIn: boolean };
      };
      const ordinary = resultFor(factsWith({}));
      const emptyFacts = projectFactsSchema.parse({ schemaVersion: PROJECT_FACTS_SCHEMA_VERSION, services: [] });
      const blockedCases: Array<{
        result: GreenfieldResult;
        awsIdentity?: Parameters<typeof startWizardSession>[0]['awsIdentity'];
        stacktapeAccount?: Parameters<typeof startWizardSession>[0]['stacktapeAccount'];
        ready: (state: GateState) => boolean;
      }> = [
        {
          result: resultFor(emptyFacts),
          ready: (state) => state.composition?.deployable === false
        },
        {
          result: ordinary,
          awsIdentity: async () => ({
            available: false,
            reason: 'no-credentials',
            detail: 'No AWS credentials were found.'
          }),
          stacktapeAccount: async () => ({ signedIn: true, detail: 'Signed in.' }),
          ready: (state) => state.awsIdentity?.available === false && state.stacktapeAccount?.signedIn === true
        }
      ];

      for (const blocked of blockedCases) {
        let deployCalls = 0;
        session = await startWizardSession({
          projectName: 'demo',
          result: blocked.result,
          write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
          deploy: async () => {
            deployCalls += 1;
            return { ok: true, code: 'OK', message: 'Deployed.' };
          },
          ...(blocked.awsIdentity === undefined ? {} : { awsIdentity: blocked.awsIdentity }),
          ...(blocked.stacktapeAccount === undefined ? {} : { stacktapeAccount: blocked.stacktapeAccount })
        });
        const origin = `http://127.0.0.1:${session.server.port}`;
        const token = new URL(session.server.url).hash.replace('#token=', '');
        const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
          method: 'POST',
          headers: { Origin: origin }
        });
        const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
        const { csrfToken } = (await handshake.json()) as { csrfToken: string };
        const headers = {
          Origin: origin,
          Cookie: cookie,
          'Content-Type': 'application/json',
          'x-csrf-token': csrfToken
        };

        for (let attempt = 0; attempt < 50; attempt += 1) {
          const response = await fetch(`${origin}/api/state`, { headers: { Origin: origin, Cookie: cookie } });
          if (blocked.ready((await response.json()) as GateState)) break;
          await new Promise((settle) => setTimeout(settle, 10));
        }
        await fetch(`${origin}/api/write`, { method: 'POST', headers, body: JSON.stringify({ format: 'yaml' }) });
        await fetch(`${origin}/api/deploy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } })
        });

        expect(deployCalls).toBe(0);
        await session.close();
        session = undefined;
      }
    });

    it('refuses a format it does not emit', async () => {
      session = await startWizardSession({
        projectName: 'demo',
        result: resultFor(factsWith({})),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' })
      });
      const origin = `http://127.0.0.1:${session.server.port}`;
      const token = new URL(session.server.url).hash.replace('#token=', '');
      const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { csrfToken } = (await handshake.json()) as { csrfToken: string };

      const response = await fetch(`${origin}/api/write`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ format: '../../etc/passwd' })
      });

      expect(response.status).toBe(400);
    });

    it('tells the page why, when the mission fails', async () => {
      const opened = await openSession(async () => {
        throw new Error('claude exited with 1');
      });

      await post(opened, { agentId: 'claude-code', modelId: 'claude-opus-5-5' });
      await new Promise((settle) => setTimeout(settle, 50));

      const state = (await (
        await fetch(`${opened.origin}/api/state`, { headers: { Origin: opened.origin, Cookie: opened.cookie } })
      ).json()) as { phase: string; error?: string };
      expect(state.phase).toBe('failed');
      expect(state.error).toBe('claude exited with 1');
    });
  });
});

describe('toTimelineEntry', () => {
  it('renders a tool call, and drops agent prose and accounting', () => {
    expect(toTimelineEntry({ type: 'tool-call', name: 'read_file', summary: 'package.json' })).toEqual({
      kind: 'tool',
      label: 'read_file package.json'
    });
    // Model output produced while reading untrusted files never becomes something the page shows.
    expect(toTimelineEntry({ type: 'text', text: 'Checking the manifest.' })).toBeUndefined();
    expect(toTimelineEntry({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } })).toBeUndefined();
  });
});

describe('signing in to Stacktape from the page', () => {
  type Organization = { id: string; name: string };

  /**
   * The Stacktape API as one loopback server: Better Auth's device routes answering polls from a script, and the
   * anonymous tRPC exchange issuing a key per organization. The wizard reaches it through the same dependencies
   * `stacktape init` uses; only where the key is saved is replaced, by a list the account check below reads.
   */
  const fakeStacktape = async ({
    answers = ['authorization_pending', 'approve'],
    organizations = [{ id: 'org_1', name: 'Acme' }],
    exchange,
    email,
    signInWindow
  }: {
    answers?: DevicePollAnswer[];
    organizations?: Organization[];
    exchange?: (input: Record<string, unknown>) => unknown;
    email?: Parameters<typeof scriptEmailAccounts>[1];
    /** Without it, the API is older than the sign-in window and answers 404. */
    signInWindow?: Parameters<typeof scriptWindowSignIn>[1];
  } = {}) => {
    const api: LoopbackConsole = await startLoopbackConsole({ identity: developerIdentity({ projectName: 'demo' }) });
    stopApi.push(() => api.close());
    const device = scriptDeviceAuthorization(api, { answers });
    const emailAccounts = scriptEmailAccounts(api, email);
    const window = signInWindow === undefined ? undefined : scriptWindowSignIn(api, signInWindow);
    const apiKeyFor = (organizationId: string) => `api-key-secret:${organizationId}`;
    api.on(
      'exchangeTokenForApiKey',
      exchange ??
        ((input) => {
          const { sessionToken, organizationId, listOrganizationsOnly } = input as Record<string, unknown>;
          if (sessionToken !== LOOPBACK_SESSION_TOKEN) return { success: false, error: 'Invalid session.' };
          if (listOrganizationsOnly === true) return { success: true, apiKeys: [], organizations };
          const organization = organizations.find(({ id }) => id === organizationId);
          if (!organization) return { success: false, error: 'Not a member of that organization.' };
          return {
            success: true,
            apiKeys: [
              {
                id: apiKeyFor(organization.id),
                createdAt: '2026-10-28T00:00:00.000Z',
                updatedAt: '2026-10-28T00:00:00.000Z',
                lastUsed: null,
                name: 'CLI login',
                userId: 'user_1',
                organizationId: organization.id,
                organizationName: organization.name
              }
            ]
          };
        })
    );
    const savedKeys: string[] = [];
    let saveFailure: Error | undefined;
    return {
      api,
      device,
      emailAccounts,
      window: window!,
      savedKeys,
      apiKeyFor,
      failSavingWith: (error: Error) => {
        saveFailure = error;
      },
      dependencies: createWizardSignInDependencies({
        endpoint: api.endpoint,
        saveApiKey: async (apiKey) => {
          if (saveFailure) throw saveFailure;
          savedKeys.push(apiKey);
        }
      }),
      // The account check reads what was saved, the way `info:whoami` reads the persisted key.
      stacktapeAccount: async (): Promise<StacktapeAccount> =>
        savedKeys.length === 0
          ? { signedIn: false, detail: 'Not signed in.' }
          : { signedIn: true, detail: 'Signed in.', email: 'dev@example.com', organization: 'Acme' }
    };
  };

  const stopApi: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const stop of stopApi.splice(0)) await stop();
  });

  const open = async (
    fake: Pick<Awaited<ReturnType<typeof fakeStacktape>>, 'dependencies' | 'stacktapeAccount'>,
    {
      connectConsole,
      ...overrides
    }: {
      connectConsole?: (input: { profile?: string }) => Promise<{ ok: boolean; detail: string }>;
    } & Pick<
      Partial<Parameters<typeof startWizardSession>[0]>,
      'awsAccount' | 'awsIdentity' | 'awsProfiles' | 'deploy' | 'findSecrets' | 'onAccountEvent'
    > = {}
  ) => {
    let deployCalls = 0;
    session = await startWizardSession({
      projectName: 'demo',
      result: {
        facts: factsWith({}),
        composition: composeConfig({ facts: factsWith({}), projectName: 'demo' }),
        verification: [],
        completeness: []
      },
      write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
      deploy: async () => {
        deployCalls += 1;
        return { ok: true, code: 'OK', message: 'Deployed.' };
      },
      stacktapeAccount: fake.stacktapeAccount,
      signIn: fake.dependencies,
      ...(connectConsole === undefined ? {} : { connectConsole }),
      ...overrides
    });
    const origin = `http://127.0.0.1:${session.server.port}`;
    const token = new URL(session.server.url).hash.replace('#token=', '');
    const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
      method: 'POST',
      headers: { Origin: origin }
    });
    const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
    const { csrfToken } = (await handshake.json()) as { csrfToken: string };
    const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };

    /** Everything the page was sent, by any channel, so a leak anywhere is caught by one search. */
    const sentToPage: string[] = [];
    const read = async (path: string): Promise<string> => {
      const text = await (await fetch(`${origin}${path}`, { headers: { Origin: origin, Cookie: cookie } })).text();
      sentToPage.push(text);
      return text;
    };
    const leave = new AbortController();
    const events = await fetch(`${origin}/api/events`, {
      headers: { Origin: origin, Cookie: cookie },
      signal: leave.signal
    });
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of events.body!) sentToPage.push(decoder.decode(chunk as Uint8Array));
      } catch {
        // Aborted when the scenario is done reading.
      }
    })();

    const state = async (): Promise<WizardState> => JSON.parse(await read('/api/state')) as WizardState;
    const until = async (accept: (candidate: WizardState) => boolean): Promise<WizardState> => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const candidate = await state();
        if (accept(candidate)) return candidate;
        await new Promise((settle) => setTimeout(settle, 20));
      }
      throw new Error('The wizard never reached the expected state.');
    };
    const post = async (
      path: string,
      body: unknown = {},
      extraHeaders: Record<string, string> = {}
    ): Promise<{ status: number; state: WizardState }> => {
      const response = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify(body)
      });
      const text = await response.text();
      sentToPage.push(text);
      return { status: response.status, state: JSON.parse(text) as WizardState };
    };

    // The first account check runs in the background; every scenario starts from its answer.
    await until((candidate) => candidate.stacktapeAccount !== undefined);

    return {
      state,
      until,
      post,
      signIn: (route: string, body: unknown = {}, extraHeaders: Record<string, string> = {}) =>
        post(`/api/sign-in/${route}`, body, extraHeaders),
      /** The sign-in window arriving from the Console: another site, and no session cookie. */
      windowReturns: async (address: string) => {
        const response = await fetch(address, {
          headers: { Accept: 'text/html', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }
        });
        const text = await response.text();
        sentToPage.push(text);
        return { status: response.status, text, headers: response.headers };
      },
      deployCalls: () => deployCalls,
      sentToPage: async () => {
        await read('/api/session');
        await read('/api/state');
        leave.abort();
        return sentToPage.join('\n');
      }
    };
  };

  const errorOf = (state: WizardState) => (state.signIn as { error?: { code: string; message: string } }).error;

  it('deploys signed out, then signs in and connects from the Console offer', async () => {
    const fake = await fakeStacktape({ answers: ['authorization_pending', 'authorization_pending', 'approve'] });
    const connected: string[] = [];
    let finishConnecting: (outcome: { ok: boolean; detail: string }) => void = () => {};
    const page = await open(fake, {
      connectConsole: () => {
        // Connecting runs as the account the page just signed in to.
        connected.push(fake.savedKeys.at(-1) ?? 'no key');
        return new Promise((resolve) => {
          finishConnecting = resolve;
        });
      }
    });
    await page.post('/api/write', { format: 'yaml' });

    // No sign-in before the deploy: signed out, it runs on this machine's AWS credentials.
    expect((await page.state()).stacktapeAccount?.signedIn).toBe(false);
    expect((await page.post('/api/console-connection/connect')).state.consoleConnection).toBeUndefined();
    await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
    const deployed = await page.until((candidate) => candidate.deployment?.status === 'succeeded');
    expect(page.deployCalls()).toBe(1);
    expect(deployed.consoleConnection).toEqual({ status: 'offered' });

    // One click accepts the offer and starts the sign-in: the page opens the Console with the code filled in.
    const accepted = await page.post('/api/console-connection/connect');
    expect(accepted.state.consoleConnection).toEqual({ status: 'signing-in' });
    expect(accepted.state.signIn).toMatchObject({
      step: 'waiting',
      userCode: LOOPBACK_USER_CODE,
      verificationUriComplete: `${LOOPBACK_VERIFICATION_URI}?user_code=${LOOPBACK_USER_CODE}`
    });

    // Approved in the Console tab: the account check passes and connecting follows by itself.
    const connecting = await page.until((candidate) => candidate.consoleConnection?.status === 'connecting');
    expect(connecting.stacktapeAccount?.signedIn).toBe(true);
    expect(connecting.signIn).toBeUndefined();
    expect(connected).toEqual([fake.apiKeyFor('org_1')]);

    // A second click while it runs does not connect twice.
    await page.post('/api/console-connection/connect');
    expect(connected).toHaveLength(1);

    finishConnecting({ ok: true, detail: 'Connected AWS account 123456789012 to Acme.' });
    expect(
      (await page.until((candidate) => candidate.consoleConnection?.status === 'connected')).deployment?.status
    ).toBe('succeeded');
    // Nothing was deployed again.
    expect(page.deployCalls()).toBe(1);
  });

  it('links to the Console instead of offering it after a deploy that ran signed in', async () => {
    const fake = await fakeStacktape();
    fake.savedKeys.push('api-key-secret:org_1');
    let connectCalls = 0;
    const page = await open(fake, {
      connectConsole: async () => {
        connectCalls += 1;
        return { ok: true, detail: 'Connected.' };
      }
    });
    await page.post('/api/write', { format: 'yaml' });
    await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });

    const deployed = await page.until((candidate) => candidate.deployment?.status === 'succeeded');
    expect(deployed.consoleConnection).toEqual({ status: 'linked' });
    await page.post('/api/console-connection/connect');
    expect(connectCalls).toBe(0);
  });

  describe('signing up does not change the deploy', () => {
    const awsIdentity = async () => ({
      available: true as const,
      accountId: '111111111111',
      arn: 'arn',
      region: 'eu-west-1'
    });
    type SessionInput = Parameters<typeof startWizardSession>[0];

    /** Runs one deploy and answers what each kind of child would have been told. */
    const deployAs = async (
      account: Partial<Awaited<ReturnType<NonNullable<SessionInput['stacktapeAccount']>>>>,
      overrides: Pick<Partial<SessionInput>, 'awsAccount'> = {}
    ) => {
      const fake = await fakeStacktape();
      const runs: unknown[] = [];
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({ signedIn: true, detail: 'Signed in.', organization: 'Acme', ...account })
        },
        {
          awsIdentity,
          ...overrides,
          deploy: async ({ accountFreeRun }) => {
            runs.push(accountFreeRun?.());
            return { ok: true, code: 'OK', message: 'Deployed.' };
          }
        }
      );
      await page.until((candidate) => candidate.awsIdentity !== undefined);
      await page.post('/api/write', { format: 'yaml' });
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      const deployed = await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      return { runs, deployed, sent: await page.sentToPage() };
    };

    it('deploys without the API key while the AWS account is not connected, then offers the Console', async () => {
      const { runs, deployed, sent } = await deployAs({
        userId: 'user-secret-id',
        organizationId: 'org-secret-id',
        connectedAwsAccounts: [{ name: 'other', awsAccountId: '222222222222', isManaged: false }]
      });
      expect(runs).toEqual([{ userId: 'user-secret-id', organizationId: 'org-secret-id' }]);
      expect(deployed.consoleConnection).toEqual({ status: 'offered' });
      expect(deployed.stacktapeAccount).toEqual({
        signedIn: true,
        detail: 'Signed in.',
        organization: 'Acme',
        deploysThroughConsole: false
      });
      for (const hidden of ['user-secret-id', 'org-secret-id', '222222222222']) expect(sent).not.toContain(hidden);
    });

    for (const { title, connectedAccountId, overrides = {} } of [
      { title: 'the AWS account is connected', connectedAccountId: '111111111111' },
      { title: 'the connected accounts are not known' },
      {
        title: 'the run names a connected account',
        connectedAccountId: '222222222222',
        overrides: { awsAccount: 'production' }
      }
    ]) {
      it(`deploys as before when ${title}`, async () => {
        const { runs, deployed } = await deployAs(
          connectedAccountId === undefined
            ? {}
            : {
                connectedAwsAccounts: [{ name: 'production', awsAccountId: connectedAccountId, isManaged: false }]
              },
          overrides
        );
        expect(runs).toEqual([undefined]);
        expect(deployed.consoleConnection).toEqual({ status: 'linked' });
      });
    }

    it('deploys to the only connected account through Stacktape when this machine has no AWS credentials', async () => {
      const fake = await fakeStacktape();
      const calls: unknown[] = [];
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({
            signedIn: true,
            detail: 'Signed in.',
            organization: 'Acme',
            connectedAwsAccounts: [{ name: 'production', awsAccountId: '333333333333', isManaged: true }]
          })
        },
        {
          awsIdentity: async () => ({ available: false, reason: 'no-credentials', detail: 'No AWS credentials.' }),
          findSecrets: async () => {
            calls.push('findSecrets');
            return [];
          },
          deploy: async ({ profile, awsAccount, accountFreeRun }) => {
            calls.push({ profile, awsAccount, accountFreeRun: accountFreeRun?.() });
            return { ok: true, code: 'OK', message: 'Deployed.' };
          }
        }
      );
      const ready = await page.until((candidate) => candidate.awsIdentity?.available === true);
      expect(ready.awsIdentity).toEqual({ available: true, accountId: '333333333333', connectedAccount: 'production' });
      expect(ready.awsAccount).toBe('production');
      expect(ready.awsConnectedAccounts).toEqual({
        available: [{ name: 'production', accountId: '333333333333' }]
      });
      await page.post('/api/write', { format: 'yaml' });
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      // No profile of this machine.
      expect(calls).toEqual([{ profile: undefined, awsAccount: 'production', accountFreeRun: undefined }]);
    });

    it('offers several connected accounts without picking one, and a pick replaces the local profile', async () => {
      const fake = await fakeStacktape();
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({
            signedIn: true,
            detail: 'Signed in.',
            connectedAwsAccounts: [
              { name: 'production', awsAccountId: '333333333333', isManaged: true },
              { name: 'staging', awsAccountId: '444444444444', isManaged: true }
            ]
          })
        },
        { awsIdentity: async () => ({ available: false, reason: 'no-credentials', detail: 'No AWS credentials.' }) }
      );
      const offered = await page.until(
        (candidate) => candidate.awsConnectedAccounts !== undefined && candidate.awsIdentity !== undefined
      );
      expect(offered.awsConnectedAccounts).toEqual({
        available: [
          { name: 'production', accountId: '333333333333' },
          { name: 'staging', accountId: '444444444444' }
        ]
      });
      expect(offered.awsIdentity).toMatchObject({ available: false, reason: 'choose-account' });
      // Only a name it offered.
      expect((await page.post('/api/connected-account', { name: 'other' })).state.awsIdentity?.available).toBe(false);
      const { state: picked } = await page.post('/api/connected-account', { name: 'staging' });
      expect(picked.awsIdentity).toEqual({ available: true, accountId: '444444444444', connectedAccount: 'staging' });
      expect(picked.awsAccount).toBe('staging');
    });

    it("goes to the connected account before this machine's own credentials, until a profile is picked", async () => {
      const fake = await fakeStacktape();
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({
            signedIn: true,
            detail: 'Signed in.',
            connectedAwsAccounts: [{ name: 'production', awsAccountId: '333333333333', isManaged: true }]
          })
        },
        { awsIdentity, awsProfiles: async () => [{ name: 'default', kind: 'keys' }] }
      );
      const ready = await page.until(
        (candidate) => candidate.awsIdentity !== undefined && candidate.stacktapeAccount !== undefined
      );
      expect(ready.awsIdentity).toMatchObject({ available: true, accountId: '333333333333' });
      expect(ready.awsAccount).toBe('production');
      const { state: local } = await page.post('/api/aws-profile', { profile: 'default' });
      expect(local.awsIdentity).toMatchObject({ available: true, accountId: '111111111111' });
      expect(local.awsAccount).toBeUndefined();
    });

    it('keeps a deploy that started signed out as it was when a sign-in finishes meanwhile', async () => {
      const fake = await fakeStacktape();
      let finishDeploy: () => void = () => {};
      const runs: unknown[] = [];
      const page = await open(fake, {
        awsIdentity,
        deploy: async ({ accountFreeRun }) => {
          runs.push(accountFreeRun?.());
          await new Promise<void>((resolve) => {
            finishDeploy = resolve;
          });
          // The reads of the addresses, which start after the sign-in.
          runs.push(accountFreeRun?.());
          return { ok: true, code: 'OK', message: 'Deployed.' };
        }
      });
      await page.until((candidate) => candidate.awsIdentity !== undefined);
      await page.post('/api/write', { format: 'yaml' });
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      await page.signIn('start');
      await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
      finishDeploy();
      const deployed = await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      expect(runs).toEqual([undefined, {}]);
      expect(deployed.consoleConnection).toEqual({ status: 'offered' });
    });

    it('deploys through the Console once the account is connected', async () => {
      const fake = await fakeStacktape();
      const connectedAwsAccounts: ConnectedAwsAccount[] = [];
      const runs: unknown[] = [];
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({
            signedIn: true,
            detail: 'Signed in.',
            connectedAwsAccounts: [...connectedAwsAccounts]
          })
        },
        {
          awsIdentity,
          connectConsole: async () => {
            connectedAwsAccounts.push({ name: 'acme', awsAccountId: '111111111111', isManaged: false });
            return { ok: true, detail: 'Connected.' };
          },
          deploy: async ({ accountFreeRun }) => {
            runs.push(accountFreeRun?.());
            return { ok: true, code: 'OK', message: 'Deployed.' };
          }
        }
      );
      await page.until((candidate) => candidate.awsIdentity !== undefined);
      await page.post('/api/write', { format: 'yaml' });
      const deploy = () =>
        page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      await deploy();
      await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      await page.post('/api/console-connection/connect');
      await page.until((candidate) => candidate.stacktapeAccount?.deploysThroughConsole === true);
      await deploy();
      await page.until((candidate) => candidate.consoleConnection?.status === 'linked');
      expect(runs).toEqual([{}, undefined]);
    });
  });

  describe('the Deploy button connects the AWS account first for a signed-in person', () => {
    const awsIdentity = async () => ({
      available: true as const,
      accountId: '111111111111',
      arn: 'arn',
      region: 'eu-west-1'
    });

    /** Signed in to an organization the AWS account is not connected to, until `connectConsole` connects it. */
    const openUnconnected = async (connect: () => Promise<{ ok: boolean; detail: string }>) => {
      const fake = await fakeStacktape();
      const connectedAwsAccounts: ConnectedAwsAccount[] = [];
      const runs: unknown[] = [];
      const calls = { connect: 0 };
      const page = await open(
        {
          ...fake,
          stacktapeAccount: async () => ({
            signedIn: true,
            detail: 'Signed in.',
            organization: 'Acme',
            userId: 'user-1',
            organizationId: 'org-1',
            connectedAwsAccounts: [...connectedAwsAccounts]
          })
        },
        {
          awsIdentity,
          connectConsole: async () => {
            calls.connect += 1;
            const outcome = await connect();
            if (outcome.ok) connectedAwsAccounts.push({ name: 'acme', awsAccountId: '111111111111', isManaged: false });
            return outcome;
          },
          deploy: async ({ accountFreeRun }) => {
            runs.push(accountFreeRun?.());
            return { ok: true, code: 'OK', message: 'Deployed.' };
          }
        }
      );
      await page.until((candidate) => candidate.awsIdentity !== undefined);
      await page.post('/api/write', { format: 'yaml' });
      const deploy = (connectAwsAccount: boolean) =>
        page.post('/api/deploy', {
          stage: 'dev',
          region: 'eu-west-1',
          expected: { kind: 'create' },
          connectAwsAccount
        });
      const deployed = async (count: number) =>
        page.until((candidate) => candidate.deployment?.status === 'succeeded' && runs.length === count);
      return { page, runs, calls, deploy, deployed };
    };

    it('connects before the deploy, which then goes through the Console, and never connects twice', async () => {
      let finishConnecting: (outcome: { ok: boolean; detail: string }) => void = () => {};
      const { page, runs, calls, deploy, deployed } = await openUnconnected(
        () =>
          new Promise((resolve) => {
            finishConnecting = resolve;
          })
      );
      expect((await page.state()).stacktapeAccount?.connectsOnDeploy).toBe(true);

      await deploy(true);
      const connecting = await page.until((candidate) => candidate.deployment?.connection?.status === 'running');
      expect(connecting.deployment?.connection?.accountId).toBe('111111111111');
      // The deploy waits for the connection.
      expect(page.deployCalls()).toBe(0);
      finishConnecting({ ok: true, detail: 'Connected AWS account 111111111111 to Acme.' });

      const first = await deployed(1);
      expect(first.deployment?.connection?.status).toBe('connected');
      expect(runs).toEqual([undefined]);
      expect(first.consoleConnection).toEqual({ status: 'linked' });
      expect(first.stacktapeAccount?.deploysThroughConsole).toBe(true);
      expect(first.stacktapeAccount?.connectsOnDeploy).toBeUndefined();

      // The next deploy finds the account connected.
      await deploy(true);
      const second = await deployed(2);
      expect(calls.connect).toBe(1);
      expect(runs).toEqual([undefined, undefined]);
      expect(second.deployment?.connection).toBeUndefined();
    });

    it('deploys without the connection when connecting fails, offers it on Live, and does not try again', async () => {
      const { runs, calls, deploy, deployed } = await openUnconnected(async () => ({
        ok: false,
        detail: 'Not authorized to perform cloudformation:CreateStack.'
      }));
      await deploy(true);
      const first = await deployed(1);
      expect(first.deployment?.connection?.status).toBe('failed');
      expect(runs).toEqual([{ userId: 'user-1', organizationId: 'org-1' }]);
      expect(first.consoleConnection).toEqual({
        status: 'failed',
        detail: 'Not authorized to perform cloudformation:CreateStack.'
      });
      expect(first.stacktapeAccount?.connectsOnDeploy).toBeUndefined();

      await deploy(true);
      await deployed(2);
      expect(calls.connect).toBe(1);
      expect(runs[1]).toEqual({ userId: 'user-1', organizationId: 'org-1' });
    });

    it('deploys as without the connection when the person switched it off, and offers it on Live', async () => {
      const { page, runs, calls, deploy, deployed } = await openUnconnected(async () => ({
        ok: true,
        detail: 'Connected.'
      }));
      await deploy(false);
      const first = await deployed(1);
      expect(calls.connect).toBe(0);
      expect(first.deployment?.connection).toBeUndefined();
      expect(runs).toEqual([{ userId: 'user-1', organizationId: 'org-1' }]);
      expect(first.consoleConnection).toEqual({ status: 'offered' });
      // Still on offer for the next deploy.
      expect((await page.state()).stacktapeAccount?.connectsOnDeploy).toBe(true);
    });
  });

  it('says why connecting failed', async () => {
    const fake = await fakeStacktape();
    const page = await open(fake, {
      connectConsole: async () => ({ ok: false, detail: 'Not authorized to perform cloudformation:CreateStack.' })
    });
    await page.post('/api/write', { format: 'yaml' });
    await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
    await page.until((candidate) => candidate.deployment?.status === 'succeeded');

    // Signed in meanwhile in a terminal: accepting connects straight away.
    fake.savedKeys.push('api-key-secret:elsewhere');
    await page.post('/api/recheck');
    await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
    await page.post('/api/console-connection/connect');
    const failed = await page.until((candidate) => candidate.consoleConnection?.status === 'failed');
    expect(failed.consoleConnection).toEqual({
      status: 'failed',
      detail: 'Not authorized to perform cloudformation:CreateStack.'
    });
  });

  it('keeps the device code, the session token and the API key out of everything the page is sent', async () => {
    const fake = await fakeStacktape({
      organizations: [
        { id: 'org_a', name: 'Acme' },
        { id: 'org_b', name: 'Globex' }
      ]
    });
    const page = await open(fake);

    await page.signIn('start');
    await page.until((candidate) => candidate.signIn?.step === 'needs-organization');
    await page.signIn('organization', { organizationId: 'org_b' });
    expect(fake.savedKeys).toEqual([fake.apiKeyFor('org_b')]);

    const sent = await page.sentToPage();
    for (const secret of [LOOPBACK_DEVICE_CODE, LOOPBACK_SESSION_TOKEN, 'api-key-secret']) {
      expect(sent).not.toContain(secret);
    }
    // The search above means something only if the page really was sent these states.
    expect(sent).toContain('"step":"waiting"');
    expect(sent).toContain('"step":"needs-organization"');
  });

  describe('through a window that returns on its own', () => {
    const organizations = [
      { id: 'org_a', name: 'Acme' },
      { id: 'org_b', name: 'Globex' }
    ];

    for (const provider of ['google', 'github', 'console'] as const) {
      it(`signs in through ${provider} with no second click, and counts it`, async () => {
        const fake = await fakeStacktape({ signInWindow: {} });
        const events: unknown[] = [];
        const page = await open(fake, { onAccountEvent: (event) => events.push(event) });

        const opened = await page.signIn('start', { provider });
        expect(opened.state.signIn).toEqual({
          step: 'window',
          provider,
          address: `${LOOPBACK_WINDOW_ADDRESS}?through=${provider}`,
          expiresAt: expect.any(Number)
        });
        const returned = await page.windowReturns(fake.window.returnAddress());
        expect(returned.status).toBe(200);
        expect(returned.text).toContain('window.close()');
        expect(returned.headers.get('cache-control')).toBe('no-store');
        expect(returned.headers.get('content-security-policy')).toContain("default-src 'none'");

        await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
        expect(fake.savedKeys).toEqual([fake.apiKeyFor('org_1')]);
        expect(fake.device.polls).toEqual([]);
        expect(events).toEqual([
          {
            name: 'init_account_signed_in',
            properties: { screen: 'deploy', method: provider === 'console' ? 'console_window' : provider }
          }
        ]);
      });
    }

    it('keeps the code, the state, the verifier, the session token and the API key out of everything sent', async () => {
      const fake = await fakeStacktape({ signInWindow: {}, organizations });
      const page = await open(fake);
      await page.signIn('start', { provider: 'google' });
      await page.windowReturns(fake.window.returnAddress());
      await page.until((candidate) => candidate.signIn?.step === 'needs-organization');
      await page.signIn('organization', { organizationId: 'org_b' });
      expect(fake.savedKeys).toEqual([fake.apiKeyFor('org_b')]);

      const redeemed = fake.api.authCalls.find(({ path }) => path === '/cli/token')!.body as Record<string, string>;
      const sent = await page.sentToPage();
      expect(sent).toContain('"step":"window"');
      for (const secret of [
        LOOPBACK_WINDOW_CODE,
        LOOPBACK_SESSION_TOKEN,
        'api-key-secret',
        redeemed.code_verifier,
        fake.window.asked()!.state
      ]) {
        expect(sent).not.toContain(secret);
      }
    });

    it('ignores a window with another state, a second arrival and one after a cancel', async () => {
      const fake = await fakeStacktape({ signInWindow: {}, organizations });
      const page = await open(fake);
      const redeemed = () => fake.api.authCalls.filter(({ path }) => path === '/cli/token').length;

      await page.signIn('start', { provider: 'google' });
      for (const state of ['', 'x'.repeat(43)]) {
        const stranger = await page.windowReturns(fake.window.returnAddress({ state }));
        expect(stranger.text).toContain('This sign-in is over.');
        expect(stranger.text).not.toContain('window.close()');
      }
      // Nor can another page end the attempt with an error it made up.
      await page.windowReturns(fake.window.returnAddress({ error: 'access_denied', state: 'x'.repeat(43) }));
      expect((await page.state()).signIn?.step).toBe('window');
      expect(redeemed()).toBe(0);

      const address = fake.window.returnAddress();
      await page.windowReturns(address);
      expect((await page.windowReturns(address)).text).toContain('This sign-in is over.');
      await page.until((candidate) => candidate.signIn?.step === 'needs-organization');
      expect(redeemed()).toBe(1);

      await page.signIn('start', { provider: 'github' });
      await page.signIn('cancel');
      expect((await page.windowReturns(fake.window.returnAddress())).text).toContain('This sign-in is over.');
      expect((await page.state()).signIn).toEqual({ step: 'signed-out' });
      expect(redeemed()).toBe(1);
      expect(fake.savedKeys).toEqual([]);
    });

    for (const { error, code, says } of [
      { error: 'access_denied', code: 'window-denied', says: 'Sign-in was cancelled' },
      { error: 'email_not_verified', code: 'email-unverified', says: "isn't confirmed yet" },
      { error: 'server_error', code: 'failed', says: "Couldn't finish sign-in" }
    ]) {
      it(`says why a window came back with ${error}, and can start again`, async () => {
        const fake = await fakeStacktape({ signInWindow: {} });
        const page = await open(fake);
        await page.signIn('start', { provider: 'google' });
        await page.windowReturns(fake.window.returnAddress({ error }));
        const failed = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
        expect(errorOf(failed)?.code).toBe(code);
        expect(errorOf(failed)?.message).toContain(says);
        expect((await page.signIn('start', { provider: 'google' })).state.signIn?.step).toBe('window');
      });
    }

    it('says so when the window was open too long', async () => {
      const page = await open(await fakeStacktape({ signInWindow: { expiresIn: 0.05 } }));
      await page.signIn('start', { provider: 'google' });
      const expired = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
      expect(errorOf(expired)?.code).toBe('window-expired');
    });

    it('says so when Stacktape goes away before the code is exchanged, without naming the code', async () => {
      const fake = await fakeStacktape({ signInWindow: {} });
      const page = await open(fake);
      await page.signIn('start', { provider: 'google' });
      const address = fake.window.returnAddress();
      await fake.api.close();
      await page.windowReturns(address);
      const failed = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
      expect(errorOf(failed)?.code).toBe('network');
      expect(await page.sentToPage()).not.toContain(LOOPBACK_WINDOW_CODE);
    });

    it('opens the Console page when a provider is not set up there', async () => {
      const page = await open(await fakeStacktape({ signInWindow: { providers: ['google'] } }));
      expect((await page.signIn('start', { provider: 'github' })).state.signIn).toMatchObject({
        step: 'window',
        address: `${LOOPBACK_WINDOW_ADDRESS}?through=console`
      });
    });

    it('uses the code sign-in with a Console older than the window', async () => {
      const fake = await fakeStacktape({ answers: ['approve'] });
      const events: unknown[] = [];
      const page = await open(fake, { onAccountEvent: (event) => events.push(event) });
      expect((await page.signIn('start', { provider: 'google' })).state.signIn).toMatchObject({
        step: 'waiting',
        userCode: LOOPBACK_USER_CODE
      });
      await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
      expect(events).toEqual([
        { name: 'init_account_signed_in', properties: { screen: 'deploy', method: 'browser_tab' } }
      ]);
    });

    it('uses the code sign-in when the page came through a tunnel, where the window could not return', async () => {
      const fake = await fakeStacktape({ signInWindow: {} });
      const page = await open(fake);
      const tunnelled = { Origin: 'https://wizard.tunnel.example', 'Sec-Fetch-Site': 'same-origin' };
      const started = await page.signIn('start', { provider: 'google' }, tunnelled);
      expect(started.state.signIn?.step).toBe('waiting');
      expect(fake.window.asked()).toBeUndefined();
    });

    it('signs in from the Console offer through the window, and then connects', async () => {
      const fake = await fakeStacktape({ signInWindow: {} });
      const page = await open(fake, { connectConsole: async () => ({ ok: true, detail: 'Connected.' }) });
      await page.post('/api/write', { format: 'yaml' });
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      const accepted = await page.post('/api/console-connection/connect');
      expect(accepted.state.signIn).toMatchObject({ step: 'window', provider: 'console' });
      await page.windowReturns(fake.window.returnAddress());
      await page.until((candidate) => candidate.consoleConnection?.status === 'connected');
    });
  });

  describe('with an email and a password', () => {
    const credentials = { email: 'ada@example.com', password: 'correct horse battery' };
    const account = (extra: { isConfirmed?: boolean; needsSecondFactor?: boolean } = {}) => ({
      accounts: new Map([[credentials.email, { password: credentials.password, isConfirmed: true, ...extra }]])
    });
    /** Better Auth answers the approval the form just made, so the poll is never pending. */
    const approved = { answers: ['approve' as const] };

    it('creates an account, signs in with the emailed code, and shows the page neither', async () => {
      const fake = await fakeStacktape(approved);
      const events: unknown[] = [];
      const page = await open(fake, { onAccountEvent: (event) => events.push(event) });

      expect((await page.signIn('sign-up', credentials)).state.signIn).toEqual({
        step: 'confirm-code',
        email: credentials.email,
        codesSent: 1
      });
      const wrong = await page.signIn('code', { code: '191919' });
      expect(wrong.state.signIn).toMatchObject({ step: 'confirm-code', error: { code: 'wrong-code' } });
      expect((await page.signIn('resend')).state.signIn).toEqual({
        step: 'confirm-code',
        email: credentials.email,
        codesSent: 2
      });
      const done = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(done.state.stacktapeAccount?.signedIn).toBe(true);
      expect(done.state.signIn).toBeUndefined();
      expect(fake.savedKeys).toEqual([fake.apiKeyFor('org_1')]);
      expect(fake.emailAccounts.approvals()).toBe(1);
      expect(events).toEqual([{ name: 'init_account_signed_up', properties: { screen: 'deploy', method: 'email' } }]);

      const sent = `${await page.sentToPage()}\n${JSON.stringify(events)}`;
      expect(sent).toContain('"step":"confirm-code"');
      for (const secret of [
        credentials.password,
        '191919',
        LOOPBACK_EMAIL_CODE,
        'browser-session-loopback-secret',
        LOOPBACK_DEVICE_CODE,
        LOOPBACK_SESSION_TOKEN,
        'api-key-secret'
      ]) {
        expect(sent).not.toContain(secret);
      }
    });

    it('finishes and counts a sign-up whose code is entered once the app is live', async () => {
      const events: unknown[] = [];
      const page = await open(await fakeStacktape(approved), { onAccountEvent: (event) => events.push(event) });
      await page.post('/api/write', { format: 'yaml' });
      await page.signIn('sign-up', credentials);
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      const live = await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      expect(live.signIn).toMatchObject({ step: 'confirm-code', email: credentials.email });
      const done = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(done.state.stacktapeAccount?.signedIn).toBe(true);
      expect(events).toContainEqual({
        name: 'init_account_signed_up',
        properties: { screen: 'deploy', method: 'email' }
      });
    });

    it('never repeats a password or a code it refused', async () => {
      const page = await open(await fakeStacktape(approved));
      const answers = [
        await page.signIn('sign-up', { email: 'not an address', password: credentials.password }),
        await page.signIn('sign-in', { ...credentials, password: `${credentials.password}, but wrong` }),
        await page.signIn('code', { code: `${LOOPBACK_EMAIL_CODE}0` })
      ];
      expect(answers.map(({ status }) => status)).toEqual([400, 200, 400]);
      const sent = await page.sentToPage();
      for (const secret of [credentials.password, LOOPBACK_EMAIL_CODE]) expect(sent).not.toContain(secret);
    });

    it('signs an existing account in from either button', async () => {
      for (const route of ['sign-in', 'sign-up']) {
        const fake = await fakeStacktape({ ...approved, email: account() });
        const events: unknown[] = [];
        const page = await open(fake, { onAccountEvent: (event) => events.push(event) });
        expect((await page.signIn(route, credentials)).state.stacktapeAccount?.signedIn).toBe(true);
        expect(events).toEqual([{ name: 'init_account_signed_in', properties: { screen: 'deploy', method: 'email' } }]);
      }
    });

    it('sends a new code to an account whose address was never confirmed', async () => {
      const page = await open(await fakeStacktape({ ...approved, email: account({ isConfirmed: false }) }));
      expect((await page.signIn('sign-in', credentials)).state.signIn).toMatchObject({ step: 'confirm-code' });
      const done = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(done.state.stacktapeAccount?.signedIn).toBe(true);
    });

    it('asks which organization when the account has several', async () => {
      const organizations = [
        { id: 'org_a', name: 'Acme' },
        { id: 'org_b', name: 'Globex' }
      ];
      const page = await open(await fakeStacktape({ ...approved, organizations, email: account() }));
      expect((await page.signIn('sign-in', credentials)).state.signIn).toEqual({
        step: 'needs-organization',
        organizations
      });
      const chosen = await page.signIn('organization', { organizationId: 'org_b' });
      expect(chosen.state.stacktapeAccount?.signedIn).toBe(true);
    });

    for (const { title, route, email, code, says } of [
      {
        title: 'a password found in a leak',
        route: 'sign-up',
        email: { passwordProblem: { code: 'PASSWORD_COMPROMISED', message: 'This password was found in a leak.' } },
        code: 'password-refused',
        says: 'This password was found in a leak.'
      },
      { title: 'wrong credentials', route: 'sign-in', email: {}, code: 'wrong-credentials', says: 'Incorrect email' },
      {
        title: 'an account with a second factor',
        route: 'sign-in',
        email: account({ needsSecondFactor: true }),
        code: 'needs-browser',
        says: 'Continue in the Console'
      }
    ] as const) {
      it(`says so for ${title}`, async () => {
        const fake = await fakeStacktape({ ...approved, email });
        const page = await open(fake);
        const { state } = await page.signIn(route, credentials);
        expect(state.signIn?.step).toBe('signed-out');
        expect(errorOf(state)?.code).toBe(code);
        expect(errorOf(state)?.message).toContain(says);
        expect(fake.savedKeys).toEqual([]);
      });
    }

    it('takes no more attempts with a code than Stacktape allows, until a new one is sent', async () => {
      const page = await open(await fakeStacktape(approved));
      await page.signIn('sign-up', credentials);
      for (let attempt = 0; attempt < 3; attempt += 1) await page.signIn('code', { code: '191919' });
      const refused = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(errorOf(refused.state)?.code).toBe('too-many-codes');
      await page.signIn('resend');
      const done = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(done.state.stacktapeAccount?.signedIn).toBe(true);
    });

    it('forgets the password when the attempt is cancelled', async () => {
      const fake = await fakeStacktape(approved);
      const page = await open(fake);
      await page.signIn('sign-up', credentials);
      expect((await page.signIn('cancel')).state.signIn).toEqual({ step: 'signed-out' });
      await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(fake.savedKeys).toEqual([]);
    });

    it('never holds a deploy up while it waits for the code', async () => {
      const page = await open(await fakeStacktape(approved));
      await page.signIn('sign-up', credentials);
      await page.post('/api/write', { format: 'yaml' });
      await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
      await page.until((candidate) => candidate.deployment?.status === 'succeeded');
      expect(page.deployCalls()).toBe(1);
      // The code that arrives afterwards still works.
      const done = await page.signIn('code', { code: LOOPBACK_EMAIL_CODE });
      expect(done.state.stacktapeAccount?.signedIn).toBe(true);
    });
  });

  it('counts the sign-up box, what came of it and a deploy without an account', async () => {
    const events: unknown[] = [];
    const page = await open(await fakeStacktape({ answers: ['authorization_pending', 'approve'] }), {
      onAccountEvent: (event) => events.push(event),
      deploy: async () => ({ ok: false, code: 'STACK', message: 'It failed.' })
    });
    await page.post('/api/write', { format: 'yaml' });
    // Shown again after a reload: counted once.
    await page.post('/api/account-box/deploy');
    await page.post('/api/account-box/deploy');
    await page.post('/api/deploy', { stage: 'dev', region: 'eu-west-1', expected: { kind: 'create' } });
    await page.until((candidate) => candidate.deployment?.status === 'failed');
    await page.post('/api/account-box/deploy_failed');
    await page.signIn('start');
    await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
    expect(events).toEqual([
      { name: 'init_account_box_shown', properties: { screen: 'deploy' } },
      { name: 'init_deploy_started_without_account', properties: { screen: 'deploy' } },
      { name: 'init_account_box_shown', properties: { screen: 'deploy_failed' } },
      { name: 'init_account_signed_in', properties: { screen: 'deploy_failed', method: 'browser_tab' } }
    ]);
  });

  it('asks which organization when there are several, and accepts only one it offered', async () => {
    const fake = await fakeStacktape({
      organizations: [
        { id: 'org_a', name: 'Acme' },
        { id: 'org_b', name: 'Globex' }
      ]
    });
    const page = await open(fake);

    await page.signIn('start');
    const asked = await page.until((candidate) => candidate.signIn?.step === 'needs-organization');
    expect(asked.signIn).toEqual({
      step: 'needs-organization',
      organizations: [
        { id: 'org_a', name: 'Acme' },
        { id: 'org_b', name: 'Globex' }
      ]
    });

    expect((await page.signIn('organization', { organizationId: 'org_someone_elses' })).status).toBe(400);
    expect(fake.savedKeys).toEqual([]);

    const chosen = await page.signIn('organization', { organizationId: 'org_b' });
    expect(chosen.state.stacktapeAccount?.signedIn).toBe(true);
    expect(fake.savedKeys).toEqual([fake.apiKeyFor('org_b')]);
  });

  for (const { answer, code, says } of [
    { answer: 'expired_token', code: 'expired', says: 'sign-in code expired' },
    { answer: 'access_denied', code: 'denied', says: 'denied in the Console' }
  ] as const) {
    it(`says so when the code is ${code}, and can start again`, async () => {
      const fake = await fakeStacktape({ answers: ['authorization_pending', answer] });
      const page = await open(fake);

      await page.signIn('start');
      const failed = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
      expect(errorOf(failed)).toMatchObject({ code });
      expect(errorOf(failed)?.message).toContain(says);
      expect(fake.savedKeys).toEqual([]);

      // A new attempt gets a new code; the failure is not a dead end.
      expect((await page.signIn('start')).state.signIn).toMatchObject({ step: 'waiting' });
    });
  }

  it('says when Stacktape cannot be reached', async () => {
    const fake = await fakeStacktape();
    // The API goes away before the person presses "Sign in".
    await fake.api.close();
    const page = await open(fake);

    const started = await page.signIn('start');
    expect(started.state.signIn).toMatchObject({ step: 'signed-out', error: { code: 'network' } });
  });

  it('says when the approved sign-in could not be turned into credentials', async () => {
    const fake = await fakeStacktape({
      exchange: () => ({ success: false, error: 'Your organization requires two-factor sign-in' })
    });
    const page = await open(fake);

    await page.signIn('start');
    const failed = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
    expect(errorOf(failed)).toMatchObject({ code: 'exchange-failed' });
    expect(errorOf(failed)?.message).toContain('two-factor');
    expect(fake.savedKeys).toEqual([]);
  });

  it('says when the credentials could not be saved on this computer', async () => {
    const fake = await fakeStacktape();
    fake.failSavingWith(new Error('EACCES: permission denied'));
    const page = await open(fake);

    await page.signIn('start');
    const failed = await page.until((candidate) => candidate.signIn?.step === 'signed-out');
    expect(errorOf(failed)).toMatchObject({ code: 'save-failed' });
    expect(errorOf(failed)?.message).toContain('EACCES');
  });

  it('cancels a pending attempt: polling stops and a later approval is never asked for', async () => {
    const fake = await fakeStacktape({ answers: ['authorization_pending'] });
    const page = await open(fake);

    await page.signIn('start');
    for (let wait = 0; wait < 100 && fake.device.polls.length < 2; wait += 1) await Bun.sleep(20);
    const cancelled = await page.signIn('cancel');
    expect(cancelled.state.signIn).toEqual({ step: 'signed-out' });

    const pollsAtCancel = fake.device.polls.length;
    await Bun.sleep(300);
    expect(fake.device.polls).toHaveLength(pollsAtCancel);
    expect(fake.savedKeys).toEqual([]);
    expect((await page.state()).stacktapeAccount?.signedIn).toBe(false);
  });

  it('stops polling when the session ends', async () => {
    const fake = await fakeStacktape({ answers: ['authorization_pending'] });
    const page = await open(fake);
    await page.signIn('start');

    await session!.close();
    session = undefined;

    const pollsAtClose = fake.device.polls.length;
    await Bun.sleep(300);
    expect(fake.device.polls).toHaveLength(pollsAtClose);
  });

  it('notices a sign-in made in a terminal, and drops the attempt it was in the middle of', async () => {
    const fake = await fakeStacktape({ answers: ['authorization_pending'] });
    const page = await open(fake);
    await page.signIn('start');

    // `stacktape login` in a terminal writes the key the account check reads.
    fake.savedKeys.push('api-key-secret:elsewhere');
    await page.post('/api/recheck');

    const rechecked = await page.until((candidate) => candidate.stacktapeAccount?.signedIn === true);
    expect(rechecked.signIn).toBeUndefined();
    const pollsAtRecheck = fake.device.polls.length;
    await Bun.sleep(300);
    expect(fake.device.polls).toHaveLength(pollsAtRecheck);
  });
});

describe('what the page sets besides choices', () => {
  type PageState = WizardState & {
    secrets?: WizardState['secrets'];
    awsKeys?: { status: string; profile?: string };
    configFile?: { path: string; filename: string };
    composition?: { configText?: { yaml: string }; gaps: Array<{ subject: string }> };
    facts?: { decisions: Array<{ id: string; chosen: string }> };
    awsIdentity?: { available: boolean; accountId?: string; profile?: string; accountAlias?: string };
    awsProfiles?: { available: Array<{ name: string }>; selected?: string };
    dismissedSecrets?: string[];
  };
  const factsFor = (overrides: Record<string, unknown> = {}): GreenfieldResult => {
    const facts = factsWith(overrides);
    return { facts, composition: composeConfig({ facts, projectName: 'demo' }), verification: [], completeness: [] };
  };
  const connect = async () => {
    const origin = `http://127.0.0.1:${session!.server.port}`;
    const token = new URL(session!.server.url).hash.replace('#token=', '');
    const handshake = await fetch(`${origin}/api/handshake?token=${token}`, {
      method: 'POST',
      headers: { Origin: origin }
    });
    const cookie = handshake.headers.get('set-cookie')?.split(';')[0] ?? '';
    const { csrfToken } = (await handshake.json()) as { csrfToken: string };
    const headers = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'x-csrf-token': csrfToken };
    const post = async (path: string, body: unknown = {}) => {
      const response = await fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
      return { status: response.status, state: (await response.json()) as PageState };
    };
    const get = async (path: string) => (await fetch(`${origin}${path}`, { headers })).json();
    return { post, get };
  };

  it('applies a resource setting to the composed file, keeps it through a recomposition, and refuses what was not offered', async () => {
    const database = {
      name: 'mainDatabase',
      kind: 'postgres',
      extensions: [],
      consumedBy: ['api'],
      evidence: [],
      source: 'probe'
    };
    session = await startWizardSession({ projectName: 'demo', result: factsFor({ dependencies: [database] }) });
    const { post } = await connect();
    const primaryInstanceOf = (state: PageState) =>
      valueAt(state.composition, 'resources.mainDatabase.properties.engine.properties.primaryInstance');

    const sized = await post('/api/setting', {
      resource: 'mainDatabase',
      setting: 'instanceSize',
      value: 'db.m7g.large'
    });
    expect(primaryInstanceOf(sized.state)).toHaveProperty('instanceSize', 'db.m7g.large');
    // The preview the page shows and saves is the file with the setting in it, not a hand edit.
    expect(sized.state.composition!.configText!.yaml).toContain('instanceSize: db.m7g.large');
    expect(sized.state.configEdit).toBeUndefined();
    const standby = await post('/api/setting', { resource: 'mainDatabase', setting: 'multiAz', value: true });
    expect(primaryInstanceOf(standby.state)).toHaveProperty('multiAz', true);

    // Going private recomposes (it adds the access server); the size and the standby picked before stay.
    const privateNetwork = await post('/api/setting', {
      resource: 'mainDatabase',
      setting: 'access',
      value: 'private'
    });
    const resources = valueAt(privateNetwork.state.composition, 'resources');
    const resourceList = typeof resources === 'object' && resources !== null ? Object.values(resources) : [];
    expect(resourceList.some((resource) => valueAt(resource, 'type') === 'bastion')).toBe(true);
    expect(primaryInstanceOf(privateNetwork.state)).toEqual({
      instanceSize: 'db.m7g.large',
      multiAz: true
    });

    // Anything the resource did not offer changes nothing; a malformed change is a bad request.
    const before = privateNetwork.state.composition!.configText!.yaml;
    for (const change of [
      { resource: 'mainDatabase', setting: 'instanceSize', value: 'db.x2iedn.32xlarge' },
      { resource: 'mainDatabase', setting: 'masterUserPassword', value: 'hunter2' },
      { resource: 'nothing', setting: 'multiAz', value: true }
    ]) {
      expect((await post('/api/setting', change)).state.composition!.configText!.yaml).toBe(before);
    }
    expect((await post('/api/setting', { resource: 'mainDatabase', setting: 'multiAz', value: { a: 1 } })).status).toBe(
      400
    );
  });

  it('writes a setting into a hand-edited file in place, keeping the edits', async () => {
    session = await startWizardSession({ projectName: 'demo', result: factsFor() });
    const { post } = await connect();
    const generated = (await post('/api/region', { region: 'eu-west-1' })).state.composition!.configText!.yaml;
    const noted = generated.replace(/memory: \d+$/m, '$& # bigger');
    expect(noted).not.toBe(generated);
    await post('/api/config-text', { yaml: `# my notes\n${noted}` });
    const resized = await post('/api/setting', { resource: 'api', setting: 'size', value: '1/2048' });
    expect(resized.state.configEdit?.yaml).toStartWith('# my notes\n');
    expect(resized.state.configEdit?.yaml).toContain('cpu: 1\n');
    expect(resized.state.configEdit?.yaml).toContain('memory: 2048 # bigger\n');
  });

  it('reads from .env only the variables the configuration reads as secrets', async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), 'stacktape-session-env-'));
    try {
      await writeFile(
        join(repositoryRoot, '.env'),
        'DOMAIN=localhost\nPLAIN=not-a-secret\nAWS_SECRET_ACCESS_KEY=never-sent\n'
      );
      session = await startWizardSession({ projectName: 'demo', result: factsFor(), repositoryRoot });
      const { post, get } = await connect();
      await post('/api/config-text', {
        yaml: [
          'resources:',
          '  api:',
          '    type: web-service',
          '    properties:',
          '      environment:',
          '        - { name: DOMAIN, value: "$Secret(\'domain\')" }',
          '        - { name: PLAIN, value: plain }'
        ].join('\n')
      });
      expect(await get('/api/environment-values')).toEqual({
        file: '.env',
        values: [{ name: 'DOMAIN', value: 'localhost' }]
      });
    } finally {
      await rm(repositoryRoot, { recursive: true, force: true });
    }
  });

  it("lists the repository's file names for the page, without dependencies or ignored files", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), 'stacktape-session-tree-'));
    try {
      await mkdir(join(repositoryRoot, 'src'), { recursive: true });
      await mkdir(join(repositoryRoot, 'node_modules', 'pg'), { recursive: true });
      await writeFile(join(repositoryRoot, '.gitignore'), '*.log\n');
      await writeFile(join(repositoryRoot, 'package.json'), '{}');
      await writeFile(join(repositoryRoot, 'src', 'server.ts'), 'listen(3000)');
      await writeFile(join(repositoryRoot, 'debug.log'), 'noise');
      await writeFile(join(repositoryRoot, 'node_modules', 'pg', 'index.js'), '');
      session = await startWizardSession({ projectName: 'demo', result: factsFor(), repositoryRoot });
      const { get } = await connect();
      expect(await get('/api/tree')).toEqual({
        files: ['.gitignore', 'package.json', 'src/server.ts'],
        truncated: false
      });
    } finally {
      await rm(repositoryRoot, { recursive: true, force: true });
    }
  });

  it("writes hand-edited YAML as typed, makes the page's own changes around the edits, and goes back to generated", async () => {
    const written: Array<{ contents?: string; replaces?: string }> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      write: async ({ contents, replaces }) => {
        written.push({
          ...(contents === undefined ? {} : { contents }),
          ...(replaces === undefined ? {} : { replaces })
        });
        return { path: '/repo/stacktape.yml', filename: 'stacktape.yml' };
      }
    });
    const { post } = await connect();
    const generated = (await post('/api/region', { region: 'eu-west-1' })).state.composition!.configText!.yaml;
    const edited = `${generated}# tuned by hand\n`;

    const reply = await post('/api/config-text', { yaml: edited });
    // The reply carries a revision, or the page would drop it as older than what it holds.
    expect(reply.state.revision).toBeGreaterThan(0);
    expect(reply.state.configEdit).toEqual({ yaml: edited });
    await post('/api/write', { format: 'yaml' });
    await post('/api/write', { format: 'yaml' });
    expect(written[0]).toEqual({ contents: edited });
    // A second save replaces the session's own file instead of writing a second one beside it.
    expect(written[1]).toEqual({ contents: edited, replaces: '/repo/stacktape.yml' });

    // A choice composes the file again: its lines change, the edit stays.
    const changed = await post('/api/preferences', { key: 'capacity', value: 'performance' });
    expect(changed.state.preferences?.capacity).toBe('performance');
    expect(changed.state.composition!.configText!.yaml).not.toBe(generated);
    expect(changed.state.configEdit).toEqual({
      yaml: `${changed.state.composition!.configText!.yaml}# tuned by hand\n`
    });
    await post('/api/preferences', { key: 'capacity', value: 'balanced' });

    // The region is the file's own, so picking another changes it there.
    const moved = await post('/api/region', { region: 'us-east-1' });
    expect(moved.state.configEdit?.yaml).toContain('region: us-east-1');
    expect(moved.state.region).toBe('us-east-1');

    expect((await post('/api/config-text', { yaml: 'resources: [' })).state.configEdit?.error).toBeDefined();
    const reset = await post('/api/config-text', { yaml: null });
    expect(reset.state.configEdit).toBeUndefined();
    expect(reset.state.configFile).toBeUndefined();
  });

  it('leaves a hand-edited file alone when a choice would change the same lines, and says so', async () => {
    session = await startWizardSession({ projectName: 'demo', result: factsFor() });
    const { post } = await connect();
    const before = (await post('/api/region', { region: 'eu-west-1' })).state;
    const cpu = /cpu: .*/.exec(before.composition!.configText!.yaml)![0];
    const edited = before.composition!.configText!.yaml.replace(cpu, 'cpu: 4');
    await post('/api/config-text', { yaml: edited });
    const refused = await post('/api/preferences', { key: 'capacity', value: 'performance' });
    expect(refused.state.preferences).toEqual(before.preferences);
    expect(refused.state.composition!.configText!.yaml).toBe(before.composition!.configText!.yaml);
    expect(refused.state.configEdit).toEqual({ yaml: edited, refused: expect.any(String) });
    // The next change to the text is a fresh start.
    expect((await post('/api/config-text', { yaml: `${edited}\n` })).state.configEdit?.refused).toBeUndefined();
  });

  it('checks an edited file by compiling it, and keeps the last one that worked beside one that does not', async () => {
    const written: string[] = [];
    const held: Array<() => void> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      estimateCost: async (yaml: string) => ({ flatMonthly: yaml.includes('broken') ? 1 : 30 }) as never,
      templatePreview: async ({ config }) => {
        const names = Object.keys(config.resources as object);
        if (names.includes('slow')) await new Promise<void>((resolve) => held.push(resolve));
        if (names.includes('elsewhere')) return { ok: false, error: 'Needs AWS.', isInconclusive: true };
        return names.includes('broken')
          ? { ok: false, error: 'Cannot resolve resource `nope` referenced by `$ResourceParam`.' }
          : { ok: true, text: '', owners: {} };
      },
      write: async ({ contents }) => {
        written.push(contents ?? '');
        return { path: '/repo/stacktape.yml', filename: 'stacktape.yml' };
      }
    });
    const { post, get } = await connect();
    const until = async (met: (state: PageState) => boolean): Promise<PageState> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const state = (await get('/api/state')) as PageState;
        if (met(state)) return state;
        await Bun.sleep(20);
      }
      throw new Error('The state never got there.');
    };
    const generated = (await post('/api/region', { region: 'eu-west-1' })).state.composition!.configText!.yaml;
    const named = (name: string) => `${generated.replace('  api:', `  ${name}:`)}# $ResourceParam('nope')\n`;

    const asked = await post('/api/config-text', { yaml: named('broken') });
    expect(asked.state.configEdit).toMatchObject({ check: 'checking', workingYaml: generated });
    const broken = await until((state) => state.configEdit?.check === 'invalid');
    const lines = named('broken').split('\n');
    expect(broken.configEdit).toMatchObject({
      problems: [
        { message: "There's no resource named nope.", line: lines.findIndex((line) => line.includes("'nope'")) + 1 }
      ],
      workingYaml: generated
    });
    // What it costs is what the last file that worked costs, and nothing saves the one that does not.
    expect((broken.composition as { price?: { flatMonthly?: number } }).price?.flatMonthly).toBe(30);
    await post('/api/write', { format: 'yaml' });
    expect(written).toEqual([]);

    // Putting it right makes it the one on screen.
    await post('/api/config-text', { yaml: named('web') });
    const fixed = await until((state) => state.configEdit?.check === 'valid');
    expect(fixed.configEdit).toEqual({ yaml: named('web'), check: 'valid' });

    // A setting changed on the page needs no wait.
    const resized = await post('/api/setting', { resource: 'web', setting: 'size', value: '1/2048' });
    expect(resized.state.configEdit).toMatchObject({ check: 'valid' });

    // What only AWS can answer is not a mistake in the file.
    await post('/api/config-text', { yaml: named('elsewhere') });
    await until((state) => state.configEdit?.check === 'valid');

    // A file that deploys nothing is one.
    await post('/api/config-text', { yaml: 'region: eu-west-1\nresources: {}\n' });
    const empty = await until((state) => state.configEdit?.check === 'invalid');
    expect(empty.configEdit?.problems).toEqual([
      { message: 'The file has no resources. Add at least one to deploy.', line: 2 }
    ]);

    // A save that comes while a file is being checked waits for the answer.
    await post('/api/config-text', { yaml: named('slow') });
    const saving = post('/api/write', { format: 'yaml' });
    await Bun.sleep(50);
    expect(written).toEqual([]);
    for (const release of held) release();
    await saving;
    expect(written).toEqual([named('slow')]);
  });

  it('makes the changes of the page in hand-edited TypeScript, and in the other format when asked', async () => {
    session = await startWizardSession({ projectName: 'demo', result: factsFor() });
    const { post, get } = await connect();
    await post('/api/region', { region: 'eu-west-1' });
    type Text = { configText?: { typescript?: string } };
    let typescript: string | undefined;
    for (let attempt = 0; attempt < 50 && typescript === undefined; attempt += 1) {
      typescript = (((await get('/api/state')) as PageState).composition as Text | undefined)?.configText?.typescript;
      if (typescript === undefined) await Bun.sleep(50);
    }
    const edited = `// my notes\n${typescript!.replace(/minInstances: \d+/, 'minInstances: Math.max(1, 1)')}`;
    const taken = await post('/api/config-text', { typescript: edited });
    // A value the code works out has no one place to write another into; every other setting is still there to change.
    expect(taken.state.configEdit?.lockedSettings).toEqual({ api: ['minInstances'] });

    const resized = await post('/api/setting', { resource: 'api', setting: 'size', value: '1/2048' });
    expect(resized.state.configEdit?.typescript).toBe(
      edited.replace(/cpu: [\d.]+/, 'cpu: 1').replace(/memory: \d+/, 'memory: 2048')
    );
    expect(resized.state.configEdit?.yaml).toContain('memory: 2048');
    const refused = await post('/api/setting', { resource: 'api', setting: 'minInstances', value: 2 });
    expect(refused.state.configEdit?.typescript).toBe(resized.state.configEdit?.typescript);
    expect(refused.state.configEdit?.refused).toBeDefined();

    const moved = await post('/api/region', { region: 'us-east-1' });
    expect(moved.state.configEdit?.typescript).toContain("region: 'us-east-1'");
    expect(moved.state.region).toBe('us-east-1');

    const asYaml = await post('/api/config-text', { format: 'yaml' });
    expect(asYaml.state.configEdit?.typescript).toBeUndefined();
    expect(asYaml.state.configEdit?.yaml).toContain('memory: 2048');
    const back = await post('/api/config-text', { format: 'typescript' });
    expect(back.state.configEdit?.typescript).toContain('memory: 2048');
    expect(back.state.configEdit?.typescript).toContain("region: 'us-east-1'");
  });

  it('writes hand-edited TypeScript as typed, and follows the configuration it defines', async () => {
    const written: Array<{ format: string; contents?: string }> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      write: async ({ format, contents }) => {
        written.push({ format, ...(contents === undefined ? {} : { contents }) });
        return { path: '/repo/stacktape.ts', filename: 'stacktape.ts' };
      }
    });
    const { post, get } = await connect();
    // The TypeScript rendering runs Prettier, so it arrives a beat after the YAML.
    let typescript: string | undefined;
    for (let attempt = 0; attempt < 50 && typescript === undefined; attempt += 1) {
      const state = (await get('/api/state')) as PageState & { composition?: { configText?: { typescript?: string } } };
      typescript = state.composition?.configText?.typescript;
      if (typescript === undefined) await Bun.sleep(50);
    }
    expect(typescript).toContain("from 'stacktape'");
    const edited = typescript!.replace("'node index.js'", "'node server.js'");
    expect(edited).not.toBe(typescript);

    const reply = await post('/api/config-text', { typescript: edited });
    const edit = reply.state.configEdit as { yaml: string; typescript?: string; error?: string } | undefined;
    expect(edit?.typescript).toBe(edited);
    expect(edit?.error).toBeUndefined();
    // What it defines, for the diagram, the price and the secrets.
    expect(edit?.yaml).toContain('node server.js');

    await post('/api/write', { format: 'yaml' });
    expect(written.at(-1)).toEqual({ format: 'typescript', contents: edited });

    // Text that does not run says why and where, and keeps the last configuration it defined.
    const broken = await post('/api/config-text', { typescript: edited.replace('defineConfig(', 'defineConfig((') });
    const brokenEdit = broken.state.configEdit as { yaml: string; error?: string; errorLine?: number } | undefined;
    expect(brokenEdit?.error).toBeDefined();
    expect(brokenEdit?.yaml).toContain('node server.js');
  });

  it('compiles the template of the configuration under review once per configuration', async () => {
    const compiled: Array<{ config: Record<string, unknown>; stage: string; region: string }> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      templatePreview: async (request) => {
        compiled.push(request);
        return {
          ok: true,
          text: 'Resources:\n  ApiService:\n    Type: AWS::ECS::Service\n',
          owners: { ApiService: 'api' }
        };
      }
    });
    const { post, get } = await connect();
    await post('/api/region', { region: 'eu-west-1' });
    const first = (await get('/api/template')) as { status: string; owners?: Record<string, string>; region?: string };
    expect(first).toMatchObject({ status: 'ready', owners: { ApiService: 'api' }, stage: 'dev', region: 'eu-west-1' });
    await get('/api/template');
    expect(compiled).toHaveLength(1);
    expect(Object.keys(compiled[0]!.config.resources as object)).toEqual(['api']);

    // An edit is compiled as edited; a file that does not parse has no template.
    const generated = (await get('/api/state')) as PageState;
    await post('/api/config-text', { yaml: generated.composition!.configText!.yaml.replace('api:', 'web:') });
    await get('/api/template');
    expect(Object.keys(compiled[1]!.config.resources as object)).toEqual(['web']);
    await post('/api/config-text', { yaml: 'resources: [' });
    expect(await get('/api/template')).toMatchObject({ status: 'unavailable' });
  });

  it('sets secrets through the CLI dependency without keeping their values, and reports a failure by name', async () => {
    const received: Array<{ name: string; value: string; region: string; replace: boolean }> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      setSecret: async (input) => {
        received.push(input);
        if (input.name === 'taken') return { ok: false, exists: true, detail: 'It already exists.' };
        return input.name === 'broken' ? { ok: false, detail: 'Access denied.' } : { ok: true, detail: 'Saved.' };
      }
    });
    const { post } = await connect();
    const saved = await post('/api/secret', { name: 'auth_secret', value: 'hunter2' });
    expect(saved.state.secrets).toEqual({ set: ['auth_secret'], confirmed: false });
    expect(JSON.stringify(saved.state)).not.toContain('hunter2');
    expect(received).toEqual([{ name: 'auth_secret', value: 'hunter2', region: expect.any(String), replace: false }]);
    await post('/api/secret', { name: 'auth_secret', value: 'again', replace: true });
    expect(received.at(-1)).toMatchObject({ value: 'again', replace: true });

    const failed = await post('/api/secret', { name: 'broken', value: 'x' });
    expect(failed.state.secrets?.failures).toEqual({ broken: 'Access denied.' });
    // One that already exists was kept: it is in AWS, and the page says the new value was not written.
    const kept = await post('/api/secret', { name: 'taken', value: 'x' });
    expect(kept.state.secrets?.set).toContain('taken');
    expect(kept.state.secrets?.failures).toMatchObject({ taken: 'It already exists.' });
    expect((await post('/api/secret', { name: 'bad name;', value: 'x' })).status).toBe(400);
    expect((await post('/api/secrets/confirm', { confirmed: true })).state.secrets?.confirmed).toBe(true);
    expect((await post('/api/secrets/confirm', { confirmed: false })).state.secrets?.confirmed).toBe(false);
  });

  it('saves pasted AWS keys as a profile and checks the identity again', async () => {
    let hasKeys = false;
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      awsIdentity: async () =>
        hasKeys
          ? { available: true, accountId: '123456789012', arn: 'arn:aws:iam::123456789012:user/dev' }
          : { available: false, reason: 'no-credentials', detail: 'None found.' },
      createAwsProfile: async () => {
        hasKeys = true;
        return { ok: true, profile: 'default', detail: 'Saved.' };
      }
    });
    const { post } = await connect();
    expect((await post('/api/aws-keys', { accessKeyId: 'nope', secretAccessKey: 'x' })).status).toBe(400);
    const saved = await post('/api/aws-keys', {
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
    });
    expect(saved.state.awsKeys).toEqual({ status: 'saved', detail: 'Saved.', profile: 'default' });
    expect(saved.state.awsIdentity?.available).toBe(true);
    expect(JSON.stringify(saved.state)).not.toContain('wJalrXUtnFEMI');
  });

  it('switches to another AWS profile on this computer, and every AWS call after it uses that profile', async () => {
    const asked: Array<string | undefined> = [];
    const secretProfiles: Array<string | undefined> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      awsProfiles: async () => [
        { name: 'default', kind: 'keys' },
        { name: 'acme-prod', kind: 'sso', region: 'us-east-1' }
      ],
      awsIdentity: async ({ profile }) => {
        asked.push(profile);
        return profile === 'acme-prod'
          ? {
              available: true,
              accountId: '270988120451',
              arn: 'arn:aws:sts::270988120451:assumed-role/AWSReservedSSO_Admin_1/dev',
              profile,
              accountAlias: 'acme-production'
            }
          : {
              available: true,
              accountId: '123456789012',
              arn: 'arn:aws:iam::123456789012:user/dev',
              profile: 'default'
            };
      },
      setSecret: async ({ name, profile }) => {
        secretProfiles.push(profile);
        return { ok: true, detail: `Saved ${name}.` };
      }
    });
    const { post } = await connect();
    await post('/api/secret', { name: 'auth_secret', value: 'x' });
    // Only a profile this machine has; anything else changes nothing.
    expect((await post('/api/aws-profile', { profile: 'nobody' })).state.awsProfiles?.selected).toBeUndefined();
    expect((await post('/api/aws-profile', { profile: 'bad name;' })).status).toBe(400);

    const switched = await post('/api/aws-profile', { profile: 'acme-prod' });
    expect(switched.state.awsProfiles?.selected).toBe('acme-prod');
    expect(switched.state.awsIdentity).toMatchObject({ accountId: '270988120451', accountAlias: 'acme-production' });
    expect(asked.at(-1)).toBe('acme-prod');
    // A secret saved in the other account does not exist in this one.
    expect(switched.state.secrets?.set).toEqual([]);
    await post('/api/secret', { name: 'auth_secret', value: 'x' });
    expect(secretProfiles).toEqual([undefined, 'acme-prod']);
  });

  describe('signed in to Stacktape', () => {
    const production = { name: 'production', awsAccountId: '111111111111', isManaged: true };
    const staging = { name: 'staging', awsAccountId: '222222222222', isManaged: true };
    const legacy = { name: 'legacy', awsAccountId: '333333333333', isManaged: false };
    type Options = Parameters<typeof startWizardSession>[0];
    /** A session whose every AWS call records the credentials it was told to use. */
    const start = async (options: Partial<Options>, accounts: Array<typeof production>) => {
      const used: Array<{ call: string; profile?: string; awsAccount?: string }> = [];
      const record = (call: string, { profile, awsAccount }: { profile?: string; awsAccount?: string }) =>
        used.push({
          call,
          ...(profile === undefined ? {} : { profile }),
          ...(awsAccount === undefined ? {} : { awsAccount })
        });
      session = await startWizardSession({
        projectName: 'demo',
        result: factsFor(),
        stacktapeAccount: async () => ({ signedIn: true, detail: 'Signed in.', connectedAwsAccounts: accounts }),
        awsProfiles: async () => [{ name: 'default', kind: 'keys' }],
        awsIdentity: async ({ profile }) => ({
          available: true,
          accountId: '999999999999',
          arn: 'arn:aws:iam::999999999999:user/dev',
          profile: profile ?? 'default'
        }),
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml', format: 'yaml' }),
        setSecret: async (input) => {
          record('secret', input);
          return { ok: true, detail: 'Saved.' };
        },
        findSecrets: async (input) => {
          record('lookup', input);
          return [];
        },
        inspectDeployTarget: async (input) => {
          record('check', input);
          throw new Error('Your role cannot deploy there.');
        },
        deploy: async (input) => {
          record('deploy', input);
          return { ok: true, code: 'OK', message: 'Deployed.' };
        },
        ...options
      });
      const { post } = await connect();
      // Answers once the account and the identity are known.
      const { state } = await post('/api/recheck', {});
      return { post, state, used };
    };

    it('uses the one connected account for every AWS call, without credentials on this computer', async () => {
      const { post, state, used } = await start(
        {
          awsProfiles: async () => [],
          awsIdentity: async () => ({ available: false, reason: 'no-credentials', detail: 'None found.' })
        },
        [production]
      );
      expect(state.awsIdentity).toEqual({
        available: true,
        accountId: '111111111111',
        connectedAccount: 'production'
      });
      // The commands the page hands out name it too.
      expect(state.awsAccount).toBe('production');

      await post('/api/secret', { name: 'auth_secret', value: 'x' });
      await post('/api/write', { format: 'yaml' });
      const checked = await post('/api/deploy', { stage: 'dev', region: state.region, expected: { kind: 'check' } });
      expect(checked.state.deployTarget).toMatchObject({
        status: 'unverified',
        detail: 'Your role cannot deploy there.'
      });
      expect(used.map(({ call }) => call)).toEqual(expect.arrayContaining(['secret', 'check']));
      expect(used.every(({ awsAccount, profile }) => awsAccount === 'production' && profile === undefined)).toBe(true);
    });

    it('asks which of several connected accounts to use, and deploys nowhere until then', async () => {
      const { post, state, used } = await start({}, [production, staging]);
      expect(state.awsIdentity).toMatchObject({ available: false, reason: 'choose-account' });
      expect(state.awsAccount).toBeUndefined();
      expect(state.awsConnectedAccounts).toEqual({
        available: [
          { name: 'production', accountId: '111111111111' },
          { name: 'staging', accountId: '222222222222' }
        ]
      });
      await post('/api/write', { format: 'yaml' });
      await post('/api/deploy', { stage: 'dev', region: state.region, expected: { kind: 'check' } });
      expect(used).toEqual([]);

      // Only an account that is offered.
      expect((await post('/api/connected-account', { name: 'nobody' })).state.awsIdentity?.available).toBe(false);
      const picked = await post('/api/connected-account', { name: 'staging' });
      expect(picked.state.awsIdentity).toMatchObject({ accountId: '222222222222', connectedAccount: 'staging' });
      expect(picked.state.awsConnectedAccounts?.selected).toBe('staging');

      // A profile on this machine is still a choice, and takes over completely.
      const local = await post('/api/aws-profile', { profile: 'default' });
      expect(local.state.awsIdentity).toMatchObject({ accountId: '999999999999', profile: 'default' });
      expect(local.state.awsAccount).toBeUndefined();
      await post('/api/secret', { name: 'auth_secret', value: 'x' });
      expect(used.at(-1)).toEqual({ call: 'secret', profile: 'default' });
    });

    it.each<[string, Partial<Options>, Array<typeof production>, string]>([
      ['access keys in the environment win', { environmentAws: 'keys' }, [production], '999999999999'],
      ['AWS_PROFILE wins', { environmentAws: 'profile' }, [production], '999999999999'],
      [
        '--aws-account wins over the environment',
        { environmentAws: 'profile', awsAccount: 'staging' },
        [production, staging],
        '222222222222'
      ],
      [
        'the saved default decides between several',
        { defaultAwsAccount: 'staging' },
        [production, staging],
        '222222222222'
      ],
      ['an account without managed access needs local credentials', {}, [legacy], '999999999999'],
      ['no connected account leaves the local credentials', {}, [], '999999999999']
    ])('follows `stacktape deploy`: %s', async (_, options, accounts, expected) => {
      const { state } = await start(options, accounts);
      expect(state.awsIdentity).toMatchObject({ available: true, accountId: expected });
    });

    it("names this machine's profile to the commands when the API key would let them pick another account", async () => {
      const own = { name: 'own', awsAccountId: '999999999999', isManaged: false };
      const { post, used } = await start({}, [own, legacy]);
      await post('/api/secret', { name: 'auth_secret', value: 'x' });
      expect(used.at(-1)).toEqual({ call: 'secret', profile: 'default' });
      await session?.close();

      // The environment already names one, and the commands read it too.
      const named = await start({ environmentAws: 'profile' }, [own, legacy]);
      await named.post('/api/secret', { name: 'auth_secret', value: 'x' });
      expect(named.used.at(-1)).toEqual({ call: 'secret' });
    });
  });

  it('removes a secret the app does not need from the configuration, and puts it back', async () => {
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor({
        services: [
          {
            ...service,
            environmentVariables: [
              { name: 'STRIPE_SECRET_KEY', role: 'third-party-secret', required: true, evidence: [] },
              { name: 'STRIPE_WEBHOOK_SECRET', role: 'third-party-secret', required: true, evidence: [] }
            ]
          }
        ]
      })
    });
    const { post } = await connect();
    const before = await post('/api/region', { region: 'eu-west-1' });
    expect(before.state.composition!.configText!.yaml).toContain("$Secret('stripe_webhook_secret')");

    const removed = await post('/api/secret-dismiss', { name: 'stripe_webhook_secret', dismissed: true });
    expect(removed.state.dismissedSecrets).toEqual(['stripe_webhook_secret']);
    expect(removed.state.dismissedVariables).toEqual({ stripe_webhook_secret: 'STRIPE_WEBHOOK_SECRET' });
    expect(removed.state.composition!.configText!.yaml).not.toContain('STRIPE_WEBHOOK_SECRET');
    expect(removed.state.composition!.configText!.yaml).toContain("$Secret('stripe_secret_key')");
    // A later recomposition keeps it out.
    const recomposed = await post('/api/region', { region: 'us-east-1' });
    expect(recomposed.state.composition!.configText!.yaml).not.toContain('STRIPE_WEBHOOK_SECRET');

    const restored = await post('/api/secret-dismiss', { name: 'stripe_webhook_secret', dismissed: false });
    expect(restored.state.dismissedSecrets).toBeUndefined();
    expect(restored.state.composition!.configText!.yaml).toContain("$Secret('stripe_webhook_secret')");
    expect((await post('/api/secret-dismiss', { name: 'x', dismissed: 'yes' })).status).toBe(400);
  });

  it('runs a Next.js site migration as its release command when that is the answer', async () => {
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor({
        services: [{ ...service, name: 'web', framework: 'nextjs' }],
        dependencies: [
          { name: 'mainDatabase', kind: 'postgres', extensions: [], consumedBy: ['web'], evidence: [], source: 'probe' }
        ],
        migrations: [
          { serviceName: 'web', tool: 'drizzle', command: 'npx drizzle-kit migrate', runsAt: 'unknown', evidence: [] }
        ]
      })
    });
    const { post } = await connect();
    const after = await post('/api/answer', { id: 'migration-timing:web', value: 'release-command' });
    expect(after.state.composition!.configText!.yaml).toContain('releaseCommand: npx drizzle-kit migrate');
    expect(after.state.composition!.configText!.yaml).not.toContain('afterDeploy');
  });

  it('settles the migration and the secrets the app starts without once the project is read', async () => {
    const read = factsFor({
      services: [
        {
          ...service,
          name: 'web',
          framework: 'nextjs',
          environmentVariables: [
            {
              name: 'STRIPE_SECRET_KEY',
              role: 'third-party-secret',
              required: true,
              evidence: [{ file: 'lib/stripe.ts', line: 1, quote: 'process.env.STRIPE_SECRET_KEY' }]
            },
            {
              name: 'STRIPE_WEBHOOK_SECRET',
              role: 'third-party-secret',
              required: true,
              evidence: [{ file: 'app/webhook/route.ts', line: 1, quote: 'process.env.STRIPE_WEBHOOK_SECRET' }]
            }
          ]
        }
      ],
      dependencies: [
        { name: 'mainDatabase', kind: 'postgres', extensions: [], consumedBy: ['web'], evidence: [], source: 'probe' }
      ],
      migrations: [
        { serviceName: 'web', tool: 'drizzle', command: 'npx drizzle-kit migrate', runsAt: 'unknown', evidence: [] }
      ]
    });
    const settled = async (docker: boolean) => {
      const { post, get, close } = await connectTo({ docker });
      await post('/api/start', { agentId: 'none', modelId: 'default' });
      let state = (await get('/api/state')) as PageState;
      for (let attempt = 0; attempt < 100 && state.phase !== 'reviewing'; attempt += 1) {
        await Bun.sleep(20);
        state = (await get('/api/state')) as PageState;
      }
      await close();
      return state;
    };
    const connectTo = async ({ docker }: { docker: boolean }) => {
      session = await startWizardSession({
        projectName: 'demo',
        agents: [
          { id: 'none', label: 'Files only', description: '', models: [{ id: 'default', label: '', description: '' }] }
        ],
        dockerAvailable: async () => docker,
        start: async () => read
      });
      return { ...(await connect()), close: () => session!.close() };
    };

    const withDocker = await settled(true);
    expect(withDocker.composition!.configText!.yaml).toContain('releaseCommand: npx drizzle-kit migrate');
    expect(withDocker.facts!.decisions).toContainEqual(
      expect.objectContaining({ id: 'migration-timing:web', chosen: 'release-command' })
    );
    expect(withDocker.dismissedSecrets).toEqual(['stripe_webhook_secret']);
    expect(withDocker.composition!.configText!.yaml).not.toContain('STRIPE_WEBHOOK_SECRET');
    expect(withDocker.composition!.configText!.yaml).toContain("$Secret('stripe_secret_key')");

    const withoutDocker = await settled(false);
    expect(withoutDocker.composition!.configText!.yaml).not.toContain('releaseCommand');
    expect(withoutDocker.composition!.configText!.yaml).toContain('afterDeploy');
  });

  it('marks the secrets that already exist where the deploy goes, and asks again for another region', async () => {
    const asked: Array<{ names: string[]; region: string }> = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor({
        services: [
          {
            ...service,
            environmentVariables: [
              { name: 'STRIPE_SECRET_KEY', role: 'third-party-secret', required: true, evidence: [] },
              { name: 'RESEND_API_KEY', role: 'third-party-secret', required: true, evidence: [] }
            ]
          }
        ]
      }),
      awsIdentity: async () => ({
        available: true,
        accountId: '123456789012',
        arn: 'arn:aws:iam::123456789012:user/dev',
        region: 'eu-west-1'
      }),
      setSecret: async () => ({ ok: true, detail: 'Saved.' }),
      findSecrets: async ({ names, region }) => {
        asked.push({ names, region });
        return region === 'eu-west-1' ? ['stripe_secret_key'] : undefined;
      }
    });
    const { post } = await connect();
    const found = await post('/api/secrets/check');
    expect(found.state.secrets).toMatchObject({ set: ['stripe_secret_key'], lookup: 'done' });
    expect(asked[0]).toEqual({ names: ['resend_api_key', 'stripe_secret_key'], region: 'eu-west-1' });

    // A secret lives in one region: what was found in the old one is asked for again.
    await post('/api/region', { region: 'us-east-1' });
    const elsewhere = await post('/api/secrets/check');
    expect(elsewhere.state.secrets).toMatchObject({ set: [], lookup: 'unavailable' });
    expect(asked.at(-1)).toEqual({ names: ['resend_api_key', 'stripe_secret_key'], region: 'us-east-1' });
  });

  it('signs in to AWS with the profile the deploy uses, then checks who it is', async () => {
    let isSignedIn = false;
    let finish: (outcome: { ok: boolean; detail: string }) => void = () => {};
    const profiles: string[] = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      awsIdentity: async () =>
        isSignedIn
          ? { available: true, accountId: '123456789012', arn: 'arn:aws:iam::123456789012:user/dev', profile: 'acme' }
          : { available: false, reason: 'rejected', detail: 'The token is expired.', profile: 'acme' },
      signInToAws: ({ profile, onPrompt }) => {
        profiles.push(profile);
        onPrompt({ url: 'https://device.sso.eu-west-1.amazonaws.com/', code: 'ABCD-EFGH' });
        return { finished: new Promise((resolve) => (finish = resolve)), cancel: () => {} };
      }
    });
    const { post, get } = await connect();
    const state = async () => (await get('/api/state')) as PageState;
    const until = async (done: (current: PageState) => boolean) => {
      for (let attempt = 0; attempt < 100 && !done(await state()); attempt += 1) await Bun.sleep(10);
      return state();
    };
    expect((await post('/api/aws-sign-in/start')).state.awsSignIn).toMatchObject({ status: 'running' });
    expect(profiles).toEqual(['acme']);
    finish({ ok: false, detail: 'Nobody signed in.' });
    const failed = await until((current) => current.awsSignIn?.status === 'failed');
    expect(failed.awsSignIn).toEqual({ status: 'failed', detail: 'Nobody signed in.' });

    await post('/api/aws-sign-in/start');
    isSignedIn = true;
    finish({ ok: true, detail: 'Signed in.' });
    const signedIn = await until((current) => current.awsIdentity?.available === true);
    expect(signedIn.awsSignIn).toBeUndefined();
  });

  it('sets up a company sign-in from the page and deploys with the new profile, with no token in the state or logs', async () => {
    const home = await mkdtemp(join(tmpdir(), 'stp-wizard-sso-'));
    const originalHome = process.env.HOME;
    const originalConfig = process.env.AWS_CONFIG_FILE;
    const originalCredentials = process.env.AWS_SHARED_CREDENTIALS_FILE;
    process.env.HOME = home;
    process.env.AWS_CONFIG_FILE = join(home, 'config');
    process.env.AWS_SHARED_CREDENTIALS_FILE = join(home, 'credentials');
    await writeFile(join(home, 'config'), '[profile other]\nregion = us-east-1\n');
    const fake = startFakeIdentityCenter();
    const endpoints = { oidc: fake.url, portal: fake.url };
    const logged: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    console.error = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    const seen: string[] = [];
    try {
      const profiles: Array<string | undefined> = [];
      session = await startWizardSession({
        projectName: 'demo',
        result: factsFor(),
        awsIdentity: async ({ profile }) => {
          profiles.push(profile);
          return profile === undefined || profile === 'other'
            ? { available: false, reason: 'no-credentials', detail: 'None found.' }
            : {
                available: true,
                accountId: '222222222222',
                arn: 'arn:aws:sts::222222222222:assumed-role/Developer/dev',
                profile
              };
        },
        awsSsoSetup: {
          signIn: (input) => startSsoSetupSignIn({ ...input, endpoints }),
          roles: (input) => ssoSetupRoles({ ...input, endpoints }),
          save: (input) => saveSsoSetupProfile(input)
        }
      });
      const { post, get } = await connect();
      const state = async () => {
        const current = (await get('/api/state')) as PageState;
        seen.push(JSON.stringify(current));
        return current;
      };
      const until = async (done: (current: PageState) => boolean) => {
        for (let attempt = 0; attempt < 300 && !done(await state()); attempt += 1) await Bun.sleep(20);
        return state();
      };

      expect((await post('/api/aws-sso', { action: 'start', startUrl: 'x', region: 'Robert); drop' })).status).toBe(
        400
      );
      const typo = await post('/api/aws-sso', { action: 'start', startUrl: 'acme', region: 'eu-west-1' });
      expect((await until((current) => current.awsSso?.step === 'form')).awsSso?.problem).toMatchObject({
        field: 'startUrl'
      });
      expect(typo.status).toBe(200);

      await post('/api/aws-sso', { action: 'start', startUrl: 'acme.awsapps.com', region: 'eu-west-1' });
      const running = await until((current) => current.awsSso?.code !== undefined);
      expect(running.awsSso).toMatchObject({
        step: 'signing-in',
        url: 'https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH',
        code: 'ABCD-EFGH'
      });
      fake.setApproval('approved');
      const choosing = await until((current) => current.awsSso?.step === 'choosing');
      expect(choosing.awsSso?.accounts).toEqual([
        { id: '222222222222', name: 'Development' },
        { id: '111111111111', name: 'Production' }
      ]);
      // An account the sign-in cannot use is not offered, and a role must be one of the account's.
      await post('/api/aws-sso', { action: 'account', accountId: '999999999999' });
      const picked = await post('/api/aws-sso', { action: 'account', accountId: '222222222222' });
      expect(picked.state.awsSso).toMatchObject({ accountId: '222222222222', roles: ['Developer'] });
      expect(
        (await post('/api/aws-sso', { action: 'save', accountId: '222222222222', roleName: 'Admin' })).state.awsSso
          ?.step
      ).toBe('choosing');
      const saved = await post('/api/aws-sso', { action: 'save', accountId: '222222222222', roleName: 'Developer' });
      expect(saved.state.awsSso).toBeUndefined();
      expect(saved.state.awsIdentity).toMatchObject({ available: true, profile: 'development' });
      expect(profiles.at(-1)).toBe('development');

      const config = await Bun.file(join(home, 'config')).text();
      expect(config).toContain('[profile other]\nregion = us-east-1\n');
      expect(config).toContain(
        '[sso-session acme]\nsso_start_url = https://acme.awsapps.com/start\nsso_region = eu-west-1'
      );
      expect(config).toContain(
        '[profile development]\nsso_session = acme\nsso_account_id = 222222222222\nsso_role_name = Developer'
      );

      // The token, the refresh token and the client secret went to the cache file and nowhere else.
      const everything = [...seen, JSON.stringify(saved.state), ...logged].join('\n');
      expect(everything).not.toMatch(/fake-access-token|fake-refresh-token|fake-client-secret|fake-device-code/);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      fake.stop();
      process.env.HOME = originalHome;
      if (originalConfig === undefined) delete process.env.AWS_CONFIG_FILE;
      else process.env.AWS_CONFIG_FILE = originalConfig;
      if (originalCredentials === undefined) delete process.env.AWS_SHARED_CREDENTIALS_FILE;
      else process.env.AWS_SHARED_CREDENTIALS_FILE = originalCredentials;
      await rm(home, { recursive: true, force: true });
    }
  });

  it('signs in with the browser from the page, deploys with the new profile, and keeps every secret out of the state and logs', async () => {
    const home = await mkdtemp(join(tmpdir(), 'stp-wizard-login-'));
    const saved = { ...process.env };
    Object.assign(process.env, {
      HOME: home,
      AWS_CONFIG_FILE: join(home, 'config'),
      AWS_SHARED_CREDENTIALS_FILE: join(home, 'credentials'),
      AWS_LOGIN_CACHE_DIRECTORY: join(home, 'login-cache')
    });
    await writeFile(join(home, 'config'), '[profile other]\nregion = us-east-1\n');
    const fake = await startFakeSignIn();
    const logged: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    console.error = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    const seen: string[] = [];
    let allowSignIn: () => void = () => {};
    const signInAllowed = new Promise<void>((resolve) => {
      allowSignIn = resolve;
    });
    try {
      session = await startWizardSession({
        projectName: 'demo',
        result: factsFor(),
        awsIdentity: async ({ profile }) =>
          profile === 'alice'
            ? { available: true, accountId: '111122223333', arn: 'arn:aws:iam::111122223333:user/alice', profile }
            : { available: false, reason: 'no-credentials', detail: 'None found.' },
        awsBrowserSignIn: ({ region, onPrompt }) =>
          startWizardBrowserSignIn({
            region,
            onPrompt,
            endpoints: { signIn: fake.url },
            // The person's browser, which finishes once the test lets it.
            openBrowser: async (url) => {
              await signInAllowed;
              return browse(url);
            }
          })
      });
      const { post, get } = await connect();
      const state = async () => {
        const current = (await get('/api/state')) as PageState;
        seen.push(JSON.stringify(current));
        return current;
      };
      const until = async (done: (current: PageState) => boolean) => {
        for (let attempt = 0; attempt < 300 && !done(await state()); attempt += 1) await Bun.sleep(20);
        return state();
      };

      expect((await post('/api/aws-sign-in/browser')).state.awsSignIn).toMatchObject({
        status: 'running',
        way: 'browser'
      });
      const running = await until((current) => current.awsSignIn?.status === 'running' && 'url' in current.awsSignIn);
      expect(running.awsSignIn).toMatchObject({ status: 'running', way: 'browser' });
      expect(running.awsSignIn?.status === 'running' && running.awsSignIn.url).toStartWith(`${fake.url}/v1/authorize?`);
      // Nothing to paste when the browser is on this machine.
      expect((await post('/api/aws-sign-in/code', { code: 'QUJDREVGR0g=' })).state.awsSignIn).not.toHaveProperty(
        'codeProblem'
      );
      allowSignIn();
      const signedIn = await until((current) => current.awsIdentity?.available === true);
      expect(signedIn.awsSignIn).toBeUndefined();
      expect(signedIn.awsIdentity).toMatchObject({ available: true, profile: 'alice' });
      const config = await Bun.file(join(home, 'config')).text();
      expect(config).toContain('[profile other]\nregion = us-east-1\n');
      expect(config).toContain('[profile alice]\nlogin_session = arn:aws:iam::111122223333:user/alice\nregion = ');

      // The credentials, the refresh token, the authorization code and the DPoP key went to the cache file only.
      const cacheFile = (await Array.fromAsync(new Bun.Glob('*.json').scan(join(home, 'login-cache'))))[0]!;
      const dpopKey = (JSON.parse(await Bun.file(join(home, 'login-cache', cacheFile)).text()) as { dpopKey: string })
        .dpopKey;
      const everything = [...seen, ...logged].join('\n');
      for (const secret of [...fake.issued, dpopKey]) expect(everything).not.toContain(secret);
      expect(fake.problems).toEqual([]);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      fake.stop();
      for (const key of ['HOME', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_LOGIN_CACHE_DIRECTORY']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      await rm(home, { recursive: true, force: true });
    }
  });

  it('says why a browser sign-in failed, and takes a code only from a browser on another computer', async () => {
    let finish: (outcome: { ok: false; reason: 'denied' | 'permission'; detail: string }) => void = () => {};
    const codes: string[] = [];
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor(),
      awsIdentity: async () => ({ available: false, reason: 'no-credentials', detail: 'None found.' }),
      awsBrowserSignIn: ({ onPrompt }) => {
        onPrompt({ url: 'https://eu-west-1.signin.aws.amazon.com/v1/authorize', needsCode: true });
        return {
          finished: new Promise((resolve) => (finish = resolve)),
          cancel: () => {},
          submitCode: async (code) => {
            codes.push(code);
            return code === 'QUJDREVGR0g=' ? { ok: true } : { ok: false, detail: "That isn't the code AWS showed." };
          }
        };
      }
    });
    const { post } = await connect();
    expect((await post('/api/aws-sign-in/browser')).state.awsSignIn).toMatchObject({ needsCode: true });
    expect((await post('/api/aws-sign-in/code', { code: 'not a code; rm -rf' })).status).toBe(400);
    expect((await post('/api/aws-sign-in/code', { code: 'V1JPTkdDT0RF' })).state.awsSignIn).toMatchObject({
      codeProblem: "That isn't the code AWS showed."
    });
    expect((await post('/api/aws-sign-in/code', { code: 'QUJDREVGR0g=' })).state.awsSignIn).not.toHaveProperty(
      'codeProblem'
    );
    expect(codes).toEqual(['V1JPTkdDT0RF', 'QUJDREVGR0g=']);
    finish({ ok: false, reason: 'permission', detail: 'No permission.' });
    await Bun.sleep(20);
    expect((await post('/api/aws-sign-in/code', { code: 'QUJDREVGR0g=' })).state.awsSignIn).toEqual({
      status: 'failed',
      way: 'browser',
      reason: 'permission',
      detail: 'No permission.'
    });
  });

  it('creates the access a GitLab pipeline deploys with, shows the key once, and keeps it out of the state and logs', async () => {
    const iam = fakeIam();
    const asked: Array<{ profile?: string; newKey: boolean }> = [];
    const logged: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    console.error = (...parts: unknown[]) => logged.push(parts.map(String).join(' '));
    const seen: string[] = [];
    try {
      session = await startWizardSession({
        projectName: 'demo',
        result: factsFor(),
        gitHost: 'gitlab',
        gitRepository: 'acme/demo',
        write: async () => ({ path: '/repo/stacktape.yml', filename: 'stacktape.yml' }),
        awsIdentity: async ({ profile }) => ({
          available: true,
          accountId: '481516234200',
          arn: 'arn:aws:iam::481516234200:user/dev',
          ...(profile === undefined ? {} : { profile })
        }),
        writePipeline: async () => ({
          filename: '.gitlab-ci.yml',
          host: 'gitlab',
          authSummary: 'Uses an AWS access key.',
          requiredSecrets: []
        }),
        setUpPipelineAccess: ({ plan, profile, newKey }) => {
          asked.push({ ...(profile === undefined ? {} : { profile }), newKey });
          return setUpPipelineAccess({ plan, newKey, client: iam.client });
        }
      });
      const { post, get } = await connect();
      const state = async () => {
        const current = (await get('/api/state')) as PageState;
        seen.push(JSON.stringify(current));
        return current;
      };
      for (let attempt = 0; attempt < 100 && (await state()).composition === undefined; attempt += 1)
        await Bun.sleep(10);
      await post('/api/write', { format: 'yaml' });
      const written = await post('/api/pipeline', { stage: 'dev', region: 'eu-west-1' });
      // Before anything is created, the page can say what will be, and in which account.
      expect(written.state.pipeline?.access).toEqual({
        kind: 'user',
        name: 'demo-dev-deploy',
        accountId: '481516234200',
        status: 'offered'
      });

      const made = (await post('/api/pipeline-access')).state as unknown as {
        state: PageState;
        accessKey?: { accessKeyId: string; secretAccessKey: string };
      };
      expect(made.accessKey).toEqual({ accessKeyId: 'AKIAFAKE1', secretAccessKey: 'fake-secret-1' });
      expect(made.state.pipeline?.access).toMatchObject({ status: 'done', accessKeyId: 'AKIAFAKE1' });
      seen.push(JSON.stringify(made.state));

      // Pressed again: no second key unless asked for one.
      const again = (await post('/api/pipeline-access')).state as unknown as { state: PageState; accessKey?: unknown };
      expect(again.accessKey).toBeUndefined();
      expect(again.state.pipeline?.access).toMatchObject({ status: 'failed', keyExists: true });
      const another = (await post('/api/pipeline-access', { newKey: true })).state as unknown as {
        state: PageState;
        accessKey?: { secretAccessKey: string };
      };
      expect(another.accessKey?.secretAccessKey).toBe('fake-secret-2');
      seen.push(JSON.stringify(another.state), JSON.stringify(await state()));
      expect(asked.map((entry) => entry.newKey)).toEqual([false, false, true]);
      expect(iam.users.get('demo-dev-deploy')?.keys).toEqual(['AKIAFAKE1', 'AKIAFAKE2']);

      expect([...seen, ...logged].join('\n')).not.toContain('fake-secret');
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
  });

  it('turns a migration nothing runs into a deploy hook with one answer', async () => {
    session = await startWizardSession({
      projectName: 'demo',
      result: factsFor({
        dependencies: [
          { name: 'mainDatabase', kind: 'postgres', extensions: [], consumedBy: ['api'], evidence: [], source: 'probe' }
        ],
        migrations: [
          { serviceName: 'api', tool: 'drizzle', command: 'npx drizzle-kit migrate', runsAt: 'unknown', evidence: [] }
        ]
      })
    });
    const { post } = await connect();
    const before = await post('/api/region', { region: 'eu-west-1' });
    expect(before.state.composition!.gaps.map((gap) => gap.subject)).toContain('api.migrations');

    const after = await post('/api/answer', { id: 'migration-timing:api', value: 'deploy-hook' });
    expect(after.state.composition!.gaps.map((gap) => gap.subject)).not.toContain('api.migrations');
    expect(after.state.facts!.decisions).toContainEqual(
      expect.objectContaining({ id: 'migration-timing:api', chosen: 'deploy-hook' })
    );
    expect(after.state.composition!.configText!.yaml).toContain('npx drizzle-kit migrate');
    // Only a service that has a migration can be answered this way.
    const ignored = await post('/api/answer', { id: 'migration-timing:nobody', value: 'deploy-hook' });
    expect(ignored.state.facts!.decisions.some((decision) => decision.id === 'migration-timing:nobody')).toBe(false);
  });

  describe('"Sleep when unused"', () => {
    const asleep = (savesMonthly: number) => ({ resourceFlat: { api: 0 }, savesMonthly, databases: 1 });
    const sleepOf = (state: PageState) => state.facts!.decisions.find(({ id }) => id === 'stage-sleep');
    const started = async (sleep: ReturnType<typeof asleep> | undefined) => {
      session = await startWizardSession({
        projectName: 'demo',
        result: factsFor(),
        estimateCost: async () => ({ flatMonthly: 30, ...(sleep === undefined ? {} : { sleep }) }) as never
      });
      const page = await connect();
      const until = async (met: (state: PageState) => unknown): Promise<PageState> => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = (await page.get('/api/state')) as PageState;
          if (met(state)) return state;
          await Bun.sleep(20);
        }
        throw new Error('The state never got there.');
      };
      const priced = await until((state) => (state.composition as { price?: object } | undefined)?.price !== undefined);
      return { ...page, until, priced };
    };
    const choose = async (page: Awaited<ReturnType<typeof started>>, value: string) =>
      (await page.post('/api/answer', { id: 'stage-sleep', value })).state;

    it('is offered, off, where sleeping saves real money, and nowhere else', async () => {
      const offered = await started(asleep(40));
      expect(sleepOf(offered.priced)).toMatchObject({
        kind: 'stage-sleep',
        chosen: 'off',
        alternatives: ['off', 'on'],
        parameters: { databases: 1 }
      });
      expect(offered.priced.composition!.configText!.yaml).not.toContain('sleep');
      for (const sleep of [undefined, asleep(9.99)]) {
        await session!.close();
        expect(sleepOf((await started(sleep)).priced)).toBeUndefined();
      }
    });

    it('writes the sleep into both files and takes it out again', async () => {
      const page = await started(asleep(40));
      const generated = page.priced.composition!.configText!.yaml;
      const on = await choose(page, 'on');
      expect(sleepOf(on)).toMatchObject({ chosen: 'on' });
      expect(on.composition!.configText!.yaml).toContain('stackConfig:\n  sleep:\n    whenIdle: true\n');
      const typescript = await page.until(
        (state) => (state.composition!.configText as { typescript?: string }).typescript?.includes('sleep') === true
      );
      expect((typescript.composition!.configText as { typescript?: string }).typescript).toMatch(
        /stackConfig: \{\s*sleep: \{\s*whenIdle: true,?\s*\},?\s*\}/
      );
      expect((await choose(page, 'sometimes')).composition!.configText!.yaml).toContain('whenIdle');
      const off = await choose(page, 'off');
      expect(sleepOf(off)).toMatchObject({ chosen: 'off' });
      expect(off.composition!.configText!.yaml).toBe(generated);
    });

    it('is changed in place in a file edited by hand', async () => {
      const page = await started(asleep(40));
      const edited = `# my notes\n${page.priced.composition!.configText!.yaml}`;
      await page.post('/api/config-text', { yaml: edited });
      const on = await choose(page, 'on');
      expect(sleepOf(on)).toMatchObject({ chosen: 'on' });
      expect(on.configEdit!.yaml).toBe(
        edited.replace('resources:\n', 'stackConfig:\n  sleep:\n    whenIdle: true\nresources:\n')
      );
      expect((await choose(page, 'off')).configEdit!.yaml).toBe(edited);

      // A static site added to the file stays up while the containers sleep.
      expect(sleepOf(on)).toMatchObject({ parameters: { databases: 1, hasSeparateSite: false } });
      const site = 'resources:\n  site:\n    type: hosting-bucket\n    properties:\n      uploadDirectoryPath: dist\n';
      const withSite = await page.post('/api/config-text', { yaml: edited.replace('resources:\n', site) });
      expect(sleepOf(withSite.state)).toMatchObject({ parameters: { hasSeparateSite: true } });

      // Awake hours are their own choice, which neither Off nor On says.
      const own = edited.replace(
        'resources:\n',
        'stackConfig:\n  sleep:\n    awakeHours: { timezone: UTC, days: [monday], from: "08:00", to: "18:00" }\nresources:\n'
      );
      expect(sleepOf((await page.post('/api/config-text', { yaml: own })).state)).toBeUndefined();
      expect((await choose(page, 'on')).configEdit!.yaml).toBe(own);
    });

    it('is changed in place in TypeScript edited by hand', async () => {
      const page = await started(asleep(40));
      const { typescript } = (
        await page.until((state) => (state.composition!.configText as { typescript?: string }).typescript)
      ).composition!.configText as { typescript?: string };
      const edited = `// my notes\n${typescript}`;
      await page.post('/api/config-text', { typescript: edited });
      const on = await choose(page, 'on');
      expect(sleepOf(on)).toMatchObject({ chosen: 'on' });
      expect(on.configEdit!.yaml).toContain('whenIdle: true');
      expect((await choose(page, 'off')).configEdit!.typescript).toBe(edited);
    });
  });
});
