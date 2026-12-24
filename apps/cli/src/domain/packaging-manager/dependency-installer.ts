import type { DeploymentPhase } from '@application-services/operation-manager';
import { operationProgress } from '@application-services/operation-manager';
import type { PackagingActivity } from '@stacktape/packaging/runtime-contracts';
import type { SupportedEsPackageManager } from '@stacktape/packaging/runtime-contracts';
import { getLockFileData } from '@stacktape/packaging/bundlers/es/utils';
import ci from 'ci-info';
import { pathExists, readFile, realpath, remove, stat, writeFile } from 'fs-extra';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readPackageUp } from 'read-package-up';
import { checkExecutableInPath } from '@utils/bin-executable';
import {
  declaredPnpmVersion,
  getProjectDependencyInstallScript,
  NPM_RUN_PROJECT_SCRIPTS,
  npmRunPackageScripts
} from './es-install-scripts';
import { parseYaml } from '@utils/yaml';
import { exec } from '@utils/exec';
import { CliError } from '@utils/errors';
import { compiledFilesFitThisMachine } from '@stacktape/packaging/es/native-packages';
import { findProjectRoot } from '@stacktape/packaging/es/project-root';
import { localStatePaths } from 'src/config/local-state-paths';
import { startTiming } from '@utils/timings';
import { sha256 } from '@stacktape/packaging/artifact/code-swap';

const wait = async ({ ms }: { ms: number }) => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};

const computeLockfileHash = async ({
  installDir,
  lockfilePath
}: {
  installDir: string;
  lockfilePath: string | null;
}) => {
  const hashTarget = lockfilePath || join(installDir, 'package.json');
  try {
    const content = await readFile(hashTarget);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
};

const MANIFEST_DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
/** Project configuration that changes what an install produces without changing the lockfile. */
const INSTALL_CONFIG_FILES = [
  '.npmrc',
  'pnpm-workspace.yaml',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'bunfig.toml',
  '.yarnrc.yml'
];
const INSTALL_MARKER_VERSION = 3;

/** A configuration file's content, or null when it does not exist. Any other read error propagates. */
const readOptionalConfig = (path: string) =>
  readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

/**
 * What the marker vouches for, besides the lockfile: the complete root `package.json` (any edit, scripts included, can
 * change what an install produces), the configuration files, and the manifest's direct dependencies. Null when any of
 * them cannot be read, so the install runs.
 */
const readInstallInputs = async ({ installDir }: { installDir: string }) => {
  try {
    const manifestBytes = await readFile(join(installDir, 'package.json'));
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const config = Object.fromEntries(
      (
        await Promise.all(
          INSTALL_CONFIG_FILES.map(async (file) => [file, await readOptionalConfig(join(installDir, file))] as const)
        )
      ).flatMap(([file, content]) => (content === null ? [] : [[file, sha256(content)]]))
    );
    const directDependencies = [
      ...new Set(MANIFEST_DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})))
    ].toSorted();
    return {
      inputsSha256: sha256(JSON.stringify({ manifestSha256: sha256(manifestBytes), config })),
      directDependencies
    };
  } catch {
    return null;
  }
};

const directPackagePresent = ({ installDir, name }: { installDir: string; name: string }) =>
  pathExists(join(installDir, 'node_modules', name, 'package.json'));

/**
 * Whether Stacktape's marker no longer vouches for the tree. A version 3 marker records the lockfile hash, the complete
 * root manifest and configuration, and the direct dependencies present after the successful install.
 * Any change to those, a recorded direct package that has since disappeared, or an older marker format needs the
 * install. Dependencies absent after a successful install (skipped optional or omitted dev packages) are not required.
 */
