import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import AdmZip from 'adm-zip';
import * as tar from 'tar';
import { prepareInstallAssets } from '../publish-install-scripts';
import { startBrokenDownloads } from '../release/broken-downloads-fixture';
import { generateReleaseChecksums } from '../release/checksums';
import { toZstdArchiveName } from '../release/verify-candidate-assets';

/** The archive the installer must choose here: this machine's build, whichever published name runs. */
const nativeArchive = process.arch === 'arm64' ? 'windows-arm.zip' : 'windows.zip';
/** The one it takes instead where Windows' tar.exe unpacks zstd. */
const nativeZstdArchive = toZstdArchiveName(nativeArchive);

/**
 * A home, a local release whose archive holds `executable` as stacktape.exe, and `run`, which runs the installer as a
 * file with the given arguments, or the documented `iex "& { $(irm ...) } init --projectDirectory 'my app'"` form.
 * `powershell` is PowerShell 7 where it exists, otherwise Windows PowerShell 5.1.
 */
const windowsFixture = async (
  executable: { content: string; mode?: number },
  extraFiles: Record<string, string> = {},
  powershell = Bun.which('pwsh') ?? Bun.which('powershell')
) => {
  if (!powershell) throw new Error('The Windows installer lane requires PowerShell (pwsh or powershell) on PATH.');
  const root = await mkdtemp(join(tmpdir(), 'stacktape-windows-installer-'));
  let requests: string[] = [];
  const redirects = new Map<string, string>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const name = new URL(request.url).pathname.slice(1);
      requests.push(name);
      const redirect = redirects.get(name);
      if (redirect) return Response.redirect(redirect);
      const file = join(root, 'downloads', name);
      return existsSync(file) ? new Response(await readFile(file)) : new Response('not found', { status: 404 });
    }
  });
  const remove = async () => {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  };
  try {
    // A user folder is named after its owner. tar.exe can't open a path with characters outside the system's code page.
    const home = join(root, 'Čongrády');
    const bin = join(home, '.stacktape', 'bin');
    const downloads = join(root, 'downloads');
    await mkdir(bin, { recursive: true });
    await mkdir(downloads);
    const zip = new AdmZip();
    // The mode lets Expand-Archive restore an execute bit when PowerShell runs outside Windows.
    zip.addFile('stacktape.exe', Buffer.from(executable.content), '', executable.mode ?? 0o644);
    zip.addFile('llm-docs/current.txt', Buffer.from('current docs'));
    zip.addFile('session-manager-plugin/smp.exe', Buffer.from('bundled plugin bytes'));
    for (const [name, content] of Object.entries(extraFiles)) zip.addFile(name, Buffer.from(content));
    await writeFile(join(downloads, nativeArchive), zip.toBuffer());
    const payload = join(root, 'payload');
    zip.extractAllTo(payload, true, true);
    await tar.c({ zstd: true, file: join(downloads, nativeZstdArchive), cwd: payload }, readdirSync(payload));
    await generateReleaseChecksums({ directory: downloads });
    const installer = join(root, 'windows.ps1');
    const assets = await prepareInstallAssets({ version: '4.0.0-preview.17' });
    // Downloads come from a local server instead of GitHub Releases.
    const downloadUrl = '$ReleasesUrl/download/$Version/';
    const script = assets.find(({ key }) => key === 'windows.ps1')!.body.toString();
    expect(script.split(downloadUrl)).toHaveLength(3);
    await writeFile(installer, script.replaceAll(downloadUrl, `http://127.0.0.1:${server.port}/`));
    const wrapper = join(root, 'run.ps1');
    // Run the whole installer. Substitute the persistent user PATH, keeping filesystem/hash/ZIP operations real. The
    // guard also fails if the script tries to change it.
    await writeFile(
      wrapper,
      `
$ErrorActionPreference = 'Stop'
Set-Variable -Name HOME -Value $env:INSTALLER_HOME -Force
$profile = Join-Path $HOME 'profile.ps1'
class Environment {
  static [string] GetEnvironmentVariable([string] $Name, [System.EnvironmentVariableTarget] $Target) {
    if ($Name -ne 'Path') { throw 'Unexpected environment read' }
    return "$env:INSTALLER_HOME\\.stacktape\\bin"
  }
  static [void] SetEnvironmentVariable([string] $Name, [string] $Value, [System.EnvironmentVariableTarget] $Target) {
    throw 'The fixture must never change the user PATH'
  }
}
# PowerShell outside Windows reports Unrestricted; the test can ask for Windows' default.
if ($env:INSTALLER_EXECUTION_POLICY) {
  function Get-ExecutionPolicy { $env:INSTALLER_EXECUTION_POLICY }
}
# PowerShell outside Windows has no registry. Answer the installer's architecture read the way this machine's would.
# Windows PowerShell 5.1 has no $IsWindows.
if ($PSVersionTable.PSEdition -eq 'Core' -and -not $IsWindows) {
  function Get-ItemProperty {
    param([string] $Path)
    if ($Path -ne 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment') { throw "Unexpected registry read: $Path" }
    return [pscustomobject]@{ PROCESSOR_ARCHITECTURE = '${process.arch === 'arm64' ? 'ARM64' : 'AMD64'}' }
  }
}
if ($env:INSTALLER_MODE -eq 'iex') {
  # The script's text is read from disk rather than downloaded.
  iex "& { $(Get-Content -Raw $env:INSTALLER_SCRIPT) } init --projectDirectory 'my app'"
  Write-Output "still running after iex, CLI exit code $LASTEXITCODE"
} else {
  & $env:INSTALLER_SCRIPT @args
  # $? is false only when the installer itself ended with exit, as it does when run with powershell -File.
  if (-not $?) { exit $LASTEXITCODE }
}
`
    );
    const run = async ({
      args = [],
      mode = 'file',
      env = {}
    }: { args?: string[]; mode?: 'file' | 'iex'; env?: Record<string, string> } = {}) => {
      const child = Bun.spawn({
        cmd: [powershell, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapper, ...args],
        env: {
          PATH: process.env.PATH,
          INSTALLER_HOME: home,
          INSTALLER_SCRIPT: installer,
          INSTALLER_MODE: mode,
          ...env
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000
      });
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
      ]);
      return { stdout, stderr, exitCode: await child.exited };
    };
    /** The files the installer asked for since the last call. */
    const requested = () => {
      const names = requests;
      requests = [];
      return names;
    };
    /** Gives the installer a tar.exe that runs `program`, on a machine that is not Windows. */
    const fakeTar = async (program: string) => {
      const systemRoot = join(root, 'windows');
      // The installer's `$env:SystemRoot\\System32\\tar.exe`: PowerShell outside Windows turns it into this path.
      await mkdir(join(systemRoot, 'System32'), { recursive: true });
      await writeFile(join(systemRoot, 'System32', 'tar.exe'), program, { mode: 0o755 });
      return { SystemRoot: systemRoot };
    };
    return { root, home, bin, downloads, redirects, run, requested, fakeTar, remove };
  } catch (error) {
    await remove();
    throw error;
  }
};

