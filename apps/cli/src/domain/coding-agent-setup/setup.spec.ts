import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProjectEntries, getCodingAgent } from './agents';
import { resolveServerCommand } from './server-command';
import { removeCodingAgents } from './setup';

// Every agent location is derived from these at call time, so a temporary home isolates the real one.
const ISOLATED_VARIABLES = ['USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'COPILOT_HOME'];
let home: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'stacktape-agent-home-'));
  saved = Object.fromEntries(ISOLATED_VARIABLES.map((name) => [name, process.env[name]]));
  for (const name of ISOLATED_VARIABLES) delete process.env[name];
  process.env.USERPROFILE = home;
});

afterEach(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(home, { recursive: true, force: true });
});

describe('removing Stacktape from an agent whose config cannot be read', () => {
  test('reports the failure and leaves the file alone', async () => {
    const original = '{ "mcpServers": { "stacktape": { "command": "stacktape" } }, oops }';
    await mkdir(join(home, '.cursor'), { recursive: true });
    await writeFile(join(home, '.cursor', 'mcp.json'), original);

    const result = await removeCodingAgents({ agents: [getCodingAgent('cursor')], cwd: home });

    expect(result.agents).toMatchObject([{ agent: 'cursor', ok: false }]);
    expect(await readFile(join(home, '.cursor', 'mcp.json'), 'utf-8')).toBe(original);
  });
});

describe('agents that merge several user config files', () => {
  test('updates and removes the OpenCode entry in every global file, so no older one stays active', async () => {
    const directory = join(home, '.config', 'opencode');
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'opencode.json'),
      JSON.stringify({ mcp: { stacktape: { type: 'local', command: ['old'] } } })
    );
    await writeFile(join(directory, 'opencode.jsonc'), '{ // mine\n  "theme": "dark"\n}\n');
    const opencode = getCodingAgent('opencode');

    await opencode.install({ command: 'stacktape', args: ['mcp'] });
    expect(JSON.parse(await readFile(join(directory, 'opencode.json'), 'utf-8')).mcp.stacktape.command).toEqual([
      'stacktape',
      'mcp'
    ]);
    expect(await readFile(join(directory, 'opencode.jsonc'), 'utf-8')).not.toContain('stacktape');

    const result = await removeCodingAgents({ agents: [opencode], cwd: home });
    expect(result.agents).toMatchObject([{ agent: 'opencode', ok: true, server: { change: 'removed' } }]);
    expect(await opencode.isConfigured()).toBe(false);
  });
});

describe('removing Stacktape from Codex when the codex command fails', () => {
  test.skipIf(process.platform === 'win32')('reports the failure instead of "not set up"', async () => {
    const tools = join(home, 'tools');
    await mkdir(tools, { recursive: true });
    await writeFile(
      join(tools, 'codex'),
      '#!/bin/sh\necho "Error: failed to load bootstrap configuration" >&2\nexit 1\n',
      {
        mode: 0o755
      }
    );
    const savedPath = process.env.PATH;
    process.env.PATH = tools;
    try {
      const result = await removeCodingAgents({ agents: [getCodingAgent('codex')], cwd: home });
      expect(result.agents).toMatchObject([{ agent: 'codex', ok: false, error: expect.stringContaining('bootstrap') }]);
    } finally {
      process.env.PATH = savedPath;
    }
  });
});

describe('entries that override the user-level one', () => {
  test('attributes a project .mcp.json to every agent that reads it', async () => {
    const project = join(home, 'project');
    await mkdir(join(project, '.github'), { recursive: true });
    await writeFile(
      join(project, '.mcp.json'),
      JSON.stringify({ mcpServers: { stacktape: { command: 'stacktape' } } })
    );
    await writeFile(join(project, '.github', 'mcp.json'), JSON.stringify({ mcpServers: { other: {} } }));

    const entries = await findProjectEntries(project);

    expect(entries.map((entry) => entry.agent.id).sort()).toEqual(['claude-code', 'copilot', 'vscode']);
    expect(entries.every((entry) => entry.shared && entry.location === join(project, '.mcp.json'))).toBe(true);
  });

  test("finds Copilot's top-level entry in a parent folder up to the repository root", async () => {
    const repository = join(home, 'repo');
    await mkdir(join(repository, '.git'), { recursive: true });
    await mkdir(join(repository, '.github'), { recursive: true });
    await mkdir(join(repository, 'packages', 'api'), { recursive: true });
    await writeFile(join(repository, '.github', 'mcp.json'), JSON.stringify({ stacktape: { command: 'stacktape' } }));

    expect(await findProjectEntries(join(repository, 'packages', 'api'))).toMatchObject([
      { agent: { id: 'copilot' }, location: join(repository, '.github', 'mcp.json') }
    ]);
  });

  test("reports Claude Code's local-scope entry for this folder", async () => {
    const project = join(home, 'project');
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({ projects: { [project]: { mcpServers: { stacktape: { command: 'old-stacktape' } } } } })
    );

    expect(await findProjectEntries(project)).toMatchObject([
      { agent: { id: 'claude-code' }, shared: false, removeCommand: 'claude mcp remove --scope local stacktape' }
    ]);
    expect(await findProjectEntries(join(home, 'other'))).toEqual([]);
  });
});

