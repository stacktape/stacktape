import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { generateReleaseChecksums } from '../checksums';
import { BROKEN_DOWNLOADS, type BrokenDownload, startBrokenDownloads } from '../broken-downloads-fixture';
import { PUBLISHED_RELEASE_ARCHIVES, toZstdArchiveName } from '../verify-candidate-assets';

const PYTHON = Bun.which('python3') || Bun.which('python');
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

/** The launcher package as the release build assembles it: the real module, `_release.py` and SHA256SUMS. */
const launcherPackage = async (root: string, version: string) => {
  const packageRoot = join(root, 'site-packages');
  await cp(join(import.meta.dir, 'src', 'stacktape'), join(packageRoot, 'stacktape'), { recursive: true });
  await writeFile(join(packageRoot, 'stacktape', '_release.py'), `RELEASE_VERSION = ${JSON.stringify(version)}\n`);
  return packageRoot;
};

/** Runs the launcher in an isolated Python whose release downloads go to `releasesUrl`. */
const launch = async ({
  packageRoot,
  home,
  releasesUrl,
  args = ['--version'],
  code
}: {
  packageRoot: string;
  home: string;
  releasesUrl: string;
  args?: string[];
  code?: string;
}) => {
  const script = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(packageRoot)})`,
    'from stacktape import _launcher',
    `_launcher.RELEASES_URL = ${JSON.stringify(releasesUrl)}`,
    `sys.argv = ["stacktape", *${JSON.stringify(args)}]`,
    code ?? '_launcher.main()'
  ].join('\n');
  const child = Bun.spawn({
    cmd: [PYTHON!, '-I', '-c', script],
    // HOME and USERPROFILE both point at the fixture, so no real installation is ever consulted.
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home },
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

// Windows native execution is qualified with the real supplied candidate, rather than a shell-script stand-in.
test.skipIf(process.platform === 'win32' || !PYTHON)(
  'PyPI launcher refuses invalid integrity, installs once, keeps stdout for the CLI and runs offline',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-pypi-launcher-'));
    const home = join(root, 'home');
    const version = '4.0.0-preview.18';
    let server: ReturnType<typeof Bun.serve> | undefined;
    const brokenDownloads = await startBrokenDownloads();
    try {
      await mkdir(home);
      const packageRoot = await launcherPackage(root, version);
      const manifestPath = join(packageRoot, 'stacktape', 'SHA256SUMS');
      const platformKey = `${process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
      const installDir = join(home, '.stacktape', 'pypi', version, platformKey);
      // The release executable reports its version, echoes its arguments, and `--fail` exits 7.
      const payload = join(root, 'payload');
      await mkdir(join(payload, 'helper-lambdas'), { recursive: true });
      await writeFile(
        join(payload, 'stacktape'),
        `#!/bin/sh\n[ "$1" != "--fail" ] || exit 7\necho "Stacktape version: ${version}."\necho "args: $*" >&2\n`,
        { mode: 0o755 }
      );
      for (const name of HELPER_LAMBDAS) {
        await writeFile(join(payload, 'helper-lambdas', `${name}-fixture.zip`), 'helper fixture');
      }
      const releaseDir = join(root, 'release');
      await mkdir(releaseDir);
      // Python 3.14 and later takes the zstd archive.
      const contents = ['stacktape', 'helper-lambdas'];
      await tar.c({ file: join(releaseDir, ARCHIVE_NAME), gzip: true, cwd: payload }, contents);
      await tar.c({ file: join(releaseDir, ZSTD_ARCHIVE_NAME), zstd: true, cwd: payload }, contents);
      await generateReleaseChecksums({ directory: releaseDir });
      const manifest = await readFile(join(releaseDir, 'SHA256SUMS'), 'utf8');

      let downloads = 0;
      let broken: BrokenDownload | undefined;
      server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: async (request) => {
          const match = /^\/releases\/download\/([^/]+)\/([^/]+)$/.exec(new URL(request.url).pathname);
          const archive = match?.[1] === version ? join(releaseDir, match[2]) : undefined;
          if (!archive || !existsSync(archive)) return new Response('not found', { status: 404 });
          downloads++;
          if (broken && match?.[2] === ZSTD_ARCHIVE_NAME) return Response.redirect(brokenDownloads.url(broken));
          return new Response(await readFile(archive));
        }
      });
      const releasesUrl = `http://127.0.0.1:${server.port}/releases/download`;
      const run = (args?: string[]) => launch({ packageRoot, home, releasesUrl, args });

      for (const invalid of [
        undefined,
        `${'0'.repeat(64)}  ${ARCHIVE_NAME}\n${'0'.repeat(64)}  ${ZSTD_ARCHIVE_NAME}\n`,
        'malformed checksum\n',
        manifest + manifest
      ]) {
        if (invalid === undefined) await rm(manifestPath, { force: true });
        else await writeFile(manifestPath, invalid);
        const rejected = await run();
        expect(rejected.exitCode).not.toBe(0);
        expect(rejected.stderr).toMatch(
          /missing SHA256SUMS|didn't match its checksum|Invalid release checksum line|Duplicate release checksum entry/
        );
        expect(existsSync(installDir)).toBe(false);
      }
      await writeFile(manifestPath, manifest);
      downloads = 0;

      const installed = await run(['deploy', '--stage', 'dev']);
      expect(installed.exitCode, installed.stderr).toBe(0);
      // Launcher messages go to stderr, so `--json` output and the MCP protocol stay intact on the first run too.
      expect(installed.stdout).toBe(`Stacktape version: ${version}.\n`);
      expect(installed.stderr).toContain(`Installing Stacktape CLI ${version}`);
      expect(installed.stderr).toContain('args: deploy --stage dev');
      expect(JSON.parse(await readFile(join(installDir, '.stacktape-install.json'), 'utf8')).version).toBe(version);
      expect(downloads).toBe(1);

      // A release directory missing its helper Lambdas is reinstalled rather than run.
      await rm(join(installDir, 'helper-lambdas'), { recursive: true });
      const repaired = await run();
      expect(repaired.exitCode, repaired.stderr).toBe(0);
      expect(downloads).toBe(2);

      // A zstd archive that matches its checksum but can't be unpacked here is replaced by the gzip one.
      await writeFile(join(releaseDir, ZSTD_ARCHIVE_NAME), 'not zstd');
      await generateReleaseChecksums({ directory: releaseDir });
      await writeFile(manifestPath, await readFile(join(releaseDir, 'SHA256SUMS')));
      await rm(join(installDir, 'helper-lambdas'), { recursive: true });
      const code = '_launcher.CAN_UNPACK_ZSTD = True\n_launcher.main()';
      const recovered = await launch({ packageRoot, home, releasesUrl, code });
      expect(recovered.exitCode, recovered.stderr).toBe(0);
      expect(recovered.stdout).toBe(`Stacktape version: ${version}.\n`);
      expect(downloads).toBe(4);

      // So is one that is cut off after some of its files, which must not stay behind. Python before 3.14 can't read
      // zstd, so there the test unpacks a plain tar instead.
      const reinstall = async (packageManifest: string, readTar = '') => {
        await writeFile(manifestPath, packageManifest);
        await rm(join(installDir, 'helper-lambdas'), { recursive: true });
        downloads = 0;
        return launch({ packageRoot, home, releasesUrl, code: `${readTar}${code}` });
      };
      await writeFile(join(root, 'left-over.txt'), 'x');
      const wholeTar = join(root, 'partial.tar');
      await tar.c({ file: wholeTar, cwd: root }, ['left-over.txt']);
      await writeFile(join(releaseDir, ZSTD_ARCHIVE_NAME), (await readFile(wholeTar)).subarray(0, 1024));
      await generateReleaseChecksums({ directory: releaseDir });
      const candidateManifest = await readFile(join(releaseDir, 'SHA256SUMS'), 'utf8');
      const partial = await reinstall(
        candidateManifest,
        `
import tarfile
extract = _launcher.extract
def extract_plain_tar(archive_path, destination):
    if not archive_path.name.endswith(".zst"):
        return extract(archive_path, destination)
    with tarfile.open(archive_path, "r:") as archive:
        archive.extractall(destination)
    raise EOFError("cut off")
_launcher.extract = extract_plain_tar
`
      );
      expect(partial.exitCode, partial.stderr).toBe(0);
      expect(partial.stderr).toContain('cut off');
      expect(downloads).toBe(2);
      expect(existsSync(join(installDir, 'left-over.txt'))).toBe(false);

      // So is one whose download breaks off, comes up short or stops.
      for (const kind of BROKEN_DOWNLOADS) {
        broken = kind;
        const result = await reinstall(
          candidateManifest,
          '_launcher.DOWNLOAD_TIMEOUT_SECONDS = 0.3\n_launcher.time.sleep = lambda seconds: None\n'
        );
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr, kind).toContain(`Trying ${ARCHIVE_NAME} instead.`);
        expect(downloads, kind).toBe(4);
      }
      broken = undefined;

      // A zstd archive that doesn't match its checksum stops the install, although the gzip one would match.
      const tampered = await reinstall(
        candidateManifest.replace(new RegExp(`^\\w{64}(?=  ${ZSTD_ARCHIVE_NAME}$)`, 'm'), '0'.repeat(64))
      );
      expect(tampered.exitCode).not.toBe(0);
      expect(tampered.stderr).toContain(`${ZSTD_ARCHIVE_NAME} didn't match its checksum`);
      expect(downloads).toBe(1);
      await writeFile(manifestPath, candidateManifest);
      expect((await run()).exitCode).toBe(0);

      // A release without the zstd archive, or a network that refuses it, still installs from the gzip one.
      await rm(join(releaseDir, ZSTD_ARCHIVE_NAME));
      const refused = await reinstall(candidateManifest);
      expect(refused.exitCode, refused.stderr).toBe(0);
      expect(refused.stderr).toContain(`Trying ${ARCHIVE_NAME} instead.`);
      expect(downloads).toBe(1);
      await writeFile(join(releaseDir, ZSTD_ARCHIVE_NAME), 'unlisted');
      const gzipOnly = candidateManifest.split('\n').filter((line) => !line.endsWith(ZSTD_ARCHIVE_NAME));
      const unlisted = await reinstall(gzipOnly.join('\n'));
      expect(unlisted.exitCode, unlisted.stderr).toBe(0);
      expect(downloads).toBe(1);

      // Concurrent runs repairing the same broken directory all start the CLI, and none deletes another's install.
      await rm(join(installDir, 'helper-lambdas'), { recursive: true });
      const concurrent = await Promise.all(Array.from({ length: 6 }, () => run()));
      for (const result of concurrent) {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe(`Stacktape version: ${version}.\n`);
      }
      expect(existsSync(join(installDir, 'helper-lambdas'))).toBe(true);

      await server.stop(true);
      const cached = await run();
      expect(cached.exitCode, cached.stderr).toBe(0);
      expect(cached.stdout).toBe(`Stacktape version: ${version}.\n`);
      expect(cached.stderr).not.toContain('Installing');
      expect((await run(['--fail'])).exitCode).toBe(7);
    } finally {
      brokenDownloads.stop();
      await server?.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000
);