const isDepsInstallNeeded = async ({
  installDir,
  lockfilePath
}: {
  installDir: string;
  lockfilePath: string | null;
}) => {
  if (!(await pathExists(join(installDir, 'node_modules')))) return true;
  try {
    const [lockfileSha256, inputs, stored] = await Promise.all([
      computeLockfileHash({ installDir, lockfilePath }),
      readInstallInputs({ installDir }),
      readFile(localStatePaths.dependencyInstallHashFile({ installDirectory: installDir }), 'utf-8').then(JSON.parse)
    ]);
    if (
      !lockfileSha256 ||
      !inputs ||
      stored?.version !== INSTALL_MARKER_VERSION ||
      stored.lockfileSha256 !== lockfileSha256 ||
      stored.inputsSha256 !== inputs.inputsSha256 ||
      !Array.isArray(stored.installedDirectDependencies)
    ) {
      return true;
    }
    const present = await Promise.all(
      stored.installedDirectDependencies.map((name: string) => directPackagePresent({ installDir, name }))
    );
    return !present.every(Boolean);
  } catch {
    return true;
  }
};

const LOCKFILE_KEYS = new Set(['lockfileVersion', 'settings', 'importers', 'packages', 'snapshots']);
type PnpmImporterDependencies = Record<string, { specifier?: unknown }> | undefined;

/** pnpm's virtual-store directory for a lockfile snapshot key, or null where pnpm would shorten it with a hash. */
const pnpmVirtualStoreDirectory = (snapshotKey: string) => {
  let directory = snapshotKey.replace(/[\\/:*?"<>|#]/g, '+');
  if (directory.includes('(')) directory = directory.replace(/\)$/, '').replace(/\)\(|\(|\)/g, '_');
  return directory.length > 120 || (directory !== directory.toLowerCase() && !directory.startsWith('file+'))
    ? null
    : directory;
};

/**
 * Makes this process's bundler see what an install just wrote. Bun keeps each directory's entries for the life of the
 * process and reads the working directory at startup, so a `node_modules` the install created stays invisible to a
 * later build in this process: a fresh checkout's first `package` fails to resolve its dependencies. A relative lookup
 * that misses makes Bun read the directory again. The lookup itself finds no module and is discarded. This is Bun
 * 1.4.1's behavior, not a documented API; the fresh-project package E2E fails if it changes.
 */
const refreshResolverView = (directories: string[]) => {
  for (const directory of new Set(directories)) {
    try {
      Bun.resolveSync('./node_modules', directory);
    } catch {
      // Expected: `node_modules` is a directory, not a module.
    }
  }
};

/** The root project's scripts `npm ci` runs. npm records nothing showing they ran, e.g. after `--ignore-scripts`. */
const NPM_CI_ROOT_LIFECYCLE_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
  'dependencies'
];
/**
 * The root project's scripts a pnpm install runs: npm's set (the extra npm names are harmless) plus
 * `pnpm:devPreinstall`, as a local pnpm 11.17.0 probe showed. A completed tree does not show that an added one ran.
 */
const PNPM_INSTALL_ROOT_LIFECYCLE_SCRIPTS = [...NPM_CI_ROOT_LIFECYCLE_SCRIPTS, 'pnpm:devPreinstall'];

/**
 * Whether a markerless pnpm tree is a completed frozen install of exactly this project, so that repeating the install
 * would change nothing. Every condition is read from content, and anything unexpected keeps the install:
 * - `package.json` declares an exact pnpm version, which `.modules.yaml` records as the installer, with the default
 *   isolated layout, every dependency type included, and no pending build or skipped package;
 * - pnpm's current lockfile, which it writes only after a completed install and its builds, is byte-identical to
 *   `pnpm-lock.yaml`;
 * - the lockfile has one importer and nothing a frozen install re-checks beyond the manifest (patches, overrides,
 *   catalogs, pnpmfile), and no pnpmfile exists;
 * - the importer's specifiers equal `package.json`'s, so a changed manifest still reaches the installer's error;
 * - every direct dependency resolves and every locked package's directory holds its manifest;
 * - `package.json` declares no root script pnpm runs during install, since nothing records whether it ran after an
 *   edit.
 */
