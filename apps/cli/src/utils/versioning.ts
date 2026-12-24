import coerce from 'semver/functions/coerce';
import gt from 'semver/functions/gt';
import valid from 'semver/functions/valid';
import { jsonFetch } from './http-client';
import { valueAtPath } from './misc';

const V1 = 'v000001';

export const getNumericVersion = (version: string) => {
  return Number(version.slice(1));
};

const buildStringVersion = (digitsLength: number, numericVersion: number) =>
  `v${'0'.repeat(6 - digitsLength)}${numericVersion}`;

const getDigitsLength = (numericVersion: number) => numericVersion.toString().length;

export const getNextVersionString = (lastVersion: string | null) => {
  if (lastVersion === null) {
    return V1;
  }
  const nextNumericVersion = getNumericVersion(lastVersion) + 1;
  const digitsLength = getDigitsLength(nextNumericVersion);
  return buildStringVersion(digitsLength, nextNumericVersion);
};

export const getStacktapeVersion = (): string => {
  // @ts-expect-error - injected using define
  return STACKTAPE_VERSION;
};
/** The major version this source tree builds, for builds that carry no published version. */
const CURRENT_MAJOR_VERSION = 4;

/**
 * The `stacktape` package range a new project depends on.
 *
 * A published release (`4.1.0`, `4.0.0-preview.12`) depends on its own version. A build that was never published
 * (`dev`, `4.0.0-dev.0`) or a script without an injected version depends on any release of its major version, previews
 * included (`^4.0.0-0`), so the project never names a version npm does not have.
 */
export const stacktapePackageRange = (version: string | undefined = injectedStacktapeVersion()): string => {
  if (version !== undefined && /^\d+\.\d+\.\d+(-preview\.\d+)?$/.test(version)) return `^${version}`;
  return `^${coerce(version ?? '')?.major ?? CURRENT_MAJOR_VERSION}.0.0-0`;
};

const injectedStacktapeVersion = (): string | undefined => {
  try {
    return getStacktapeVersion();
  } catch {
    // Only the dev and release bundlers inject STACKTAPE_VERSION; scripts and source tests run without it.
    return undefined;
  }
};

const STABLE_INSTALLS_URL = 'https://installs.stacktape.com';
const PREVIEW_INSTALLS_URL = 'https://installs-preview.stacktape.com';

/** Each channel's installers default to its newest release, but install any version given in `STACKTAPE_VERSION`. */
export const getInstallsUrl = (version: string) =>
  version.includes('-preview') ? PREVIEW_INSTALLS_URL : STABLE_INSTALLS_URL;

/**
 * The PyPI version of the `stacktape` launcher package for a CLI release. PEP 440 spells `4.1.0-preview.3` as
 * `4.1.0rc3`, which installers treat as a prerelease too.
 */
export const toPythonPackageVersion = (version: string) => {
  const match = /^(\d+\.\d+\.\d+)(?:-preview\.(\d+))?$/.exec(version);
  if (!match) {
    throw new Error(`Stacktape version ${version} has no Python package version.`);
  }
  return match[2] === undefined ? match[1] : `${match[1]}rc${match[2]}`;
};

export type StacktapeRelease = { version: string; installsUrl: string };

/**
 * The newest release this build can upgrade to. Preview builds also follow the preview channel, so they get the next
 * preview and still move to a stable release once it is newer.
 */
export const getLatestStacktapeRelease = async (
  options?: { signal?: AbortSignal; timeoutMs?: number },
  currentVersion = getStacktapeVersion()
): Promise<StacktapeRelease> => {
  const channels = currentVersion.includes('-preview')
    ? [STABLE_INSTALLS_URL, PREVIEW_INSTALLS_URL]
    : [STABLE_INSTALLS_URL];
  // A channel that cannot be read leaves the other one; only both failing is an error.
  const results = await Promise.allSettled(
    channels.map(async (installsUrl) => {
      const latestVersion = valueAtPath(await jsonFetch(`${installsUrl}/_data.json`, options), 'latestVersion');
      if (typeof latestVersion !== 'string' || !valid(latestVersion)) {
        throw new Error(`${installsUrl}/_data.json has no valid latestVersion.`);
      }
      return { version: latestVersion, installsUrl };
    })
  );
  const releases = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  if (!releases.length) throw (results[0] as PromiseRejectedResult).reason;
  return releases.reduce((newest, release) => (gt(release.version, newest.version) ? release : newest));
};

export const getLatestStacktapeVersion = async (options?: { signal?: AbortSignal; timeoutMs?: number }) =>
  (await getLatestStacktapeRelease(options)).version;

/** Development builds carry versions like `dev-4.0.0`; they compare as their release part. */
export const isNewerStacktapeVersion = (latestVersion: string, currentVersion: string) => {
  const comparableVersion = valid(currentVersion) ?? coerce(currentVersion)?.version;
  return Boolean(comparableVersion && gt(latestVersion, comparableVersion));
};
