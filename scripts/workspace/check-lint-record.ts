// Part of `pnpm check:static`. Fails when, compared with origin/main, a rule has more recorded lint problems in
// eslint-suppressions.json, or the code has more comments that switch a check off: lint disable comments and
// TypeScript's ignore and expect-error directives. It checks the public repository and, when it is mounted, the
// private Console, each against its own origin/main. Fixing problems and pruning the record is how both numbers go
// down; see docs/development.md#lint.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleIsMounted } from './lint.ts';
import { type LintRecord, parseRecord, readRecord, recordFileName, ruleTotals } from './lint-record.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const baseRef = 'origin/main';

// Written in pieces so that this file does not count itself.
const suppressionComment = [
  ...['eslint', 'oxlint'].map((tool) => `${tool}-disable`),
  ...['ignore', 'expect-error', 'nocheck'].map((directive) => `@ts-${directive}`)
].join('|');
const codeFiles = ['*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.mts', '*.cts', '*.astro'];
const notLinted = [':!apps/cli/starter-projects/**', ':!**/generated/**', ':!**/@generated/**'];

const git = (cwd: string, args: string[]) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });

/** Lines with a suppression comment in the working tree, or in `ref` when one is given. */
export const countSuppressionComments = (cwd: string, ref?: string) => {
  const result = git(cwd, ['grep', '-cE', suppressionComment, ...(ref ? [ref] : []), '--', ...codeFiles, ...notLinted]);
  // git grep exits with 1 when nothing matches.
  if (result.status !== 0 && result.status !== 1) throw new Error(`git grep failed in ${cwd}: ${result.stderr}`);
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .reduce((total, line) => total + Number(line.slice(line.lastIndexOf(':') + 1)), 0);
};

/** The rules whose recorded count is higher than in the base record. */
export const recordGrowth = (current: LintRecord, base: LintRecord) => {
  const baseTotals = ruleTotals(base);
  return [...ruleTotals(current)]
    .filter(([rule, count]) => count > (baseTotals.get(rule) ?? 0))
    .map(([rule, count]) => ({ rule, base: baseTotals.get(rule) ?? 0, current: count }));
};

const ensureBaseRef = (cwd: string) => {
  if (git(cwd, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).status === 0) return;
  // CI checks out a single commit without remote branches.
  const fetched = git(cwd, ['fetch', '--quiet', '--depth=1', 'origin', `+refs/heads/main:refs/remotes/${baseRef}`]);
  if (fetched.status !== 0) throw new Error(`${cwd} has no ${baseRef}, and fetching it failed: ${fetched.stderr}`);
};

const checkRepository = (name: string, cwd: string) => {
  ensureBaseRef(cwd);
  const problems: string[] = [];
  const baseText = git(cwd, ['show', `${baseRef}:${recordFileName}`]);
  // Before the record existed on main there is nothing to compare with.
  if (baseText.status === 0) {
    const growth = recordGrowth(readRecord(path.join(cwd, recordFileName)), parseRecord(baseText.stdout));
    for (const { rule, base, current } of growth)
      problems.push(`${recordFileName} records ${current} problems of ${rule}, ${baseRef} ${base}.`);
  }
  const comments = countSuppressionComments(cwd);
  const baseComments = countSuppressionComments(cwd, baseRef);
  if (comments > baseComments)
    problems.push(`The code has ${comments} comments that switch a check off, ${baseRef} ${baseComments}.`);
  return problems.map((problem) => `${name}: ${problem}`);
};

const main = () => {
  const problems = checkRepository('public repository', root);
  if (consoleIsMounted()) problems.push(...checkRepository('apps/console', path.join(root, 'apps', 'console')));
  if (problems.length === 0) return;
  process.stderr.write(
    `${problems.join('\n')}\nNew code must pass the lint rules and the type check without being recorded or switched off. ` +
      'Fix the problem instead; docs/development.md#lint explains the record.\n'
  );
  process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
