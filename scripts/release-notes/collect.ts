import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Collects what changed between two releases as the input for release-notes research (docs/release-notes.md):
 * the merged pull requests of this repository with their release-note lines, the Console commits between the two
 * recorded submodule pointers, and the docs pages that were added, changed or removed.
 */

export type Change = { date: string; pullRequest: number | undefined; sha: string; subject: string };

const run = (command: string, args: readonly string[], cwd: string): string => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr.trim() || 'unknown error'}`);
  }
  return result.stdout.trim();
};

export const parseChanges = (log: string): Change[] =>
  log
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const [sha = '', date = '', ...rest] = line.split('\t');
      const subject = rest.join('\t');
      const pullRequest = /\(#(\d+)\)$/.exec(subject)?.[1];
      return { date, pullRequest: pullRequest ? Number(pullRequest) : undefined, sha, subject };
    });

/** The text under the pull request template's "Release note" heading, or undefined when it is missing or `none`. */
export const parseReleaseNote = (body: string): string | undefined => {
  const lines = body.replaceAll(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,6}\s*release note\s*$/i.test(line.trim()));
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6}\s/.test(line));
  const note = (end === -1 ? rest : rest.slice(0, end)).join(' ').replaceAll(/\s+/g, ' ').trim();
  return note.length === 0 || /^none\.?$/i.test(note) ? undefined : note;
};

const logFormat = '--format=%H%x09%ad%x09%s';

const collectReleaseNotes = (root: string, changes: readonly Change[]): Map<number, string> => {
  const notes = new Map<number, string>();
  const oldest = changes.at(-1)?.date;
  if (!oldest) return notes;
  let listed: { body: string; number: number }[];
  try {
    listed = JSON.parse(
      run(
        'gh',
        [
          'pr',
          'list',
          '--state',
          'merged',
          '--search',
          `merged:>=${oldest}`,
          '--limit',
          '2000',
          '--json',
          'number,body'
        ],
        root
      )
    );
  } catch (error) {
    console.error(`Release-note lines were not read: ${error instanceof Error ? error.message : String(error)}`);
    return notes;
  }
  const wanted = new Set(changes.map((change) => change.pullRequest));
  for (const { body, number } of listed) {
    const note = wanted.has(number) ? parseReleaseNote(body) : undefined;
    if (note) notes.set(number, note);
  }
  return notes;
};

const consolePointer = (root: string, ref: string): string | undefined =>
  /^160000 commit ([0-9a-f]{40})/.exec(run('git', ['ls-tree', ref, 'apps/console'], root))?.[1];

const consoleSection = (root: string, from: string, to: string): string => {
  const [before, after] = [consolePointer(root, from), consolePointer(root, to)];
  if (!before || !after) return 'No Console pointer is recorded at one of the two revisions.';
  if (before === after) return 'The Console pointer did not move.';
  const consoleRoot = path.join(root, 'apps', 'console');
  if (!existsSync(path.join(consoleRoot, '.git'))) {
    return `The Console moved from ${before.slice(0, 9)} to ${after.slice(0, 9)}, but apps/console is not initialized. Run: git submodule update --init apps/console`;
  }
  const log = run('git', ['log', '--first-parent', '--date=short', logFormat, `${before}..${after}`], consoleRoot);
  const lines = parseChanges(log).map((change) => `- ${change.date} ${change.subject} (${change.sha.slice(0, 9)})`);
  return [`From ${before.slice(0, 9)} to ${after.slice(0, 9)}: ${lines.length} commits.`, '', ...lines].join('\n');
};

const main = (): void => {
  const [from, to, ...rest] = process.argv.slice(2);
  if (!from || !to) {
    throw new Error('Usage: pnpm release-notes:collect <previous-version-or-ref> <version-or-ref> [--out <file>]');
  }
  const root = run('git', ['rev-parse', '--show-toplevel'], process.cwd());
  const outFlag = rest.indexOf('--out');
  const outFile =
    outFlag === -1
      ? path.join(root, '.stacktape', 'release-notes', to.replaceAll('/', '-'), 'input.md')
      : path.resolve(rest[outFlag + 1] ?? '');

  const range = `${from}..${to}`;
  const changes = parseChanges(run('git', ['log', '--first-parent', '--date=short', logFormat, range], root));
  const notes = collectReleaseNotes(root, changes);
  const docs = run('git', ['diff', '--name-status', range, '--', 'apps/docs/content', ':!apps/docs/content/v3'], root);

  const changeLines = changes.map((change) => {
    const note = change.pullRequest === undefined ? undefined : notes.get(change.pullRequest);
    return `- ${change.date} ${change.subject}${note ? `\n  - Release note: ${note}` : ''}`;
  });
  const output = [
    `# Changes from ${from} to ${to}`,
    '',
    `Collected from ${run('git', ['rev-parse', '--short', to], root)}. ${changes.length} changes on the main line, ${notes.size} with a release-note line.`,
    '',
    '## Public repository',
    '',
    ...changeLines,
    '',
    '## Console',
    '',
    consoleSection(root, from, to),
    '',
    '## Docs pages added (A), modified (M), deleted (D) or renamed (R)',
    '',
    docs.length > 0 ? docs : 'None.',
    ''
  ].join('\n');

  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, output);
  process.stdout.write(`Wrote ${outFile}\n`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