const isCompletedPnpmInstall = async ({ installDir, lockfilePath }: { installDir: string; lockfilePath: string }) => {
  try {
    const nodeModules = join(installDir, 'node_modules');
    const [manifestText, modulesText, wantedLockfile, currentLockfile] = await Promise.all([
      readFile(join(installDir, 'package.json'), 'utf8'),
      readFile(join(nodeModules, '.modules.yaml'), 'utf8'),
      readFile(lockfilePath),
      readFile(join(nodeModules, '.pnpm', 'lock.yaml'))
    ]);
    const manifest = JSON.parse(manifestText);
    const version = declaredPnpmVersion(manifest.packageManager);
    const modules = JSON.parse(modulesText);
    if (
      !version ||
      modules.packageManager !== `pnpm@${version}` ||
      modules.layoutVersion !== 5 ||
      modules.nodeLinker !== 'isolated' ||
      modules.virtualStoreDir !== '.pnpm' ||
      MANIFEST_DEPENDENCY_FIELDS.some((field) => modules.included?.[field] !== true) ||
      modules.pendingBuilds?.length !== 0 ||
      modules.skipped?.length !== 0 ||
      PNPM_INSTALL_ROOT_LIFECYCLE_SCRIPTS.some((script) => manifest.scripts?.[script] !== undefined) ||
      !wantedLockfile.equals(currentLockfile) ||
      (await pathExists(join(installDir, '.pnpmfile.cjs'))) ||
      (await pathExists(join(installDir, '.pnpmfile.mjs')))
    ) {
      return false;
    }
    const lockfile = parseYaml(wantedLockfile.toString('utf8'));
    const importers = Object.keys(lockfile?.importers ?? {});
    if (
      String(lockfile?.lockfileVersion) !== '9.0' ||
      Object.keys(lockfile).some((key) => !LOCKFILE_KEYS.has(key)) ||
      importers.length !== 1 ||
      importers[0] !== '.'
    ) {
      return false;
    }
    const importer = lockfile.importers['.'];
    const directDependencies: string[] = [];
    for (const field of MANIFEST_DEPENDENCY_FIELDS) {
      const declared: Record<string, unknown> = manifest[field] ?? {};
      const locked: PnpmImporterDependencies = importer?.[field];
      const lockedNames = Object.keys(locked ?? {});
      if (
        lockedNames.length !== Object.keys(declared).length ||
        lockedNames.some((name) => locked![name]?.specifier !== declared[name])
      ) {
        return false;
      }
      directDependencies.push(...lockedNames);
    }
    const lockedPackages = Object.keys(lockfile.snapshots ?? {}).map((key) => {
      const withoutPeers = key.split('(')[0]!;
      return { directory: pnpmVirtualStoreDirectory(key), name: withoutPeers.slice(0, withoutPeers.lastIndexOf('@')) };
    });
    if (lockedPackages.some(({ directory, name }) => !directory || !name)) return false;
    const present = await Promise.all([
      ...directDependencies.map((name) => pathExists(join(nodeModules, name, 'package.json'))),
      ...lockedPackages.map(({ directory, name }) =>
        pathExists(join(nodeModules, '.pnpm', directory!, 'node_modules', name, 'package.json'))
      )
    ]);
    return present.every(Boolean);
  } catch {
    return false;
  }
};

const NPM_ROOT_DEPENDENCY_FIELDS = [...MANIFEST_DEPENDENCY_FIELDS, 'peerDependencies'] as const;

type NpmLockedPackage = {
  name?: string;
  version?: string;
  resolved?: string;
  link?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  hasInstallScript?: boolean;
  workspaces?: unknown;
  os?: string[];
  cpu?: string[];
  libc?: string[];
};

/** npm's platform rule for one field: `!value` excludes, and any plain values form the allowed list. */
const platformFieldAllows = (values: string[] | undefined, current: string) => {
  if (!values?.length) return true;
  if (values.includes(`!${current}`)) return false;
  const allowed = values.filter((value) => !value.startsWith('!'));
  return allowed.length === 0 || allowed.includes(current) || allowed.includes('any');
};

/** The C library npm compares a package's `libc` with on Linux; undefined where Node does not report glibc. */
const currentLibc = () => {
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
  return header?.glibcVersionRuntime ? 'glibc' : undefined;
};

/**
 * Whether npm left this locked package out because it is optional and built for another platform, as it does with
 * `@esbuild/darwin-arm64` on Linux. Any other missing package, such as an optional dependency added after a cached
 * tree was restored or one omitted with `--omit=optional`, means the tree is not this lockfile's install.
 */
