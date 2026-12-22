import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { findMostUsedAgent, mostUsedOf } from './recent-use';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60_000);
const homes: string[] = [];

/** A home with these session files, each last changed so many days ago. */
const homeWith = async ({
  claude = {},
  codex = {}
}: {
  claude?: Record<string, number>;
  codex?: Record<string, number>;
}) => {
  const root = await mkdtemp(join(tmpdir(), 'stp-recent-use-'));
  homes.push(root);
  const claudeDir = join(root, 'claude');
  const codexHome = join(root, 'codex');
  const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexHome };
  const files = [
    ...Object.entries(claude).map(([path, days]) => [join(claudeDir, 'projects', path), days] as const),
    ...Object.entries(codex).map(([path, days]) => [join(codexHome, 'sessions', path), days] as const)
  ];
  for (const [path, days] of files) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '');
    await utimes(path, daysAgo(days), daysAgo(days));
  }
  return env;
};

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

describe('the agent used most', () => {
  it('is the one with more sessions changed in the last 30 days, however old the folder they are in', async () => {
    const env = await homeWith({
      claude: { 'shop/a.jsonl': 1, 'shop/b.jsonl': 45, 'blog/c.jsonl': 60 },
      codex: { '2026/12/16/rollout-a.jsonl': 1, '2026/09/01/rollout-b.jsonl': 3 }
    });
    expect(await findMostUsedAgent({ env, now: NOW })).toBe('codex');
  });

  it('counts a session once: not its subagents, nor the other files beside it', async () => {
    const env = await homeWith({
      claude: {
        'shop/a.jsonl': 1,
        'shop/a/subagents/one.jsonl': 1,
        'shop/a/subagents/two.jsonl': 1,
        'shop/memory/notes.md': 1
      },
      codex: { '2026/12/16/rollout-a.jsonl': 1, '2026/12/16/rollout-b.jsonl': 1 }
    });
    expect(await findMostUsedAgent({ env, now: NOW })).toBe('codex');
  });

  it('is unknown without sessions and on a tie', async () => {
    expect(await findMostUsedAgent({ env: await homeWith({}), now: NOW })).toBeUndefined();
    const even = await homeWith({ claude: { 'shop/a.jsonl': 1 }, codex: { '2026/12/16/rollout-a.jsonl': 1 } });
    expect(await findMostUsedAgent({ env: even, now: NOW })).toBeUndefined();
  });

  it('is unknown when the limit is reached before a session was seen', async () => {
    const env = await homeWith({ claude: { 'shop/a.jsonl': 1 } });
    expect(await findMostUsedAgent({ env, now: NOW, maxEntries: 1 })).toBeUndefined();
  });

  it('is not decided against a count that was cut short', () => {
    expect(
      mostUsedOf([
        { agent: 'claude-code', sessions: 400, isWhole: false },
        { agent: 'codex', sessions: 12, isWhole: true }
      ])
    ).toBe('claude-code');
    expect(
      mostUsedOf([
        { agent: 'claude-code', sessions: 4, isWhole: false },
        { agent: 'codex', sessions: 12, isWhole: true }
      ])
    ).toBeUndefined();
  });
});