test(`the installer installs ${nativeArchive} on this machine, rejects tampering and upgrades the complete payload`, async () => {
  const { home, bin, downloads, run, remove } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await writeFile(join(bin, 'stacktape.exe'), 'previous installation');
    const stale = ['llm-docs/old.txt', 'ai-docs/old.txt', 'compiled-cli.js.map', 'pack/old', 'nixpacks/old'];
    for (const path of stale) {
      await mkdir(join(bin, path, '..'), { recursive: true });
      await writeFile(join(bin, path), 'stale');
    }
    const manifest = await readFile(join(downloads, 'SHA256SUMS'));
    await writeFile(join(downloads, 'SHA256SUMS'), `${'0'.repeat(64)}  ${nativeArchive}\n`);
    const rejected = await run();
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain('Checksum verification failed');
    expect(rejected.stderr).toContain('Nothing was installed.');
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('previous installation');
    expect(await readFile(join(bin, 'llm-docs/old.txt'), 'utf8')).toBe('stale');
    expect(existsSync(join(bin, 'stacktape.zip'))).toBe(false);
    await writeFile(join(downloads, 'SHA256SUMS'), manifest);
    const installed = await run();
    expect(installed.exitCode, installed.stdout + installed.stderr).toBe(0);
    // An update says so and does not repeat the first steps. Output to a log has no colors and no logo.
    expect(installed.stdout).toContain('Updating stacktape to 4.0.0-preview.17');
    expect(installed.stdout).toContain(
      'Release notes: https://github.com/stacktape/stacktape/releases/tag/4.0.0-preview.17'
    );
    expect(installed.stdout).not.toContain('To get started');
    expect(installed.stdout).not.toContain('\u001b[');
    for (const path of stale) expect(existsSync(join(bin, path)), path).toBe(false);
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    expect(await readFile(join(bin, 'llm-docs/current.txt'), 'utf8')).toBe('current docs');
    expect(await readFile(join(bin, 'session-manager-plugin/smp.exe'), 'utf8')).toBe('bundled plugin bytes');
    expect(existsSync(join(bin, 'stacktape.zip'))).toBe(false);
    // The stp alias is a hard link, which needs no administrator rights.
    expect(await readFile(join(bin, 'stp.exe'), 'utf8')).toBe('candidate binary bytes');
    // The download and the unpacked copy do not stay behind.
    expect(readdirSync(join(home, '.stacktape'))).toEqual(['bin']);
    expect((await run()).exitCode).toBe(0);
  } finally {
    await remove();
  }
}, 60_000);