const isSkippedForThisPlatform = (entry: NpmLockedPackage) => {
  if (!entry.optional && !entry.devOptional) return false;
  if (!platformFieldAllows(entry.os, process.platform) || !platformFieldAllows(entry.cpu, process.arch)) return true;
  if (process.platform !== 'linux' || !entry.libc?.length) return false;
  const libc = currentLibc();
  return libc !== undefined && !platformFieldAllows(entry.libc, libc);
};

/** The commands of the project's or a workspace's own scripts that npm runs on every install. */
const getInstallScripts = (manifest: { scripts?: Record<string, unknown> }) =>
  NPM_CI_ROOT_LIFECYCLE_SCRIPTS.map((name) => manifest.scripts?.[name]).filter((script) => script !== undefined);

/**
 * The install scripts that give the same result when they run twice. Any other one may edit installed packages, as
 * `patch-package` does, and would edit them again. Only the complete script counts, not a command inside a longer one.
 */
const REPEATABLE_INSTALL_SCRIPTS = new Set<unknown>(['prisma generate', 'husky', 'husky install']);

/** The workspace patterns of an array or `{ packages }` declaration; `workspaces: []` declares none. */
const workspaceGlobs = (workspaces: unknown): unknown[] =>
  Array.isArray(workspaces) ? workspaces : ((workspaces as { packages?: unknown[] } | undefined)?.packages ?? []);

/** A workspace's own entry, `packages/api`, rather than an installed `node_modules/...` package. */
const isWorkspaceEntry = (path: string) => !path.split('/').includes('node_modules');

/** The name of an installed package's folder, `@scope/name` for `node_modules/a/node_modules/@scope/name`. */
const installedName = (path: string) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** `node_modules` directories npm or build tools own, which hold no code that a package's install script generated. */
const NODE_MODULES_TOOL_DIRECTORIES = new Set(['.bin', '.cache']);

/**
 * Where install scripts write inside `node_modules`: the packages that have them, and directories without a package
 * next to those, such as the `.prisma` client Prisma generates.
 */
const getInstallScriptOutputs = async (installDir: string, packagePaths: string[]) => {
  const nodeModules = new Set([
    'node_modules',
    ...packagePaths.map((path) => path.slice(0, -installedName(path).length))
  ]);
  const generated = await Promise.all(
    [...nodeModules].map(async (directory) =>
      (await readdir(join(installDir, directory), { withFileTypes: true }))
        .filter(
          (entry) => entry.isDirectory() && entry.name.startsWith('.') && !NODE_MODULES_TOOL_DIRECTORIES.has(entry.name)
        )
        .map(({ name }) => join(directory, name))
    )
  );
  return [...packagePaths, ...generated.flat()].map((path) => join(installDir, path));
};

/**
 * The commands that make a markerless npm tree a completed `npm ci` of exactly this lockfile, without deleting and
 * unpacking the packages again: none, or those that run install scripts, since npm does not record whether scripts ran.
 * Null when the tree is not this lockfile's install. Every condition is read from content, never from mtimes, and
 * anything unexpected keeps `npm ci`:
 * - the lockfile is `package-lock.json` (version 2 or 3) with no `npm-shrinkwrap.json`;
 * - `package.json` declares no `dependencies` script, which npm runs only after it changed the tree;
 * - the root entry and each workspace entry declare exactly their manifest's dependencies, so a changed manifest still
 *   reaches `npm ci`;
 * - npm's hidden lockfile `node_modules/.package-lock.json`, which records what npm installed, holds the lockfile's
 *   packages, so an interrupted, stale or `--omit` install is refused. Only an optional package whose `os`, `cpu` or
 *   `libc` excludes this machine may be missing: npm skips those, such as `@esbuild/darwin-arm64` on Linux;
 * - every linked package is a symlink to a workspace in this project, and every other installed `package.json` names
 *   its locked package and version;
 * - the project and its workspaces have no install script of their own that may not run twice on the same packages
 *   (`REPEATABLE_INSTALL_SCRIPTS`);
 * - what install scripts compiled or downloaded runs on this machine (`compiledFilesFitThisMachine`), since a script
 *   that finds its binary from a CI cache of another machine keeps it.
 */
