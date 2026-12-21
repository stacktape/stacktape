// Lints and type checks the files an agent changed, so it fixes what it broke before it stops. Claude Code runs it as
// a Stop hook (.claude/settings.json); other agents run `node scripts/workspace/agent-check.ts` before they hand off.
//
// It looks at files with uncommitted changes, in the public repository and in apps/console. In Claude Code a
// SessionStart hook (`--session-start`) notes which files were already uncommitted and what they contained, and the
// Stop hook leaves out those that have not changed since, so a session is not told to fix another session's work.
// Without that note, as for other agents, every uncommitted file is checked.
//
// Lint problems that are recorded in eslint-suppressions.json pass, as in `pnpm lint`. The type check runs each
// affected package's own `typecheck` script and reports only the errors in changed files, so problems elsewhere do
// not block the agent; `pnpm typecheck` and CI still check everything. Packages type checked by `astro check` are only
// linted, because it takes too long for a hook.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleIsMounted, missingTypeInputs } from './lint-type-inputs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const codeFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const checkedFile = /\.(?:[cm]?[jt]s|[jt]sx|astro)$/;

// Without these, Bun prints its agent format instead of one line per problem.
const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(?:CLAUDECODE|CLAUDE_CODE_.*|AI_AGENT|CODEX_.*)$/.test(name))
);

const repositories = () => [root, ...(consoleIsMounted() ? [path.join(root, 'apps', 'console')] : [])];

/** Absolute paths of the files with uncommitted changes, including new files, in one repository. */
export const changedFiles = (repository: string) => {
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
    if (checkedFile.test(file) && existsSync(file)) files.push(file);
  }
  return files;
};

/** Each file's Git object ID, which changes with its content. */
const contentIds = (files: string[]) => {
  if (files.length === 0) return {};
  const result = spawnSync('git', ['hash-object', '--stdin-paths'], {
    cwd: root,
    input: files.join('\n'),
    encoding: 'utf8'
  });
  const ids = result.status === 0 ? result.stdout.split('\n') : [];
  return Object.fromEntries(files.map((file, index) => [file, ids[index] ?? '']));
};

/** Where the SessionStart hook notes the files that were uncommitted when a session started. */
const snapshotFile = (sessionId: string) => {
  const gitDirectory = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: root, encoding: 'utf8' });
  if (gitDirectory.status !== 0 || !/^[\w-]+$/.test(sessionId)) return undefined;
  return path.join(gitDirectory.stdout.trim(), 'agent-check', `${sessionId}.json`);
};

const weekMs = 7 * 24 * 60 * 60 * 1000;

const recordSessionStart = (sessionId: string) => {
  const file = snapshotFile(sessionId);
  // A resumed or compacted session keeps the note from its real start.
  if (!file || existsSync(file)) return;
  mkdirSync(path.dirname(file), { recursive: true });
  for (const old of readdirSync(path.dirname(file)))
    if (Date.now() - statSync(path.join(path.dirname(file), old)).mtimeMs > weekMs)
      rmSync(path.join(path.dirname(file), old), { force: true });
  writeFileSync(file, JSON.stringify(contentIds(repositories().flatMap(changedFiles))));
};

/** The files this session changed: those uncommitted now that were not, or held something else, when it started. */
export const changedSinceStart = (files: string[], atStart: Record<string, string> | undefined) => {
  if (!atStart) return files;
  const now = contentIds(files.filter((file) => file in atStart));
  return files.filter((file) => !(file in atStart) || now[file] !== atStart[file]);
};

const readSnapshot = (sessionId: string | undefined) => {
  const file = sessionId ? snapshotFile(sessionId) : undefined;
  if (!file || !existsSync(file)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  return Object.fromEntries(
    Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  );
};

// No shell, so paths with spaces stay one argument.
const run = (command: string, args: string[], cwd: string) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const child = spawn(command, args, { cwd, env: childEnv });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('error', (error) => resolve({ code: 1, output: error.message }));
    child.once('close', (code) => resolve({ code: code ?? 1, output }));
  });

const relative = (output: string) => output.replaceAll(`${root}${path.sep}`, '').trim();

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
  return code === 0 ? '' : relative(output);
};

/** .astro files go through the script that lints their frontmatter and scripts. */
const lintAstro = async (files: string[]) => {
  if (files.length === 0) return '';
  const script = path.join(root, 'scripts', 'workspace', 'lint-astro.ts');
  const { code, output } = await run(process.execPath, [script, ...files], root);
  return code === 0 ? '' : relative(output);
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
export const checkChangedFiles = async (atStart?: Record<string, string>) => {
  const changed = repositories().map((repository) => ({
    repository,
    files: changedSinceStart(changedFiles(repository), atStart)
  }));
  const all = changed.flatMap(({ files }) => files);
  if (all.length === 0 || !existsSync(path.join(root, 'node_modules'))) return '';
  const withTypes = missingTypeInputs().length === 0;
  const checks = new Map<string, { directory: string; script: string; files: Set<string> }>();
  for (const file of all.filter((candidate) => codeFile.test(candidate))) {
    const check = typecheckOf(file);
    if (!check) continue;
    const key = `${check.directory}:${check.script}`;
    checks.set(key, { ...check, files: (checks.get(key)?.files ?? new Set()).add(file) });
  }
  const [lintReports, astroReport, typeReports] = await Promise.all([
    Promise.all(
      changed.map(({ repository, files }) =>
        lint(
          repository,
          files.filter((file) => codeFile.test(file)),
          withTypes
        )
      )
    ),
    lintAstro(all.filter((file) => file.endsWith('.astro'))),
    Promise.all([...checks.values()].map(({ directory, script, files }) => typecheck(directory, script, files)))
  ]);
  const sections = [
    [...lintReports, astroReport].filter(Boolean).join('\n'),
    typeReports.flat().length > 0 ? `Type errors:\n${typeReports.flat().join('\n')}` : ''
  ].filter(Boolean);
  return sections.join('\n\n');
};

const readHookInput = async () => {
  if (process.stdin.isTTY) return {};
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const sessionId = 'session_id' in parsed ? parsed.session_id : undefined;
    return {
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
      stopHookActive: 'stop_hook_active' in parsed && parsed.stop_hook_active === true
    };
  } catch {
    return {};
  }
};

const main = async () => {
  if (process.argv.includes('--session-start')) {
    const { sessionId } = await readHookInput();
    if (sessionId) recordSessionStart(sessionId);
    return;
  }
  const hook = process.argv.includes('--hook');
  const input = hook ? await readHookInput() : {};
  const report = await checkChangedFiles(readSnapshot(input.sessionId));
  if (!report) return;
  const message =
    'Files with uncommitted changes have lint or type errors. Fix the problems in files you changed in this session, ' +
    'and leave files you did not touch alone: another session may be working on them. Do not record the problems ' +
    'in eslint-suppressions.json or switch the rule off with a comment. If a recorded problem is fixed, run pnpm ' +
    `lint --prune-suppressions.\n\n${report}`;
  if (!hook) {
    process.stdout.write(`${message}\n`);
    process.exitCode = 1;
    return;
  }
  // Block only the first stop. If the problems are still there after the agent tried again, let it stop and tell the
  // person instead, so an unfixable problem cannot keep the agent running.
  process.stdout.write(
    JSON.stringify(
      input.stopHookActive
        ? { systemMessage: `Lint or type errors remain in changed files:\n${report}` }
        : { decision: 'block', reason: message }
    )
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
