import { describe, expect, test } from 'bun:test';
import { cliCommand } from './cli-command';

const run = (executablePath: string, environment: NodeJS.ProcessEnv = {}) =>
  cliCommand({
    executablePath,
    environment,
    workingDirectory: '/home/dev/code/shop',
    pythonReleasesDirectory: '/home/dev/.stacktape/pypi'
  });

describe('the command a customer types on this computer', () => {
  test.each([
    ['the installer', '/home/dev/.stacktape/bin/stacktape', {}, 'stacktape'],
    ['a global npm package', '/usr/local/lib/node_modules/stacktape/bin/stacktape', {}, 'stacktape'],
    ['npx', '/home/dev/.npm/_npx/3f1c/node_modules/stacktape/bin/stacktape', {}, 'npx stacktape'],
    ['npx on Windows', 'C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\3f\\stacktape.exe', {}, 'npx stacktape'],
    [
      'npx with a binary an earlier run downloaded',
      '/home/dev/.stacktape/bin/4.2.0/stacktape',
      { npm_command: 'exec', npm_lifecycle_event: 'npx' },
      'npx stacktape'
    ],
    [
      'pnpm dlx',
      '/home/dev/.cache/pnpm/dlx/9a/17/node_modules/stacktape/bin/stacktape',
      { npm_config_user_agent: 'pnpm/11.17.0' },
      'pnpm dlx stacktape'
    ],
    ['bunx', '/tmp/bunx-1000-stacktape@latest/node_modules/stacktape/bin/stacktape', {}, 'bunx stacktape'],
    ['uvx', '/home/dev/.stacktape/pypi/4.2.0/stacktape', { UV: '/home/dev/.local/bin/uv' }, 'uvx stacktape'],
    ['pipx', '/home/dev/.stacktape/pypi/4.2.0/stacktape', {}, 'stacktape'],
    [
      'a dependency of the project',
      '/home/dev/code/shop/node_modules/stacktape/bin/stacktape',
      { npm_command: 'run-script' },
      'npx stacktape'
    ],
    [
      'a dependency of the project, with pnpm',
      '/home/dev/code/shop/node_modules/.pnpm/stacktape@4.2.0/node_modules/stacktape/bin/stacktape',
      { npm_config_user_agent: 'pnpm/11.17.0 npm/? node/v24.0.0' },
      'pnpm exec stacktape'
    ],
    ['a development checkout', '/home/dev/.local/bin/bun', {}, 'stacktape']
  ] as const)('%s', (_name, path, environment, expected) => {
    expect(run(path, environment)).toBe(expected);
  });
});