export const getMissingNpmCiCommands = async ({
  installDir,
  lockfilePath
}: {
  installDir: string;
  lockfilePath: string;
}): Promise<string[][] | null> => {
  try {
    if (!lockfilePath.endsWith('package-lock.json') || (await pathExists(join(installDir, 'npm-shrinkwrap.json')))) {
      return null;
    }
    const [manifestText, lockfileText, hiddenText] = await Promise.all([
      readFile(join(installDir, 'package.json'), 'utf8'),
      readFile(lockfilePath, 'utf8'),
      readFile(join(installDir, 'node_modules', '.package-lock.json'), 'utf8')
    ]);
    const manifest = JSON.parse(manifestText);
    const lockfile = JSON.parse(lockfileText);
    const hidden = JSON.parse(hiddenText);
    const { '': root, ...lockedPackages } = (lockfile.packages ?? {}) as Record<string, NpmLockedPackage>;
    const hiddenPackages = (hidden.packages ?? {}) as Record<string, NpmLockedPackage>;
    const entries = Object.entries(lockedPackages).filter(([path]) => path in hiddenPackages);
    if (
      ![2, 3].includes(lockfile.lockfileVersion) ||
      hidden.lockfileVersion !== lockfile.lockfileVersion ||
      !root ||
      manifest.scripts?.dependencies !== undefined ||
      NPM_ROOT_DEPENDENCY_FIELDS.some((field) => !isDeepStrictEqual(root[field] ?? {}, manifest[field] ?? {})) ||
      !isDeepStrictEqual(workspaceGlobs(root.workspaces), workspaceGlobs(manifest.workspaces)) ||
      Object.keys(hiddenPackages).some((path) => !(path in lockedPackages)) ||
      Object.entries(lockedPackages).some(([path, entry]) =>
        path in hiddenPackages ? !isDeepStrictEqual(hiddenPackages[path], entry) : !isSkippedForThisPlatform(entry)
      )
    ) {
      return null;
    }
    const workspaceNames = new Map(
      entries.flatMap(([path, { link, resolved }]) => (link && resolved ? [[resolved, installedName(path)]] : []))
    );
    const pathsWithScripts = entries.flatMap(([path, { hasInstallScript }]) =>
      hasInstallScript && !isWorkspaceEntry(path) ? [path] : []
    );
    const packagesWithScripts = new Set(pathsWithScripts.map(installedName));
    const projectScripts = getInstallScripts(manifest);
    if (!projectScripts.every((script) => REPEATABLE_INSTALL_SCRIPTS.has(script))) return null;
    const installed = await Promise.all(
      entries.map(async ([path, entry]) => {
        if (entry.link) {
          // A workspace is linked into `node_modules`; anything else linked (a `file:` directory) is not verified.
          const target = entry.resolved;
          return (
            target !== undefined &&
            isWorkspaceEntry(target) &&
            !target.startsWith('..') &&
            target in lockedPackages &&
            (await realpath(join(installDir, path))) === (await realpath(join(installDir, target)))
          );
        }
        const installedManifest = JSON.parse(await readFile(join(installDir, path, 'package.json'), 'utf8'));
        if (isWorkspaceEntry(path)) {
          const workspaceName = workspaceNames.get(path);
          if (workspaceName === undefined) return false;
          const workspaceScripts = getInstallScripts(installedManifest);
          // The `npm install` that runs the project's scripts runs those of its workspaces first.
          if (projectScripts.length === 0 && workspaceScripts.length > 0) packagesWithScripts.add(workspaceName);
          return (
            workspaceScripts.every((script) => REPEATABLE_INSTALL_SCRIPTS.has(script)) &&
            NPM_ROOT_DEPENDENCY_FIELDS.every((field) =>
              isDeepStrictEqual(entry[field as keyof NpmLockedPackage] ?? {}, installedManifest[field] ?? {})
            ) &&
            installedManifest.version === entry.version
          );
        }
        // `npm install --package-lock-only` rewrites the hidden lockfile without installing, so each installed
        // manifest must still name the locked package and version.
        return (
          installedManifest.name === (entry.name ?? installedName(path)) && installedManifest.version === entry.version
        );
      })
    );
    if (!installed.every(Boolean)) return null;
    const scriptOutputs = await getInstallScriptOutputs(installDir, pathsWithScripts);
    if (!(await Promise.all(scriptOutputs.map(compiledFilesFitThisMachine))).every(Boolean)) return null;
    return [
      ...(packagesWithScripts.size > 0 ? [npmRunPackageScripts([...packagesWithScripts])] : []),
      ...(projectScripts.length > 0 ? [NPM_RUN_PROJECT_SCRIPTS] : [])
    ];
  } catch {
    return null;
  }
};

