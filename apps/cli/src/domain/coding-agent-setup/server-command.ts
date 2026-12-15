import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { CliError } from '@utils/errors';
import { localStatePaths } from 'src/config/local-state-paths';
import { LAUNCHER_PACKAGE_DIRECTORY_ENV } from '../../commands/upgrade/utils';
import type { ServerCommand } from './agents';

export type ResolvedServerCommand = ServerCommand & {
  /** Set when the command may stop working later, so the person can be told. */
  caveat?: string;
  /** Set when the command is a package runner, which may download Stacktape when it first starts. */
  mayDownload?: true;
};

const isScriptRuntime = (path: string) => ['bun', 'bun.exe', 'node', 'node.exe'].includes(basename(path).toLowerCase());

/**
 * Whether a PATH folder is there only while a package runner, a script or an activated environment runs:
 *
 * - `node_modules/.bin`, added by `npx`, `bunx`, `pnpm dlx` and package scripts. Yarn 1's and Bun's folders for
 *   global packages have the same name and stay.
 * - `xfs-<hash>`, added by `yarn dlx`.
 * - a Python virtual environment, which `uvx` and `uv run` use too.
 */
const isTemporaryPathFolder = (folder: string) => {
  const normalized = folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (normalized.endsWith('node_modules/.bin')) return !normalized.endsWith('/global/node_modules/.bin');
  return /\/xfs-[^/]+$/.test(normalized) || existsSync(join(folder, '..', 'pyvenv.cfg'));
};

/** The PATH an agent started later can rely on: this process's one without the folders that go away with it. */
export const getPermanentPath = () =>
  ((process.platform === 'win32' ? process.env.Path || process.env.PATH : process.env.PATH) || '')
    .split(delimiter)
    .filter((folder) => folder && !isTemporaryPathFolder(folder))
    .join(delimiter);

const findPermanentExecutable = (name: string) =>
  Bun.which(name, { PATH: getPermanentPath(), cwd: process.cwd() }) || undefined;

/**
 * The command agents run to start `stacktape mcp`. It must keep working after this process ends, so a `stacktape` that
 * only a package runner put on PATH does not count as installed.
 *
 * - The install script's binary (`~/.stacktape/bin/stacktape`) stays at one path across upgrades, so it is written as
 *   an absolute path: GUI agents launched from the Dock or Start menu often lack the shell's PATH.
 * - Otherwise, when `stacktape` is installed on PATH (for example a global npm install), the bare name is written so
 *   upgrades keep working.
 * - Otherwise the npm and PyPI packages are started through `npx`, `bunx` or `uvx`, like any other MCP server.
 * - Otherwise the running binary is written by its absolute path, with a caveat that it may move.
 */
export const resolveServerCommand = ({
  execPath = process.execPath,
  findExecutable = findPermanentExecutable,
  installScriptDirectory = join(process.env.USERPROFILE || homedir(), '.stacktape', 'bin'),
  pythonReleasesDirectory = localStatePaths.pythonPackageReleasesDirectory(),
  startedByNpmPackage = Boolean(process.env[LAUNCHER_PACKAGE_DIRECTORY_ENV]),
  platform = process.platform
}: {
  execPath?: string;
  findExecutable?: (name: string) => string | undefined;
  installScriptDirectory?: string;
  pythonReleasesDirectory?: string;
  startedByNpmPackage?: boolean;
  platform?: NodeJS.Platform;
} = {}): ResolvedServerCommand => {
  const args = ['mcp'];
  const runningBinary = isScriptRuntime(execPath) ? undefined : resolve(execPath);
  const installScriptPath = resolve(installScriptDirectory, platform === 'win32' ? 'stacktape.exe' : 'stacktape');
  const installed = findExecutable('stacktape');

  if (installed && resolve(installed) === installScriptPath) return { command: installScriptPath, args };
  if (installed) return { command: 'stacktape', args };
  if (runningBinary === installScriptPath) return { command: installScriptPath, args };

  if (startedByNpmPackage) {
    // On Windows `npx` and `bunx` can be scripts, which several agents cannot start without a shell.
    const throughShell = ([command, ...rest]: string[]): ResolvedServerCommand =>
      platform === 'win32'
        ? { command: 'cmd', args: ['/c', command, ...rest], mayDownload: true }
        : { command, args: rest, mayDownload: true };
    if (findExecutable('npx')) return throughShell(['npx', '-y', 'stacktape', 'mcp']);
    if (findExecutable('bunx')) return throughShell(['bunx', 'stacktape', 'mcp']);
    throw new CliError({
      category: 'CLI',
      code: 'MCP_NO_PERMANENT_INSTALLATION',
      message: "Stacktape is running from a temporary folder, so a coding agent couldn't start it later.",
      hints: ['Install it with `npm install -g stacktape`, then run `stacktape mcp add`.']
    });
  }
  if (runningBinary && dirname(runningBinary).startsWith(resolve(pythonReleasesDirectory)) && findExecutable('uvx')) {
    return { command: 'uvx', args: ['stacktape', 'mcp'], mayDownload: true };
  }
  if (runningBinary) {
    return {
      command: runningBinary,
      args,
      caveat: `\`stacktape\` is not on your PATH, so agents run ${runningBinary}. If that file moves (for example after an upgrade), run \`stacktape mcp add\` again.`
    };
  }
  return {
    command: 'stacktape',
    args,
    caveat: 'Stacktape is running from source and `stacktape` is not on your PATH, so agents will not find it yet.'
  };
};
