import { execSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

/**
 * A path as the file system spells it. Git prints the repository root with `/` separators and long names, while the
 * working directory or config path may use the other separator, another letter case or Windows 8.3 short names
 * (`RUNNER~1`); `relative` cannot match those, so both sides are canonicalized before they are compared. A path that
 * does not exist is kept as given.
 */
const canonicalPath = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

export type GitProvider = 'github' | 'gitlab' | 'bitbucket' | null;

export type GitInfo = {
  provider: GitProvider;
  remoteUrl: string | null;
  branch: string | null;
  owner: string | null;
  repository: string | null;
  rootDirectory: string | null;
};

/**
 * Detects git information from the current directory
 */
export const detectGitInfo = (cwd: string = process.cwd()): GitInfo => {
  const result: GitInfo = {
    provider: null,
    remoteUrl: null,
    branch: null,
    owner: null,
    repository: null,
    rootDirectory: null
  };

  try {
    // Get remote URL
    result.remoteUrl = execSync('git remote get-url origin', {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    })
      .toString()
      .trim();
  } catch {
    // Not a git repo or no remote
    return result;
  }

  // Detect provider from URL
  if (result.remoteUrl) {
    result.provider = detectProviderFromUrl(result.remoteUrl);
    const parsed = parseGitUrl(result.remoteUrl);
    result.owner = parsed.owner;
    result.repository = parsed.repository;
  }

  try {
    result.rootDirectory = canonicalPath(
      execSync('git rev-parse --show-toplevel', {
        cwd,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe']
      })
        .toString()
        .trim()
    );
  } catch {
    // Ignore
  }

  // Get current branch
  try {
    result.branch = execSync('git rev-parse --abbrev-ref HEAD', {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    })
      .toString()
      .trim();
  } catch {
    // Ignore
  }

  return result;
};

/**
 * A file's path relative to the repository root, with `/` separators, as a runner checkout sees it. Null when either
 * path is unknown or the file lies outside the repository.
 */
export const getPathInRepository = (
  repositoryRoot: string | null,
  filePath: string | null | undefined
): string | null => {
  if (!repositoryRoot || !filePath) return null;
  const pathInRepository = relative(canonicalPath(repositoryRoot), canonicalPath(filePath));
  if (
    !pathInRepository ||
    pathInRepository === '..' ||
    pathInRepository.startsWith(`..${sep}`) ||
    isAbsolute(pathInRepository)
  ) {
    return null;
  }
  return pathInRepository.split(sep).join('/');
};

/**
 * Detects git provider from remote URL
 */
export const detectProviderFromUrl = (url: string): GitProvider => {
  return parseGitRemote(url)?.provider || null;
};

/**
 * Parses owner and repository from git URL
 */
export const parseGitUrl = (url: string): { owner: string | null; repository: string | null } => {
  const parsed = parseGitRemote(url);
  return parsed ? { owner: parsed.owner, repository: parsed.repository } : { owner: null, repository: null };
};

const PROVIDER_BY_HOST: Readonly<Record<string, Exclude<GitProvider, null>>> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket'
};

const parseGitRemote = (
  remoteUrl: string
): { provider: Exclude<GitProvider, null>; owner: string; repository: string } | null => {
  const scpStyle = /^[^@\s]+@([^:\s]+):(.+)$/u.exec(remoteUrl);
  let host: string;
  let path: string;
  if (scpStyle) {
    host = scpStyle[1].toLowerCase();
    path = scpStyle[2];
  } else {
    try {
      const url = new URL(remoteUrl);
      host = url.hostname.toLowerCase();
      path = url.pathname.replace(/^\/+|\/+$/gu, '');
    } catch {
      return null;
    }
  }
  const provider = PROVIDER_BY_HOST[host];
  if (!provider) return null;
  const segments = path.split('/').filter(Boolean);
  const repositoryWithSuffix = segments.at(-1);
  const ownerSegments =
    provider === 'gitlab' ? segments.slice(0, -1) : segments.length === 2 ? segments.slice(0, 1) : [];
  if (!repositoryWithSuffix || !ownerSegments.length) return null;
  const repository = repositoryWithSuffix.endsWith('.git')
    ? repositoryWithSuffix.slice(0, -'.git'.length)
    : repositoryWithSuffix;
  if (!repository) return null;
  return { provider, owner: ownerSegments.join('/'), repository };
};
