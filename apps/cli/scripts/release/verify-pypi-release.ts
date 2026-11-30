import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { toPythonPackageVersion } from '@utils/versioning';
import { exerciseWheel } from './verify-published-release';

const ATTEMPTS = 30;
const RETRY_DELAY_MS = 10_000;

type PypiRelease = { urls: { filename: string; digests: { sha256: string } }[] };

/**
 * Waits until PyPI serves the exact wheel this run built, then installs `stacktape==<version>` from PyPI with uvx in an
 * empty cache and runs it. PyPI's index can lag the upload for a few minutes.
 */
const verifyPypiRelease = async ({ version, directory }: { version: string; directory: string }) => {
  const pythonVersion = toPythonPackageVersion(version);
  const wheelName = `stacktape-${pythonVersion}-py3-none-any.whl`;
  if (!(await readdir(directory)).includes(wheelName)) {
    throw new Error(`${directory} does not contain ${wheelName}.`);
  }
  const expectedSha256 = createHash('sha256')
    .update(await readFile(join(directory, wheelName)))
    .digest('hex');

  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'stacktape-pypi-verification-'));
    try {
      const response = await fetch(`https://pypi.org/pypi/stacktape/${pythonVersion}/json`, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(30_000)
      });
      if (!response.ok) throw new Error(`PyPI returned HTTP ${response.status} for stacktape ${pythonVersion}.`);
      const release = (await response.json()) as PypiRelease;
      const published = release.urls.find((file) => file.filename === wheelName);
      if (!published) throw new Error(`PyPI does not list ${wheelName} yet.`);
      if (published.digests.sha256 !== expectedSha256) {
        // An immutable different file can never converge, so fail at once.
        throw Object.assign(new Error(`PyPI serves a different ${wheelName} than this release built.`), {
          final: true
        });
      }
      await exerciseWheel({ source: `stacktape==${pythonVersion}`, temporaryDirectory, version });
      console.info(`Verified that uvx installs and runs stacktape ${pythonVersion} from PyPI.`);
      return;
    } catch (error) {
      if ((error as { final?: boolean }).final) throw error;
      lastError = error;
      console.info(`PyPI verification attempt ${attempt}/${ATTEMPTS} failed: ${(error as Error).message}`);
      if (attempt < ATTEMPTS) await Bun.sleep(RETRY_DELAY_MS);
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
  throw new Error(`stacktape ${pythonVersion} did not become installable from PyPI.`, { cause: lastError });
};

if (import.meta.main) {
  verifyPypiRelease({
    version: process.env.RELEASE_VERSION || '',
    directory: process.env.RELEASE_DIST_DIRECTORY || join(process.cwd(), '__dist')
  }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