// The operating system, architecture and libc are substituted; archive selection is the launcher's.
test.skipIf(!PYTHON)(
  'PyPI launcher picks the release archive of each supported host',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-pypi-hosts-'));
    try {
      const packageRoot = await launcherPackage(root, '4.0.0-preview.18');
      const hosts = [
        { system: 'linux', machine: 'x86_64', musl: false, archive: 'linux.tar.gz' },
        { system: 'linux', machine: 'x86_64', musl: true, archive: 'alpine.tar.gz' },
        { system: 'linux', machine: 'aarch64', musl: false, archive: 'linux-arm.tar.gz' },
        { system: 'darwin', machine: 'x86_64', musl: false, archive: 'macos.tar.gz' },
        { system: 'darwin', machine: 'arm64', musl: false, archive: 'macos-arm.tar.gz' },
        { system: 'win32', machine: 'AMD64', musl: false, archive: 'windows.zip' },
        { system: 'win32', machine: 'ARM64', musl: false, archive: 'windows-arm.zip' }
      ];
      const unsupported = [
        { system: 'linux', machine: 'aarch64', musl: true },
        { system: 'freebsd14', machine: 'amd64', musl: false },
        { system: 'linux', machine: 'riscv64', musl: false }
      ];
      const result = await launch({
        packageRoot,
        home: root,
        releasesUrl: 'http://127.0.0.1:9/unused',
        code: `
import json
selected = []
for host in json.loads(${JSON.stringify(JSON.stringify(hosts))}):
    for can_unpack_zstd in (False, True):
        _launcher.CAN_UNPACK_ZSTD = can_unpack_zstd
        platform_key = _launcher.detect_platform_key(host["system"], host["machine"], host["musl"])
        selected.append(_launcher.archive_name_for(platform_key))
errors = []
for host in json.loads(${JSON.stringify(JSON.stringify(unsupported))}):
    try:
        _launcher.detect_platform_key(host["system"], host["machine"], host["musl"])
        errors.append(None)
    except _launcher.LauncherError as error:
        errors.append(str(error))
print(json.dumps({"selected": selected, "errors": errors}))
`
      });
      expect(result.exitCode, result.stderr).toBe(0);
      const { selected, errors } = JSON.parse(result.stdout) as { selected: string[]; errors: (string | null)[] };
      expect(selected).toEqual(hosts.flatMap(({ archive }) => [archive, toZstdArchiveName(archive)]));
      for (const error of errors) expect(error).toContain("isn't supported");
      // Every host maps to a published archive, and every published archive has a host.
      expect(selected.toSorted()).toEqual(PUBLISHED_RELEASE_ARCHIVES);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000
);
