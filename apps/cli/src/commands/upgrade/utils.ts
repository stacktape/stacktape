import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tuiManager } from '@application-services/tui-manager';
import { NODE_LOCKFILES } from '@stacktape/packaging/es/installed-packages';
import { getPlatform } from '@utils/bin-executable';
import { CliError } from '@utils/errors';
import { exec } from '@utils/exec';
import type { SupportedPlatform } from '@utils/platform';
import { toPythonPackageVersion } from '@utils/versioning';
import { realpath } from 'fs-extra';
import stripAnsi from 'strip-ansi';
import { localStatePaths } from 'src/config/local-state-paths';

export type PackageManager = 'npm' | 'bun' | 'pnpm' | 'yarn';

/**
 * - `native`: the standalone installer's binary in `~/.stacktape/bin`.
 * - `package-global`: the `stacktape` npm package installed globally by a package manager.
 * - `package-local`: the npm package as a dependency of a project.
 * - `package-temporary`: the npm package run by `npx`, `bunx`, `pnpm dlx` or `yarn dlx` from their caches.
 * - `python-package`: the `stacktape` PyPI package (uvx, uv, pipx or pip).
 */
type InstallationType =
  | 'native'
  | 'package-global'
  | 'package-local'
  | 'package-temporary'
  | 'python-package'
  | 'unknown';

export type InstallationDetection = {
  installationType: InstallationType;
  packageManager?: PackageManager;
  /** A `package-local` installation that the project lists in `devDependencies`. */
  isDevDependency?: boolean;
};

/**
 * The npm package's launcher (`bin/stacktape.js`) sets these for the binary it starts: the launcher script as it was
 * invoked (a global command, a project's `node_modules/.bin` or a package manager's shim) and its package directory
 * with symlinks resolved. The binary's own path cannot tell where the package is: the launcher may run a native
 * installation of the same version or a copy cached in `~/.stacktape/bin/<version>`.
 */
export const LAUNCHER_SCRIPT_ENV = 'STACKTAPE_LAUNCHER_SCRIPT';
export const LAUNCHER_PACKAGE_DIRECTORY_ENV = 'STACKTAPE_LAUNCHER_PACKAGE_DIR';

const toForwardSlashes = (pathValue: string) => pathValue.replace(/\\/g, '/');
const normalizePath = (pathValue: string) => toForwardSlashes(pathValue).toLowerCase();

/**
 * A compiled Bun binary reports its embedded entry point as `process.argv[1]`: `/$bunfs/root/stacktape`, or
 * `B:/~BUN/root/stacktape` on Windows. It says nothing about where Stacktape is installed, and it contains "bun".
 */
const isBunVirtualPath = (pathValue: string) => /^(\/\$bunfs\/|[a-z]:\/~bun\/)/.test(normalizePath(pathValue));

const withRealPaths = async (paths: (string | undefined)[]): Promise<string[]> => {
  const candidates = paths
    .filter((pathValue): pathValue is string => Boolean(pathValue) && !isBunVirtualPath(pathValue as string))
    .map((pathValue) => resolve(pathValue));
  const realPaths = await Promise.all(candidates.map((pathValue) => realpath(pathValue).catch(() => pathValue)));
  return [...new Set([...candidates, ...realPaths].map(toForwardSlashes))];
};

const isWithin = (pathValue: string, directory: string) =>
  `${normalizePath(pathValue)}/`.startsWith(`${normalizePath(directory)}/`);

