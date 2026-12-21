// `pnpm lint`: runs `bun lint` with the rules in the root bunfig.toml over the public repository and, when it is
// mounted, the private Console, then lints the code inside .astro files.
//
// Each repository keeps the record of its existing problems in its own eslint-suppressions.json, and `bun lint` reads
// the record nearest to its working directory, so the Console is linted from apps/console. Flags are passed on to
// every run, for example `--prune-suppressions` after fixing recorded problems, or `--fix`.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleIsMounted, ensureTypeInputs } from './lint-type-inputs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const consoleRoot = path.join(root, 'apps', 'console');

// Output is printed when a run ends, so two runs at the same time do not mix their lines.
const run = (command: string, args: string[], cwd: string) =>
  new Promise<number>((resolve, reject) => {
    // No shell, so paths with spaces stay one argument.
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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
  if (!ensureTypeInputs()) {
    process.exitCode = 1;
    return;
  }
  const lint = ['lint', '--no-script', ...(process.stdout.isTTY ? ['--color'] : []), ...flags];
  // The two runs write different records, so they can run at the same time.
  const runs = [run('bun', [...lint, '--ignore-pattern', 'apps/console/**'], root)];
  if (consoleIsMounted()) runs.push(run('bun', lint, consoleRoot));
  const codes = await Promise.all(runs);
  // The .astro script writes the public record too, so it runs after `bun lint` has written it. It takes only the
  // record flags: anything else it would read as files to lint.
  const recordFlags = flags.filter((flag) => flag === '--suppress-all' || flag === '--prune-suppressions');
  codes.push(
    await run(process.execPath, [path.join(root, 'scripts', 'workspace', 'lint-astro.ts'), ...recordFlags], root)
  );
  process.exitCode = codes.some((code) => code !== 0) ? 1 : 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