// Where tar.exe unpacks zstd, it is the one that fails here. Elsewhere the installer takes the ZIP from the start.
test('the installer takes the ZIP when the zstd archive cannot be unpacked', async () => {
  const { home, bin, downloads, run, remove } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await writeFile(join(downloads, nativeZstdArchive), 'not zstd');
    await generateReleaseChecksums({ directory: downloads });
    const installed = await run();
    expect(installed.exitCode, installed.stdout + installed.stderr).toBe(0);
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    expect(readdirSync(join(home, '.stacktape'))).toEqual(['bin']);
  } finally {
    await remove();
  }
}, 60_000);

test('a release that does not exist is reported with its link', async () => {
  const { bin, downloads, run, remove } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await rm(join(downloads, 'SHA256SUMS'));
    const missing = await run();
    expect(missing.exitCode).not.toBe(0);
    // PowerShell wraps its error output at the console's width.
    expect(stripVTControlCharacters(missing.stderr).replace(/[\s|]/g, '')).toContain(
      'releaseexists:https://github.com/stacktape/stacktape/releases/tag/4.0.0-preview.17'
    );
    expect(readdirSync(bin)).toEqual([]);
  } finally {
    await remove();
  }
}, 60_000);

// The fake tar.exe is a shell script, so this runs only where PowerShell runs outside Windows.
test.skipIf(process.platform === 'win32')(
  'the installer takes the ZIP when tar.exe does not start or the zstd archive is missing, never after a wrong checksum',
  async () => {
    const { bin, downloads, redirects, run, requested, fakeTar, remove } = await windowsFixture({
      content: 'candidate binary bytes'
    });
    const brokenDownloads = await startBrokenDownloads();
    const libarchive = '#!/bin/sh\n[ "$1" = --version ] && echo "bsdtar 3.7.7 - libzstd/1.5.5" && exit 0\n';
    try {
      const env = await fakeTar(`${libarchive}echo unpacked > zstd/stacktape.exe\n`);
      expect((await run({ env })).exitCode).toBe(0);
      expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive]);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('unpacked\n');

      const manifest = await readFile(join(downloads, 'SHA256SUMS'), 'utf8');
      await writeFile(
        join(downloads, 'SHA256SUMS'),
        manifest.replace(new RegExp(`^\\w{64}(?=  ${nativeZstdArchive}$)`, 'm'), '0'.repeat(64))
      );
      const tampered = await run({ env });
      expect(tampered.exitCode).not.toBe(0);
      expect(tampered.stderr).toContain('Checksum verification failed');
      expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive]);
      await writeFile(join(downloads, 'SHA256SUMS'), manifest);

      await fakeTar(`${libarchive}touch zstd/left-over.txt\nexit 1\n`);
      expect((await run({ env })).exitCode).toBe(0);
      expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
      expect(existsSync(join(bin, 'left-over.txt'))).toBe(false);

      await rm(join(downloads, nativeZstdArchive));
      const refused = await run({ env });
      expect(refused.exitCode, refused.stderr).toBe(0);
      expect(refused.stdout).toContain(`Could not use ${nativeZstdArchive}`);
      expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);

      // Nor one whose download breaks off or comes up short, or that holds no executable.
      for (const kind of ['fixed-length', 'chunked'] as const) {
        redirects.set(nativeZstdArchive, brokenDownloads.url(kind));
        const broken = await run({ env });
        expect(broken.exitCode, broken.stderr).toBe(0);
        expect(broken.stdout).toContain(`Could not use ${nativeZstdArchive}`);
        expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);
      }
      redirects.clear();
      await writeFile(join(downloads, nativeZstdArchive), 'checked');
      await generateReleaseChecksums({ directory: downloads });
      await fakeTar(`${libarchive}touch zstd/left-over.txt\n`);
      const incomplete = await run({ env });
      expect(incomplete.exitCode, incomplete.stderr).toBe(0);
      expect(incomplete.stdout).toContain(`${nativeZstdArchive} does not contain stacktape.exe.`);
      expect(requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);
      expect(existsSync(join(bin, 'left-over.txt'))).toBe(false);

      // The checksums are read whole before anything is downloaded.
      const candidateManifest = await readFile(join(downloads, 'SHA256SUMS'), 'utf8');
      const zstdLine = candidateManifest.split('\n').find((line) => line.endsWith(nativeZstdArchive));
      for (const invalid of [`${candidateManifest}${zstdLine}\n`, `${candidateManifest}not a checksum\n`]) {
        await writeFile(join(downloads, 'SHA256SUMS'), invalid);
        const refusedManifest = await run({ env });
        expect(refusedManifest.exitCode).not.toBe(0);
        expect(refusedManifest.stderr).toContain('an invalid or duplicate');
        expect(requested()).toEqual(['SHA256SUMS']);
      }
      await writeFile(join(downloads, 'SHA256SUMS'), candidateManifest);

      await fakeTar('#!/no/such/interpreter\n');
      const blocked = await run({ env });
      expect(blocked.exitCode, blocked.stderr).toBe(0);
      expect(requested()).toEqual(['SHA256SUMS', nativeArchive]);
    } finally {
      brokenDownloads.stop();
      await remove();
    }
  },
  90_000
);