/**
 * The Stacktape EC2 runner sets these after it installed a fresh checkout's dependencies with the project's package
 * manager, install scripts included, as the last step before it started this process: the directory, and the lockfile
 * its install followed. Nothing ran in between, so the tree is complete and current. Repeating the install would only
 * cost time: `npm ci` deletes `node_modules` and installs it again. No package manager records whether install scripts
 * ran, so an install these variables do not describe cannot be recognised this way.
 */
const RUNNER_INSTALLED_DEPENDENCIES_VARIABLE = 'STP_RUNNER_INSTALLED_DEPENDENCIES';
const RUNNER_INSTALLED_LOCKFILE_VARIABLE = 'STP_RUNNER_INSTALLED_LOCKFILE';

/**
 * Whether the runner's install is the one this CLI would make. The runner picks the lockfile in its own order and
 * always runs the runner's pnpm, so the install counts only when it followed the same lockfile as this CLI and, for
 * pnpm, when the CLI would also run the pnpm on PATH rather than a version the project declares or its lockfile needs.
 */
export const isRunnerCompletedInstall = async ({
  installDir,
  lockfilePath,
  packageManager,
  packageManagerDeclaration
}: {
  installDir: string;
  lockfilePath: string | null;
  packageManager: SupportedEsPackageManager;
  packageManagerDeclaration: string | undefined;
}) => {
  const runnerInstallDir = process.env[RUNNER_INSTALLED_DEPENDENCIES_VARIABLE];
  const runnerLockfile = process.env[RUNNER_INSTALLED_LOCKFILE_VARIABLE];
  if (!runnerInstallDir || !runnerLockfile || !lockfilePath || basename(lockfilePath) !== runnerLockfile) return false;
  try {
    if (packageManager === 'pnpm') {
      const lockfile = await readFile(lockfilePath, 'utf8');
      const command = getProjectDependencyInstallScript({
        packageManager,
        installType: 'CI',
        ...(packageManagerDeclaration === undefined ? {} : { packageManagerDeclaration }),
        lockfile
      });
      if (packageManagerDeclaration?.startsWith('pnpm@') || command[1] === 'dlx') return false;
    }
    const [runnerPath, installPath] = await Promise.all([realpath(runnerInstallDir), realpath(installDir)]);
    return runnerPath === installPath && (await pathExists(join(installDir, 'node_modules')));
  } catch {
    return false;
  }
};

const saveInstallHash = async ({ installDir, lockfilePath }: { installDir: string; lockfilePath: string | null }) => {
  const [lockfileSha256, inputs] = await Promise.all([
    computeLockfileHash({ installDir, lockfilePath }),
    readInstallInputs({ installDir })
  ]);
  if (!lockfileSha256 || !inputs) return;
  const present = await Promise.all(
    inputs.directDependencies.map((name) => directPackagePresent({ installDir, name }))
  );
  const marker = {
    version: INSTALL_MARKER_VERSION,
    lockfileSha256,
    inputsSha256: inputs.inputsSha256,
    installedDirectDependencies: inputs.directDependencies.filter((_, index) => present[index])
  };
  await writeFile(
    localStatePaths.dependencyInstallHashFile({ installDirectory: installDir }),
    JSON.stringify(marker)
  ).catch(() => {});
};

/**
 * Acquires a filesystem-level lock, then runs `installFn` only if deps are still needed.
 * This prevents redundant installs when multiple Stacktape processes target the same directory:
 * process B waits for A's lock, then re-checks the hash — if A already installed, B skips.
 */
