import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import { Octokit } from '@octokit/rest';

// Custom error class for GitHub API errors
export class GitHubApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
}

const hasProperty = <Key extends string>(value: unknown, key: Key): value is Record<Key, unknown> =>
  typeof value === 'object' && value !== null && key in value;

/** The message of a failed request; Octokit throws an `Error`. */
const messageOf = (error: unknown) => (error instanceof Error ? error.message : undefined);

/** The HTTP status Octokit's `RequestError` carries. */
const statusOf = (error: unknown) =>
  hasProperty(error, 'status') && typeof error.status === 'number' ? error.status : undefined;

// Validate GitHub token from environment variable
const getGitHubToken = (): string => {
  const token =
    process.env.GITHUB_AUTH_TOKEN ||
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    process.env.RELEASE_GITHUB_TOKEN;
  if (!token) {
    throw new GitHubApiError(
      'GitHub token not found. Please set GITHUB_AUTH_TOKEN, GH_TOKEN, GITHUB_TOKEN, or RELEASE_GITHUB_TOKEN environment variable.'
    );
  }
  return token;
};

// Get token for exports (for backward compatibility with github-file-manipulation.ts)
const GITHUB_AUTH_TOKEN = getGitHubToken();

// Create enhanced Octokit with retry and throttling plugins
const ThrottledOctokit = Octokit.plugin(retry, throttling);

// Initialize Octokit with robust configuration
export const octokit = new ThrottledOctokit({
  auth: GITHUB_AUTH_TOKEN,
  throttle: {
    onRateLimit: (retryAfter, options, octokit, retryCount) => {
      octokit.log.warn(`Rate limit hit for ${options.method} ${options.url}`);
      // Retry twice on rate limit
      if (retryCount < 2) {
        octokit.log.info(`Retrying after ${retryAfter} seconds (attempt ${retryCount + 1})`);
        return true;
      }
      return false;
    },
    onSecondaryRateLimit: (retryAfter, options, octokit, retryCount) => {
      octokit.log.warn(`Secondary rate limit hit for ${options.method} ${options.url}`);
      // Retry once on secondary rate limit
      if (retryCount < 1) {
        octokit.log.info(`Retrying after ${retryAfter} seconds (attempt ${retryCount + 1})`);
        return true;
      }
      return false;
    }
  },
  retry: {
    doNotRetry: [400, 401, 403, 404, 422] // Don't retry client errors
  },
  request: {
    timeout: 30000 // 30 second timeout
  }
});

const defaultParams = { owner: 'stacktape', repo: 'stacktape' } as const;

export const createRepository = async ({ name }: { name: string }) => {
  try {
    return await octokit.repos.createInOrg({
      org: 'stacktape',
      name,
      description: 'Stacktape starter project',
      homepage: 'https://stacktape.com',
      private: false,
      has_issues: true,
      has_projects: false,
      has_wiki: false
    });
  } catch (error) {
    throw new GitHubApiError(`Failed to create repository '${name}': ${messageOf(error)}`, statusOf(error), error);
  }
};

export const getRepository = async ({ name }: { name: string }) => {
  try {
    return await octokit.repos.get({
      owner: 'stacktape',
      repo: name
    });
  } catch (error) {
    throw new GitHubApiError(`Failed to get repository '${name}': ${messageOf(error)}`, statusOf(error), error);
  }
};

export const getReleaseByTag = async ({ tag }: { tag: string }) => {
  try {
    return await octokit.repos.getReleaseByTag({
      ...defaultParams,
      tag
    });
  } catch (error) {
    if (statusOf(error) === 404) {
      return null; // Release doesn't exist
    }
    throw new GitHubApiError(`Failed to get release '${tag}': ${messageOf(error)}`, statusOf(error), error);
  }
};

export const createRelease = async ({ body, tag, prerelease }: { tag: string; body: string; prerelease?: boolean }) => {
  try {
    return await octokit.repos.createRelease({
      ...defaultParams,
      tag_name: tag,
      body,
      draft: false,
      prerelease: prerelease || false
    });
  } catch (error) {
    // If release already exists, fetch and return it
    const data =
      hasProperty(error, 'response') && hasProperty(error.response, 'data') ? error.response.data : undefined;
    const [firstError]: unknown[] = hasProperty(data, 'errors') && Array.isArray(data.errors) ? data.errors : [];
    const isAlreadyExists =
      statusOf(error) === 422 &&
      ((hasProperty(firstError, 'code') && firstError.code === 'already_exists') ||
        (hasProperty(data, 'code') && data.code === 'already_exists') ||
        messageOf(error)?.includes('already_exists'));

    if (isAlreadyExists) {
      const existingRelease = await getReleaseByTag({ tag });
      if (existingRelease) {
        return existingRelease;
      }
    }
    throw new GitHubApiError(`Failed to create release '${tag}': ${messageOf(error)}`, statusOf(error), error);
  }
};

export const uploadReleaseAsset = async ({
  releaseId,
  assetName,
  data
}: {
  releaseId: number;
  assetName: string;
  data: string | Uint8Array;
}) => {
  try {
    return await octokit.repos.uploadReleaseAsset({
      ...defaultParams,
      release_id: releaseId,
      name: assetName,
      // Octokit types the asset body as a string, but it sends bytes as they are.
      data: data as any
    });
  } catch (error) {
    throw new GitHubApiError(
      `Failed to upload release asset '${assetName}': ${messageOf(error)}`,
      statusOf(error),
      error
    );
  }
};
