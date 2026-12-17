import { PROJECT_FACTS_SCHEMA_VERSION } from '@stacktape/config-inference/facts';
import { describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CliError } from '@utils/errors';
import type { DetectedAgent } from './agent/detect';
import { agentOptions, canOpenBrowser, chooseAgent, isChosenByUse, runInit, type InitOutcome } from './run-init';
import type { WizardState } from './server/wizard-server';

const agent = (id: DetectedAgent['id'], executable = id): DetectedAgent => ({
  id,
  executable,
  version: '1.0.0',
  capabilities: {
    canDisableBuiltInTools: true,
    enforcesTurnLimit: true,
    acceptsSystemPrompt: true,
    emitsStructuredTranscript: true,
    isolatedMcpConfig: true
  }
});

describe('chooseAgent', () => {
  it('takes the best drivable agent, in detection order', () => {
    expect(chooseAgent([agent('claude-code'), agent('codex')])?.id).toBe('claude-code');
    expect(chooseAgent([agent('codex')])?.id).toBe('codex');
  });

  it('takes the agent used most on this computer, when it can be driven', () => {
    expect(chooseAgent([agent('claude-code'), agent('codex')], 'auto', 'codex')?.id).toBe('codex');
    // Its sessions are still there, but the agent is gone.
    expect(chooseAgent([agent('claude-code')], 'auto', 'codex')?.id).toBe('claude-code');
    expect(chooseAgent([agent('claude-code'), agent('codex')], 'claude-code', 'codex')?.id).toBe('claude-code');
  });

  it('says the count decided only when there was something to decide', () => {
    expect(isChosenByUse([agent('claude-code'), agent('codex')], 'auto', 'codex')).toBe(true);
    expect(isChosenByUse([agent('claude-code'), agent('codex')], 'auto', undefined)).toBe(false);
    expect(isChosenByUse([agent('claude-code'), agent('copilot')], 'auto', 'claude-code')).toBe(false);
    expect(isChosenByUse([agent('claude-code'), agent('codex')], 'codex', 'codex')).toBe(false);
  });

  it('does not pick an agent we cannot yet drive as a session', () => {
    // Copilot is detected so we can tell the user it exists, but choosing it because it happens to
    // be installed would be worse than not offering it.
    expect(chooseAgent([agent('copilot')])).toBeUndefined();
  });

  it('returns nothing when none are installed', () => {
    expect(chooseAgent([])).toBeUndefined();
  });

  it('honours an explicit request over the ranking', () => {
    expect(chooseAgent([agent('claude-code'), agent('codex')], 'codex')?.id).toBe('codex');
  });

  it('returns nothing when the requested agent is absent, rather than substituting', () => {
    // runInit turns this into an error. Quietly using a different agent, and charging someone's
    // subscription for it, is worse than stopping.
    expect(chooseAgent([agent('claude-code')], 'codex')).toBeUndefined();
  });

  it('returns nothing when the agent is declined', () => {
    expect(chooseAgent([agent('claude-code')], 'none')).toBeUndefined();
  });
});

describe('agentOptions', () => {
  it('offers the agents on this computer, then no agent, then the ones that are not installed', () => {
    const options = agentOptions([agent('codex'), agent('copilot')], agent('codex'));

    expect(options.map(({ id, recommended, installed }) => ({ id, recommended, installed }))).toEqual([
      { id: 'codex', recommended: true, installed: undefined },
      { id: 'none', recommended: undefined, installed: undefined },
      { id: 'claude-code', recommended: undefined, installed: false }
    ]);
    // Nothing can be started on an agent that is not there.
    expect(options.at(-1)?.models).toEqual([]);
  });

  it('puts the recommended agent first, and says when it is the one used most', () => {
    const available = [agent('claude-code'), agent('codex')];
    const [first, second] = agentOptions(available, agent('codex'), { isMostUsed: true });

    expect(first).toMatchObject({ id: 'codex', recommended: true, mostUsed: true });
    expect(second?.id).toBe('claude-code');
    expect(second?.mostUsed).toBeUndefined();
    expect(agentOptions(available, agent('claude-code'))[0]?.mostUsed).toBeUndefined();
  });

  it('recommends working without an agent when there is none', () => {
    expect(
      agentOptions([], undefined)
        .filter((option) => option.recommended)
        .map((option) => option.id)
    ).toEqual(['none']);
  });
});

describe('canOpenBrowser', () => {
  it('refuses in CI, where nobody is looking at a screen', () => {
    expect(canOpenBrowser({ CI: 'true' } as NodeJS.ProcessEnv)).toBe(false);
    expect(canOpenBrowser({ GITHUB_ACTIONS: 'true' } as NodeJS.ProcessEnv)).toBe(false);
  });

  it('allows a normal desktop session', () => {
    const env = (process.platform === 'linux' ? { DISPLAY: ':0' } : {}) as NodeJS.ProcessEnv;
    expect(canOpenBrowser(env)).toBe(true);
  });
});

