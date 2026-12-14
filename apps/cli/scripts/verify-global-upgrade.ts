import { existsSync, realpathSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { getLatestStacktapeRelease, isNewerStacktapeVersion } from '@utils/versioning';
import * as tar from 'tar';
import stripAnsi from 'strip-ansi';
import { assertInstalledCliVersion } from './release/verify-published-release';

/**
 * `stacktape upgrade` as a customer runs it: the candidate npm package installed globally by npm, bun and pnpm, each in
 * its own home, and `stacktape` started through PATH. The upgrade installs the newest published release from the real
 * registry, and the new launcher downloads that release from GitHub, so this needs the network. Unix only: Windows
 * global installs use command shims this scenario does not build.
 */

const REQUIRED_HELPER_LAMBDA_PREFIXES = [
  'stacktapeServiceLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'batchJobTriggerLambda'
];

type CommandResult = { exitCode: number; output: string };

const runCommand = ({ command, env, cwd }: { command: string; env: Record<string, string>; cwd: string }) => {
  const result = Bun.spawnSync({
    cmd: ['sh', '-c', command],
    cwd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 900_000
  });
  return {
    exitCode: result.exitCode ?? 1,
    output: stripAnsi(`${result.stdout.toString()}${result.stderr.toString()}`)
  } satisfies CommandResult;
};

const expectSuccess = (label: string, result: CommandResult) => {
  if (result.exitCode !== 0) throw new Error(`${label} exited with ${result.exitCode}:\n${result.output}`);
  return result.output;
};

const expectOutput = (label: string, output: string, expected: string[], forbidden: string[] = []) => {
  console.info(`\n--- ${label} ---\n${output.trim()}\n`);
  for (const text of expected) {
    if (!output.includes(text)) throw new Error(`${label} did not print "${text}":\n${output}`);
  }
  for (const text of forbidden) {
    if (output.includes(text)) throw new Error(`${label} printed "${text}":\n${output}`);
  }
};

const which = (command: string) => {
  const result = Bun.spawnSync({ cmd: ['sh', '-c', `command -v ${command}`], stdout: 'pipe' });
  const path = result.stdout.toString().trim();
  return result.exitCode === 0 && path ? path : undefined;
};

/** What the launcher writes after it downloads and extracts the release, so the candidate never downloads itself. */
const populateLauncherCache = async ({
  packageDirectory,
  archivePath,
  version,
  launcherPlatformKey
}: {
  packageDirectory: string;
  archivePath: string;
  version: string;
  launcherPlatformKey: string;
}) => {
  const binDirectory = join(packageDirectory, 'bin');
  await tar.x({ file: archivePath, cwd: binDirectory });
  await writeFile(
    join(binDirectory, '.stacktape-install.json'),
    JSON.stringify({
      version,
      platformKey: launcherPlatformKey,
      helperLambdas: REQUIRED_HELPER_LAMBDA_PREFIXES,
      installedAt: new Date(0).toISOString()
    })
  );
};

export const verifyGlobalUpgrades = async ({
  tarballPath,
  archivePath,
  version,
  fixtureDirectory,
  launcherPlatformKey
}: {
  tarballPath: string;
  archivePath: string;
  version: string;
  fixtureDirectory: string;
  launcherPlatformKey: string;
}) => {
  if (process.platform === 'win32') throw new Error('The global upgrade scenario runs on macOS and Linux only.');
  const root = join(fixtureDirectory, 'global-upgrade');
  const home = join(root, 'home');
  const tools = join(root, 'tools');
  await mkdir(home, { recursive: true });
  await mkdir(tools, { recursive: true });
  // Only the package managers and Node are on PATH, never a Stacktape the machine already has.
  for (const tool of ['node', 'npm', 'npx', 'pnpm', 'bun']) {
    const path = which(tool);
    if (!path) throw new Error(`The global upgrade scenario needs ${tool} on PATH.`);
    await symlink(path, join(tools, tool));
  }
  const prefixes = { npm: join(root, 'npm'), bun: join(root, 'bun'), pnpm: join(root, 'pnpm') };
  const binDirectories = {
    npm: join(prefixes.npm, 'bin'),
    bun: join(prefixes.bun, 'bin'),
    pnpm: join(prefixes.pnpm, 'bin')
  };
  const environment = (path: string[]) => ({
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    npm_config_prefix: prefixes.npm,
    BUN_INSTALL: prefixes.bun,
    PNPM_HOME: prefixes.pnpm,
    PATH: [...path, tools, '/usr/bin', '/bin'].join(delimiter),
    STP_DISABLE_TELEMETRY: '1',
    TERM: 'dumb'
  });
  const allBinDirectories = Object.values(binDirectories);

  const { version: latestVersion } = await getLatestStacktapeRelease(undefined, version);
  // A candidate newer than the published release upgrades to it through `--newVersion`, the same install path.
  const upgradeCommand = isNewerStacktapeVersion(latestVersion, version)
    ? 'stacktape upgrade'
    : `stacktape upgrade --newVersion ${latestVersion}`;

  const installs = {
    npm: `npm install -g --no-fund --no-audit ${tarballPath}`,
    bun: `bun add -g ${tarballPath}`,
    pnpm: `pnpm add -g ${tarballPath}`
  };
  for (const [manager, command] of Object.entries(installs) as [keyof typeof installs, string][]) {
    expectSuccess(`${manager} global install`, runCommand({ command, env: environment(allBinDirectories), cwd: root }));
    const launcher = realpathSync(join(binDirectories[manager], 'stacktape'));
    // pnpm's command is a shell shim; its target is the package's launcher.
    const packageDirectory =
      manager === 'pnpm'
        ? realpathSync(
            /"\$basedir\/([^"]+\/stacktape\/bin\/stacktape\.js)"/
              .exec(await Bun.file(launcher).text())![1]!
              .replace(/^/, `${binDirectories.pnpm}/`)
              .replace(/\/bin\/stacktape\.js$/, '')
          )
        : dirname(dirname(launcher));
    await populateLauncherCache({ packageDirectory, archivePath, version, launcherPlatformKey });
    assertInstalledCliVersion(
      expectSuccess(
        `${manager} candidate`,
        runCommand({ command: 'stacktape version', env: environment([binDirectories[manager]]), cwd: root })
      ),
      version
    );
  }

  // An older installation that comes first on PATH: the pnpm installation is upgraded by its full path while the npm
  // one, still at the candidate, is what the user's next `stacktape` runs. The install succeeds, but the upgrade fails.
  const shadowedUpgrade = runCommand({
    command: `${binDirectories.pnpm}/${upgradeCommand}`,
    env: environment([binDirectories.npm, binDirectories.pnpm]),
    cwd: root
  });
  if (shadowedUpgrade.exitCode === 0)
    throw new Error(`A shadowed upgrade reported success:\n${shadowedUpgrade.output}`);
  expectOutput(
    'shadowed pnpm upgrade',
    shadowedUpgrade.output,
    [
      `pnpm add -g stacktape@${latestVersion}`,
      `the \`stacktape\` command on your PATH (${binDirectories.npm}/stacktape) still runs ${version}`
    ],
    ['Stacktape upgraded']
  );
  assertInstalledCliVersion(
    expectSuccess(
      'pnpm upgraded',
      runCommand({ command: 'stacktape version', env: environment([binDirectories.pnpm]), cwd: root })
    ),
    latestVersion
  );

  // A native installation of the same version makes the npm launcher run that binary. The upgrade still belongs to npm:
  // upgrading the native installation would leave the npm command, which comes first on PATH, at the old version.
  const nativeDirectory = join(home, '.stacktape', 'bin');
  await mkdir(nativeDirectory, { recursive: true });
  await tar.x({ file: archivePath, cwd: nativeDirectory });
  const npmUpgrade = expectSuccess(
    'npm global upgrade',
    runCommand({ command: upgradeCommand, env: environment([binDirectories.npm]), cwd: root })
  );
  expectOutput(
    'npm global upgrade',
    npmUpgrade,
    [
      `npm install -g stacktape@${latestVersion}`,
      `\`stacktape\` runs ${latestVersion}`,
      `Stacktape upgraded to ${latestVersion}.`
    ],
    ['installer from']
  );
  assertInstalledCliVersion(
    expectSuccess(
      'npm upgraded',
      runCommand({ command: 'stacktape version', env: environment([binDirectories.npm]), cwd: root })
    ),
    latestVersion
  );

  // A bun global installation upgrades with bun.
  const bunUpgrade = expectSuccess(
    'bun global upgrade',
    runCommand({ command: upgradeCommand, env: environment([binDirectories.bun]), cwd: root })
  );
  expectOutput('bun global upgrade', bunUpgrade, [
    `bun add -g stacktape@${latestVersion}`,
    `\`stacktape\` runs ${latestVersion}`,
    `Stacktape upgraded to ${latestVersion}.`
  ]);

  // A project dependency is upgraded by the project's package manager: the upgrade only prints the command, also when
  // it runs from a subdirectory of the project.
  const project = join(root, 'project');
  await mkdir(join(project, 'src'), { recursive: true });
  await writeFile(join(project, 'package.json'), JSON.stringify({ private: true }));
  expectSuccess(
    'project install',
    runCommand({ command: `pnpm add -D ${tarballPath}`, env: environment(allBinDirectories), cwd: project })
  );
  const projectPackage = realpathSync(join(project, 'node_modules', 'stacktape'));
  await populateLauncherCache({ packageDirectory: projectPackage, archivePath, version, launcherPlatformKey });
  const projectUpgrade = expectSuccess(
    'project upgrade',
    runCommand({ command: `../node_modules/.bin/${upgradeCommand}`, env: environment([]), cwd: join(project, 'src') })
  );
  expectOutput(
    'project upgrade',
    projectUpgrade,
    [`pnpm add -D stacktape@${latestVersion}`, 'Stacktape is a dependency of your project'],
    ['Stacktape upgraded']
  );
  if (!existsSync(join(projectPackage, 'bin', 'stacktape')))
    throw new Error('The project upgrade changed the project.');

  return { latestVersion };
};
