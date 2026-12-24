import { createDetachedActivity } from '@application-services/operation-manager';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import ci from 'ci-info';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localStatePaths } from 'src/config/local-state-paths';
import { dependencyInstaller, getMissingNpmCiCommands, isRunnerCompletedInstall } from './dependency-installer';
import { NPM_RUN_PROJECT_SCRIPTS, npmRunPackageScripts } from './es-install-scripts';

let root: string;
/** A completed `npm ci` of an npm workspace, kept read-only; each test works on a copy. */
let seed: string;

const writeJson = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

const npm = (cwd: string, ...args: string[]) => {
  const result = spawnSync('npm', [...args, '--no-audit', '--no-fund', '--offline'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(root, 'npm-cache') }
  });
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} failed:\n${result.stderr}`);
};

/** A local tarball, so the fixture installs without a registry. */
const packDependency = async (
  name: string,
  {
    installScript,
    command,
    ...manifest
  }: Record<string, unknown> & {
    installScript?: string;
    /** What the command named after the package runs. */ command?: string;
  } = {}
) => {
  const directory = join(root, 'packages-src', name);
  await mkdir(directory, { recursive: true });
  await writeJson(join(directory, 'package.json'), {
    name,
    version: '1.0.0',
    ...manifest,
    ...(installScript !== undefined && { scripts: { postinstall: 'node install.js' } }),
    ...(command !== undefined && { bin: 'command.js' })
  });
  await writeFile(join(directory, 'index.js'), `module.exports = '${name}';\n`);
  if (installScript !== undefined) await writeFile(join(directory, 'install.js'), installScript);
  if (command !== undefined) await writeFile(join(directory, 'command.js'), `#!/usr/bin/env node\n${command}`);
  npm(directory, 'pack', '--pack-destination', join(root, 'vendor'));
  return `file:../vendor/${name}-1.0.0.tgz`;
};

const copySeed = async (name: string) => {
  const directory = join(root, name);
  await cp(seed, directory, { recursive: true, verbatimSymlinks: true });
  return directory;
};

