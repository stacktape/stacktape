import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliDecompressSync } from 'node:zlib';
import { DIST_PACKAGE_FOLDER_PATH, NPM_RELEASE_FOLDER_PATH } from 'src/config/project-paths';
import { getPlatform } from '@utils/bin-executable';
import { isWindowsPlatform } from '@utils/platform';
import { EXTERNAL_TOOL_MANIFEST } from 'src/utils/external-tools';
import AdmZip from 'adm-zip';
import stripAnsi from 'strip-ansi';
import * as tar from 'tar';
import { generateReleaseChecksums, verifyReleaseChecksum } from './release/checksums';
import { pnpmPack } from './release/pnpm-pack';
import { assertInstalledCliVersion } from './release/verify-published-release';
import { verifyExternalTools } from './release/verify-external-tools';
import { verifyHelperLambdaArtifacts } from './verify-helper-lambda-artifacts';
import { verifyNpmPackage } from './verify-npm-package';
import { verifyGlobalUpgrades } from './verify-global-upgrade';

type PackagedLauncher = {
  verifyFileChecksum: (params: { filePath: string; fileName: string; manifestPath: string }) => Promise<void>;
};

const RELEASE_VERSION = '0.0.0-release-artifact';
const REQUIRED_HELPER_LAMBDA_PREFIXES = [
  'stacktapeServiceLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'batchJobTriggerLambda'
];

const PLATFORM_RELEASE_DETAILS = {
  win: { archiveName: 'windows.zip', binaryName: 'stacktape.exe', launcherPlatformKey: 'win32-x64' },
  'win-arm': { archiveName: 'windows-arm.zip', binaryName: 'stacktape.exe', launcherPlatformKey: 'win32-arm64' },
  linux: { archiveName: 'linux.tar.gz', binaryName: 'stacktape', launcherPlatformKey: 'linux-x64' },
  'linux-arm': { archiveName: 'linux-arm.tar.gz', binaryName: 'stacktape', launcherPlatformKey: 'linux-arm64' },
  alpine: { archiveName: 'alpine.tar.gz', binaryName: 'stacktape', launcherPlatformKey: 'linux-x64-musl' },
  macos: { archiveName: 'macos.tar.gz', binaryName: 'stacktape', launcherPlatformKey: 'darwin-x64' },
  'macos-arm': { archiveName: 'macos-arm.tar.gz', binaryName: 'stacktape', launcherPlatformKey: 'darwin-arm64' }
} as const;

const OFFLINE_PACKAGE_MANAGER_ENV = {
  COREPACK_ENABLE_NETWORK: '0',
  NPM_CONFIG_OFFLINE: 'true',
  PNPM_CONFIG_OFFLINE: 'true'
};

const run = ({
  command,
  args,
  cwd = process.cwd(),
  env = {}
}: {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}) => {
  const result = Bun.spawnSync({
    cmd: [command, ...args],
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 480_000,
    env: { ...process.env, ...OFFLINE_PACKAGE_MANAGER_ENV, STP_DISABLE_TELEMETRY: '1', ...env }
  });
  const output = stripAnsi(`${result.stdout.toString()}${result.stderr.toString()}`);
  if (result.exitCode !== 0) {
    throw new Error(`\`${command} ${args.join(' ')}\` exited with ${result.exitCode}:\n${output}`);
  }
  return output;
};

const extractArchive = async ({ archivePath, destination }: { archivePath: string; destination: string }) => {
  if (archivePath.endsWith('.zip')) {
    new AdmZip(archivePath).extractAllTo(destination, true);
    return;
  }
  await tar.x({ file: archivePath, cwd: destination });
};

const parseJsonArtifact = async (filePath: string) => JSON.parse(await readFile(filePath, 'utf8')) as unknown;

