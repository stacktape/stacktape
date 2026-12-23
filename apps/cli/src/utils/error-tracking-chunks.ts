import { createHash } from 'node:crypto';

/**
 * The PostHog chunk ID of one code file of a release executable. PostHog keeps one source map per ID and the executable
 * holds a few hundred files, so the build and the running CLI both derive a file's ID from the ID of the build.
 */
export const errorTrackingChunkIdOf = ({ buildId, fileName }: { buildId: string; fileName: string }) => {
  const digest = createHash('sha256').update(`${buildId}/${fileName}`).digest('hex');
  // Shaped as a UUID, like the IDs Bun and posthog-cli generate.
  return digest.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};

// `/$bunfs/root/chunk-….js:12:34`, or `B:\~BUN\root\chunk-….js:12:34` (with either slash) on Windows.
const EXECUTABLE_FRAME_PATH = /(?:\/\$bunfs|[A-Z]:[\\/]~BUN)[\\/]root[\\/][^\\/():\s]+(?=:\d+:\d+)/g;

/** The executable's own code files that `stack` has frames of: the path the stack names each by, and its file name. */
export const executableFilesInStack = (stack: string) =>
  [...new Set(stack.match(EXECUTABLE_FRAME_PATH))].map((path) => ({ path, fileName: path.replace(/^.*[\\/]/, '') }));
