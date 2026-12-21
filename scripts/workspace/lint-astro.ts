// Lints the code inside .astro files, which `bun lint` cannot parse: the frontmatter and every inline <script>.
// Each block goes to `bun lint --stdin` with the repository's config, as a .ts file next to the .astro file so path
// overrides and imports resolve as they would for the real file. The block keeps its line and column: everything
// before it is blanked out, so reports name the real file and line.
//
// `bun lint` does not apply the record of existing problems (eslint-suppressions.json) to code from stdin, so this
// script does: it counts each file's problems per rule and fails only where a count is higher than the record's.
//
//   node scripts/workspace/lint-astro.ts                       every .astro file that `bun lint` does not ignore
//   node scripts/workspace/lint-astro.ts <file>...             only these files, unless `bun lint` ignores them
//   node scripts/workspace/lint-astro.ts --staged              the staged version of each staged .astro file
//   node scripts/workspace/lint-astro.ts --prune-suppressions  first lower the record to what is found
//   node scripts/workspace/lint-astro.ts --suppress-all        first record everything that is found
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type LintRecord, readRecord, recordFileName, writeRecord } from './lint-record.ts';

export type AstroBlock = { kind: 'frontmatter' | 'script'; code: string };

// Rules that do not fit a block. The template uses what the frontmatter declares, and oxlint did not report unused
// names in .astro files either. For the same reason a component used in the template and in a type looks like a
// type-only import. A block is part of a file, so it may hold only comments. A cycle through an .astro
// file cannot be followed, and the rule makes Bun read the block's file name from disk. A page attaches behaviour
// with `<script>import '../x/client'</script>`, a module that runs for its side effects.
//
// Type-aware rules do not run: a block is type checked as a .ts file, where `Astro` and the .astro components it
// imports have no type, so their reports would be about the extraction, not the code. Recorded violations do not
// apply either, because a block is linted under a made-up file name: a block must pass every other rule.
const ruleOverrides = [
  '--no-type-aware',
  ...[
    'no-unused-vars',
    '@typescript-eslint/consistent-type-imports',
    'unicorn/no-empty-file',
    'import/no-cycle',
    'import/no-unassigned-import'
  ].flatMap((rule) => ['--rule', `${rule}: off`])
];

const blankBefore = (source: string, start: number) => {
  const before = source.slice(0, start);
  const lineStart = before.lastIndexOf('\n') + 1;
  return '\n'.repeat(before.split('\n').length - 1) + ' '.repeat(start - lineStart);
};

const isLintableScript = (attributes: string) => {
  if (/\bsrc\s*=/.test(attributes)) return false;
  const type = /\btype\s*=\s*["']([^"']*)["']/.exec(attributes)?.[1];
  return type === undefined || /^(module|text\/(java|type)script)$/.test(type);
};

/** The frontmatter and the inline scripts of an .astro file, each padded to its position in the file. */
export const extractAstroBlocks = (source: string): AstroBlock[] => {
  const blocks: AstroBlock[] = [];
  let templateStart = 0;
  const opening = /^\s*---[^\S\n]*\n/.exec(source);
  const closing = opening && /^---[^\S\n]*$/m.exec(source.slice(opening[0].length));
  if (opening && closing) {
    const start = opening[0].length;
    blocks.push({ kind: 'frontmatter', code: blankBefore(source, start) + source.slice(start, start + closing.index) });
    templateStart = start + closing.index + closing[0].length;
  }
  const openingTag = /<script\b([^>]*?)(\/?)>/gi;
  openingTag.lastIndex = templateStart;
  for (let tag = openingTag.exec(source); tag; tag = openingTag.exec(source)) {
    if (tag[2]) continue;
    const start = tag.index + tag[0].length;
    const end = source.indexOf('</script>', start);
    if (end === -1) break;
    openingTag.lastIndex = end;
    const body = source.slice(start, end);
    if (isLintableScript(tag[1] ?? '') && body.trim())
      blocks.push({ kind: 'script', code: blankBefore(source, start) + body });
  }
  return blocks;
};

type Problem = { line: number; column: number; message: string; rule: string };

type ReportedMessage = { line: number; column: number; message: string; ruleId?: string | null };

const isReport = (value: unknown): value is { messages: ReportedMessage[] }[] =>
  Array.isArray(value) &&
  value.every(
    (entry: unknown) =>
      typeof entry === 'object' && entry !== null && 'messages' in entry && Array.isArray(entry.messages)
  );

/**
 * The problems in one `bun lint -f json` run. Anything but a report that agrees with the exit code is an error, so a
 * run that crashed, printed only to stderr or was cut off fails the check instead of passing as a file without
 * problems. Exit code 1 means problems were found and 0 none; a file that `bun lint` ignores gets an empty report.
 */
export const parseLintReport = (code: number | null, output: string, errors: string, file: string): Problem[] => {
  const fail = (reason: string) =>
    new Error(`bun lint failed on ${file} (exit code ${code}): ${reason}\n${errors}${output}`.trimEnd());
  if (code !== 0 && code !== 1) throw fail('it did not finish.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw fail('its report is not valid JSON.');
  }
  if (!isReport(parsed)) throw fail('its report has an unknown shape.');
  const problems = parsed.flatMap(({ messages }) =>
    messages.map(({ line, column, message, ruleId }) => ({ line, column, message, rule: ruleId ?? 'parse' }))
  );
  if ((code === 1) !== problems.length > 0) throw fail('its report does not match its exit code.');
  return problems;
};

