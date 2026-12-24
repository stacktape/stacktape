import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import * as tar from 'tar';
import { generateReleaseChecksums } from '../../checksums';
import { BROKEN_DOWNLOADS, type BrokenDownload, startBrokenDownloads } from '../../broken-downloads-fixture';
import { PUBLISHED_RELEASE_ARCHIVES, toZstdArchiveName } from '../../verify-candidate-assets';

const ARCHIVE_NAME =
  process.platform === 'darwin'
    ? process.arch === 'arm64'
      ? 'macos-arm.tar.gz'
      : 'macos.tar.gz'
    : process.arch === 'arm64'
      ? 'linux-arm.tar.gz'
      : 'linux.tar.gz';
const ZSTD_ARCHIVE_NAME = toZstdArchiveName(ARCHIVE_NAME);
const HELPER_LAMBDAS = [
  'stacktapeServiceLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'batchJobTriggerLambda'
];

const withWrongZstdChecksum = (manifest: string) =>
  manifest.replace(new RegExp(`^\\w{64}(?=  ${ZSTD_ARCHIVE_NAME}$)`, 'm'), '0'.repeat(64));

/** An npm package directory holding the real launcher, its dependencies and `version` in package.json. */
const launcherPackage = async (root: string, version: string) => {
  const packageDir = join(root, 'package');
  await mkdir(join(packageDir, 'bin'), { recursive: true });
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ version }));
  await copyFile(join(import.meta.dir, 'stacktape.js'), join(packageDir, 'bin', 'stacktape.js'));
  await symlink(resolvePath(import.meta.dir, '../../../../node_modules'), join(packageDir, 'node_modules'));
  return packageDir;
};

/** Runs the launcher as a Node process with `preload` substituting its external boundaries. */
const launch = async ({
  preload,
  packageDir,
  home,
  args = ['--version'],
  env = {}
}: {
  preload: string;
  packageDir: string;
  home: string;
  args?: string[];
  env?: Record<string, string>;
}) => {
  const child = Bun.spawn({
    cmd: ['node', '--require', preload, join(packageDir, 'bin', 'stacktape.js'), ...args],
    // HOME and USERPROFILE both point at the fixture, so no real curl installation is ever consulted.
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, NODE_PATH: '', STP_DISABLE_TELEMETRY: '1', ...env },
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 15_000);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited
    ]);
    return { stdout, stderr, exitCode };
  } finally {
    clearTimeout(deadline);
  }
};

/** Routes the launcher's GitHub download to a loopback server; every other network use fails. */
const portOf = (server: { port?: number }) => {
  if (server.port === undefined) throw new Error('The fixture server does not listen on a TCP port.');
  return server.port;
};

const downloadPreload = (port: number) => `
const http = require('node:http');
const https = require('node:https');
const original = http.get;
http.request = () => { throw new Error('Unexpected HTTP request'); };
https.request = () => { throw new Error('Unexpected HTTPS request'); };
https.get = (url, options, callback) => {
  const parsed = new URL(url);
  if (parsed.origin !== 'https://github.com' && parsed.hostname !== '127.0.0.1') {
    throw new Error('Unexpected download origin');
  }
  if (!(options.timeout > 0)) throw new Error('A download without a time limit');
  const origin = parsed.hostname === '127.0.0.1' ? parsed.origin : 'http://127.0.0.1:${port}';
  return original(origin + parsed.pathname, { ...options, timeout: 500 }, callback);
};
globalThis.fetch = () => { throw new Error('Unexpected fetch'); };
// Node before 22.15 has no zstd.
if (process.env.NODE_WITHOUT_ZSTD) delete require('node:zlib').createZstdDecompress;
`;