const withInstallLock = async ({
  installDir,
  lockfilePath,
  installFn
}: {
  installDir: string;
  lockfilePath: string | null;
  installFn: () => Promise<unknown>;
}): Promise<'installed' | 'installed-by-another-process'> => {
  const lockPath = localStatePaths.dependencyInstallLockFile({ installDirectory: installDir });
  const startedAt = Date.now();
  const staleLockAfterMs = 5 * 60 * 1000;
  const maxWaitMs = 10 * 60 * 1000;

  while (true) {
    try {
      await writeFile(lockPath, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), {
        flag: 'wx'
      });
      break;
    } catch (err) {
      const error = err as { code?: string };
      if (error.code !== 'EEXIST') {
        throw err;
      }

      if (Date.now() - startedAt > maxWaitMs) {
        throw new CliError({
          category: 'PACKAGING',
          code: 'PACKAGING_INSTALL_LOCK_TIMEOUT',
          message: `Timed out waiting for the dependency install lock in \`${installDir}\`.`,
          hints: 'Another Stacktape process may be stuck. Remove `.stacktape-install.lock` and retry.'
        });
      }

      try {
        const lockFileStat = await stat(lockPath);
        if (Date.now() - lockFileStat.mtimeMs > staleLockAfterMs) {
          await remove(lockPath);
          continue;
        }
      } catch {
        // Lock can disappear between stat/remove attempts.
      }

      await wait({ ms: 300 });
    }
  }

  try {
    // Re-check after acquiring lock — another process may have already installed
    if (!(await isDepsInstallNeeded({ installDir, lockfilePath }))) {
      return 'installed-by-another-process';
    }
    await installFn();
    await saveInstallHash({ installDir, lockfilePath });
    return 'installed';
  } finally {
    await remove(lockPath).catch(() => {});
  }
};

/**
 * pnpm 11 exits with ERR_PNPM_IGNORED_BUILDS when a dependency has a build script the project has not approved
 * (esbuild is the usual one). Skipping those scripts is still what happens; only the failing exit is turned off,
 * because this machine bundles the code and native builds for the artifact run in Docker. Older pnpm and the other
 * package managers ignore the variable.
 */
const HOST_INSTALL_ENVIRONMENT = { pnpm_config_strict_dep_builds: 'false' };

class DependencyInstaller {
  pendingInstalls: Record<string, Promise<void> | undefined> = {};