const verify = (installDir: string) =>
  getMissingNpmCiCommands({ installDir, lockfilePath: join(installDir, 'package-lock.json') });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'stacktape-dependency-installer-'));
  await mkdir(join(root, 'vendor'));
  const plain = await packDependency('fixture-plain');
  // npm skips an optional package built for another platform; esbuild's platform packages are installed this way.
  const otherPlatform = await packDependency('fixture-other-platform', {
    os: [process.platform === 'darwin' ? 'win32' : 'darwin']
  });
  // An optional package this machine can install.
  const optional = await packDependency('fixture-optional');
  seed = join(root, 'seed');
  await mkdir(join(seed, 'packages', 'util'), { recursive: true });
  await mkdir(join(seed, 'packages', 'functions'), { recursive: true });
  await writeJson(join(seed, 'package.json'), {
    name: 'shop',
    private: true,
    workspaces: ['packages/*'],
    dependencies: { 'fixture-plain': plain },
    optionalDependencies: { 'fixture-other-platform': otherPlatform, 'fixture-optional': optional }
  });
  await writeJson(join(seed, 'packages', 'util', 'package.json'), { name: '@shop/util', version: '1.0.0' });
  await writeJson(join(seed, 'packages', 'functions', 'package.json'), {
    name: '@shop/functions',
    version: '1.0.0',
    dependencies: { '@shop/util': '1.0.0' }
  });
  npm(seed, 'install');
  await rm(join(seed, 'node_modules'), { recursive: true });
  npm(seed, 'ci');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('a completed npm ci in an npm workspace', () => {
  test('is recognised, with the workspace links and a skipped package for another platform', async () => {
    const lockfile = JSON.parse(await readFile(join(seed, 'package-lock.json'), 'utf8'));
    expect(lockfile.packages['node_modules/@shop/util']).toMatchObject({ link: true, resolved: 'packages/util' });
    expect(lockfile.packages['node_modules/fixture-other-platform']).toMatchObject({ optional: true });
    expect(await verify(await copySeed('complete'))).toEqual([]);
  });

  test('is refused when a workspace manifest changed its dependencies', async () => {
    const directory = await copySeed('changed-workspace');
    const manifestPath = join(directory, 'packages', 'functions', 'package.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeJson(manifestPath, {
      ...manifest,
      dependencies: { ...manifest.dependencies, 'fixture-plain': '1.0.0' }
    });
    expect(await verify(directory)).toBeNull();
  });

  test.each([
    ['the project', 'package.json', { postinstall: 'prisma generate' }, [NPM_RUN_PROJECT_SCRIPTS]],
    ['a workspace', 'packages/util/package.json', { prepare: 'husky' }, [npmRunPackageScripts(['@shop/util'])]],
    // A patch that only adds lines applies twice, and any other script may edit packages too.
    ['the project', 'package.json', { postinstall: 'patch-package' }, null],
    ['a workspace', 'packages/util/package.json', { postinstall: 'patch-package' }, null],
    ['the project', 'package.json', { postinstall: 'prisma generate && patch-package' }, null],
    ['the project', 'package.json', { prepare: 'husky', postprepare: 'node edit-packages.js' }, null]
  ])('with a script of %s, %s %j, runs %j', async (_owner, path, scripts, commands) => {
    const directory = await mkdtemp(join(root, 'own-script-'));
    await cp(seed, directory, { recursive: true, verbatimSymlinks: true });
    const manifest = JSON.parse(await readFile(join(directory, path), 'utf8'));
    await writeJson(join(directory, path), { ...manifest, scripts });
    expect(await verify(directory)).toEqual(commands);
  });

  test('is refused when the project has a script npm runs only after it changed the tree', async () => {
    const directory = await copySeed('dependencies-script');
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    await writeJson(join(directory, 'package.json'), { ...manifest, scripts: { dependencies: 'node patch.js' } });
    expect(await verify(directory)).toBeNull();
  });

  test('is refused when the workspace patterns changed', async () => {
    const directory = await copySeed('changed-patterns');
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    await writeJson(join(directory, 'package.json'), { ...manifest, workspaces: ['packages/*', 'apps/*'] });
    expect(await verify(directory)).toBeNull();
  });

  test('is refused when a workspace link points somewhere else', async () => {
    const directory = await copySeed('moved-link');
    await rm(join(directory, 'node_modules', '@shop', 'util'));
    await symlink('../../packages/functions', join(directory, 'node_modules', '@shop', 'util'));
    expect(await verify(directory)).toBeNull();
  });

  test('is refused when a package that is not optional is missing from what npm installed', async () => {
    const directory = await copySeed('interrupted');
    const hiddenPath = join(directory, 'node_modules', '.package-lock.json');
    const hidden = JSON.parse(await readFile(hiddenPath, 'utf8'));
    delete hidden.packages['node_modules/fixture-plain'];
    await writeJson(hiddenPath, hidden);
    expect(await verify(directory)).toBeNull();
  });

  test('is refused when an optional package this machine supports is missing', async () => {
    // As after `npm ci --omit=optional`, or an older cached tree restored after the dependency was added.
    const directory = await copySeed('omitted-optional');
    await rm(join(directory, 'node_modules'), { recursive: true });
    npm(directory, 'ci', '--omit=optional');
    const hidden = JSON.parse(await readFile(join(directory, 'node_modules', '.package-lock.json'), 'utf8'));
    expect(hidden.packages).not.toHaveProperty(['node_modules/fixture-optional']);
    expect(await verify(directory)).toBeNull();
  });
});

