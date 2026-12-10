import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { copy, mkdir, pathExists, remove, writeFile } from 'fs-extra';
import { DIST_PACKAGE_FOLDER_PATH, PYPI_PACKAGE_SOURCE_PATH, PYPI_RELEASE_FOLDER_PATH } from 'src/config/project-paths';
import { toPythonPackageVersion } from '@utils/versioning';
import { logInfo, logSuccess } from '@scripts/support/logging';
import yargsParser from 'yargs-parser';
import { parseReleaseChecksums, RELEASE_CHECKSUMS_FILE_NAME } from './release/checksums';
import { EXPECTED_RELEASE_ARCHIVES } from './release/verify-candidate-assets';

const run = async (cmd: string[], cwd: string) => {
  const child = Bun.spawn({ cmd, cwd, stdout: 'pipe', stderr: 'pipe' });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text()
  ]);
  if (exitCode !== 0) {
    throw new Error(`${cmd.join(' ')} failed with ${exitCode}:\n${stdout}\n${stderr}`.trim());
  }
  return stdout;
};

/**
 * Builds the `stacktape` PyPI wheel: the launcher in `scripts/release/pypi-package`, the CLI release version it
 * downloads, and the release's SHA256SUMS, which every download is checked against.
 */
export const buildPypi = async ({
  version,
  checksumsPath,
  outDir = DIST_PACKAGE_FOLDER_PATH,
  packageDir = PYPI_RELEASE_FOLDER_PATH
}: {
  version: string;
  checksumsPath: string;
  outDir?: string;
  packageDir?: string;
}) => {
  const pythonVersion = toPythonPackageVersion(version);
  if (!(await pathExists(checksumsPath))) {
    throw new Error(`The PyPI package requires ${checksumsPath}. Run bun run release:checksums first.`);
  }
  const checksums = await readFile(checksumsPath, 'utf8');
  const archives = [...parseReleaseChecksums(checksums).keys()].sort();
  if (JSON.stringify(archives) !== JSON.stringify([...EXPECTED_RELEASE_ARCHIVES])) {
    throw new Error(`${checksumsPath} does not describe the exact supported archive set: ${archives.join(', ')}.`);
  }
  logInfo(`Building PyPI package stacktape ${pythonVersion} for release ${version}...`);

  await remove(packageDir);
  await mkdir(packageDir, { recursive: true });
  await copy(PYPI_PACKAGE_SOURCE_PATH, packageDir, {
    filter: (source) => !source.includes('__pycache__') && !source.endsWith('.spec.ts')
  });
  const pyprojectPath = join(packageDir, 'pyproject.toml');
  const pyproject = await readFile(pyprojectPath, 'utf8');
  if (!pyproject.includes('\nversion = "0.0.0"\n')) {
    throw new Error('pyproject.toml must contain the placeholder line version = "0.0.0".');
  }
  const modulePath = join(packageDir, 'src', 'stacktape');
  await Promise.all([
    writeFile(pyprojectPath, pyproject.replace('\nversion = "0.0.0"\n', `\nversion = "${pythonVersion}"\n`)),
    writeFile(
      join(modulePath, '_release.py'),
      `# Written by the release build: the Stacktape CLI release this package downloads.\nRELEASE_VERSION = ${JSON.stringify(version)}\n`
    ),
    writeFile(join(modulePath, RELEASE_CHECKSUMS_FILE_NAME), checksums),
    copy(join(import.meta.dir, '../../../LICENSE'), join(packageDir, 'LICENSE'))
  ]);

  await mkdir(outDir, { recursive: true });
  const wheelName = `stacktape-${pythonVersion}-py3-none-any.whl`;
  await remove(join(outDir, wheelName));
  await run(['uv', 'build', '--wheel', '--no-sources', '--out-dir', outDir], packageDir);
  const wheels = (await readdir(outDir)).filter((name) => name === wheelName);
  if (wheels.length !== 1) {
    throw new Error(`uv build did not produce ${wheelName} in ${outDir}.`);
  }
  const wheelPath = join(outDir, wheelName);
  logSuccess(`Built ${wheelPath}.`);
  return wheelPath;
};

if (import.meta.main) {
  const argv = yargsParser(process.argv.slice(2), { string: ['version', 'checksums-path', 'out-dir'] });
  const version = argv.version as string | undefined;
  if (!version) {
    throw new Error('Pass the CLI release version with --version, for example --version 4.0.1.');
  }
  buildPypi({
    version,
    checksumsPath: (argv['checksums-path'] as string | undefined) || join(DIST_PACKAGE_FOLDER_PATH, 'SHA256SUMS'),
    outDir: (argv['out-dir'] as string | undefined) || DIST_PACKAGE_FOLDER_PATH
  }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
