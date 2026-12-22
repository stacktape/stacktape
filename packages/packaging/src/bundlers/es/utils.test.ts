import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getLockFileData } from './utils';

const roots: string[] = [];
const project = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-lockfile-data-'));
  roots.push(root);
  await Promise.all(Object.entries(files).map(([name, contents]) => writeFile(join(root, name), contents)));
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A project without a lockfile is installed by the package manager it declares, not by npm: a pnpm workspace
 * installed with npm gets no `workspace:` links, and the bundle of a package that imports its sibling fails.
 */
describe('getLockFileData', () => {
  test.each([
    ['package-lock.json', 'npm'],
    ['yarn.lock', 'yarn'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['bun.lockb', 'bun'],
    ['bun.lock', 'bun'],
    // Deno writes `deno.lock`; it never had a binary lockfile.
    ['deno.lock', 'deno'],
    // npm's other lockfile, which a project has instead of `package-lock.json`.
    ['npm-shrinkwrap.json', 'npm']
  ] as const)('%s names %s, which then installs native dependencies in Docker', async (lockfile, packageManager) => {
    const root = await project({ 'package.json': '{}', [lockfile]: '' });
    expect(await getLockFileData(root)).toEqual({ lockfilePath: join(root, lockfile), packageManager });
  });

  test.each([
    ['its lockfile', { 'package.json': '{}', 'pnpm-lock.yaml': '' }, 'pnpm-lock.yaml'],
    ['its workspace file', { 'package.json': '{}', 'pnpm-workspace.yaml': '' }, null],
    ['the packageManager field', { 'package.json': JSON.stringify({ packageManager: 'pnpm@10.0.0' }) }, null]
  ] as const)(
    'a shrinkwrap left in a project that names pnpm with %s does not make it an npm project',
    async (_label, files, lockfile) => {
      const root = await project({ ...files, 'npm-shrinkwrap.json': '' });
      expect(await getLockFileData(root)).toEqual({
        lockfilePath: lockfile ? join(root, lockfile) : null,
        packageManager: 'pnpm'
      });
    }
  );

  test('a pnpm workspace without a lockfile is a pnpm project', async () => {
    const root = await project({ 'package.json': '{}', 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' });
    expect(await getLockFileData(root)).toEqual({ lockfilePath: null, packageManager: 'pnpm' });
  });

  test('the packageManager field names the manager without a lockfile', async () => {
    const root = await project({ 'package.json': JSON.stringify({ packageManager: 'yarn@4.5.0' }) });
    expect(await getLockFileData(root)).toEqual({ lockfilePath: null, packageManager: 'yarn' });
  });

  test('a project declaring nothing leaves the choice to the installer', async () => {
    const root = await project({ 'package.json': JSON.stringify({ packageManager: 'corepack@1.0.0' }) });
    expect(await getLockFileData(root)).toEqual({ lockfilePath: null, packageManager: null });
  });
});