// Windows native execution is qualified with the real supplied candidate, rather than a shell-script stand-in.
test.skipIf(process.platform === 'win32')(
  'npm launcher refuses invalid integrity, ignores an older global install, installs, upgrades and runs offline',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-launcher-install-'));
    const home = join(root, 'home');
    const versions = ['4.0.0-preview.17', '4.0.0-preview.18'];
    const brokenDownloads = await startBrokenDownloads();
    let server: ReturnType<typeof Bun.serve> | undefined;
    try {
      await mkdir(home);
      const packageDir = await launcherPackage(root, versions[0]);
      const bin = join(packageDir, 'bin');
      // One release per version: the executable reports its version, and `--fail` exits 7.
      for (const version of versions) {
        const payload = join(root, version, 'payload');
        await mkdir(join(payload, 'helper-lambdas'), { recursive: true });
        await writeFile(
          join(payload, 'stacktape'),
          `#!/bin/sh\n[ "$1" != "--fail" ] || exit 7\necho "Stacktape version: ${version}."\n`
        );
        for (const name of HELPER_LAMBDAS) {
          await writeFile(join(payload, 'helper-lambdas', `${name}-fixture.zip`), 'helper fixture');
        }
        const contents = ['stacktape', 'helper-lambdas'];
        await tar.c({ file: join(root, version, ARCHIVE_NAME), gzip: true, cwd: payload }, contents);
        await tar.c({ file: join(root, version, ZSTD_ARCHIVE_NAME), zstd: true, cwd: payload }, contents);
        await writeFile(join(root, version, 'release notes.txt'), 'Adjacent release notes are not archive payloads.');
        await generateReleaseChecksums({ directory: join(root, version) });
      }
      const manifest = await readFile(join(root, versions[0], 'SHA256SUMS'), 'utf8');
      // A curl-installed CLI of another version in the home directory: the launcher must not run it.
      const globalBin = join(home, '.stacktape', 'bin');
      await mkdir(join(globalBin, 'helper-lambdas'), { recursive: true });
      await writeFile(join(globalBin, 'stacktape'), '#!/bin/sh\necho "global installation: $*"\n', { mode: 0o755 });
      await writeFile(join(globalBin, 'release-data.json'), JSON.stringify({ version: '3.9.0' }));
      for (const name of HELPER_LAMBDAS) await writeFile(join(globalBin, 'helper-lambdas', `${name}-1.zip`), 'x');

      const downloads: string[] = [];
      let broken: { kind: BrokenDownload; archives: string[] } | undefined;
      server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: async (request) => {
          const match = /^\/stacktape\/stacktape\/releases\/download\/([^/]+)\/([^/]+)$/.exec(
            new URL(request.url).pathname
          );
          if (!match || !versions.includes(match[1])) return new Response('not found', { status: 404 });
          const archive = join(root, match[1], match[2]);
          if (!existsSync(archive)) return new Response('not found', { status: 404 });
          downloads.push(match[2]);
          if (broken?.archives.includes(match[2])) return Response.redirect(brokenDownloads.url(broken.kind));
          return new Response(await readFile(archive));
        }
      });
      const preload = join(root, 'download-fixture.cjs');
      await writeFile(preload, downloadPreload(portOf(server)));
      const run = (args?: string[], env?: Record<string, string>) => launch({ preload, packageDir, home, args, env });

      for (const invalid of [
        undefined,
        `${'0'.repeat(64)}  ${ARCHIVE_NAME}\n${'0'.repeat(64)}  ${ZSTD_ARCHIVE_NAME}\n`,
        'malformed checksum\n',
        manifest + manifest
      ]) {
        if (invalid === undefined) await rm(join(packageDir, 'SHA256SUMS'), { force: true });
        else await writeFile(join(packageDir, 'SHA256SUMS'), invalid);
        const rejected = await run();
        expect(rejected.exitCode).not.toBe(0);
        expect(rejected.stderr).toMatch(
          /missing SHA256SUMS|didn't match its checksum|Invalid release checksum line|Duplicate release checksum entry/
        );
        expect(existsSync(join(bin, 'stacktape'))).toBe(false);
        expect(existsSync(join(bin, '.stacktape-install.json'))).toBe(false);
      }
      // A zstd archive that doesn't match its checksum stops the install, although the gzip one would match.
      await writeFile(join(packageDir, 'SHA256SUMS'), withWrongZstdChecksum(manifest));
      downloads.length = 0;
      const tampered = await run();
      expect(tampered.exitCode).not.toBe(0);
      expect(tampered.stderr).toContain(`${ZSTD_ARCHIVE_NAME} didn't match its checksum`);
      expect(new Set(downloads)).toEqual(new Set([ZSTD_ARCHIVE_NAME]));
      await writeFile(join(packageDir, 'SHA256SUMS'), manifest);
      // Rejected manifests still downloaded their archive; count from the healthy install on.
      downloads.length = 0;
      const installed = await run();
      expect(installed.exitCode, installed.stderr).toBe(0);
      expect(installed.stdout).toContain(`Stacktape version: ${versions[0]}.`);
      expect(JSON.parse(await readFile(join(bin, '.stacktape-install.json'), 'utf8')).version).toBe(versions[0]);
      expect(downloads).toEqual([ZSTD_ARCHIVE_NAME]);
      // Someone who came to run a command is not told to run `stacktape init`.
      expect(installed.stdout).not.toContain('To get started');

      // The same version installed by curl is reused without a download; another version never is.
      await writeFile(join(globalBin, 'release-data.json'), JSON.stringify({ version: versions[0] }));
      const global = await run(['deploy']);
      expect(global.exitCode, global.stderr).toBe(0);
      expect(global.stdout).toBe('global installation: deploy\n');
      await rm(join(home, '.stacktape'), { recursive: true });

      // `npm update` changes package.json and SHA256SUMS; the next run must install the new release.
      await writeFile(join(packageDir, 'package.json'), JSON.stringify({ version: versions[1] }));
      await copyFile(join(root, versions[1], 'SHA256SUMS'), join(packageDir, 'SHA256SUMS'));
      const upgraded = await run(undefined, { NODE_WITHOUT_ZSTD: '1' });
      expect(upgraded.exitCode, upgraded.stderr).toBe(0);
      expect(upgraded.stdout).toContain(`Stacktape version: ${versions[1]}.`);
      expect(JSON.parse(await readFile(join(bin, '.stacktape-install.json'), 'utf8')).version).toBe(versions[1]);
      expect(downloads).toEqual([ZSTD_ARCHIVE_NAME, ARCHIVE_NAME]);

      // A zstd archive that matches its checksum but can't be unpacked here is replaced by the gzip one.
      await writeFile(join(root, versions[1], ZSTD_ARCHIVE_NAME), 'not zstd');
      await generateReleaseChecksums({ directory: join(root, versions[1]) });
      await copyFile(join(root, versions[1], 'SHA256SUMS'), join(packageDir, 'SHA256SUMS'));
      await rm(join(bin, 'helper-lambdas'), { recursive: true });
      downloads.length = 0;
      const recovered = await run();
      expect(recovered.exitCode, recovered.stderr).toBe(0);
      expect(recovered.stdout).toContain(`Stacktape version: ${versions[1]}.`);
      expect(downloads).toEqual([ZSTD_ARCHIVE_NAME, ARCHIVE_NAME]);
      expect((await readdir(bin)).filter((name) => name.startsWith('.download-'))).toEqual([]);

      // So is one that is cut off after some of its files, which must not stay behind.
      const partial = join(root, 'partial');
      await mkdir(partial);
      await writeFile(join(partial, 'left-over.txt'), 'x');
      // Large, so that the first file is on disk before the archive ends.
      await writeFile(join(partial, 'stacktape'), Buffer.alloc(32 * 1024 * 1024));
      const wholeTar = join(root, 'partial.tar');
      await tar.c({ file: wholeTar, cwd: partial }, ['left-over.txt', 'stacktape']);
      const cutOff = (await readFile(wholeTar)).subarray(0, 32 * 1024 * 1024);
      await writeFile(join(root, versions[1], ZSTD_ARCHIVE_NAME), Bun.zstdCompressSync(cutOff));
      await generateReleaseChecksums({ directory: join(root, versions[1]) });
      const candidateManifest = await readFile(join(root, versions[1], 'SHA256SUMS'), 'utf8');
      const reinstall = async (packageManifest: string) => {
        await writeFile(join(packageDir, 'SHA256SUMS'), packageManifest);
        await rm(join(bin, 'helper-lambdas'), { recursive: true });
        downloads.length = 0;
        const result = await run();
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toContain(`Stacktape version: ${versions[1]}.`);
        return result;
      };
      await reinstall(candidateManifest);
      expect(downloads).toEqual([ZSTD_ARCHIVE_NAME, ARCHIVE_NAME]);
      expect(existsSync(join(bin, 'left-over.txt'))).toBe(false);

      // So is one whose download breaks off, comes up short or stops. The gzip one must not break the same way.
      for (const kind of BROKEN_DOWNLOADS) {
        broken = { kind, archives: [ZSTD_ARCHIVE_NAME] };
        const result = await reinstall(candidateManifest);
        expect(result.stdout, kind).toContain(`Trying ${ARCHIVE_NAME} instead.`);
        expect(new Set(downloads), kind).toEqual(new Set([ZSTD_ARCHIVE_NAME, ARCHIVE_NAME]));
      }
      // When both do, the launcher says so instead of ending as if the command had run.
      broken = { kind: 'fixed-length', archives: [ZSTD_ARCHIVE_NAME, ARCHIVE_NAME] };
      await rm(join(bin, 'helper-lambdas'), { recursive: true });
      const failed = await run();
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr).toContain("Couldn't start Stacktape");
      expect((await readdir(bin)).filter((name) => name !== 'stacktape.js')).toEqual([]);
      await mkdir(join(bin, 'helper-lambdas'));
      broken = undefined;

      // Neither a missing gzip archive nor a retry hides a wrong checksum.
      await writeFile(join(packageDir, 'SHA256SUMS'), withWrongZstdChecksum(candidateManifest));
      downloads.length = 0;
      expect((await run()).stderr).toContain(`${ZSTD_ARCHIVE_NAME} didn't match its checksum`);
      expect(downloads).toEqual([ZSTD_ARCHIVE_NAME]);
      await mkdir(join(bin, 'helper-lambdas'));

      // A release without the zstd archive, or a network that refuses it, still installs from the gzip one.
      await rm(join(root, versions[1], ZSTD_ARCHIVE_NAME));
      const refused = await reinstall(candidateManifest);
      expect(refused.stdout).toContain(`Trying ${ARCHIVE_NAME} instead.`);
      expect(downloads).toEqual([ARCHIVE_NAME]);
      await writeFile(join(root, versions[1], ZSTD_ARCHIVE_NAME), 'unlisted');
      const gzipOnly = candidateManifest.split('\n').filter((line) => !line.endsWith(ZSTD_ARCHIVE_NAME));
      await reinstall(gzipOnly.join('\n'));
      expect(downloads).toEqual([ARCHIVE_NAME]);

      await server.stop(true);
      const cached = await run();
      expect(cached.exitCode, cached.stderr).toBe(0);
      expect(cached.stdout).toBe(`Stacktape version: ${versions[1]}.\n`);
      expect(downloads).toHaveLength(1);
      expect((await run(['--fail'])).exitCode).toBe(7);
    } finally {
      brokenDownloads.stop();
      await server?.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000
);

