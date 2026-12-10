import { afterEach, describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMcpServer, serveStacktapeMcp } from './index';
import type { RunStacktapeResult } from './cli-jsonl-runner';
import { toToolText } from './tool-output';

// Drives the exact stdio serving path `stacktape mcp` uses, with each protocol era a real client can negotiate.
// Most clients (Codex, Cursor, VS Code, Windsurf, Claude Code without feature flags) still speak a 2025-era revision.

const openConnections: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(openConnections.splice(0).map((close) => close().catch(() => {})));
});

const successfulRun = (cwd: string): RunStacktapeResult => ({
  ok: true,
  code: 'OK',
  message: 'Executed by test runner.',
  data: { executed: true },
  events: [],
  logEvents: [],
  outputEvents: [],
  resolvedContext: { cwd }
});

const connect = async ({
  protocolVersion,
  capabilities,
  onRun = () => {},
  runDevAction
}: {
  protocolVersion: string;
  capabilities: ConstructorParameters<typeof Client>[1] extends infer Options
    ? Options extends { capabilities?: infer C }
      ? C
      : never
    : never;
  onRun?: (command: string) => void;
  runDevAction?: NonNullable<Parameters<typeof createMcpServer>[1]>['runDevAction'];
}) => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStacktapeMcp(
    () =>
      createMcpServer(
        async () => {
          throw new Error('Docs index should not be loaded in this test.');
        },
        {
          runCli: async ({ command, cwd }) => {
            onRun(command);
            return successfulRun(cwd || process.cwd());
          },
          runDevAction
        }
      ),
    serverTransport
  );
  const client = new Client(
    { name: `stacktape-${protocolVersion}-test`, version: '1.0.0' },
    {
      supportedProtocolVersions: [protocolVersion],
      versionNegotiation: { mode: protocolVersion.startsWith('2025') ? 'legacy' : { pin: protocolVersion } },
      capabilities
    }
  );
  await client.connect(clientTransport);
  openConnections.push(async () => {
    await client.close();
    await handle.close();
  });
  return client;
};

const readEnvelope = (result: { structuredContent?: unknown }) =>
  result.structuredContent as { ok: boolean; code: string };

const deleteCall = {
  name: 'stacktape_cli',
  arguments: { action: 'run', command: 'delete', args: { stage: 'dev', region: 'us-east-1' }, confirm: true }
};

