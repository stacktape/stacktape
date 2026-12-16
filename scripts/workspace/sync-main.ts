// Puts the main checkout, and the private Console inside it, on the latest origin/main for reading current code.
// Deliberately throws away uncommitted work. Ignored files such as node_modules and .env.local stay.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const git = (cwd: string, args: readonly string[]): string => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
  if (result.status !== 0) fail(`git ${args.join(' ')} failed in ${cwd}\n${result.stderr ?? ''}`);
  return result.stdout.trimEnd();
};

const root = git(process.argv[2] ?? process.cwd(), ['rev-parse', '--show-toplevel']);
const consoleRoot = path.join(root, 'apps', 'console');

const [gitDir = '', commonDir = ''] = git(root, ['rev-parse', '--git-dir', '--git-common-dir']).split('\n');
if (path.resolve(root, gitDir) !== path.resolve(root, commonDir)) {
  fail('This is a linked worktree, which holds work in progress. Run the sync in the main checkout instead.');
}

const repositories = [{ name: 'Public repository', cwd: root }];
if (existsSync(path.join(consoleRoot, '.git'))) repositories.push({ name: 'Console', cwd: consoleRoot });

// Fetch everything before changing anything, so that a network or access failure loses no work.
for (const { cwd } of repositories) git(cwd, ['fetch', '--quiet', 'origin', 'main']);

for (const { name, cwd } of repositories) {
  const previous = git(cwd, ['rev-parse', 'HEAD']);
  // The Console is synced separately, so a moved submodule pointer is not a discarded change.
  const changes = git(cwd, ['status', '--short', '--ignore-submodules=all']);
  // Commits that no remote branch and no other local branch keeps. `mai[n]` matches main without requiring it to exist.
  const droppedCommits = git(cwd, [
    'log',
    '--format=%h %s',
    'HEAD',
    '--branches=mai[n]',
    '--not',
    '--remotes',
    '--exclude=main',
    '--branches'
  ]);

  git(cwd, ['checkout', '--quiet', '--force', '-B', 'main', 'origin/main']);
  git(cwd, ['clean', '--quiet', '--force', '-d']);

  console.info(`${name}: ${git(cwd, ['log', '-1', '--format=%h %s (%cr)'])}`);
  if (changes) console.info(`  Discarded changes:\n${changes.replace(/^/gm, '    ')}`);
  if (droppedCommits) {
    console.info(
      `  Removed commits that were never pushed (restore with \`git branch <name> <hash>\`):\n${droppedCommits.replace(/^/gm, '    ')}`
    );
  }
  if (cwd === root && git(cwd, ['diff', '--name-only', previous, 'HEAD', '--', 'pnpm-lock.yaml'])) {
    console.info('  Dependencies changed. Run `pnpm install` if the editor reports missing packages.');
  }
}
