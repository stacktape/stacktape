import { afterAll, expect, mock, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deletes the marked entries at the moment the checksum inspects them: after the listing has returned them. Every
// other path behaves as usual, so the mock is harmless to other tests in the same process.
const realLstat = fs.lstat;
const realReaddir = fs.readdir;
const realRm = fs.rm;
const deleteMarked = async (path: unknown) => {
  if (String(path).includes('deleted-during-scan')) await realRm(String(path), { force: true, recursive: true });
};
mock.module('node:fs/promises', () => ({
  ...fs,
  lstat: async (...args: Parameters<typeof realLstat>) => {
    await deleteMarked(args[0]);
    return realLstat(...args);
  },
  readdir: async (...args: Parameters<typeof realReaddir>) => {
    await deleteMarked(args[0]);
    return realReaddir(...args);
  }
}));

const roots: string[] = [];
afterAll(async () => {
  mock.restore();
  await Promise.all(roots.map((root) => realRm(root, { force: true, recursive: true })));
});

// A customer's `stacktape diff` crashed with ENOENT on `vendor/composer/tmp-<hash>.zip~`: Composer removed its
// temporary file between the listing of the build context and the inspection of that entry.
test('a file or directory deleted while the context is read is left out instead of failing the checksum', async () => {
  const { getDockerContextChecksum } = await import('./docker-context');
  const kept = ['Dockerfile', 'index.php', 'vendor/autoload.php'];
  const root = await fs.mkdtemp(join(tmpdir(), 'stacktape-docker-context-deleted-'));
  roots.push(root);
  for (const path of [...kept, 'vendor/composer/tmp-deleted-during-scan.zip~', 'cache-deleted-during-scan/entry.txt']) {
    // oxlint-disable-next-line no-await-in-loop -- A few fixture files, written in order.
    await fs.mkdir(join(root, path, '..'), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- A few fixture files, written in order.
    await fs.writeFile(join(root, path), `${path}\n`);
  }

  const { includedFilePaths } = await getDockerContextChecksum({ absoluteBuildContextPath: root });

  expect(includedFilePaths.map((path) => path.slice(root.length + 1)).toSorted()).toEqual(kept.toSorted());
});
