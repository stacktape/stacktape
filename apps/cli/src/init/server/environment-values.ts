/**
 * Values from the project's own `.env`, for the Deploy step's "Use the values from .env".
 *
 * The page offers to save these as secrets in the user's AWS account, so it needs the values themselves, not the masked
 * text the code window shows. That makes this the one read of secret material over HTTP, fenced in more tightly than
 * `file-view.ts`:
 *
 * - **One file.** `.env` at the repository root, the file deployment files load with `env_file: .env`. Its real path
 *   must be inside the repository: a symlink to somewhere else is not followed.
 * - **Only the variables the configuration reads as secrets.** The caller passes the names the configuration sets from
 *   a `$Secret(...)`; any other key in the file is never returned, whatever the page asks for.
 * - **Nothing kept or logged.** The values are parsed per request and returned; nothing here writes them anywhere.
 */

import { environmentDeclarations } from '@stacktape/config-inference/policy';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** A `.env` larger than this is not read. */
const MAX_BYTES = 200 * 1024;

const ENVIRONMENT_FILE = '.env';

export type EnvironmentValues = { file: string; values: Array<{ name: string; value: string }> } | { file: undefined };

export const parseEnvironmentText = (text: string): Map<string, string> =>
  new Map([...environmentDeclarations(text)].map(([name, { value }]) => [name, value]));

const isInside = (root: string, candidate: string): boolean => {
  const fromRoot = relative(root, candidate);
  return fromRoot !== '' && !fromRoot.startsWith(`..${sep}`) && fromRoot !== '..' && !isAbsolute(fromRoot);
};

/**
 * The values `.env` sets for `names`, in the order asked, including empty ones (an empty value is worth saying: the
 * app runs locally without it). `{ file: undefined }` when there is no readable `.env`.
 */
export const readEnvironmentValues = async ({
  repositoryRoot,
  names
}: {
  repositoryRoot: string;
  names: ReadonlySet<string>;
}): Promise<EnvironmentValues> => {
  try {
    const root = await realpath(repositoryRoot);
    const resolved = await realpath(join(root, ENVIRONMENT_FILE));
    if (!isInside(root, resolved)) return { file: undefined };
    const info = await stat(resolved);
    if (!info.isFile() || info.size > MAX_BYTES) return { file: undefined };
    const parsed = parseEnvironmentText(await readFile(resolved, 'utf8'));
    return {
      file: ENVIRONMENT_FILE,
      values: [...names].flatMap((name) => (parsed.has(name) ? [{ name, value: parsed.get(name)! }] : []))
    };
  } catch {
    return { file: undefined };
  }
};