  /** `activity` is the work the install belongs to; without one, the install is its own activity in `phase`. */
  install = async ({
    rootProjectDirPath,
    activity,
    phase = 'BUILD_AND_PACKAGE'
  }: {
    rootProjectDirPath: string;
    activity?: PackagingActivity;
    phase?: DeploymentPhase;
  }) => {
    const endTiming = startTiming('dependencies:install');
    const readPkgResult = await readPackageUp({ cwd: rootProjectDirPath }).catch(() => ({ path: null }));
    const packagePath = readPkgResult?.path || null;
    if (!packagePath) {
      endTiming({ decision: 'no-package-json' });
      return;
    }

    // Determine the actual directory where we should install dependencies
    const installDir = await findProjectRoot(packagePath);
    // The directory of `packagePath` has a package.json, so the search always finds a root.
    if (!installDir) throw new Error(`Found no project root for ${packagePath}.`);

    const lockFileInfo = await getLockFileData(installDir);
    const packageManager = lockFileInfo.packageManager || 'npm';
    /** Set when CI installs exactly what this lockfile lists. */
    const ciLockfilePath = ci.isCI ? lockFileInfo.lockfilePath : null;
    const installKey = `${installDir}:${packageManager}`;

    if (this.pendingInstalls[installKey] !== undefined) {
      endTiming({ decision: 'joined-earlier-call', packageManager });
      return this.pendingInstalls[installKey];
    }

    // Skip install if lockfile/package.json hasn't changed since last install
    if (!(await isDepsInstallNeeded({ installDir, lockfilePath: lockFileInfo.lockfilePath }))) {
      this.pendingInstalls[installKey] = Promise.resolve();
      endTiming({ decision: 'marker-matches', packageManager, ciDetected: ci.isCI });
      return;
    }

    // The marker lets a nested Stacktape process in this checkout, such as one a hook starts, skip the install too.
    const packageManagerDeclaration =
      readPkgResult && 'packageJson' in readPkgResult && typeof readPkgResult.packageJson.packageManager === 'string'
        ? readPkgResult.packageJson.packageManager
        : undefined;
    if (
      await isRunnerCompletedInstall({
        installDir,
        lockfilePath: lockFileInfo.lockfilePath,
        packageManager,
        packageManagerDeclaration
      })
    ) {
      await saveInstallHash({ installDir, lockfilePath: lockFileInfo.lockfilePath });
      this.pendingInstalls[installKey] = Promise.resolve();
      endTiming({ decision: 'runner-install', packageManager, ciDetected: ci.isCI });
      return;
    }

    // A pipeline's own completed frozen pnpm or npm install has no marker. Proving it from the manager's recorded state
    // avoids repeating it; the proof writes nothing, so the next run proves it again.
    const missingNpmCommands =
      ciLockfilePath && packageManager === 'npm'
        ? await getMissingNpmCiCommands({ installDir, lockfilePath: ciLockfilePath })
        : null;
    if (
      missingNpmCommands?.length === 0 ||
      (ciLockfilePath &&
        packageManager === 'pnpm' &&
        (await isCompletedPnpmInstall({ installDir, lockfilePath: ciLockfilePath })))
    ) {
      this.pendingInstalls[installKey] = Promise.resolve();
      endTiming({ decision: `${packageManager}-install-verified`, packageManager, ciDetected: ci.isCI });
      return;
    }

    const isNodeInstalled = checkExecutableInPath('node') || checkExecutableInPath('nodejs');
    if (!isNodeInstalled) {
      throw new CliError({
        category: 'PACKAGING',
        code: 'PACKAGING_NODE_MISSING',
        message:
          'NodeJS missing: This project seems to be using NodeJS (node), but it is not installed on your system.',
        hints: 'Install Node.js by following https://nodejs.org/en/download/package-manager.'
      });
    }

    const lockfile = lockFileInfo.lockfilePath ? await readFile(lockFileInfo.lockfilePath, 'utf8') : undefined;
    const installScript = getProjectDependencyInstallScript({
      packageManager,
      installType: ciLockfilePath ? 'CI' : 'normal',
      ...(packageManagerDeclaration === undefined ? {} : { packageManagerDeclaration }),
      ...(lockfile === undefined ? {} : { lockfile })
    });
    // One after another: the project's own scripts run after those of its packages.
    const run = (commands: string[][]) =>
      commands.reduce<Promise<unknown>>(
        (previous, [executable, ...args]) =>
          previous.then(() =>
            exec(executable, args, {
              inheritEnvVarsExcept: [],
              env: HOST_INSTALL_ENVIRONMENT,
              disableStderr: true,
              disableStdout: true,
              cwd: installDir
            })
          ),
        Promise.resolve()
      );
    // The install commands come from Stacktape's own table and the declared package manager version.
    const commands = missingNpmCommands ?? [installScript];
    const timingDetail = {
      packageManager,
      ciDetected: ci.isCI,
      command: commands.map((command) => command.join(' ')).join(' && ')
    };
    const spec = { kind: 'INSTALL_DEPENDENCIES', title: 'Installing dependencies' } as const;
    const runInstall = (work: () => Promise<void>) =>
      activity ? activity.run(spec, work) : operationProgress.run({ ...spec, phase }, work);
    this.pendingInstalls[installKey] = runInstall(async () => {
      try {
        const decision = await withInstallLock({
          installDir,
          lockfilePath: lockFileInfo.lockfilePath,
          // A script that fails on the installed tree gets the full `npm ci`, which unpacks the packages first.
          installFn: () => (missingNpmCommands ? run(commands).catch(() => run([installScript])) : run(commands))
        });
        refreshResolverView([installDir, process.cwd()]);
        endTiming({ ...timingDetail, decision });
      } catch (err) {
        endTiming({ ...timingDetail, decision: 'install-failed' });
        throw new CliError({
          category: 'PACKAGING',
          code: 'PACKAGING_DEPENDENCY_INSTALL_FAILED',
          message: `Failed to install dependencies.\n${err.message}`,
          cause: err
        });
      }
    });

    return this.pendingInstalls[installKey];
  };
}

export const dependencyInstaller = new DependencyInstaller();