it('the printed wizard address still starts, streams analysis and saves a project when the browser cannot open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stp-init-browser-refusal-'));
  let outcome: InitOutcome | undefined;
  const output: string[] = [];
  let sessions = 0;
  try {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'orders', scripts: { start: 'node index.js' } })
    );
    // `APP_PORT` rather than `PORT`: the agent runs only for an open question, and a port Stacktape sets is not one.
    await writeFile(join(root, 'index.js'), "const app = require('express')();\napp.listen(process.env.APP_PORT);\n");
    outcome = await runInit({
      repositoryRoot: root,
      projectName: 'orders',
      presentation: 'browser',
      codingAgent: 'claude-code',
      detect: async () => [agent('claude-code')],
      // The vendor is the external boundary. Scanning, mission, wizard HTTP and file writing remain real.
      runSession: async (_input, hooks) => {
        hooks.onEvent({ type: 'tool-call', name: 'read_file', summary: 'index.js' });
        hooks.onEvent({ type: 'text', text: 'UNTRUSTED_AGENT_PROSE' });
        sessions += 1;
        const usage = { inputTokens: 0, outputTokens: 0 };
        return sessions === 1
          ? { stopReason: 'error', usage, errorMessage: 'Credit balance is too low.' }
          : {
              stopReason: 'complete',
              usage,
              submission: {
                schemaVersion: PROJECT_FACTS_SCHEMA_VERSION,
                services: [],
                dependencies: [],
                migrations: [],
                unknowns: []
              }
            };
      },
      estimateCost: async () => undefined,
      openBrowser: async () => {
        throw new Error('No desktop browser is available.');
      },
      onOutput: (line) => output.push(line)
    });
    // Use the address available to the terminal user, rather than reaching around the presentation layer.
    const printedUrl = output.join('\n').match(/http:\/\/127\.0\.0\.1:\d+\/[^\s]*/)?.[0];
    expect(printedUrl).toBe(outcome.wizardUrl);
    expect(printedUrl).toBeDefined();
    const url = new URL(printedUrl!);
    const origin = url.origin;
    const handshake = await fetch(`${origin}/api/handshake?token=${url.hash.replace('#token=', '')}`, {
      method: 'POST',
      headers: { Origin: origin }
    });
    expect(handshake.status).toBe(200);
    const { csrfToken, state } = (await handshake.json()) as { csrfToken: string; state: WizardState };
    expect(state.phase).toBe('ready');
    const headers = {
      Origin: origin,
      Cookie: handshake.headers.get('set-cookie')!.split(';')[0]!,
      'Content-Type': 'application/json',
      'x-csrf-token': csrfToken
    };
    const analyze = async (): Promise<WizardState> => {
      const started = await fetch(`${origin}/api/start`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ agentId: 'claude-code', modelId: 'claude-opus-5-5' })
      });
      expect(started.status).toBe(200);
      let seen: WizardState = (await started.json()) as WizardState;
      const deadline = Date.now() + 5000;
      while (seen.phase === 'analysing' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        seen = (await (await fetch(`${origin}/api/state`, { headers })).json()) as WizardState;
      }
      return seen;
    };
    // An agent that could not run is never passed off as one that read the project.
    expect(await analyze()).toMatchObject({ phase: 'failed', error: 'Credit balance is too low.' });
    const reviewed = await analyze();
    expect(reviewed.phase).toBe('reviewing');
    expect(reviewed.timeline).toContainEqual({ kind: 'tool', label: 'read_file index.js' });
    expect(JSON.stringify(reviewed.timeline)).not.toContain('UNTRUSTED_AGENT_PROSE');
    // The page shows what is read; the terminal keeps the wizard's address on screen.
    expect(output.join('\n')).not.toContain('read_file index.js');
    expect(output).toContain("Couldn't open your browser. Open the link above.");
    const written = await fetch(`${origin}/api/write`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'yaml' })
    });
    expect(written.status).toBe(200);
    expect(output.at(-1)).toBe('Saved stacktape.yml.');
    expect(outcome.ending?.()).toMatchObject({ finished: true, stopsDeploy: false });
    expect(parseYaml(await readFile(join(root, 'stacktape.yml'), 'utf8'))).toMatchObject({
      resources: { orders: { type: 'web-service' } }
    });
  } finally {
    await outcome?.close?.();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it('goes on in an app folder at the same address, under new secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stp-init-folder-'));
  let outcome: InitOutcome | undefined;
  const output: string[] = [];
  try {
    await mkdir(join(root, 'shop'));
    await writeFile(join(root, 'shop', 'package.json'), JSON.stringify({ name: 'shop' }));
    outcome = await runInit({
      repositoryRoot: root,
      presentation: 'browser',
      detect: async () => [],
      estimateCost: async () => undefined,
      onOutput: (line) => output.push(line)
    });
    const origin = new URL(outcome.wizardUrl!).origin;
    const shake = async (hash: string) => {
      const response = await fetch(`${origin}/api/handshake?token=${hash.replace('#token=', '')}`, {
        method: 'POST',
        headers: { Origin: origin }
      });
      const { csrfToken, state } = (await response.json()) as {
        csrfToken: string;
        state: WizardState;
      };
      const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      return { state, headers: { Origin: origin, Cookie: cookie, 'x-csrf-token': csrfToken } };
    };
    const first = await shake(new URL(outcome.wizardUrl!).hash);
    expect(first.state.nearbyApps).toEqual(['shop']);
    const openFolder = (folder: string) =>
      fetch(`${origin}/api/open-folder`, {
        method: 'POST',
        headers: first.headers,
        body: JSON.stringify({ folder })
      });

    // Only what the CLI itself found here.
    expect((await openFolder('../..')).status).toBe(400);
    const opened = await openFolder('shop');
    expect(opened.status).toBe(200);
    const { hash } = (await opened.json()) as { hash: string };
    const second = await shake(hash);
    expect(second.state.repositoryPath).toBe(join(root, 'shop'));
    expect((await fetch(`${origin}/api/state`, { headers: second.headers })).status).toBe(200);
    expect((await fetch(`${origin}/api/state`, { headers: first.headers })).status).toBe(401);
    expect(output).toContain('\nSwitched to shop.');
    // One address, the one that is open.
    expect(output.join('\n').match(/http:\/\/127\.0\.0\.1:/g)).toHaveLength(1);
  } finally {
    await outcome?.close?.();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

describe('without a browser', () => {
  const runHeadless = async (files: Record<string, string>, options: Partial<Parameters<typeof runInit>[0]> = {}) => {
    const root = await mkdtemp(join(tmpdir(), 'stp-init-headless-'));
    const output: string[] = [];
    try {
      for (const [name, contents] of Object.entries(files)) {
        await mkdir(dirname(join(root, name)), { recursive: true });
        await writeFile(join(root, name), contents);
      }
      const outcome = await runInit({
        repositoryRoot: root,
        projectName: 'orders',
        presentation: 'terminal',
        codingAgent: 'none',
        estimateCost: async () => undefined,
        onOutput: (line) => output.push(line),
        ...options
      });
      return { outcome, output, files: (await readdir(root)).toSorted() };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const app = {
    'package.json': JSON.stringify({ name: 'orders', scripts: { start: 'node index.js' } }),
    'index.js': "const app = require('express')();\napp.listen(process.env.PORT);\n"
  };

  it('ends with the command that deploys the file it wrote, then that the deploy needs no Stacktape account', async () => {
    const { output, outcome } = await runHeadless(app);
    expect(output).toContain('Saved stacktape.yml. Nothing was deployed.');
    expect(output.at(-3)).toMatch(/stacktape deploy --stage dev$/);
    expect(outcome.nextSteps!.deployCommand).toEndWith(output.at(-3)!.trim());
    expect(output.at(-1)).toStartWith('Stacktape deploys to your own AWS account using AWS credentials alone');
  });

  it.each(['stacktape.yml', 'stacktape.js'])(
    'names the file beside an existing %s in that command',
    async (existing) => {
      const { output } = await runHeadless({ ...app, [existing]: '' });
      expect(output).toContain(`Saved stacktape.generated.yml without changing ${existing}. Nothing was deployed.`);
      expect(output.at(-3)).toMatch(/stacktape deploy --config stacktape.generated.yml --stage dev$/);
    }
  );

  it('writes nothing when there is nothing to deploy, and names the folders that look like apps', async () => {
    const { outcome, files } = await runHeadless({ 'README.md': '# notes', 'services/api/go.mod': 'module api' });
    expect(files).toEqual(['README.md', 'services']);
    expect(outcome.nothingToDeploy?.hints.join('\n')).toContain('init --project-directory services/api');
  });

  it('says how to go on when the requested agent is not installed', async () => {
    const failure = await runHeadless(app, { codingAgent: 'codex', detect: async () => [] }).catch((error) => error);
    expect(failure).toBeInstanceOf(CliError);
    expect(failure.message).toBe("Couldn't find Codex.");
  });
});