export const verifyNativeInstallation = async ({
  archivePath,
  installedPackagePath,
  fixtureDirectory,
  version = RELEASE_VERSION,
  qualifyTools = false
}: {
  archivePath: string;
  installedPackagePath: string;
  fixtureDirectory: string;
  version?: string;
  qualifyTools?: boolean;
}) => {
  const platform = getPlatform();
  const { binaryName, launcherPlatformKey } = PLATFORM_RELEASE_DETAILS[platform];
  const binDirectory = join(installedPackagePath, 'bin');
  const home = join(fixtureDirectory, 'home');
  await mkdir(home, { recursive: true });
  const runtimeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') };

  await extractArchive({ archivePath, destination: binDirectory });

  if (!existsSync(join(binDirectory, binaryName))) {
    throw new Error(`Native release archive is missing ${binaryName}.`);
  }
  for (const relativePath of ['config-schema.json', 'starter-projects-metadata.json']) {
    await parseJsonArtifact(join(binDirectory, relativePath));
  }

  // The `init` wizard is served from beside the binary. A release without it produces a CLI that
  // starts the wizard, opens a browser and serves nothing — which is exactly the failure a
  // development checkout cannot reproduce, because there the bundle is always in the workspace.
  const wizardEntryPath = join(binDirectory, 'init-ui', 'index.html');
  if (!existsSync(wizardEntryPath)) {
    throw new Error('Native release archive is missing the init wizard interface (init-ui/index.html).');
  }
  const wizardEntry = await readFile(wizardEntryPath, 'utf8');
  const wizardScript = /<script[^>]+src="\/?([^"]+)"/.exec(wizardEntry)?.[1];
  if (!wizardScript || !existsSync(join(binDirectory, 'init-ui', `${wizardScript}.br`))) {
    throw new Error('Native release archive contains an init wizard interface with no bundle to load.');
  }

  const docsChunkPath = join(binDirectory, 'llm-docs', 'chunks', 'chunks.jsonl.br');
  const firstDocsChunk = brotliDecompressSync(await readFile(docsChunkPath))
    .toString('utf8')
    .split('\n')
    .find(Boolean);
  if (!firstDocsChunk) {
    throw new Error('Native release archive contains an empty MCP documentation corpus.');
  }
  const parsedDocsChunk = JSON.parse(firstDocsChunk) as { content?: unknown; route?: unknown };
  if (typeof parsedDocsChunk.content !== 'string' || typeof parsedDocsChunk.route !== 'string') {
    throw new Error('Native release archive contains an invalid MCP documentation corpus.');
  }
  for (const excludedPath of [
    'compiled-cli.js.map',
    'package.json',
    'llm-docs/chunks/chunks.jsonl',
    'llm-docs/lexical-index.json',
    'llm-docs/llms-full.txt',
    'llm-docs/llms-api-reference.txt'
  ]) {
    if (existsSync(join(binDirectory, excludedPath))) {
      throw new Error(`Native release archive contains non-runtime payload: ${excludedPath}.`);
    }
  }

  const releaseData = (await parseJsonArtifact(join(binDirectory, 'release-data.json'))) as {
    version?: string;
  };
  if (releaseData.version !== version) {
    throw new Error(`Native release version mismatch: expected ${version}, received ${releaseData.version}.`);
  }

  if ((await stat(join(binDirectory, 'bridge-files', 'python-bridge.py'))).size === 0) {
    throw new Error('Native release archive contains an empty Python bridge script.');
  }

  if ((await stat(join(binDirectory, 'source-map-install.js'))).size === 0) {
    throw new Error('Native release archive contains an empty source-map-install.js.');
  }
  await verifyHelperLambdaArtifacts({ helperLambdasDir: join(binDirectory, 'helper-lambdas') });
  const supervisor = await stat(join(binDirectory, 'helper-lambdas', 'stacktape-supervisor'));
  if (process.platform !== 'win32' && !(supervisor.mode & 0o111)) {
    throw new Error('Native release archive contains a non-executable supervisor.');
  }

  // railpack and the Session Manager plugin are downloaded on first use (`src/utils/external-tools.ts`); only Windows
  // still ships the plugin, whose AWS download is an installer. pack and nixpacks, which earlier releases bundled, are
  // no longer used and must not come back. Resolving the tools into an empty tools directory is a customer's first use:
  // each pinned upstream asset downloads, matches its checksum and runs on this platform.
  for (const toolDirectory of [
    'railpack',
    'pack',
    'nixpacks',
    ...(isWindowsPlatform(platform) ? [] : ['session-manager-plugin'])
  ]) {
    if (existsSync(join(binDirectory, toolDirectory))) {
      throw new Error(`Native release archive still bundles ${toolDirectory}, which is downloaded on first use.`);
    }
  }
  if (isWindowsPlatform(platform)) {
    const plugin = join(binDirectory, 'session-manager-plugin', 'smp.exe');
    const output = run({ command: plugin, args: ['--version'], env: runtimeEnv });
    if (!output.includes(EXTERNAL_TOOL_MANIFEST['session-manager-plugin'].version)) {
      throw new Error(`Bundled Session Manager plugin returned the wrong version: ${output}`);
    }
  }
  if (qualifyTools) {
    await verifyExternalTools({
      platform,
      toolsDirectory: join(fixtureDirectory, 'tools'),
      bundledSessionManagerPlugin: isWindowsPlatform(platform)
        ? join(binDirectory, 'session-manager-plugin', 'smp.exe')
        : undefined
    });
  }

  // The launcher normally writes this marker after downloading and extracting the same archive. Pre-populating its
  // local cache keeps the smoke offline while still exercising host selection, cache validation and binary execution.
  await writeFile(
    join(binDirectory, '.stacktape-install.json'),
    JSON.stringify({
      version,
      platformKey: launcherPlatformKey,
      helperLambdas: REQUIRED_HELPER_LAMBDA_PREFIXES,
      installedAt: new Date(0).toISOString()
    })
  );

  assertInstalledCliVersion(
    run({ command: join(binDirectory, binaryName), args: ['--version'], env: runtimeEnv }),
    version
  );

  const launcherPath = join(binDirectory, 'stacktape.js');
  // A literal backslash on Unix exercises the NODE_OPTIONS escaping Windows paths require.
  const networkGuardPath = join(
    fixtureDirectory,
    process.platform === 'win32' ? 'reject-node-network.cjs' : 'reject\\node network.cjs'
  );
  await writeFile(
    networkGuardPath,
    `const http = require('node:http');
const https = require('node:https');
const reject = () => { throw new Error('Release artifact smoke forbids network access.'); };
http.get = reject;
http.request = reject;
https.get = reject;
https.request = reject;
globalThis.fetch = reject;
`
  );
  const launcherArgs = ['--require', networkGuardPath, launcherPath];
  const versionOutput = run({
    command: 'node',
    args: [...launcherArgs, '--version'],
    env: { ...runtimeEnv, NODE_PATH: '' }
  });
  if (!versionOutput.includes(`Stacktape version: ${version}`)) {
    throw new Error(`Installed npm launcher returned the wrong version:\n${versionOutput}`);
  }
  // Invoke both package-manager-created aliases, as an installed customer does.
  // NODE_OPTIONS keeps archive downloads forbidden after the local cache is populated.
  const aliasEnv = { ...runtimeEnv, NODE_PATH: '', NODE_OPTIONS: `--require=${JSON.stringify(networkGuardPath)}` };
  const aliasDirectory = join(fixtureDirectory, 'node_modules', '.bin');
  for (const alias of ['stacktape', 'stp']) {
    if (process.platform === 'win32') {
      assertInstalledCliVersion(
        run({
          command: 'cmd.exe',
          args: ['/d', '/c', `${alias}.cmd`, '--version'],
          cwd: aliasDirectory,
          env: aliasEnv
        }),
        version
      );
    } else {
      assertInstalledCliVersion(
        run({ command: join(aliasDirectory, alias), args: ['--version'], env: aliasEnv }),
        version
      );
    }
  }
  const helpOutput = run({ command: 'node', args: [...launcherArgs, '--help'], env: { ...runtimeEnv, NODE_PATH: '' } });
  for (const expected of ['Daily:', 'deploy', 'delete', 'package', 'Documentation:']) {
    if (!helpOutput.includes(expected)) {
      throw new Error(`Installed npm launcher help is missing ${expected}:\n${helpOutput}`);
    }
  }
};

