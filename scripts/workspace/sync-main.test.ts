import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./sync-main.ts', import.meta.url));

const git = (cwd: string, ...args: string[]) => {
  const identity = ['-c', 'user.name=Stacktape Test', '-c', 'user.email=test@stacktape.invalid'];
  const result = spawnSync('git', [...identity, '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

const sync = (cwd: string) => spawnSync(process.execPath, [script, cwd], { encoding: 'utf8' });

const commitFile = (cwd: string, file: string, content: string) => {
  writeFileSync(path.join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-m', `write ${file}`);
};

/** A clone of a public repository with the Console submodule, where both remotes have moved on since. */
const createFixture = (context: TestContext) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'stacktape-sync-main-'));
  context.after(() => rmSync(fixture, { force: true, recursive: true }));
  const publicRemote = path.join(fixture, 'public-remote');
  const consoleRemote = path.join(fixture, 'console-remote');
  for (const remote of [consoleRemote, publicRemote]) {
    git(fixture, 'init', '--initial-branch=main', remote);
    writeFileSync(path.join(remote, '.gitignore'), 'ignored\n');
    git(remote, 'add', '.gitignore');
    commitFile(remote, 'code.txt', 'old\n');
  }
  git(publicRemote, 'submodule', 'add', consoleRemote, 'apps/console');
  git(publicRemote, 'commit', '-m', 'add console');

  const root = path.join(fixture, 'checkout');
  git(fixture, 'clone', '--recurse-submodules', publicRemote, root);
  commitFile(consoleRemote, 'code.txt', 'latest\n');
  commitFile(publicRemote, 'code.txt', 'latest\n');
  return { root, consoleRoot: path.join(root, 'apps', 'console'), consoleRemote, publicRemote };
};

test('puts both repositories on the latest main and discards local work except ignored files', (context) => {
  const { root, consoleRoot, consoleRemote, publicRemote } = createFixture(context);
  git(root, 'switch', '-c', 'feature');
  commitFile(root, 'feature.txt', 'kept on its branch\n');
  // The submodule starts on a detached HEAD, where a commit belongs to no branch.
  commitFile(consoleRoot, 'unpushed.txt', 'unpushed\n');
  const unpushed = git(consoleRoot, 'rev-parse', '--short', 'HEAD');
  for (const cwd of [root, consoleRoot]) {
    writeFileSync(path.join(cwd, 'code.txt'), 'edited\n');
    writeFileSync(path.join(cwd, 'untracked.txt'), 'untracked\n');
    writeFileSync(path.join(cwd, 'ignored'), 'local settings\n');
  }

  const result = sync(root);
  assert.equal(result.status, 0, result.stderr);

  for (const [cwd, remote] of [
    [root, publicRemote],
    [consoleRoot, consoleRemote]
  ] as const) {
    assert.equal(git(cwd, 'branch', '--show-current'), 'main');
    assert.equal(git(cwd, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'));
    assert.equal(git(cwd, 'status', '--short', '--ignore-submodules=all'), '');
    assert.equal(readFileSync(path.join(cwd, 'code.txt'), 'utf8'), 'latest\n');
    assert.equal(existsSync(path.join(cwd, 'untracked.txt')), false);
    assert.equal(readFileSync(path.join(cwd, 'ignored'), 'utf8'), 'local settings\n');
  }
  assert.equal(git(root, 'show', 'feature:feature.txt'), 'kept on its branch');
  assert.match(result.stdout, new RegExp(`never pushed[^]*${unpushed} write unpushed.txt`));
  assert.doesNotMatch(result.stdout, /write feature\.txt/);
});

test('keeps all local work when one repository cannot be fetched', (context) => {
  const { root, consoleRoot } = createFixture(context);
  git(consoleRoot, 'remote', 'set-url', 'origin', path.join(root, 'missing'));
  writeFileSync(path.join(root, 'code.txt'), 'edited\n');

  const result = sync(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fetch .* failed in .*console/);
  assert.equal(readFileSync(path.join(root, 'code.txt'), 'utf8'), 'edited\n');
});

test('refuses to discard the work in a linked worktree', (context) => {
  const { root } = createFixture(context);
  const worktree = path.join(root, '..', 'worktree');
  git(root, 'worktree', 'add', '-b', 'task', worktree);
  writeFileSync(path.join(worktree, 'code.txt'), 'edited\n');

  const result = sync(worktree);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /linked worktree/);
  assert.equal(readFileSync(path.join(worktree, 'code.txt'), 'utf8'), 'edited\n');
});
