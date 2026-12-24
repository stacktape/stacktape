import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import AdmZip from 'adm-zip';
import * as tar from 'tar';
import { prepareInstallAssets } from '../publish-install-scripts';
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
    await writeFile(installer, assets.find(({ key }) => key === 'windows.ps1')!.body);
    const wrapper = join(root, 'run.ps1');
    // Run the whole installer. Substitute HTTP and persistent user PATH, keeping filesystem/hash/ZIP operations real.
    // These guards also fail if the script tries to write outside its home or fetch an unexpected URL.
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
function Invoke-WebRequest {
  param([string] $Uri, [string] $OutFile, [switch] $UseBasicParsing)
  if ($Uri -notmatch '^https://github.com/stacktape/stacktape/releases/download/4\\.0\\.0-preview\\.17/(${nativeArchive.replace('.', '\\.')}|${nativeZstdArchive.replaceAll('.', '\\.')}|SHA256SUMS)$') {
    throw "Unexpected download: $Uri"
  }
  Add-Content (Join-Path $env:INSTALLER_HOME 'requests.log') $Uri.Split('/')[-1]
  Copy-Item (Join-Path $env:INSTALLER_DOWNLOADS ($Uri.Split('/')[-1])) $OutFile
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
    const run = ({
      args = [],
      mode = 'file',
      env = {}
    }: { args?: string[]; mode?: 'file' | 'iex'; env?: Record<string, string> } = {}) =>
      Bun.spawnSync({
        cmd: [powershell, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapper, ...args],
        env: {
          PATH: process.env.PATH,
          INSTALLER_HOME: home,
          INSTALLER_DOWNLOADS: downloads,
          INSTALLER_SCRIPT: installer,
          INSTALLER_MODE: mode,
          ...env
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000
      });
    /** The files the installer asked for since the last call. */
    const requested = async () => {
      const log = join(home, 'requests.log');
      const names = (await readFile(log, 'utf8')).trim().split(/\r?\n/);
      await rm(log);
      return names;
    };
    /** Gives the installer a tar.exe that runs `script`, on a machine that is not Windows. */
    const fakeTar = async (script: string) => {
      const systemRoot = join(root, 'windows');
      // The installer's `$env:SystemRoot\\System32\\tar.exe`: PowerShell outside Windows turns it into this path.
      await mkdir(join(systemRoot, 'System32'), { recursive: true });
      await writeFile(join(systemRoot, 'System32', 'tar.exe'), script, { mode: 0o755 });
      return { SystemRoot: systemRoot };
    };
    return { root, home, bin, downloads, run, requested, fakeTar };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
};

test(`the installer installs ${nativeArchive} on this machine, rejects tampering and upgrades the complete payload`, async () => {
  const { root, home, bin, downloads, run } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await writeFile(join(bin, 'stacktape.exe'), 'previous installation');
    const stale = ['llm-docs/old.txt', 'ai-docs/old.txt', 'compiled-cli.js.map', 'pack/old', 'nixpacks/old'];
    for (const path of stale) {
      await mkdir(join(bin, path, '..'), { recursive: true });
      await writeFile(join(bin, path), 'stale');
    }
    const manifest = await readFile(join(downloads, 'SHA256SUMS'));
    await writeFile(join(downloads, 'SHA256SUMS'), `${'0'.repeat(64)}  ${nativeArchive}\n`);
    const rejected = run();
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr.toString()).toContain('Checksum verification failed');
    expect(rejected.stderr.toString()).toContain('Nothing was installed.');
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('previous installation');
    expect(await readFile(join(bin, 'llm-docs/old.txt'), 'utf8')).toBe('stale');
    expect(existsSync(join(bin, 'stacktape.zip'))).toBe(false);
    await writeFile(join(downloads, 'SHA256SUMS'), manifest);
    const installed = run();
    expect(installed.exitCode, installed.stdout.toString() + installed.stderr.toString()).toBe(0);
    // An update says so and does not repeat the first steps. Output to a log has no colors and no logo.
    expect(installed.stdout.toString()).toContain('Updating stacktape to 4.0.0-preview.17');
    expect(installed.stdout.toString()).toContain(
      'Release notes: https://github.com/stacktape/stacktape/releases/tag/4.0.0-preview.17'
    );
    expect(installed.stdout.toString()).not.toContain('To get started');
    expect(installed.stdout.toString()).not.toContain('\u001b[');
    for (const path of stale) expect(existsSync(join(bin, path)), path).toBe(false);
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    expect(await readFile(join(bin, 'llm-docs/current.txt'), 'utf8')).toBe('current docs');
    expect(await readFile(join(bin, 'session-manager-plugin/smp.exe'), 'utf8')).toBe('bundled plugin bytes');
    expect(existsSync(join(bin, 'stacktape.zip'))).toBe(false);
    // The stp alias is a hard link, which needs no administrator rights.
    expect(await readFile(join(bin, 'stp.exe'), 'utf8')).toBe('candidate binary bytes');
    // The download and the unpacked copy do not stay behind.
    expect(readdirSync(join(home, '.stacktape'))).toEqual(['bin']);
    expect(run().exitCode).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

// Where tar.exe unpacks zstd, it is the one that fails here. Elsewhere the installer takes the ZIP from the start.
test('the installer takes the ZIP when the zstd archive cannot be unpacked', async () => {
  const { root, home, bin, downloads, run } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await writeFile(join(downloads, nativeZstdArchive), 'not zstd');
    await generateReleaseChecksums({ directory: downloads });
    const installed = run();
    expect(installed.exitCode, installed.stdout.toString() + installed.stderr.toString()).toBe(0);
    expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    expect(readdirSync(join(home, '.stacktape'))).toEqual(['bin']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test('a release that does not exist is reported with its link', async () => {
  const { root, bin, downloads, run } = await windowsFixture({ content: 'candidate binary bytes' });
  try {
    await rm(join(downloads, 'SHA256SUMS'));
    const missing = run();
    expect(missing.exitCode).not.toBe(0);
    // PowerShell wraps its error output at the console's width.
    expect(stripVTControlCharacters(missing.stderr.toString()).replace(/[\s|]/g, '')).toContain(
      'releaseexists:https://github.com/stacktape/stacktape/releases/tag/4.0.0-preview.17'
    );
    expect(readdirSync(bin)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

// The fake tar.exe is a shell script, so this runs only where PowerShell runs outside Windows.
test.skipIf(process.platform === 'win32')(
  'the installer takes the ZIP when tar.exe does not start or the zstd archive is missing, never after a wrong checksum',
  async () => {
    const { root, bin, downloads, run, requested, fakeTar } = await windowsFixture({
      content: 'candidate binary bytes'
    });
    const libarchive = '#!/bin/sh\n[ "$1" = --version ] && echo "bsdtar 3.7.7 - libzstd/1.5.5" && exit 0\n';
    try {
      const env = await fakeTar(`${libarchive}echo unpacked > staging/stacktape.exe\n`);
      expect(run({ env }).exitCode).toBe(0);
      expect(await requested()).toEqual(['SHA256SUMS', nativeZstdArchive]);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('unpacked\n');

      const manifest = await readFile(join(downloads, 'SHA256SUMS'), 'utf8');
      await writeFile(
        join(downloads, 'SHA256SUMS'),
        manifest.replace(new RegExp(`^\\w{64}(?=  ${nativeZstdArchive}$)`, 'm'), '0'.repeat(64))
      );
      const tampered = run({ env });
      expect(tampered.exitCode).not.toBe(0);
      expect(tampered.stderr.toString()).toContain('Checksum verification failed');
      expect(await requested()).toEqual(['SHA256SUMS', nativeZstdArchive]);
      await writeFile(join(downloads, 'SHA256SUMS'), manifest);

      await fakeTar(`${libarchive}touch staging/left-over.txt\nexit 1\n`);
      expect(run({ env }).exitCode).toBe(0);
      expect(await requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
      expect(existsSync(join(bin, 'left-over.txt'))).toBe(false);

      await rm(join(downloads, nativeZstdArchive));
      const refused = run({ env });
      expect(refused.exitCode, refused.stderr.toString()).toBe(0);
      expect(refused.stdout.toString()).toContain(`Could not download ${nativeZstdArchive}.`);
      expect(await requested()).toEqual(['SHA256SUMS', nativeZstdArchive, nativeArchive]);

      await fakeTar('#!/no/such/interpreter\n');
      const blocked = run({ env });
      expect(blocked.exitCode, blocked.stderr.toString()).toBe(0);
      expect(await requested()).toEqual(['SHA256SUMS', nativeArchive]);
    } finally {
      await rm(root, { recursive: true, force: true });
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
    const { root, bin, run } = await windowsFixture(
      { content: 'candidate binary bytes' },
      { 'completions/powershell.ps1': '# completions' },
      Bun.which('powershell')
    );
    try {
      const modulePath = Bun.spawnSync([powershell7, '-NoProfile', '-Command', '$env:PSModulePath']).stdout;
      const installed = run({ env: { PSModulePath: modulePath.toString().trim() } });
      expect(installed.exitCode, installed.stdout.toString() + installed.stderr.toString()).toBe(0);
      expect(await readFile(join(bin, 'stacktape.exe'), 'utf8')).toBe('candidate binary bytes');
    } finally {
      await rm(root, { recursive: true, force: true });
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
    const { root, run } = await windowsFixture({ content: recorder, mode: 0o755 });
    try {
      const record = join(root, 'cli-record.txt');
      const expectedArguments = ['arg=init', 'arg=--projectDirectory', 'arg=my app'];

      // powershell -File windows.ps1 init ...: CI and agents see the CLI's failure.
      const asFile = run({ args: ['init', '--projectDirectory', 'my app'], env: { INSTALLER_CLI_RECORD: record } });
      expect(asFile.stdout.toString()).toContain('Starting stacktape init --projectDirectory my app');
      expect(asFile.stdout.toString()).not.toContain('To get started');
      expect(asFile.exitCode, asFile.stdout.toString() + asFile.stderr.toString()).toBe(7);
      expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual(expectedArguments);
      await rm(record);

      // iex in the person's own PowerShell window: the window stays open whatever the CLI returns.
      const throughIex = run({ mode: 'iex', env: { INSTALLER_CLI_RECORD: record } });
      expect(throughIex.stdout.toString()).toContain('still running after iex, CLI exit code 7');
      expect(throughIex.exitCode, throughIex.stdout.toString() + throughIex.stderr.toString()).toBe(0);
      expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual(expectedArguments);
    } finally {
      await rm(root, { recursive: true, force: true });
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
    const { root, home, run } = await windowsFixture(
      { content: 'candidate binary bytes' },
      { 'completions/powershell.ps1': '# completions' }
    );
    try {
      const profile = join(home, 'profile.ps1');
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = run({ env: { INSTALLER_EXECUTION_POLICY: policy } });
        expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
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
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000
);
