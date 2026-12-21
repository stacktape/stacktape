// Part of `pnpm check:static`. Fails when, compared with origin/main, a rule has more recorded lint problems in
// eslint-suppressions.json, or the code has more comments that switch a check off: lint disable comments, rules
// configured in a comment, and TypeScript's ignore and expect-error directives. It checks the public repository and,
// when it is mounted, the private Console, each against its own origin/main. Fixing problems and pruning the record
// is how both numbers go down; see docs/development.md#lint.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleIsMounted } from './lint-type-inputs.ts';
import { type LintRecord, parseRecord, readRecord, recordFileName, ruleTotals } from './lint-record.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const baseRef = 'origin/main';

// A comment switches a check off with a lint disable directive, TypeScript's ignore, expect-error and nocheck
// directives, or a rule configured in the code: a block comment that starts with the word eslint, after any spaces or
// line breaks, followed by rules and their levels. Bun accepts no other form of it, and any such comment counts,
// whatever level it sets. The patterns are written in pieces so that this file does not count itself.
const suppressionPattern = new RegExp(
  [`(?:eslint|oxlint)-${'disable'}`, `@ts-(?:ignore|expect-error|nocheck)`, String.raw`/\*\s*eslint\s`].join('|'),
  'g'
);
// Every file with one of these words; the pattern above then decides, also across line breaks.
const candidatePattern = ['eslint', 'oxlint', '@ts-'].join('|');
const codeFiles = ['*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.mts', '*.cts', '*.astro'];
const notLinted = [':!apps/cli/starter-projects/**', ':!**/generated/**', ':!**/@generated/**'];

const git = (cwd: string, args: string[], input?: string) =>
  spawnSync('git', args, { cwd, input, maxBuffer: 1 << 30, windowsHide: true });

/** The comments in a file's text that switch a check off. */
export const countSuppressions = (text: string) => text.match(suppressionPattern)?.length ?? 0;

/** Comments that switch a check off in the tracked files of the working tree, or of `ref` when one is given. */
export const countSuppressionComments = (cwd: string, ref?: string) => {
  const result = git(cwd, ['grep', '-lzE', candidatePattern, ...(ref ? [ref] : []), '--', ...codeFiles, ...notLinted]);
  // git grep exits with 1 when nothing matches.
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`git grep failed in ${cwd}: ${result.stderr.toString()}`);
  const files = result.stdout.toString().split('\0').filter(Boolean);
  if (!ref)
    return files.reduce((total, file) => total + countSuppressions(readFileSync(path.join(cwd, file), 'utf8')), 0);
  // git grep names each file `<ref>:<path>`, which is how git cat-file reads it from the ref.
  const batch = git(cwd, ['cat-file', '--batch'], `${files.join('\n')}\n`);
  if (batch.status !== 0) throw new Error(`git cat-file failed in ${cwd}: ${batch.stderr.toString()}`);
  let total = 0;
  for (let offset = 0; offset < batch.stdout.length;) {
    const headerEnd = batch.stdout.indexOf(10, offset);
    const size = Number(batch.stdout.subarray(offset, headerEnd).toString().split(' ')[2]);
    total += countSuppressions(batch.stdout.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8'));
    offset = headerEnd + 1 + size + 1;
  }
  return total;
};

/** The rules whose recorded count is higher than in the base record. */
export const recordGrowth = (current: LintRecord, base: LintRecord) => {
  const baseTotals = ruleTotals(base);
  return [...ruleTotals(current)]
    .filter(([rule, count]) => count > (baseTotals.get(rule) ?? 0))
    .map(([rule, count]) => ({ rule, base: baseTotals.get(rule) ?? 0, current: count }));
};

// A change to the compiler settings changes what type-aware rules can see, without any new code: with strict null
// checks on in the CLI they find problems in existing code that they could not find before. Such a change lists here
// the totals its record may reach. An entry applies only while origin/main still has the `from` total, so it stops
// applying once the change is merged. Remove the entries then.
const rebaselinedTotals: Record<string, { from: number; to: number }> = {
  '@typescript-eslint/await-thenable': { from: 1, to: 7 },
  '@typescript-eslint/no-unsafe-type-assertion': { from: 2493, to: 2710 },
  '@typescript-eslint/only-throw-error': { from: 3, to: 61 },
  '@typescript-eslint/require-array-sort-compare': { from: 32, to: 46 },
  '@typescript-eslint/switch-exhaustiveness-check': { from: 1, to: 2 }
};

/** The growth that no entry of `rebaselined` explains. */
export const unexplainedGrowth = (
  growth: ReturnType<typeof recordGrowth>,
  rebaselined: Record<string, { from: number; to: number }>
) =>
  growth.filter(({ rule, base, current }) => {
    const entry = rebaselined[rule];
    return !entry || entry.from !== base || current > entry.to;
  });

const ensureBaseRef = (cwd: string) => {
  if (git(cwd, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).status === 0) return;
  // CI checks out a single commit without remote branches.
  const fetched = git(cwd, ['fetch', '--quiet', '--depth=1', 'origin', `+refs/heads/main:refs/remotes/${baseRef}`]);
  if (fetched.status !== 0)
    throw new Error(`${cwd} has no ${baseRef}, and fetching it failed: ${fetched.stderr.toString()}`);
};

const checkRepository = (name: string, cwd: string) => {
  ensureBaseRef(cwd);
  const problems: string[] = [];
  const baseText = git(cwd, ['show', `${baseRef}:${recordFileName}`]);
  // Before the record existed on main there is nothing to compare with.
  if (baseText.status === 0) {
    const growth = recordGrowth(readRecord(path.join(cwd, recordFileName)), parseRecord(baseText.stdout.toString()));
    for (const { rule, base, current } of unexplainedGrowth(growth, cwd === root ? rebaselinedTotals : {}))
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