// `stacktape upgrade` typed in PowerShell 7 starts Windows PowerShell 5.1, which inherits PowerShell 7's module path.
test.skipIf(process.platform !== 'win32')(
  "Windows PowerShell 5.1 installs when it inherits PowerShell 7's module path",
  async () => {
    const powershell7 = Bun.which('pwsh');
    if (!powershell7) throw new Error('This test needs PowerShell 7 (pwsh) next to Windows PowerShell 5.1.');
    const { bin, run, remove } = await windowsFixture(
      { content: 'candidate binary bytes' },
      { 'completions/powershell.ps1': '# completions' },
      Bun.which('powershell')
    );
    try {
      const modulePath = Bun.spawnSync([powershell7, '-NoProfile', '-Command', '$env:PSModulePath']).stdout;
      const installed = await run({ env: { PSModulePath: modulePath.toString().trim() } });
      expect(installed.exitCode, installed.stdout + installed.stderr).toBe(0);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    } finally {
      await remove();
    }
  },
  60_000
);

// The fake stacktape.exe is a shell script, so this runs only where PowerShell runs outside Windows.
test.skipIf(process.platform === 'win32')(
  'the installer runs the installed CLI with the arguments after its own, as a file and through iex',
  async () => {
    const recorder = `#!/bin/sh
for argument in "$@"; do printf 'arg=%s\\n' "$argument"; done > "$INSTALLER_CLI_RECORD"
exit 7
`;
    const { root, run, remove } = await windowsFixture({ content: recorder, mode: 0o755 });
    try {
      const record = join(root, 'cli-record.txt');
      const expectedArguments = ['arg=init', 'arg=--projectDirectory', 'arg=my app'];

      // powershell -File windows.ps1 init ...: CI and agents see the CLI's failure.
      const asFile = await run({
        args: ['init', '--projectDirectory', 'my app'],
        env: { INSTALLER_CLI_RECORD: record }
      });
      expect(asFile.stdout).toContain('Starting stacktape init --projectDirectory my app');
      expect(asFile.stdout).not.toContain('To get started');
      expect(asFile.exitCode, asFile.stdout + asFile.stderr).toBe(7);
      expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual(expectedArguments);
      await rm(record);

      // iex in the person's own PowerShell window: the window stays open whatever the CLI returns.
      const throughIex = await run({ mode: 'iex', env: { INSTALLER_CLI_RECORD: record } });
      expect(throughIex.stdout).toContain('still running after iex, CLI exit code 7');
      expect(throughIex.exitCode, throughIex.stdout + throughIex.stderr).toBe(0);
      expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual(expectedArguments);
    } finally {
      await remove();
    }
  },
  60_000
);

// Completions load from the PowerShell profile. Under Windows' default Restricted execution policy a profile cannot run
// and every new window would show an error, so the installer leaves it alone there.
test.each([
  { policy: 'RemoteSigned', profileWritten: true },
  { policy: 'Restricted', profileWritten: false }
])(
  'with the $policy execution policy, completions are set up: $profileWritten',
  async ({ policy, profileWritten }) => {
    const { home, run, remove } = await windowsFixture(
      { content: 'candidate binary bytes' },
      { 'completions/powershell.ps1': '# completions' }
    );
    try {
      const profile = join(home, 'profile.ps1');
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await run({ env: { INSTALLER_EXECUTION_POLICY: policy } });
        expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      }
      if (!profileWritten) {
        expect(existsSync(profile)).toBe(false);
        return;
      }
      const content = await readFile(profile, 'utf8');
      // A line that loads the installed file, so completions follow updates. Added once.
      expect(content.split('Stacktape completion script').length).toBe(2);
      expect(content).toContain(`{ . '${home}\\.stacktape\\bin\\completions\\powershell.ps1' }`);
    } finally {
      await remove();
    }
  },
  60_000
);