describe('stacktape mcp over stdio', () => {
  // The compiled scenario connects 2025-11-25 and 2026-07-28 clients to the shipped binary.
  for (const protocolVersion of ['2025-06-18', '2025-03-26']) {
    test(`a ${protocolVersion} client connects on its own version and sees every tool`, async () => {
      const client = await connect({ protocolVersion, capabilities: {} });

      expect(client.getNegotiatedProtocolVersion()).toBe(protocolVersion);
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        'stacktape_cli',
        'stacktape_dev',
        'stacktape_docs',
        'stacktape_incident',
        'stacktape_project',
        'stacktape_sign_in'
      ]);
    });
  }

  test('a client sees typed stacktape_dev arguments and its typed values reach the dev tool', async () => {
    const received: unknown[] = [];
    const client = await connect({
      protocolVersion: '2025-06-18',
      capabilities: {},
      runDevAction: async ({ action, args }) => {
        received.push({ action, args });
        return toToolText({ ok: true, code: 'OK', message: 'ok' });
      }
    });
    const devTool = (await client.listTools()).tools.find(({ name }) => name === 'stacktape_dev')!;
    const schema = devTool.inputSchema as unknown as {
      properties: {
        action: { enum: string[] };
        args: { properties: Record<string, { type?: string; description?: string }> };
      };
    };
    expect(schema.properties.action.enum).toEqual(
      expect.arrayContaining(['query', 'tables', 'env', 'aws', 'reset_db', 'seed'])
    );
    const args = schema.properties.args.properties;
    for (const name of ['stage', 'region', 'awsAccount', 'cwd', 'resource', 'sql', 'script']) {
      expect(args[name]).toMatchObject({ type: 'string' });
    }
    for (const name of ['freshDb', 'watch', 'confirm', 'takeOver'])
      expect(args[name]).toMatchObject({ type: 'boolean' });
    for (const name of Object.keys(args)) expect(args[name].description, name).toBeTruthy();

    await client.callTool({
      name: 'stacktape_dev',
      arguments: { action: 'reset_db', args: { resource: 'db', confirm: true, keepTables: ['settings'] } }
    });
    const rejected = await client.callTool({
      name: 'stacktape_dev',
      arguments: { action: 'reset_db', args: { confirm: 'yes' } }
    });
    expect(rejected.isError).toBeTrue();
    expect(received).toEqual([
      { action: 'reset_db', args: { resource: 'db', confirm: true, keepTables: ['settings'] } }
    ]);
  });

  // Dev sessions in the client's workspace folders count as the server's own, so a call without a devSessionId may pick
  // them. Only a 2025-era client can be asked for its roots. A root URI names an absolute path of the host, such as
  // `file:///C:/work/shop` on Windows.
  const rootUris = ['/work/shop', '/work/shop-wt2'].map((path) => pathToFileURL(resolve(path)).href);
  for (const { protocolVersion, expected } of [
    {
      protocolVersion: '2025-06-18',
      expected: rootUris.map((uri) => fileURLToPath(uri))
    },
    { protocolVersion: '2026-07-28', expected: [] }
  ]) {
    test(`stacktape_dev learns the roots of a ${protocolVersion} client`, async () => {
      const seen: string[][] = [];
      const client = await connect({
        protocolVersion,
        capabilities: { roots: {} },
        runDevAction: async ({ getProjectRoots }) => {
          seen.push((await getProjectRoots?.()) ?? []);
          return toToolText({ ok: true, code: 'OK', message: 'ok' });
        }
      });
      if (protocolVersion.startsWith('2025')) {
        client.setRequestHandler('roots/list', async () => ({
          roots: [{ uri: rootUris[0]!, name: 'shop' }, { uri: rootUris[1]! }]
        }));
      }
      await client.callTool({ name: 'stacktape_dev', arguments: { action: 'status' } });
      expect(seen).toEqual([expected]);
    });
  }

  test('a 2025-era client confirms a destructive command through its own elicitation form', async () => {
    const runs: string[] = [];
    const prompts: string[] = [];
    const client = await connect({
      protocolVersion: '2025-06-18',
      // 2025-06-18 has no form/url split: `elicitation: {}` means form elicitation.
      capabilities: { elicitation: {} },
      onRun: (command) => runs.push(command)
    });
    client.setRequestHandler('elicitation/create', async (request) => {
      prompts.push(String(request.params.message));
      return { action: 'accept', content: { confirm: true } };
    });

    expect(readEnvelope(await client.callTool(deleteCall))).toMatchObject({ ok: true, code: 'OK' });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('delete');
    // The person confirming sees which project the command runs in, not only the stage and region.
    expect(prompts[0]).toContain(`Project folder: ${process.cwd()}`);
    expect(runs).toEqual(['delete']);
  });

  test('a 2025-era client that declines the form does not run the command', async () => {
    const runs: string[] = [];
    const client = await connect({
      protocolVersion: '2025-11-25',
      capabilities: { elicitation: { form: {} } },
      onRun: (command) => runs.push(command)
    });
    client.setRequestHandler('elicitation/create', async () => ({ action: 'decline' }));

    expect(readEnvelope(await client.callTool(deleteCall))).toMatchObject({
      ok: false,
      code: 'USER_CONFIRMATION_DECLINED'
    });
    expect(runs).toEqual([]);
  });

  test('a 2025-era client without elicitation gets a refusal, never an unconfirmed run', async () => {
    const runs: string[] = [];
    const client = await connect({
      protocolVersion: '2025-11-25',
      capabilities: {},
      onRun: (command) => runs.push(command)
    });

    expect(readEnvelope(await client.callTool(deleteCall))).toMatchObject({
      ok: false,
      code: 'USER_CONFIRMATION_REQUIRED'
    });
    expect(runs).toEqual([]);
  });

  test('a 2025-era client with URL-only elicitation gets a refusal', async () => {
    const runs: string[] = [];
    const client = await connect({
      protocolVersion: '2025-11-25',
      capabilities: { elicitation: { url: {} } },
      onRun: (command) => runs.push(command)
    });

    expect(readEnvelope(await client.callTool(deleteCall))).toMatchObject({
      ok: false,
      code: 'USER_CONFIRMATION_REQUIRED'
    });
    expect(runs).toEqual([]);
  });
});
