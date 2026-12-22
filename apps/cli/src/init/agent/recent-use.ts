/**
 * Which coding agent someone uses most on this machine: the wizard starts on that one.
 *
 * Judged by how many session files each agent touched in the last 30 days. Only file names and modification times are
 * looked at. **A session file is never opened**, and the counts stay in this process: the page hears which agent it is,
 * telemetry hears nothing.
 *
 * It must never cost the start anything: it looks at a few thousand entries at most, gives up after a third of a
 * second, and whatever goes wrong means "unknown". An unknown answer changes nothing about which agent is offered.
 */

import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

type CountedAgent = 'claude-code' | 'codex';

/** `isWhole`: everything was counted. Otherwise there are at least this many. */
export type SessionCount = { agent: CountedAgent; sessions: number; isWhole: boolean };

const RECENT_MS = 30 * 24 * 60 * 60_000;
const MAX_ENTRIES = 4_000;
const MAX_MS = 300;
/** Files whose times are asked for at once. */
const BATCH = 64;

/** Where each agent keeps its sessions, and how many folders down the session files are. */
const sessionFolders = (env: NodeJS.ProcessEnv): Record<CountedAgent, { folder: string; depth: number }> => ({
  // projects/<project>/<session>.jsonl. Deeper files belong to the subagents of a session that is counted already.
  'claude-code': { folder: join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'), depth: 1 },
  // sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl
  codex: { folder: join(env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'), depth: 3 }
});

const countSessions = async (
  agent: CountedAgent,
  { folder, depth }: { folder: string; depth: number },
  { since, isOver, maxEntries }: { since: number; isOver: () => boolean; maxEntries: number }
): Promise<SessionCount> => {
  let entries = 0;
  let sessions = 0;
  let isWhole = true;
  const isSpent = () => {
    if (entries < maxEntries && !isOver()) return false;
    isWhole = false;
    return true;
  };
  const visit = async (directory: string, left: number): Promise<void> => {
    if (isSpent()) return;
    // A folder that is not there, or cannot be read, holds no sessions we know of.
    const listed = await readdir(directory, { withFileTypes: true }).catch((): Dirent[] => []);
    if (left === 0) {
      const sessionFiles = listed.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'));
      for (let from = 0; from < sessionFiles.length && !isSpent(); from += BATCH) {
        const batch = sessionFiles.slice(from, from + BATCH);
        entries += batch.length;
        const times = await Promise.all(
          batch.map((file) =>
            stat(join(directory, file.name)).then(
              ({ mtimeMs }) => mtimeMs,
              () => 0
            )
          )
        );
        sessions += times.filter((time) => time >= since).length;
      }
      return;
    }
    // Newest first where folders are named by date, so a count that is cut short has the recent ones.
    const folders = listed.filter((entry) => entry.isDirectory()).toSorted((a, b) => (a.name < b.name ? 1 : -1));
    for (const child of folders) {
      if (isSpent()) return;
      entries += 1;
      await visit(join(directory, child.name), left - 1);
    }
  };
  await visit(folder, depth);
  return { agent, sessions, isWhole };
};

/**
 * The agent with more sessions than every other one. Undefined without any, on a tie, and when a count that was cut
 * short could have come out on top.
 */
export const mostUsedOf = (counts: readonly SessionCount[]): CountedAgent | undefined =>
  counts.find(
    (candidate) =>
      candidate.sessions > 0 &&
      counts.every((other) => other.agent === candidate.agent || (other.isWhole && other.sessions < candidate.sessions))
  )?.agent;

/** The agent used most on this machine in the last 30 days, or undefined when that cannot be said quickly. */
export const findMostUsedAgent = async ({
  env = process.env,
  now = Date.now(),
  maxEntries = MAX_ENTRIES,
  maxMs = MAX_MS
}: {
  env?: NodeJS.ProcessEnv;
  now?: number;
  maxEntries?: number;
  maxMs?: number;
} = {}): Promise<CountedAgent | undefined> => {
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A home folder on a slow network drive can hold one call far longer than the limit between calls.
  const timeLimit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      isOver = true;
      resolve(undefined);
    }, maxMs);
  });
  const folders = sessionFolders(env);
  const limits = { since: now - RECENT_MS, isOver: () => isOver, maxEntries };
  const counting = Promise.all([
    countSessions('claude-code', folders['claude-code'], limits),
    countSessions('codex', folders.codex, limits)
  ])
    .then(mostUsedOf)
    .catch(() => undefined);
  try {
    return await Promise.race([counting, timeLimit]);
  } finally {
    clearTimeout(timer);
  }
};
