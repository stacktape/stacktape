/**
 * Runs the tests and lint rules that some starters ship for their users.
 *
 * Each starter whose `package.json` has a `test` script is materialized as `stacktape init` writes it, installed with
 * npm, and checked with `npm test` and, when present, `npm run lint`. Workspace packages that a starter depends on are
 * packed from source, so a starter can be tested before such a package is published.
 *
 *   pnpm --filter @stacktape/cli run test:starter-tests [-- --starter=<id>[,<id>...]]
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateStarterProject, getAllStarterProjectIds } from '../generate-starter-project';
import { formatCommand, outputTail, runProcess } from '../qualification/process';
import { cliDirectory } from '../qualification/source-cli-packaging';

/** Published workspace packages that starters may depend on, by npm name. */
const WORKSPACE_PACKAGES: Record<string, string> = {
  '@stacktape/workflows': resolve(cliDirectory, '../../packages/workflows')
};

type PackageJson = {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const readPackageJson = async (directory: string): Promise<PackageJson> =>
  JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as PackageJson;

const run = async (command: string, args: string[], cwd: string) => {
  const result = await runProcess({ command, args, cwd, timeoutMs: 10 * 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(
      `${formatCommand(command, args)} failed in ${cwd} (exit ${result.exitCode}).\n${outputTail(`${result.stdout}\n${result.stderr}`)}`
    );
  }
  return result;
};

const startersWithTests = async () => {
  const ids = await getAllStarterProjectIds();
  const withTests = await Promise.all(
    ids.map(async (id) => {
      const manifest = await readPackageJson(join(cliDirectory, 'starter-projects', id)).catch(() => undefined);
      return manifest?.scripts?.test ? id : undefined;
    })
  );
  return withTests.filter((id): id is string => id !== undefined);
};

const packWorkspacePackage = async (packageDirectory: string, destination: string) => {
  await run('pnpm', ['run', 'build'], packageDirectory);
  try {
    const packed = await run('pnpm', ['pack', '--pack-destination', destination], packageDirectory);
    const tarball = packed.stdout.trim().split('\n').at(-1)?.trim();
    if (!tarball?.endsWith('.tgz')) throw new Error(`pnpm pack in ${packageDirectory} printed no tarball path.`);
    return tarball;
  } finally {
    await rm(join(packageDirectory, 'dist'), { recursive: true, force: true });
  }
};

const main = async () => {
  const { values } = parseArgs({ options: { starter: { type: 'string', multiple: true } } });
  const all = await startersWithTests();
  const requested = (values.starter ?? []).flatMap((value) => value.split(',')).filter(Boolean);
  const unknown = requested.filter((id) => !all.includes(id));
  if (unknown.length > 0) throw new Error(`No starter with a test script: ${unknown.join(', ')}.`);
  const starters = requested.length > 0 ? requested : all;

  const workDirectory = await mkdtemp(join(tmpdir(), 'stacktape-starter-tests-'));
  const tarballs = new Map<string, string>();
  try {
    for (const starterProjectId of starters) {
      const { projectDistPath } = await generateStarterProject({
        starterProjectId,
        outputDirPath: workDirectory,
        mode: 'github'
      });
      const manifest = await readPackageJson(projectDistPath);
      const dependencyNames = [manifest.dependencies, manifest.devDependencies].flatMap((dependencies) =>
        Object.keys(dependencies ?? {}).map((name) => ({ dependencies, name }))
      );
      for (const { dependencies, name } of dependencyNames) {
        const packageDirectory = WORKSPACE_PACKAGES[name];
        if (!dependencies || !packageDirectory) continue;
        if (!tarballs.has(name)) tarballs.set(name, await packWorkspacePackage(packageDirectory, workDirectory));
        dependencies[name] = `file:${tarballs.get(name)}`;
      }
      await writeFile(join(projectDistPath, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

      await run('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock'], projectDistPath);
      await run('npm', ['test'], projectDistPath);
      if (manifest.scripts?.lint) await run('npm', ['run', 'lint'], projectDistPath);
      console.info(`${starterProjectId}: npm test${manifest.scripts?.lint ? ' and npm run lint' : ''} passed.`);
    }
  } finally {
    await rm(workDirectory, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