/** Caches that `npx`, `bunx`, `pnpm dlx` and `yarn dlx` run packages from. */
const getTemporaryRunner = (normalizedPath: string): PackageManager | undefined => {
  if (normalizedPath.includes('/_npx/')) return 'npm';
  if (/\/bunx-[^/]*\//.test(normalizedPath)) return 'bun';
  if (normalizedPath.includes('/dlx/')) return 'pnpm';
  if (/\/dlx-[^/]*\//.test(normalizedPath)) return 'yarn';
  return undefined;
};

/** Global installations by package manager, whatever their configured home directory is called. */
const getGlobalPackageManager = (normalizedPath: string): PackageManager | undefined => {
  // `$BUN_INSTALL/install/global/node_modules`
  if (normalizedPath.includes('/install/global/node_modules/')) return 'bun';
  // pnpm 9 and 10 `$PNPM_HOME/global/5/node_modules`, pnpm 11 `$PNPM_HOME/global/v11/<hash>/node_modules` and the
  // store links pnpm 11 resolves global packages to.
  if (/\/global\/v?\d+\//.test(normalizedPath) || /\/store\/v\d+\/links\//.test(normalizedPath)) return 'pnpm';
  // Yarn 1 `~/.config/yarn/global/node_modules`
  if (normalizedPath.includes('/yarn/global/')) return 'yarn';
  return undefined;
};

/** The package manager whose lockfile is nearest to the project, workspace roots included. */
const getProjectPackageManager = (projectDirectory: string): PackageManager => {
  let directory = projectDirectory;
  while (true) {
    const lockfile = Object.entries(NODE_LOCKFILES).find(([fileName]) => existsSync(join(directory, fileName)));
    if (lockfile) return lockfile[1];
    const parent = dirname(directory);
    if (parent === directory) return 'npm';
    directory = parent;
  }
};

const isDevDependency = (projectDirectory: string) => {
  try {
    const manifest = JSON.parse(readFileSync(join(projectDirectory, 'package.json'), 'utf8'));
    return Boolean(manifest?.devDependencies?.stacktape) && !manifest?.dependencies?.stacktape;
  } catch {
    return false;
  }
};

/**
 * Classifies an installation of the `stacktape` npm package from the paths it runs from. A project dependency sits in a
 * `node_modules` directory next to the project's `package.json`. A global npm installation sits in
 * `<prefix>/lib/node_modules` (`<prefix>/node_modules` on Windows), next to no `package.json`.
 */
export const classifyPackageInstallation = (paths: string[]): InstallationDetection => {
  const normalizedPaths = paths.map(normalizePath);
  for (const normalizedPath of normalizedPaths) {
    const packageManager = getTemporaryRunner(normalizedPath);
    if (packageManager) return { installationType: 'package-temporary', packageManager };
  }
  for (const normalizedPath of normalizedPaths) {
    const packageManager = getGlobalPackageManager(normalizedPath);
    if (packageManager) return { installationType: 'package-global', packageManager };
  }
  for (const pathValue of paths) {
    const nodeModulesIndex = toForwardSlashes(pathValue).indexOf('/node_modules/');
    if (nodeModulesIndex < 0) continue;
    const projectDirectory = toForwardSlashes(pathValue).slice(0, nodeModulesIndex) || '/';
    if (existsSync(join(projectDirectory, 'package.json'))) {
      return {
        installationType: 'package-local',
        // pnpm links every package from `node_modules/.pnpm`, also in a project without a lockfile.
        packageManager: normalizedPaths.some((normalizedPath) => normalizedPath.includes('/node_modules/.pnpm/'))
          ? 'pnpm'
          : getProjectPackageManager(projectDirectory),
        isDevDependency: isDevDependency(projectDirectory)
      };
    }
  }
  return { installationType: 'package-global', packageManager: 'npm' };
};

export const detectInstallationType = async ({
  env = process.env,
  execPath = process.execPath,
  scriptPath = process.argv[1]
}: { env?: NodeJS.ProcessEnv; execPath?: string; scriptPath?: string } = {}): Promise<InstallationDetection> => {
  const launcherPackageDirectory = env[LAUNCHER_PACKAGE_DIRECTORY_ENV];
  if (launcherPackageDirectory) {
    return classifyPackageInstallation(await withRealPaths([env[LAUNCHER_SCRIPT_ENV], launcherPackageDirectory]));
  }

  // Started without the npm launcher, or by an older launcher that does not set the variables above.
  const paths = await withRealPaths([execPath, scriptPath]);
  // The `stacktape` PyPI package (uvx, uv, pipx or pip) runs the release its launcher unpacked into this directory.
  if (paths.some((pathValue) => isWithin(pathValue, localStatePaths.pythonPackageReleasesDirectory()))) {
    return { installationType: 'python-package' };
  }
  const nativeBinDirectory = normalizePath(localStatePaths.nativeInstallBinDirectory());
  if (paths.some((pathValue) => normalizePath(dirname(pathValue)) === nativeBinDirectory)) {
    return { installationType: 'native' };
  }
  if (paths.some((pathValue) => pathValue.includes('/node_modules/'))) {
    return classifyPackageInstallation(paths);
  }
  return { installationType: 'unknown' };
};

/** The installer `stacktape upgrade` runs on each platform. `publish-install-scripts.ts` must publish every one. */
export const INSTALLER_SCRIPT_NAMES: { [_platform in SupportedPlatform]: string } = {
  win: 'windows.ps1',
  'win-arm': 'windows-arm.ps1',
  linux: 'linux.sh',
  'linux-arm': 'linux-arm.sh',
  alpine: 'alpine.sh',
  macos: 'macos.sh',
  'macos-arm': 'macos-arm.sh'
};

export const getInstallerUrl = (installsUrl: string, platform: SupportedPlatform = getPlatform()) =>
  `${installsUrl}/${INSTALLER_SCRIPT_NAMES[platform]}`;

/** The command a person runs to install. The upgrade itself runs the same installer from a file instead. */
export const getInstallCommand = ({ installerUrl, version }: { installerUrl: string; version: string }) =>
  installerUrl.endsWith('.ps1')
    ? `$env:STACKTAPE_VERSION='${version}'; irm ${installerUrl} | iex`
    : `curl -fsSL ${installerUrl} | STACKTAPE_VERSION=${version} sh`;

const getPackageCommand = (
  { installationType, packageManager = 'npm', isDevDependency: isDev }: InstallationDetection,
  packageSpec: string
) => {
  if (installationType === 'package-temporary') {
    return {
      npm: `npx ${packageSpec}`,
      pnpm: `pnpm dlx ${packageSpec}`,
      bun: `bunx ${packageSpec}`,
      yarn: `yarn dlx ${packageSpec}`
    }[packageManager];
  }
  if (installationType === 'package-global') {
    return {
      npm: `npm install -g ${packageSpec}`,
      pnpm: `pnpm add -g ${packageSpec}`,
      bun: `bun add -g ${packageSpec}`,
      yarn: `yarn global add ${packageSpec}`
    }[packageManager];
  }
  return {
    npm: `npm install${isDev ? ' --save-dev' : ''} ${packageSpec}`,
    pnpm: `pnpm add${isDev ? ' -D' : ''} ${packageSpec}`,
    bun: `bun add${isDev ? ' --dev' : ''} ${packageSpec}`,
    yarn: `yarn add${isDev ? ' --dev' : ''} ${packageSpec}`
  }[packageManager];
};

// An exact version also crosses a major release or the preview tag, which `npm update` would not.
export const getUpgradeCommand = (
  installation: InstallationDetection,
  { installerUrl, version }: { installerUrl: string; version: string }
): string => {
  switch (installation.installationType) {
    case 'package-global':
    case 'package-local':
    case 'package-temporary':
      return getPackageCommand(installation, `stacktape@${version}`);
    case 'python-package':
      return `uvx stacktape@${toPythonPackageVersion(version)}`;
    default:
      return getInstallCommand({ installerUrl, version });
  }
};

/**
 * Runs the installer as a file with `STACKTAPE_VERSION` set. Windows Defender blocks a `powershell.exe` whose command
 * line downloads and runs a script (`iwr … | iex`), so the CLI downloads it itself.
 */
export const runNativeInstaller = async ({ installerUrl, version }: { installerUrl: string; version: string }) => {
  const response = await fetch(installerUrl, { signal: AbortSignal.timeout(30000) }).catch((cause) => {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_UPGRADE_DOWNLOAD_FAILED',
      message: `Could not download the Stacktape installer from ${installerUrl}.`,
      hints: 'Check your internet connection and run `stacktape upgrade` again.',
      cause
    });
  });
  if (!response.ok) {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_UPGRADE_DOWNLOAD_FAILED',
      message: `Could not download the Stacktape installer from ${installerUrl} (HTTP ${response.status}).`,
      hints: 'Run `stacktape upgrade` again later.'
    });
  }
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-upgrade-'));
  try {
    const isPowerShell = installerUrl.endsWith('.ps1');
    const scriptPath = join(directory, isPowerShell ? 'install.ps1' : 'install.sh');
    await writeFile(scriptPath, await response.text());
    const [command, args] = isPowerShell
      ? ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]]
      : ['sh', [scriptPath]];
    // The installer already printed why it failed, so the error does not repeat its output.
    await exec(command, args, { disableStdout: false, env: { STACKTAPE_VERSION: version } }).catch((error) => {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_UPGRADE_INSTALLER_FAILED',
        message: `The Stacktape installer failed${error?.exitCode ? ` with exit code ${error.exitCode}` : ''}.`,
        // `-ExecutionPolicy Bypass` cannot override a policy set by Group Policy; the printed command is not affected.
        hints: `${isPowerShell ? 'If PowerShell refused to run the script, run' : 'Run'} the installer yourself: ${getInstallCommand({ installerUrl, version })}`
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

/** Runs the package manager's global install. Its own output stays visible and explains a failure. */
export const runPackageManagerUpgrade = async (upgradeCommand: string) => {
  const [command, args] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-Command', upgradeCommand]]
      : ['sh', ['-c', upgradeCommand]];
  await exec(command, args, { disableStdout: false, env: withoutLauncherVariables() }).catch((error) => {
    const output = `${error?.stderr ?? ''}\n${error?.stdout ?? ''}`;
    throw new CliError({
      category: 'CLI',
      code: 'CLI_UPGRADE_COMMAND_FAILED',
      message: `\`${upgradeCommand}\` failed${error?.exitCode ? ` with exit code ${error.exitCode}` : ''}.`,
      hints: /EACCES|EPERM|permission denied/i.test(output)
        ? `Your global package folder needs administrator rights. Run the command yourself with them, for example: sudo ${upgradeCommand}`
        : `Fix the problem in the output above and run \`${upgradeCommand}\` yourself.`
    });
  });
};

/** The launcher variables of this process describe the old installation, not the one a child process starts. */
const withoutLauncherVariables = () => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env[LAUNCHER_SCRIPT_ENV];
  delete env[LAUNCHER_PACKAGE_DIRECTORY_ENV];
  return env;
};

const runCommand = (command: string, args: string[], timeoutMs: number) =>
  new Promise<string>((resolvePromise, reject) => {
    execFile(
      command,
      args,
      { env: withoutLauncherVariables(), timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolvePromise(`${stdout}\n${stderr}`)
    );
  });

/** The first `stacktape` command on PATH, as the user's next command will find it. */
const findStacktapeOnPath = async (): Promise<string | undefined> => {
  try {
    const output =
      process.platform === 'win32'
        ? await runCommand('where.exe', ['stacktape'], 10000)
        : await runCommand('sh', ['-c', 'command -v stacktape'], 10000);
    return output
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim();
  } catch {
    return undefined;
  }
};

/**
 * The version the `stacktape` command on PATH runs. The first run of a new npm package also downloads its binary, so
 * this can take a while.
 */
const getVersionOnPath = async (commandPath: string) => {
  const output =
    process.platform === 'win32'
      ? await runCommand('cmd.exe', ['/d', '/s', '/c', 'stacktape version'], 300000)
      : await runCommand(commandPath, ['version'], 300000);
  return /Stacktape version: (\S+?)\.?\s*$/m.exec(stripAnsi(output))?.[1];
};

/**
 * A package manager or installer can succeed and still leave an older `stacktape` first on PATH, for example when
 * Stacktape is installed by two package managers. The upgrade succeeds only when the command the user runs next is the
 * new version.
 */
export const verifyUpgradeOnPath = async ({ version, installedBy }: { version: string; installedBy: string }) => {
  const commandPath = await findStacktapeOnPath();
  if (!commandPath) return;
  const spinner = tuiManager.createSpinner({ text: 'Checking the version `stacktape` runs now' });
  let versionOnPath: string | undefined;
  try {
    versionOnPath = await getVersionOnPath(commandPath);
  } catch (error) {
    spinner.error(`Could not run ${commandPath}`);
    throw new CliError({
      category: 'CLI',
      code: 'CLI_UPGRADE_NOT_VERIFIED',
      message: `Stacktape ${version} was installed, but \`stacktape version\` failed, so the upgrade is not confirmed.`,
      hints: `Run \`stacktape version\` to see the error.`,
      cause: error
    });
  }
  if (versionOnPath === version) {
    spinner.success({ text: `\`stacktape\` runs ${version}` });
    return;
  }
  spinner.error(`\`stacktape\` still runs ${versionOnPath ?? 'another version'}`);
  throw new CliError({
    category: 'CLI',
    code: 'CLI_UPGRADE_NOT_ON_PATH',
    message: `\`${installedBy}\` installed Stacktape ${version}, but the \`stacktape\` command on your PATH (${commandPath}) still runs ${versionOnPath ?? 'another version'}.`,
    hints: [
      `Another Stacktape installation comes first on your PATH. List them with \`${process.platform === 'win32' ? 'where.exe stacktape' : 'which -a stacktape'}\` and remove the one you don't use.`
    ]
  });
};
