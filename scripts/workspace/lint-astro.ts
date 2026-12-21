// Lints the code inside .astro files, which `bun lint` cannot parse: the frontmatter and every inline <script>.
// Each block goes to `bun lint --stdin` with the repository's config, as a .ts file next to the .astro file so path
// overrides and imports resolve as they would for the real file. The block keeps its line and column: everything
// before it is blanked out, so reports name the real file and line.
//
//   node scripts/workspace/lint-astro.ts            every .astro file that `bun lint` does not ignore
//   node scripts/workspace/lint-astro.ts --staged   the staged version of each staged .astro file (pre-commit)
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type AstroBlock = { kind: 'frontmatter' | 'script'; code: string };

// Rules that do not fit a block. The template uses what the frontmatter declares, and oxlint did not report unused
// names in .astro files either. A block is part of a file, so it may hold only comments. A cycle through an .astro
// file cannot be followed, and the rule makes Bun read the block's file name from disk.
const ruleOverrides = ['no-unused-vars', 'unicorn/no-empty-file', 'import/no-cycle'].flatMap((rule) => [
  '--rule',
  `${rule}: off`
]);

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

const lintBlock = (file: string, block: AstroBlock) =>
  new Promise<{ ok: boolean; output: string }>((resolve, reject) => {
    const virtualFile = `${file}.${block.kind}.ts`;
    const child = spawn(
      'bun',
      [
        'lint',
        '--no-script',
        '--no-warn-ignored',
        '-f',
        'unix',
        ...ruleOverrides,
        '--stdin',
        '--stdin-filename',
        virtualFile
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ ok: code === 0, output: output.replaceAll(virtualFile, file) }));
    child.stdin.end(block.code);
  });

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });

const main = async () => {
  const cwd = process.cwd();
  const staged = process.argv.includes('--staged');
  const files = staged
    ? git(cwd, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--', '*.astro'])
        .split('\0')
        .filter(Boolean)
    : execFileSync('bun', ['lint', '--no-script', '--list-files', '--ext', '.astro', '.'], { cwd, encoding: 'utf8' })
        .split('\n')
        .filter((file) => file.endsWith('.astro'));
  const jobs = files.flatMap((file) => {
    const absolute = path.resolve(cwd, file);
    const source = staged ? git(cwd, ['show', `:${file}`]) : readFileSync(absolute, 'utf8');
    return extractAstroBlocks(source).map((block) => () => lintBlock(absolute, block));
  });
  let failed = false;
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      // eslint-disable-next-line no-await-in-loop -- each worker runs its jobs one after another.
      const { ok, output } = await job();
      if (!ok) {
        failed = true;
        process.stdout.write(output.replaceAll(`${cwd}${path.sep}`, ''));
      }
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, worker));
  if (failed) process.exit(1);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