describe('the command written into agent configs', () => {
  test('survives upgrades and agents started without the shell PATH', () => {
    const installScriptDirectory = join(home, '.stacktape', 'bin');
    const installed = join(installScriptDirectory, process.platform === 'win32' ? 'stacktape.exe' : 'stacktape');
    const npmGlobal = join(home, 'npm', 'bin', 'stacktape');
    const npxBinary = join(home, '.npm', '_npx', 'abc', 'node_modules', 'stacktape', 'bin', 'stacktape');
    const pythonReleasesDirectory = join(home, '.stacktape', 'pypi');
    const pythonBinary = join(pythonReleasesDirectory, '4.2.0', 'linux-x64', 'stacktape');
    const fromNpm = { execPath: npxBinary, startedByNpmPackage: true };
    const npxEntry = { command: 'npx', args: ['-y', 'stacktape', 'mcp'], mayDownload: true };
    const downloaded = join(home, 'Downloads', 'stacktape');

    for (const [name, input, expected] of [
      // GUI agents launched from the Dock or Start menu often lack the shell PATH: use the stable install path.
      ['install script on PATH', { onPath: { stacktape: installed }, execPath: installed }, { command: installed }],
      ['install script, not on PATH', { execPath: installed }, { command: installed }],
      // A package-manager install moves on upgrade, while its PATH entry stays.
      ['npm global on PATH', { onPath: { stacktape: npmGlobal }, execPath: downloaded }, { command: 'stacktape' }],
      // `npx`, `bunx`, `pnpm dlx` and `yarn dlx` keep the package in a cache that agents do not have on PATH.
      ['npm package, run once', { ...fromNpm, onPath: { npx: '/usr/bin/npx' } }, npxEntry],
      [
        'npm package, run once on Windows',
        { ...fromNpm, platform: 'win32', onPath: { npx: 'npx.cmd' } },
        { command: 'cmd', args: ['/c', 'npx', '-y', 'stacktape', 'mcp'], mayDownload: true }
      ],
      [
        'npm package, run once with only Bun',
        { ...fromNpm, onPath: { bunx: '/home/me/.bun/bin/bunx' } },
        { command: 'bunx', args: ['stacktape', 'mcp'], mayDownload: true }
      ],
      [
        'npm package, run once and also installed',
        { ...fromNpm, onPath: { stacktape: npmGlobal, npx: '/usr/bin/npx' } },
        { command: 'stacktape' }
      ],
      [
        'uvx',
        { execPath: pythonBinary, onPath: { uvx: '/home/me/.local/bin/uvx' } },
        { command: 'uvx', args: ['stacktape', 'mcp'], mayDownload: true }
      ],
      [
        'PyPI package in a project environment, no uv',
        { execPath: pythonBinary },
        { command: pythonBinary, caveat: expect.stringContaining('moves') }
      ],
      ['binary off PATH', { execPath: downloaded }, { command: downloaded, caveat: expect.stringContaining('moves') }],
      [
        'source run',
        { execPath: process.execPath },
        { command: 'stacktape', caveat: expect.stringContaining('source') }
      ]
    ] as Array<
      [
        string,
        Parameters<typeof resolveServerCommand>[0] & { onPath?: Record<string, string> },
        { command: string; args?: string[]; caveat?: string; mayDownload?: true }
      ]
    >) {
      const { onPath = {}, ...run } = input;
      const resolved = resolveServerCommand({
        installScriptDirectory,
        pythonReleasesDirectory,
        startedByNpmPackage: false,
        findExecutable: (command) => onPath[command],
        ...run
      });
      expect(resolved, name).toEqual({ args: ['mcp'], ...expected });
    }

    expect(() =>
      resolveServerCommand({
        ...fromNpm,
        installScriptDirectory,
        pythonReleasesDirectory,
        findExecutable: () => undefined
      })
    ).toThrow('temporary folder');
  });

  test.skipIf(process.platform === 'win32')('ignores a stacktape that only a package runner put on PATH', async () => {
    const temporary = [
      join(home, '.npm', '_npx', 'abc', 'node_modules', '.bin'),
      join(home, 'tmp', 'xfs-3809d583'),
      join(home, '.cache', 'uv', 'archive-v0', 'abc', 'bin')
    ];
    const permanent = [join(home, '.config', 'yarn', 'global', 'node_modules', '.bin'), join(home, 'npm', 'bin')];
    for (const folder of [...temporary, ...permanent]) {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'stacktape'), '#!/bin/sh\n', { mode: 0o755 });
    }
    await writeFile(join(temporary[2], '..', 'pyvenv.cfg'), '');
    const run = { execPath: join(home, 'Downloads', 'stacktape'), startedByNpmPackage: false };

    const savedPath = process.env.PATH;
    try {
      process.env.PATH = temporary.join(':');
      expect(resolveServerCommand(run).command).toBe(run.execPath);
      for (const folder of permanent) {
        process.env.PATH = [...temporary, folder].join(':');
        expect(resolveServerCommand(run), folder).toEqual({ command: 'stacktape', args: ['mcp'] });
      }
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