const lintBlock = (file: string, block: AstroBlock) =>
  new Promise<Problem[]>((resolve, reject) => {
    const child = spawn(
      'bun',
      [
        'lint',
        '--no-script',
        '--no-warn-ignored',
        '-f',
        'json',
        ...ruleOverrides,
        '--stdin',
        '--stdin-filename',
        `${file}.${block.kind}.ts`
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        resolve(parseLintReport(code, output, errors, file));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stdin.end(block.code);
  });

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });

const countByRule = (problems: Problem[]) => {
  const counts = new Map<string, number>();
  for (const { rule } of problems) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return counts;
};

/** The record with its .astro entries replaced by what was found, or lowered to it when pruning. */
export const updateRecord = (
  record: LintRecord,
  found: Map<string, Map<string, number>>,
  mode: 'suppress-all' | 'prune',
  exists: (file: string) => boolean
): LintRecord => {
  const updated: LintRecord = {};
  for (const [file, rules] of Object.entries(record)) {
    if (!file.endsWith('.astro')) updated[file] = rules;
    else if (mode === 'prune' && exists(file)) {
      const counts = found.get(file);
      const kept = Object.entries(rules).flatMap(([rule, { count }]) => {
        const lowered = Math.min(count, counts?.get(rule) ?? 0);
        return lowered > 0 ? [[rule, { count: lowered }] as const] : [];
      });
      if (kept.length > 0) updated[file] = Object.fromEntries(kept);
    }
  }
  if (mode === 'suppress-all')
    for (const [file, counts] of found)
      updated[file] = Object.fromEntries([...counts].map(([rule, count]) => [rule, { count }]));
  return updated;
};

/** Problems above the recorded count of their file and rule, and recorded counts that are higher than what was found. */
export const compareWithRecord = (record: LintRecord, found: Map<string, Map<string, number>>, checked: string[]) => {
  const overRecord: { file: string; rule: string; found: number; recorded: number }[] = [];
  const unpruned: string[] = [];
  for (const file of checked) {
    const counts = found.get(file) ?? new Map<string, number>();
    const recorded = record[file] ?? {};
    for (const [rule, count] of counts)
      if (count > (recorded[rule]?.count ?? 0))
        overRecord.push({ file, rule, found: count, recorded: recorded[rule]?.count ?? 0 });
    for (const [rule, { count }] of Object.entries(recorded))
      if (count > (counts.get(rule) ?? 0)) unpruned.push(`${file} ${rule}`);
  }
  return { overRecord, unpruned };
};

/**
 * The record to keep, and what fails the check against it. `--suppress-all` records everything found, so nothing
 * fails. Pruning lowers recorded counts to what is found but never records a new problem, so a problem above the
 * pruned record still fails, as it does in `bun lint --prune-suppressions`.
 */
export const settleRecord = (
  record: LintRecord,
  found: Map<string, Map<string, number>>,
  checked: string[],
  mode: 'suppress-all' | 'prune' | undefined,
  exists: (file: string) => boolean
) => {
  const settled = mode ? updateRecord(record, found, mode, exists) : record;
  return { record: settled, ...compareWithRecord(settled, found, checked) };
};

const main = async () => {
  const cwd = process.cwd();
  const staged = process.argv.includes('--staged');
  const mode = process.argv.includes('--suppress-all')
    ? 'suppress-all'
    : process.argv.includes('--prune-suppressions')
      ? 'prune'
      : undefined;
  const given = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
  if (mode && (staged || given.length > 0))
    throw new Error('--suppress-all and --prune-suppressions need every .astro file, not only some.');
  // Relative to the working directory, with forward slashes, as the record names them.
  const files = (
    staged
      ? git(cwd, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--', '*.astro']).split('\0')
      : execFileSync(
          'bun',
          [
            'lint',
            '--no-script',
            '--list-files',
            '--no-error-on-unmatched-pattern',
            '--ext',
            '.astro',
            ...(given.length > 0 ? given : ['.'])
          ],
          { cwd, encoding: 'utf8' }
        ).split('\n')
  )
    .filter((file) => file.endsWith('.astro'))
    .map((file) => path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/'));
  const problems = new Map<string, Problem[]>();
  const jobs = files.flatMap((file) => {
    const source = staged ? git(cwd, ['show', `:${file}`]) : readFileSync(path.resolve(cwd, file), 'utf8');
    return extractAstroBlocks(source).map((block) => async () => {
      const found = await lintBlock(path.resolve(cwd, file), block);
      problems.set(file, [...(problems.get(file) ?? []), ...found]);
    });
  });
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      // eslint-disable-next-line no-await-in-loop -- each worker runs its jobs one after another.
      await job();
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, worker));

  const found = new Map([...problems].map(([file, list]) => [file, countByRule(list)]));
  const recordFile = path.join(cwd, recordFileName);
  const { record, overRecord, unpruned } = settleRecord(readRecord(recordFile), found, files, mode, (file) =>
    existsSync(path.join(cwd, file))
  );
  if (mode) writeRecord(recordFile, record);
  for (const { file, rule, found: count, recorded } of overRecord) {
    for (const problem of problems.get(file) ?? [])
      if (problem.rule === rule)
        process.stdout.write(`${file}:${problem.line}:${problem.column}: ${problem.message} [${rule}]\n`);
    if (recorded > 0) process.stdout.write(`  ${file} has ${count} of these and ${recorded} recorded.\n`);
  }
  if (unpruned.length > 0)
    process.stdout.write(
      `${recordFileName} records more problems than these .astro files have:\n  ${unpruned.join('\n  ')}\nRun pnpm lint --prune-suppressions.\n`
    );
  if (overRecord.length > 0 || unpruned.length > 0) process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
