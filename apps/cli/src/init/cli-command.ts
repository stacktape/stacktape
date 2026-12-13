/**
 * How to type a Stacktape command on this machine, the way this run was started.
 *
 * Most people start with `npx stacktape init`, and then `stacktape` alone is "command not found": the package is in a
 * cache, not on the PATH. Every command init prints, in the terminal or on the page, starts with this.
 */

import { localStatePaths } from 'src/config/local-state-paths';

const normalized = (path: string) => path.replace(/\\/g, '/');

export const cliCommand = ({
  executablePath = process.execPath,
  environment = process.env,
  workingDirectory = process.cwd(),
  pythonReleasesDirectory = localStatePaths.pythonPackageReleasesDirectory()
}: {
  executablePath?: string;
  environment?: NodeJS.ProcessEnv;
  workingDirectory?: string;
  pythonReleasesDirectory?: string;
} = {}): string => {
  const path = normalized(executablePath);
  // One-off runners keep the package in a cache directory of their own. `npx` also says so in the environment, which
  // counts when its launcher ran a binary it had downloaded earlier.
  if (path.includes('/_npx/') || environment.npm_lifecycle_event === 'npx' || environment.npm_command === 'exec') {
    return 'npx stacktape';
  }
  if (/\/pnpm\/dlx\/|\/dlx-/.test(path)) return 'pnpm dlx stacktape';
  if (/\/bunx-/.test(path)) return 'bunx stacktape';
  if (path.startsWith(`${normalized(pythonReleasesDirectory)}/`)) {
    // uv names itself to what it starts. Installed with pip or pipx, the command is on the PATH.
    return environment.UV === undefined ? 'stacktape' : 'uvx stacktape';
  }
  // A dependency of this project, which a shell does not find on its own.
  if (path.startsWith(`${normalized(workingDirectory)}/`) && path.includes('/node_modules/')) {
    const userAgent = environment.npm_config_user_agent ?? '';
    if (userAgent.startsWith('pnpm')) return 'pnpm exec stacktape';
    if (userAgent.startsWith('bun')) return 'bunx stacktape';
    return 'npx stacktape';
  }
  return 'stacktape';
};