describe("a pipeline's npm ci with install scripts", () => {
  const { isCI } = ci;
  const environment = {
    npm_config_cache: process.env.npm_config_cache,
    npm_config_offline: process.env.npm_config_offline
  };

  afterEach(() => {
    Object.assign(ci, { isCI });
    for (const [name, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const runInCi = async (directory: string) => {
    Object.assign(ci, { isCI: true });
    Object.assign(process.env, { npm_config_cache: join(root, 'npm-cache'), npm_config_offline: 'true' });
    await dependencyInstaller.install({ rootProjectDirPath: directory, activity: createDetachedActivity() });
  };

  test('is kept and only the scripts run again; it is installed again when one of them fails', async () => {
    const scripted = await packDependency('fixture-scripted', {
      // Works once, like a script that needs the package as it was unpacked.
      installScript: "require('node:fs').writeFileSync('built', '', { flag: 'wx' });\n"
    });
    const built = 'node_modules/fixture-scripted/built';
    // Stand-ins for two commands that are safe to repeat; each records its run.
    const prisma = await packDependency('prisma', {
      command: `const fs = require('node:fs');\nfs.copyFileSync('${built}', 'generated');\n`
    });
    const husky = await packDependency('husky', {
      command: "require('node:fs').appendFileSync('prepared', 'once ');\n"
    });
    const directory = join(root, 'scripted');
    const workspace = join(directory, 'packages', 'tool');
    await mkdir(workspace, { recursive: true });
    await writeJson(join(workspace, 'package.json'), {
      name: '@scripted/tool',
      version: '1.0.0',
      scripts: { prepare: 'husky' }
    });
    await writeJson(join(directory, 'package.json'), {
      name: 'scripted',
      private: true,
      workspaces: ['packages/*'],
      scripts: { postinstall: 'prisma generate' },
      dependencies: { 'fixture-scripted': scripted, husky, prisma }
    });
    npm(directory, 'install', '--package-lock-only', '--ignore-scripts');
    npm(directory, 'ci', '--ignore-scripts');
    expect(await verify(directory)).toEqual([npmRunPackageScripts(['fixture-scripted']), NPM_RUN_PROJECT_SCRIPTS]);
    // Only npm ci, which unpacks the package again, removes this file.
    const sentinel = 'node_modules/fixture-scripted/sentinel';
    await writeFile(join(directory, sentinel), '');
    // npm before 11 runs a workspace's `prepare` even with --ignore-scripts.
    await rm(join(workspace, 'prepared'), { force: true });
    await runInCi(directory);
    expect(await readFile(join(workspace, 'prepared'), 'utf8')).toBe('once ');
    // The project's script reads what the package's script wrote, so they ran in npm's order.
    expect(existsSync(join(directory, 'generated'))).toBe(true);
    expect(existsSync(join(directory, sentinel))).toBe(true);

    const scriptsRanBefore = join(root, 'scripted-again');
    await cp(directory, scriptsRanBefore, { recursive: true, verbatimSymlinks: true });
    await rm(localStatePaths.dependencyInstallHashFile({ installDirectory: scriptsRanBefore }));
    await runInCi(scriptsRanBefore);
    expect(existsSync(join(scriptsRanBefore, built))).toBe(true);
    expect(existsSync(join(scriptsRanBefore, sentinel))).toBe(false);
  });

  test.each([
    ['the project', 'package.json'],
    ['a workspace', 'packages/tool/package.json']
  ])('is installed again when %s patches packages, so that no patch is applied twice', async (_owner, path) => {
    const plain = await packDependency('fixture-plain');
    const patchPackage = await packDependency('patch-package', {
      command: "require('node:fs').appendFileSync(require.resolve('fixture-plain'), 'exports.patched;\\n');\n"
    });
    const directory = await mkdtemp(join(root, 'patched-'));
    await mkdir(join(directory, 'packages', 'tool'), { recursive: true });
    await writeJson(join(directory, 'package.json'), {
      name: 'patched',
      private: true,
      workspaces: ['packages/*'],
      dependencies: { 'fixture-plain': plain, 'patch-package': patchPackage }
    });
    await writeJson(join(directory, 'packages', 'tool', 'package.json'), { name: '@patched/tool', version: '1.0.0' });
    const manifest = JSON.parse(await readFile(join(directory, path), 'utf8'));
    await writeJson(join(directory, path), { ...manifest, scripts: { postinstall: 'patch-package' } });
    npm(directory, 'install', '--package-lock-only', '--ignore-scripts');
    npm(directory, 'ci');
    const patched = join(directory, 'node_modules', 'fixture-plain', 'index.js');
    const once = await readFile(patched, 'utf8');
    expect(once.match(/patched/g)).toHaveLength(1);
    await runInCi(directory);
    expect(await readFile(patched, 'utf8')).toBe(once);
  });

  test('is installed again when a cache brought a binary of another CPU, which its script would keep', async () => {
    // Like bcrypt 5 and ffmpeg-static, the script does nothing when its file exists. The bytes are an ELF header.
    const downloaded = await packDependency('fixture-downloaded', {
      installScript: `const { existsSync, writeFileSync } = require('node:fs');
const header = Buffer.from('7f454c4602010100000000000000000003003e00', 'hex');
if (process.arch === 'arm64') header[18] = 0xb7;
if (!existsSync('tool')) writeFileSync('tool', header);
`
    });
    const directory = join(root, 'downloaded');
    await mkdir(directory);
    await writeJson(join(directory, 'package.json'), {
      name: 'downloaded',
      private: true,
      dependencies: { 'fixture-downloaded': downloaded }
    });
    npm(directory, 'install');
    const tool = join(directory, 'node_modules', 'fixture-downloaded', 'tool');
    const forThisMachine = await readFile(tool);
    const forAnotherCpu = Buffer.from(forThisMachine);
    forAnotherCpu[18] = process.arch === 'arm64' ? 0x3e : 0xb7;
    await writeFile(tool, forAnotherCpu);
    expect(await verify(directory)).toBeNull();
    await runInCi(directory);
    expect(await readFile(tool)).toEqual(forThisMachine);
  });
});

describe("the runner's completed install", () => {
  const variables = ['STP_RUNNER_INSTALLED_DEPENDENCIES', 'STP_RUNNER_INSTALLED_LOCKFILE'] as const;
  const previous = variables.map((name) => process.env[name]);
  afterEach(() => {
    variables.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  });
  const runnerInstalled = (directory: string, lockfile: string) => {
    process.env.STP_RUNNER_INSTALLED_DEPENDENCIES = directory;
    process.env.STP_RUNNER_INSTALLED_LOCKFILE = lockfile;
  };
  const npmProject = (installDir: string) => ({
    installDir,
    lockfilePath: join(installDir, 'package-lock.json'),
    packageManager: 'npm' as const,
    packageManagerDeclaration: undefined
  });

  test('counts only for the directory and lockfile the runner names, and only with node_modules', async () => {
    const installed = await copySeed('runner-installed');
    const other = await copySeed('runner-other');
    expect(await isRunnerCompletedInstall(npmProject(installed))).toBe(false);
    runnerInstalled(installed, 'package-lock.json');
    expect(await isRunnerCompletedInstall(npmProject(installed))).toBe(true);
    expect(await isRunnerCompletedInstall(npmProject(join(installed, 'packages', '..')))).toBe(true);
    expect(await isRunnerCompletedInstall(npmProject(other))).toBe(false);
    delete process.env.STP_RUNNER_INSTALLED_LOCKFILE;
    expect(await isRunnerCompletedInstall(npmProject(installed))).toBe(false);
    await rm(join(installed, 'node_modules'), { recursive: true });
    runnerInstalled(installed, 'package-lock.json');
    expect(await isRunnerCompletedInstall(npmProject(installed))).toBe(false);
  });

  test('does not count when the runner followed another lockfile than this CLI', async () => {
    // The runner prefers bun.lock; the CLI follows package-lock.json and must not ship what bun resolved.
    const directory = await copySeed('runner-other-lockfile');
    await writeFile(join(directory, 'bun.lock'), '{}');
    runnerInstalled(directory, 'bun.lock');
    expect(await isRunnerCompletedInstall(npmProject(directory))).toBe(false);
    // Without a lockfile the CLI picks its package manager from the manifest, not from the runner.
    expect(await isRunnerCompletedInstall({ ...npmProject(directory), lockfilePath: null })).toBe(false);
  });

  test('counts for pnpm only when the CLI would also run the pnpm on PATH', async () => {
    const directory = await mkdtemp(join(root, 'runner-pnpm-'));
    await mkdir(join(directory, 'node_modules'));
    const lockfilePath = join(directory, 'pnpm-lock.yaml');
    const pnpmProject = (packageManagerDeclaration?: string) => ({
      installDir: directory,
      lockfilePath,
      packageManager: 'pnpm' as const,
      packageManagerDeclaration
    });
    runnerInstalled(directory, 'pnpm-lock.yaml');
    await writeFile(lockfilePath, "lockfileVersion: '9.0'\n");
    expect(await isRunnerCompletedInstall(pnpmProject())).toBe(true);
    // A declared pnpm, or the one a v6 lockfile needs, is what the CLI installs with; the runner's pnpm may differ.
    expect(await isRunnerCompletedInstall(pnpmProject('pnpm@9.15.0'))).toBe(false);
    await writeFile(lockfilePath, "lockfileVersion: '6.0'\n");
    expect(await isRunnerCompletedInstall(pnpmProject())).toBe(false);
  });

  test('is kept as it is: no package manager runs, and the marker vouches for it afterwards', async () => {
    const directory = await copySeed('runner-kept');
    // npm ci would delete this file with the rest of node_modules.
    await writeFile(join(directory, 'node_modules', 'sentinel'), 'installed by the runner');
    runnerInstalled(directory, 'package-lock.json');
    await dependencyInstaller.install({
      rootProjectDirPath: join(directory, 'packages', 'functions'),
      activity: createDetachedActivity()
    });
    expect(await readFile(join(directory, 'node_modules', 'sentinel'), 'utf8')).toBe('installed by the runner');
    const marker = JSON.parse(
      await readFile(localStatePaths.dependencyInstallHashFile({ installDirectory: directory }), 'utf8')
    );
    expect(marker.installedDirectDependencies).toEqual(['fixture-optional', 'fixture-plain']);
  });
});