const verifyReleaseArtifact = async () => {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((argument) => argument !== '--'),
    options: {
      'candidate-dir': { type: 'string' },
      version: { type: 'string' },
      'qualify-tools': { type: 'boolean', default: false },
      // Upgrades global npm, bun and pnpm installations to the published release; needs the network.
      upgrade: { type: 'boolean', default: false },
      'require-candidate': { type: 'boolean', default: false }
    },
    strict: true
  });
  if (values['require-candidate']) {
    values['candidate-dir'] ??= process.env.STP_RELEASE_CANDIDATE_DIR;
    values.version ??= process.env.STP_RELEASE_CANDIDATE_VERSION;
    if (!values['candidate-dir'] || !values.version) {
      throw new Error(
        'Native qualification requires STP_RELEASE_CANDIDATE_DIR and STP_RELEASE_CANDIDATE_VERSION, or --candidate-dir and --version.'
      );
    }
  }
  if (Boolean(values['candidate-dir']) !== Boolean(values.version)) {
    throw new Error('Supply --candidate-dir and --version together, or neither to build a source fixture.');
  }
  const candidateDirectory = values['candidate-dir'] ? resolve(values['candidate-dir']) : undefined;
  const version = values.version ?? RELEASE_VERSION;
  const distributionDirectory = candidateDirectory ?? DIST_PACKAGE_FOLDER_PATH;
  const fixtureDirectory = await mkdtemp(join(tmpdir(), 'stacktape-j13-release-artifact-'));
  const generatedLlmDocsIndexPath = join(process.cwd(), '@generated', 'llm-docs', 'index.json');
  const generatedLlmDocsIndexSnapshotPath = join(fixtureDirectory, 'llm-docs-index.snapshot');
  const generatedLlmDocsIndexExisted = existsSync(generatedLlmDocsIndexPath);
  const platform = getPlatform();
  const { archiveName } = PLATFORM_RELEASE_DETAILS[platform];
  const archivePath = join(distributionDirectory, archiveName);

  try {
    if (!candidateDirectory && generatedLlmDocsIndexExisted) {
      await copyFile(generatedLlmDocsIndexPath, generatedLlmDocsIndexSnapshotPath);
    }
    if (!candidateDirectory) {
      run({ command: 'pnpm', args: ['turbo', 'run', 'build', '--filter=@stacktape/init-ui'] });
      run({
        command: 'bun',
        args: [
          '--preload',
          './scripts/network-guard-preload.ts',
          'scripts/build-dist-package.ts',
          '--platform',
          platform,
          '--version',
          version
        ]
      });
    }
    const checksumsPath = candidateDirectory
      ? join(candidateDirectory, 'SHA256SUMS')
      : await generateReleaseChecksums({ directory: distributionDirectory });
    await verifyReleaseChecksum({ filePath: archivePath, manifestPath: checksumsPath });
    if (!candidateDirectory) {
      const build = Bun.spawnSync({
        cmd: [
          'bun',
          'run',
          'build:npm',
          '--version',
          version,
          '--require-checksums',
          '--checksums-path',
          checksumsPath
        ],
        cwd: process.cwd(),
        stdout: 'inherit',
        stderr: 'inherit',
        env: { ...process.env, ...OFFLINE_PACKAGE_MANAGER_ENV }
      });
      if (build.exitCode !== 0) {
        throw new Error(`Release npm build failed with exit code ${build.exitCode}.`);
      }
    }
    const tarballPath = candidateDirectory
      ? join(candidateDirectory, `stacktape-${version}.tgz`)
      : pnpmPack({ packageDir: NPM_RELEASE_FOLDER_PATH, destination: fixtureDirectory }).filename;
    const installedPackagePath = join(fixtureDirectory, 'node_modules', 'stacktape');
    await writeFile(join(fixtureDirectory, 'package.json'), JSON.stringify({ private: true }));
    // Use the workspace package manager, including on hosts without npm. A relative tarball
    // keeps dynamic Windows paths out of pnpm's batch shim arguments.
    await copyFile(tarballPath, join(fixtureDirectory, 'stacktape-fixture.tgz'));
    run({
      command: 'pnpm',
      args: ['add', '--ignore-scripts', '--lockfile=false', './stacktape-fixture.tgz'],
      cwd: fixtureDirectory,
      env: { NPM_CONFIG_OFFLINE: 'false', PNPM_CONFIG_OFFLINE: 'false' }
    });
    if (
      (await readFile(join(installedPackagePath, 'LICENSE'), 'utf8')) !==
      (await readFile(join(import.meta.dir, '../../../LICENSE'), 'utf8'))
    ) {
      throw new Error('The packed npm license differs from the repository license.');
    }
    const packageResult = await verifyNpmPackage({
      packageDir: installedPackagePath,
      requireChecksums: true,
      expectedVersion: version
    });
    const require = createRequire(import.meta.url);
    const launcher = require(join(installedPackagePath, 'bin', 'stacktape.js')) as PackagedLauncher;
    const packagedManifestPath = join(installedPackagePath, 'SHA256SUMS');
    if ((await readFile(packagedManifestPath, 'utf8')) !== (await readFile(checksumsPath, 'utf8'))) {
      throw new Error('The installed npm package does not contain the candidate checksum manifest.');
    }

    await launcher.verifyFileChecksum({
      filePath: archivePath,
      fileName: archiveName,
      manifestPath: packagedManifestPath
    });

    const tamperedArchivePath = join(fixtureDirectory, archiveName);
    await copyFile(archivePath, tamperedArchivePath);
    await writeFile(tamperedArchivePath, 'tampered release artifact fixture');
    let rejectedTamperedArchive = false;
    try {
      await launcher.verifyFileChecksum({
        filePath: tamperedArchivePath,
        fileName: archiveName,
        manifestPath: packagedManifestPath
      });
    } catch {
      rejectedTamperedArchive = true;
    }
    if (!rejectedTamperedArchive) {
      throw new Error('The packed npm launcher accepted a tampered release archive.');
    }

    await verifyNativeInstallation({
      archivePath,
      installedPackagePath,
      fixtureDirectory,
      version,
      qualifyTools: values['qualify-tools']
    });

    const upgrade = values.upgrade
      ? await verifyGlobalUpgrades({
          tarballPath: join(fixtureDirectory, 'stacktape-fixture.tgz'),
          archivePath,
          version,
          fixtureDirectory,
          launcherPlatformKey: PLATFORM_RELEASE_DETAILS[platform].launcherPlatformKey
        })
      : undefined;

    console.info(
      `Verified ${platform} release artifact stacktape@${packageResult.version}: ${packageResult.fileCount} packed npm files, native archive checksum and contents, launcher version/help, tampering rejected.${values['qualify-tools'] ? ' Pinned upstream tools executed.' : ''}${upgrade ? ` Global npm, bun and pnpm installations upgraded to ${upgrade.latestVersion}.` : ''}`
    );
  } finally {
    // Supplied-artifact verification never writes workspace generation outputs.
    if (!candidateDirectory) {
      if (generatedLlmDocsIndexExisted) await copyFile(generatedLlmDocsIndexSnapshotPath, generatedLlmDocsIndexPath);
      else await rm(generatedLlmDocsIndexPath, { force: true });
    }
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  verifyReleaseArtifact().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
