const drainStream = async (stream: NodeJS.WriteStream) => {
  if (stream.isTTY || stream.writableEnded) {
    return;
  }

  await new Promise<void>((resolve) => {
    stream.once('error', () => resolve());
    stream.end(resolve);
    // A reader that stops reading without closing the pipe must not keep the CLI alive.
    setTimeout(resolve, 10_000).unref();
  });
};

/**
 * Ends stdout and stderr and resolves once everything is written. Call it right before `process.exit`.
 *
 * Bun reports `writableLength` 0 for a pipe while writes are still queued, and `process.exit` discards them. An MCP
 * server or CI reading `--agent` output would then lose the final result record whenever it reads slower than the CLI
 * writes. Terminal writes are synchronous, and the exit handler still writes the cursor reset there.
 */
export const drainOutput = async () => {
  await Promise.all([drainStream(process.stdout), drainStream(process.stderr)]);
};