test.skipIf(process.platform === 'win32')(
  'npm launcher outlives Ctrl+C until the CLI has finished',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-launcher-interrupt-'));
    try {
      const version = '4.0.0';
      const packageDir = await launcherPackage(root, version);
      const globalBin = join(root, 'home', '.stacktape', 'bin');
      await mkdir(join(globalBin, 'helper-lambdas'), { recursive: true });
      await writeFile(join(globalBin, 'release-data.json'), JSON.stringify({ version }));
      for (const name of HELPER_LAMBDAS) await writeFile(join(globalBin, 'helper-lambdas', `${name}-1.zip`), 'x');
      await writeFile(
        join(globalBin, 'stacktape'),
        '#!/bin/sh\ntrap \'sleep 0.3; echo "last words"; exit 5\' INT\necho ready\nwhile :; do sleep 0.05; done\n',
        { mode: 0o755 }
      );
      // Its own process group, interrupted whole, the way a terminal delivers Ctrl+C.
      const child = spawn('node', [join(packageDir, 'bin', 'stacktape.js'), 'init'], {
        detached: true,
        env: { PATH: process.env.PATH, HOME: join(root, 'home') },
        stdio: ['ignore', 'pipe', 'inherit']
      });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output === 'ready\n') process.kill(-child.pid!, 'SIGINT');
      });
      const exitCode = await new Promise((resolve) => child.on('close', resolve));
      expect(output).toBe('ready\nlast words\n');
      expect(exitCode).toBe(5);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  15_000
);

