import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliError } from '@utils/errors';
import { getLatestStacktapeRelease, isNewerStacktapeVersion, toPythonPackageVersion } from '@utils/versioning';
import { localStatePaths } from 'src/config/local-state-paths';
import {
  classifyPackageInstallation,
  detectInstallationType,
  getInstallerUrl,
  getUpgradeCommand,
  runNativeInstaller
} from './utils';

const originalFetch = globalThis.fetch;
const temporaryDirectories: string[] = [];

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const serveChannels = (latestVersions: Record<string, string>) => {
  const requested: string[] = [];
  const serve = async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url);
    const host = new URL(url).host;
    return Response.json({ latestVersion: latestVersions[host] });
  };
  globalThis.fetch = Object.assign(serve, { preconnect: originalFetch.preconnect });
  return requested;
};

describe('stacktape upgrade', () => {
  test('compares preview, stable and development versions', () => {
    expect(isNewerStacktapeVersion('4.0.0-preview.11', '4.0.0-preview.10')).toBe(true);
    expect(isNewerStacktapeVersion('4.0.0-preview.10', '4.0.0-preview.10')).toBe(false);
    expect(isNewerStacktapeVersion('4.0.0', '4.0.0-preview.11')).toBe(true);
    expect(isNewerStacktapeVersion('3.7.1', '4.0.0-preview.10')).toBe(false);
    expect(isNewerStacktapeVersion('4.0.1', 'dev-4.0.0')).toBe(true);
    expect(isNewerStacktapeVersion('4.0.0', 'dev')).toBe(false);
  });

  test('preview builds follow the preview channel until a newer stable release exists', async () => {
    const requested = serveChannels({
      'installs.stacktape.com': '3.7.1',
      'installs-preview.stacktape.com': '4.0.0-preview.11'
    });
    expect(await getLatestStacktapeRelease(undefined, '4.0.0-preview.10')).toEqual({
      version: '4.0.0-preview.11',
      installsUrl: 'https://installs-preview.stacktape.com'
    });
    expect(requested).toHaveLength(2);

    serveChannels({ 'installs.stacktape.com': '4.0.0', 'installs-preview.stacktape.com': '4.0.0-preview.11' });
    expect(await getLatestStacktapeRelease(undefined, '4.0.0-preview.11')).toEqual({
      version: '4.0.0',
      installsUrl: 'https://installs.stacktape.com'
    });

    const stableRequests = serveChannels({ 'installs.stacktape.com': '4.0.1' });
    expect((await getLatestStacktapeRelease(undefined, '4.0.0')).version).toBe('4.0.1');
    expect(stableRequests).toEqual(['https://installs.stacktape.com/_data.json']);

    serveChannels({ 'installs-preview.stacktape.com': '4.0.0-preview.11' });
    expect((await getLatestStacktapeRelease(undefined, '4.0.0-preview.10')).version).toBe('4.0.0-preview.11');
    serveChannels({});
    await expect(getLatestStacktapeRelease(undefined, '4.0.0-preview.10')).rejects.toThrow(
      'has no valid latestVersion'
    );
  });

  test('prints exact-version commands, so a major release or a preview is not skipped', () => {
    const target = {
      installerUrl: getInstallerUrl('https://installs-preview.stacktape.com', 'macos-arm'),
      version: '4.0.0-preview.11'
    };
    expect(getUpgradeCommand({ installationType: 'unknown' }, target)).toBe(
      'curl -fsSL https://installs-preview.stacktape.com/macos-arm.sh | STACKTAPE_VERSION=4.0.0-preview.11 sh'
    );
    expect(
      getUpgradeCommand({ installationType: 'unknown' }, { ...target, installerUrl: getInstallerUrl('x', 'win') })
    ).toBe("$env:STACKTAPE_VERSION='4.0.0-preview.11'; irm x/windows.ps1 | iex");
    expect(getUpgradeCommand({ installationType: 'package-global' }, target)).toBe(
      'npm install -g stacktape@4.0.0-preview.11'
    );
    expect(getUpgradeCommand({ installationType: 'package-local', packageManager: 'pnpm' }, target)).toBe(
      'pnpm add stacktape@4.0.0-preview.11'
    );
    expect(getUpgradeCommand({ installationType: 'package-global', packageManager: 'yarn' }, target)).toBe(
      'yarn global add stacktape@4.0.0-preview.11'
    );
    expect(
      getUpgradeCommand({ installationType: 'package-local', packageManager: 'bun', isDevDependency: true }, target)
    ).toBe('bun add --dev stacktape@4.0.0-preview.11');
    expect(getUpgradeCommand({ installationType: 'package-temporary', packageManager: 'npm' }, target)).toBe(
      'npx stacktape@4.0.0-preview.11'
    );
    expect(getUpgradeCommand({ installationType: 'python-package' }, target)).toBe('uvx stacktape@4.0.0rc11');
    expect(getUpgradeCommand({ installationType: 'python-package' }, { ...target, version: '4.1.0' })).toBe(
      'uvx stacktape@4.1.0'
    );
    expect(() => toPythonPackageVersion('4.0.0-beta.1')).toThrow('has no Python package version');
  });

  // Paths as npm 11, bun 1.4, pnpm 10 and 11, yarn 1, npx, bunx and pnpm dlx lay out the `stacktape` package.
  test('tells global, project and temporary npm package installations apart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-upgrade-spec-'));
    temporaryDirectories.push(root);
    const writeJson = async (path: string, value: unknown) => {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, JSON.stringify(value));
    };
    // Package managers keep a package.json in their global directories, which are not projects.
    await writeJson(join(root, 'bun/install/global/package.json'), { dependencies: { stacktape: '4.2.0' } });
    await writeJson(join(root, 'pnpm/global/v11/a1b2/package.json'), { dependencies: { stacktape: '4.2.0' } });
    await writeJson(join(root, 'yarn/global/package.json'), { dependencies: { stacktape: '4.2.0' } });
    await writeJson(join(root, 'app/package.json'), { devDependencies: { stacktape: '^4.1.0' } });
    await writeFile(join(root, 'app/pnpm-lock.yaml'), '');
    await writeJson(join(root, 'monorepo/package.json'), { workspaces: ['services/*'] });
    await writeJson(join(root, 'monorepo/services/api/package.json'), { dependencies: { stacktape: '^4.1.0' } });
    await writeFile(join(root, 'monorepo/bun.lock'), '');
    // npm's publishable lockfile decides before a Yarn lockfile further up.
    await writeFile(join(root, 'yarn.lock'), '');
    await writeJson(join(root, 'shrinkwrapped/package.json'), { dependencies: { stacktape: '^4.1.0' } });
    await writeFile(join(root, 'shrinkwrapped/npm-shrinkwrap.json'), '');

    const cases: [string[], ReturnType<typeof classifyPackageInstallation>][] = [
      [
        [`${root}/npm/bin/stacktape`, `${root}/npm/lib/node_modules/stacktape`],
        { installationType: 'package-global', packageManager: 'npm' }
      ],
      [
        ['C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\stacktape'],
        { installationType: 'package-global', packageManager: 'npm' }
      ],
      [
        [`${root}/bun/install/global/node_modules/stacktape`],
        { installationType: 'package-global', packageManager: 'bun' }
      ],
      [
        [
          `${root}/pnpm/global/v11/a1b2/node_modules/stacktape/bin/stacktape.js`,
          `${root}/pnpm/store/v11/links/@/stacktape/4.2.0/3498f4ff/node_modules/stacktape`
        ],
        { installationType: 'package-global', packageManager: 'pnpm' }
      ],
      [
        ['/home/dev/.local/share/pnpm/global/5/node_modules/.pnpm/stacktape@4.2.0/node_modules/stacktape'],
        { installationType: 'package-global', packageManager: 'pnpm' }
      ],
      [[`${root}/yarn/global/node_modules/stacktape`], { installationType: 'package-global', packageManager: 'yarn' }],
      [
        ['/home/dev/.npm/_npx/0a7000565fcf4891/node_modules/stacktape'],
        { installationType: 'package-temporary', packageManager: 'npm' }
      ],
      [
        ['/tmp/bunx-1000-stacktape@latest/node_modules/stacktape'],
        { installationType: 'package-temporary', packageManager: 'bun' }
      ],
      [
        ['/home/dev/.cache/pnpm/dlx/8f2e/19a1-2b3c/node_modules/stacktape'],
        { installationType: 'package-temporary', packageManager: 'pnpm' }
      ],
      [
        [
          `${root}/app/node_modules/.bin/stacktape`,
          `${root}/app/node_modules/.pnpm/stacktape@4.2.0/node_modules/stacktape`
        ],
        { installationType: 'package-local', packageManager: 'pnpm', isDevDependency: true }
      ],
      [
        [`${root}/monorepo/services/api/node_modules/stacktape`],
        { installationType: 'package-local', packageManager: 'bun', isDevDependency: false }
      ],
      [
        [`${root}/shrinkwrapped/node_modules/stacktape`],
        { installationType: 'package-local', packageManager: 'npm', isDevDependency: false }
      ]
    ];
    for (const [paths, expected] of cases) {
      expect({ paths, detection: classifyPackageInstallation(paths) }).toEqual({ paths, detection: expected });
    }
  });

  test('finds the npm package from its launcher, not from the compiled binary or the binary it chose', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-upgrade-spec-'));
    temporaryDirectories.push(root);
    const packageDirectory = join(root, 'lib/node_modules/stacktape');
    await mkdir(join(packageDirectory, 'bin'), { recursive: true });
    // Every compiled binary reports /$bunfs/root/... as its script, which once made every npm installation look like bun.
    expect(
      await detectInstallationType({
        env: {},
        execPath: join(packageDirectory, 'bin/stacktape'),
        scriptPath: '/$bunfs/root/stacktape'
      })
    ).toEqual({ installationType: 'package-global', packageManager: 'npm' });
    // The launcher runs a native installation of its own version, but `npm install -g` is what upgrades it.
    expect(
      await detectInstallationType({
        env: {
          STACKTAPE_LAUNCHER_SCRIPT: join(root, 'bin/stacktape'),
          STACKTAPE_LAUNCHER_PACKAGE_DIR: packageDirectory
        },
        execPath: join(localStatePaths.nativeInstallBinDirectory(), 'stacktape'),
        scriptPath: '/$bunfs/root/stacktape'
      })
    ).toEqual({ installationType: 'package-global', packageManager: 'npm' });
  });

  test('recognizes a release that the PyPI package launcher unpacked', async () => {
    const originalScriptPath = process.argv[1];
    try {
      process.argv[1] = join(localStatePaths.pythonPackageReleasesDirectory(), '4.0.1', 'stacktape');
      expect(await detectInstallationType({ env: {} })).toEqual({ installationType: 'python-package' });
      process.argv[1] = join(localStatePaths.nativeInstallBinDirectory(), 'stacktape');
      expect(await detectInstallationType({ env: {} })).toEqual({ installationType: 'native' });
    } finally {
      process.argv[1] = originalScriptPath;
    }
  });

  test.skipIf(process.platform === 'win32')('runs the downloaded installer as a file with the version', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'stacktape-upgrade-spec-'));
    temporaryDirectories.push(directory);
    const output = join(directory, 'ran');
    const server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === '/linux.sh'
          ? new Response(`#!/bin/sh\nprintf '%s %s' "$0" "$STACKTAPE_VERSION" > '${output}'\n`)
          : new URL(request.url).pathname === '/broken.sh'
            ? new Response('exit 3\n')
            : new Response('not found', { status: 404 })
    });
    try {
      await runNativeInstaller({ installerUrl: `${server.url}linux.sh`, version: '4.0.0-preview.11' });
      const [scriptPath, version] = (await readFile(output, 'utf8')).split(' ');
      expect(version).toBe('4.0.0-preview.11');
      expect(scriptPath).toEndWith('install.sh');
      expect(await Bun.file(scriptPath!).exists()).toBe(false);

      const failure = await runNativeInstaller({ installerUrl: `${server.url}missing.sh`, version: '4.0.0' }).catch(
        (error) => error
      );
      expect(failure).toBeInstanceOf(CliError);
      expect(failure.message).toContain('(HTTP 404)');

      const installerFailure = await runNativeInstaller({
        installerUrl: `${server.url}broken.sh`,
        version: '4.0.0'
      }).catch((error) => error);
      expect(installerFailure.code).toBe('CLI_UPGRADE_INSTALLER_FAILED');
      expect(installerFailure.message).toContain('exit code 3');
    } finally {
      await server.stop(true);
    }
  });
});
