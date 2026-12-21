/**
 * Runs a customer's `.js` or `.ts` script (a hook or `script:run`) with the Stacktape executable itself, for machines
 * without Bun.
 *
 * A released executable is compiled without Bun's own command line, so `stacktape run <file>` is not available. The CLI
 * starts its own executable with `SCRIPT_FILE_RUNNER_ARGUMENT` and the script's path instead. The process imports the
 * file, as `bun run <file>` would, and does nothing else: no telemetry, update check, configuration or output of its
 * own. Bun's default handling then gives the same results: a thrown error or an unhandled rejection is printed with its
 * source location and exits with 1, and `process.exit(n)` inside the script decides the exit code.
 *
 * Imports nothing but Node built-ins, because the executable's entry loads it before anything else.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The first argument of a process started to run one script file; the second is the file's path. */
export const SCRIPT_FILE_RUNNER_ARGUMENT = '__run-script-file';

/** Whether this process was started to run a script file. */
export const isScriptFileRunner = () => process.argv[2] === SCRIPT_FILE_RUNNER_ARGUMENT;

/** Imports the script file named after `SCRIPT_FILE_RUNNER_ARGUMENT`. The process exits when the script's work ends. */
export const runScriptFile = () => {
  const scriptPath = resolve(process.argv[3] ?? '');
  // The script sees the arguments `bun run <file>` would give it.
  process.argv = [process.argv[0] ?? process.execPath, scriptPath, ...process.argv.slice(4)];
  import(pathToFileURL(scriptPath).href).catch((error: unknown) => {
    // Printed as Bun prints an uncaught error: message, source line and stack.
    console.error(error);
    process.exitCode = 1;
  });
};