// The operating system, architecture and libc are substituted; archive selection is the launcher's.
test('npm launcher downloads the release archive of each supported host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-launcher-hosts-'));
  const requested: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      requested.push(new URL(request.url).pathname);
      return new Response('not found', { status: 404 });
    }
  });
  try {
    const version = '4.0.0-preview.17';
    const packageDir = await launcherPackage(root, version);
    await writeFile(
      join(packageDir, 'SHA256SUMS'),
      PUBLISHED_RELEASE_ARCHIVES.map((archive) => `${'0'.repeat(64)}  ${archive}\n`).join('')
    );
    const home = join(root, 'home');
    await mkdir(home);
    const preload = join(root, 'host-fixture.cjs');
    await writeFile(
      preload,
      `${downloadPreload(portOf(server))}
const os = require('node:os');
os.platform = () => process.env.HOST_PLATFORM;
os.arch = () => process.env.HOST_ARCH;
const childProcess = require('node:child_process');
childProcess.execSync = (command) => {
  if (!command.startsWith('ldd --version')) throw new Error('Unexpected command: ' + command);
  return process.env.HOST_LDD;
};
`
    );
    const hosts = [
      { platform: 'linux', arch: 'x64', ldd: 'ldd (GNU libc) 2.39', archive: 'linux.tar.gz' },
      { platform: 'linux', arch: 'x64', ldd: 'musl libc (x86_64)\nVersion 1.2.5', archive: 'alpine.tar.gz' },
      { platform: 'linux', arch: 'arm64', ldd: 'ldd (GNU libc) 2.39', archive: 'linux-arm.tar.gz' },
      { platform: 'darwin', arch: 'x64', ldd: '', archive: 'macos.tar.gz' },
      { platform: 'darwin', arch: 'arm64', ldd: '', archive: 'macos-arm.tar.gz' },
      { platform: 'win32', arch: 'x64', ldd: '', archive: 'windows.zip' },
      { platform: 'win32', arch: 'arm64', ldd: '', archive: 'windows-arm.zip' }
    ];
    for (const host of hosts) {
      for (const withoutZstd of ['', '1']) {
        requested.length = 0;
        const result = await launch({
          preload,
          packageDir,
          home,
          env: {
            HOST_PLATFORM: host.platform,
            HOST_ARCH: host.arch,
            HOST_LDD: host.ldd,
            NODE_WITHOUT_ZSTD: withoutZstd
          }
        });
        expect(result.exitCode, result.stderr).not.toBe(0);
        expect(result.stderr).toContain('HTTP 404');
        // The zstd archive can't be downloaded here, so the launcher asks for the same host's other one too.
        const expected = withoutZstd ? [host.archive] : [toZstdArchiveName(host.archive), host.archive];
        expect([...new Set(requested)], `${host.platform}-${host.arch} ${host.ldd}`).toEqual(
          expected.map((archive) => `/stacktape/stacktape/releases/download/${version}/${archive}`)
        );
      }
    }
    // A package folder the user can't write to (installed with sudo): the first run creates ~/.stacktape/bin itself.
    if (process.platform !== 'win32') {
      await chmod(join(packageDir, 'bin'), 0o555);
      const { platform, arch, ldd } = hosts[0];
      const env = { HOST_PLATFORM: platform, HOST_ARCH: arch, HOST_LDD: ldd };
      expect((await launch({ preload, packageDir, home, env })).stderr).toContain('HTTP 404');
      await chmod(join(packageDir, 'bin'), 0o755);
    }
    // Every host maps to a published archive, and every published archive has a host.
    expect(hosts.flatMap(({ archive }) => [archive, toZstdArchiveName(archive)]).sort()).toEqual(
      PUBLISHED_RELEASE_ARCHIVES
    );
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
