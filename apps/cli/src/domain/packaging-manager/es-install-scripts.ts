import type { SupportedEsPackageManager } from '@stacktape/packaging/runtime-contracts';

/**
 * npm waits for its audit report and its own update check before it exits, and both reach the registry. They change
 * nothing installed, and Stacktape discards npm's output, so they only delay packaging on a slow network
 * (https://docs.npmjs.com/using-npm/config/: `audit`, `update-notifier`).
 */
const NPM_INFORMATIONAL_OPT_OUTS = ['--no-audit', '--no-update-notifier'];
/**
 * This machine only bundles the code; the runtime that runs it is chosen in the Stacktape configuration. A project's
 * `engines.node` with `engine-strict=true` in its `.npmrc` must not stop the bundle on a newer local Node.
 */
const NPM_HOST_BUNDLER_OPTIONS = ['--engine-strict=false'];

/**
 * The two halves of what `npm ci` runs after it unpacked the packages, for a tree that is already unpacked: the install
 * scripts of its packages, then those of its workspaces and the project's own. When the project has none,
 * `npm rebuild` also runs those of the workspaces. Without names, `npm rebuild` would run the project's
 * scripts at the same time as those of its packages. On a complete tree `npm install` changes nothing, and `--no-save`
 * keeps it from writing the lockfile.
 */
export const npmRunPackageScripts = (packages: string[]) => [
  'npm',
  'rebuild',
  ...packages,
  ...NPM_INFORMATIONAL_OPT_OUTS,
  ...NPM_HOST_BUNDLER_OPTIONS
];
export const NPM_RUN_PROJECT_SCRIPTS = [
  'npm',
  'install',
  '--no-save',
  ...NPM_INFORMATIONAL_OPT_OUTS,
  ...NPM_HOST_BUNDLER_OPTIONS
];

const installScripts: { [_pm in SupportedEsPackageManager]: { ciInstall: string[]; normalInstall: string[] } } = {
  npm: {
    ciInstall: ['npm', 'ci', ...NPM_INFORMATIONAL_OPT_OUTS, ...NPM_HOST_BUNDLER_OPTIONS],
    normalInstall: ['npm', 'install', ...NPM_INFORMATIONAL_OPT_OUTS, ...NPM_HOST_BUNDLER_OPTIONS]
  },
  yarn: {
    ciInstall: ['yarn', 'install', '--frozen-lockfile', '--ignore-platform', '--ignore-engines'],
    normalInstall: ['yarn', 'install']
  },
  pnpm: {
    ciInstall: ['pnpm', 'install', '--frozen-lockfile'],
    normalInstall: ['pnpm', 'install']
  },
  bun: {
    ciInstall: ['bun', 'install', '--frozen-lockfile'],
    normalInstall: ['bun', 'install']
  },
  deno: {
    ciInstall: ['deno', 'install', '--frozen'],
    normalInstall: ['deno', 'install']
  }
};

const getEsInstallScript = (packageManager: SupportedEsPackageManager, installType: 'normal' | 'CI') => {
  return installScripts[packageManager][installType === 'CI' ? 'ciInstall' : 'normalInstall'];
};

/**
 * Yarn 2 and later ("Berry") rejects the classic flags outright (`Unsupported option name "--ignore-platform"`).
 * Its lockfile opens with a `__metadata:` block, and a project may also declare it in `packageManager`.
 */
const isYarnBerry = ({
  packageManagerDeclaration,
  lockfile
}: {
  packageManagerDeclaration: string | undefined;
  lockfile: string | undefined;
}) => /^yarn@(?:[2-9]|\d{2,})\./.test(packageManagerDeclaration ?? '') || /^__metadata:/m.test(lockfile ?? '');

const pnpmVersionForLockfile = (lockfile: string | undefined) => {
  const version = lockfile?.match(/^lockfileVersion:\s*['"]?([^'"\s]+)['"]?\s*$/m)?.[1];
  if (version === '6.0' || version === '6') return '8.15.9';
  if (version === '5.4') return '7.33.7';
  return undefined;
};

export const declaredPnpmVersion = (packageManagerDeclaration: string | undefined) => {
  const match = packageManagerDeclaration?.match(/^pnpm@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+.*)?$/);
  return match?.[1];
};

export const getProjectDependencyInstallScript = ({
  packageManager,
  installType,
  packageManagerDeclaration,
  lockfile
}: {
  packageManager: SupportedEsPackageManager;
  installType: 'normal' | 'CI';
  packageManagerDeclaration?: string;
  lockfile?: string;
}) => {
  const installScript = getEsInstallScript(packageManager, installType);
  if (packageManager === 'yarn' && installType === 'CI' && isYarnBerry({ packageManagerDeclaration, lockfile })) {
    return ['yarn', 'install', '--immutable'];
  }
  if (packageManager !== 'pnpm') return installScript;

  const version = declaredPnpmVersion(packageManagerDeclaration) ?? pnpmVersionForLockfile(lockfile);
  return version === undefined ? installScript : ['pnpm', 'dlx', `pnpm@${version}`, ...installScript.slice(1)];
};
