// Lints and type checks the files an agent changed, so it fixes what it broke before it stops. Claude Code runs it as
// a Stop hook (.claude/settings.json); other agents run `node scripts/workspace/agent-check.ts` before they hand off.
//
// It looks only at files with uncommitted changes, in the public repository and in apps/console. Lint problems that
// are recorded in eslint-suppressions.json pass, as in `pnpm lint`. The type check runs each affected package's own
// `typecheck` script and reports only the errors in changed files, so problems elsewhere do not block the agent;
// `pnpm typecheck` and CI still check everything. Packages type checked by `astro check` are only linted, because
// it takes too long for a hook.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleIsMounted, typeInputs } from './lint.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const codeFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;

// Without these, Bun prints its agent format instead of one line per problem.
const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(?:CLAUDECODE|CLAUDE_CODE_.*|AI_AGENT|CODEX_.*)$/.test(name))
);

/** Absolute paths of the code files with uncommitted changes, including new files, in one repository. */
export const changedCodeFiles = (repository: string) => {
  const status = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: repository,
    encoding: 'utf8',
    maxBuffer: 64 << 20
  });
  if (status.status !== 0) return [];
  const entries = status.stdout.split('\0');
  const files: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] ?? '';
    if (entry.length < 4) continue;
    // A rename is followed by its old name, which is not a file any more.
    if (entry[0] === 'R' || entry[0] === 'C') index++;
    const file = path.join(repository, entry.slice(3));
    if (codeFile.test(file) && existsSync(file)) files.push(file);
  }
  return files;
};

const run = (command: string, args: string[], cwd: string) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const child = spawn(command, args, { cwd, env: childEnv, shell: process.platform === 'win32' });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('error', (error) => resolve({ code: 1, output: error.message }));
    child.once('close', (code) => resolve({ code: code ?? 1, output }));
  });

const lint = async (repository: string, files: string[], withTypes: boolean) => {
  if (files.length === 0) return '';
  // Without the generated type inputs, type-aware rules report differently, so they are left to `pnpm lint`.
  const typeFlags = withTypes ? [] : ['--no-type-aware', '--pass-on-unpruned-suppressions'];
  const { code, output } = await run(
    'bun',
    [
      'lint',
      '--no-script',
      '--no-warn-ignored',
      '--no-error-on-unmatched-pattern',
      '-f',
      'unix',
      ...typeFlags,
      ...files
    ],
    repository
  );
  return code === 0 ? '' : output.replaceAll(`${root}${path.sep}`, '').trim();
};

/** The directory and the package.json script that type check a file. */
const typecheckOf = (file: string) => {
  for (
    let directory = path.dirname(file);
    directory !== root && directory.startsWith(root);
    directory = path.dirname(directory)
  ) {
    const manifest = path.join(directory, 'package.json');
    if (existsSync(manifest)) {
      const script: unknown = JSON.parse(readFileSync(manifest, 'utf8')).scripts?.typecheck;
      return typeof script === 'string' && !script.startsWith('astro ')
        ? { directory, script: 'typecheck' }
        : undefined;
    }
  }
  // The workspace scripts belong to the root tsconfig.json.
  return path.relative(root, file).startsWith(`scripts${path.sep}`)
    ? { directory: root, script: 'typecheck:tools' }
    : undefined;
};

/** The type errors, one per line, that the package's typecheck script reports in the given files. */
const typecheck = async (directory: string, script: string, files: Set<string>) => {
  const { output } = await run('bun', ['run', script], directory);
  return output
    .split('\n')
    .filter((line) => {
      const match = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
      return match?.[1] !== undefined && files.has(path.resolve(directory, match[1]));
    })
    .map((line) => path.relative(root, path.join(directory, line)));
};

/** Problems in the changed files, as text for the agent; empty when there are none. */
export const checkChangedFiles = async () => {
  const repositories = [root, ...(consoleIsMounted() ? [path.join(root, 'apps', 'console')] : [])];
  const changed = repositories.map((repository) => ({ repository, files: changedCodeFiles(repository) }));
  const all = changed.flatMap(({ files }) => files);
  if (all.length === 0 || !existsSync(path.join(root, 'node_modules'))) return '';
  const withTypes = typeInputs().every((input) => existsSync(path.join(root, input)));
  const checks = new Map<string, { directory: string; script: string; files: Set<string> }>();
  for (const file of all) {
    const check = typecheckOf(file);
    if (!check) continue;
    const key = `${check.directory}:${check.script}`;
    checks.set(key, { ...check, files: (checks.get(key)?.files ?? new Set()).add(file) });
  }
  const [lintReports, typeReports] = await Promise.all([
    Promise.all(changed.map(({ repository, files }) => lint(repository, files, withTypes))),
    Promise.all([...checks.values()].map(({ directory, script, files }) => typecheck(directory, script, files)))
  ]);
  const sections = [
    lintReports.filter(Boolean).join('\n'),
    typeReports.flat().length > 0 ? `Type errors:\n${typeReports.flat().join('\n')}` : ''
  ].filter(Boolean);
  return sections.join('\n\n');
};

const readStdin = async () => {
  if (process.stdin.isTTY) return '';
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
};

const main = async () => {
  const hook = process.argv.includes('--hook');
  const input = hook ? await readStdin() : '';
  const report = await checkChangedFiles();
  if (!report) return;
  const message =
    'The files you changed have lint or type errors. Fix them; do not record them in eslint-suppressions.json or ' +
    `switch the rule off with a comment. If a recorded problem is fixed, run pnpm lint --prune-suppressions.\n\n${report}`;
  if (!hook) {
    process.stdout.write(`${message}\n`);
    process.exitCode = 1;
    return;
  }
  // Block only the first stop. If the problems are still there after the agent tried again, let it stop and tell the
  // person instead, so an unfixable problem cannot keep the agent running.
  const stopHookActive = /"stop_hook_active"\s*:\s*true/.test(input);
  process.stdout.write(
    JSON.stringify(
      stopHookActive
        ? { systemMessage: `Lint or type errors remain in changed files:\n${report}` }
        : { decision: 'block', reason: message }
    )
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
