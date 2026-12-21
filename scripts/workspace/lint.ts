// `pnpm lint`: runs `bun lint` with the rules in the root bunfig.toml over the public repository and, when it is
// mounted, the private Console, then lints the code inside .astro files.
//
// Each repository keeps the record of its existing problems in its own eslint-suppressions.json, and `bun lint` reads
// the record nearest to its working directory, so the Console is linted from apps/console. Flags are passed on to
// every run, for example `--prune-suppressions` after fixing recorded problems, or `--fix`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const consoleRoot = path.join(root, 'apps', 'console');

export const consoleIsMounted = (repositoryRoot = root) =>
  ['api', 'ui'].every((part) => existsSync(path.join(repositoryRoot, 'apps', 'console', part, 'package.json')));

// Type-aware rules read types the way `bun check` does, and these ignored files are part of them: the built
// @stacktape/ui-react declarations, the Stacktape declarations for Monaco, the Console's Prisma client and config
// schema types, and the content-collection types of the Astro sites. Without them some types are unresolved and the
// results differ from CI, which lints after `turbo run typecheck` has created them.
const astroSites = ['apps/docs', 'apps/website'];

export const typeInputs = (repositoryRoot = root, withConsole = consoleIsMounted(repositoryRoot)) => [
  'packages/ui-react/dist',
  'apps/cli/.generated/monaco-declarations',
  ...(withConsole ? ['apps/console/api/@generated/prisma', 'apps/console/ui/src/generated'] : []),
  ...astroSites.map((site) => `${site}/.astro/types.d.ts`)
];

const missingTypeInputs = () => typeInputs().filter((input) => !existsSync(path.join(root, input)));

const runVisibly = (command: string, args: string[], cwd: string) =>
  spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' }).status;

const ensureTypeInputs = () => {
  const missing = missingTypeInputs();
  if (missing.length === 0) return;
  process.stderr.write(`Creating the generated files that lint types need: ${missing.join(', ')}.\n`);
  // `astro sync` writes only the content types, much faster than the type check that also writes them.
  if (missing.every((input) => input.endsWith('/.astro/types.d.ts')))
    for (const site of astroSites.filter((candidate) => missing.includes(`${candidate}/.astro/types.d.ts`)))
      runVisibly('pnpm', ['exec', 'astro', 'sync'], path.join(root, site));
  else runVisibly('pnpm', ['exec', 'turbo', 'run', 'typecheck', '--output-logs=errors-only'], root);
  const stillMissing = missingTypeInputs();
  if (stillMissing.length > 0) {
    process.stderr.write(`Could not create ${stillMissing.join(', ')}. Run pnpm typecheck and fix what it reports.\n`);
    process.exit(1);
  }
};

// Output is printed when a run ends, so two runs at the same time do not mix their lines.
const run = (command: string, args: string[], cwd: string) =>
  new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      process.stdout.write(Buffer.concat(output));
      resolve(code ?? 1);
    });
  });

const main = async () => {
  const flags = process.argv.slice(2);
  ensureTypeInputs();
  const lint = ['lint', '--no-script', ...(process.stdout.isTTY ? ['--color'] : []), ...flags];
  // The two runs write different records, so they can run at the same time.
  const runs = [run('bun', [...lint, '--ignore-pattern', 'apps/console/**'], root)];
  if (consoleIsMounted()) runs.push(run('bun', lint, consoleRoot));
  const codes = await Promise.all(runs);
  // The .astro script writes the public record too, so it runs after `bun lint` has written it.
  codes.push(await run('node', [path.join(root, 'scripts', 'workspace', 'lint-astro.ts'), ...flags], root));
  process.exitCode = codes.some((code) => code !== 0) ? 1 : 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
