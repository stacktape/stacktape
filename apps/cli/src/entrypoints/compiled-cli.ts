import { drainOutput } from '@utils/drain-output';
import { isScriptFileRunner, runScriptFile } from '@utils/script-file-runner';

/** What one of Node's process introspection methods lists, some of them internal; an empty list where it has none. */
const processList = (methodName: string): unknown[] => {
  const method: unknown = Reflect.get(process, methodName);
  const list: unknown = typeof method === 'function' ? method.call(process) : undefined;
  return Array.isArray(list) ? list : [];
};

const constructorName = (value: unknown) => {
  const constructor: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, 'constructor') : undefined;
  return (typeof constructor === 'function' && constructor.name) || 'Unknown';
};

const finishProcess = async (startTiming: typeof import('@utils/timings').startTiming) => {
  const endDrain = startTiming('shutdown:drain-output');
  await drainOutput();
  endDrain();
  process.exit(process.exitCode ?? 0);
};

/** Runs the CLI and exits when its command ends, whatever work is still pending. */
const runCli = async () => {
  const [{ markTiming, startTiming }, { runUsingCli }] = await Promise.all([import('@utils/timings'), import('./cli')]);
  await runUsingCli()
    .catch((err) => {
      if (process.env.STP_PRINT_UNHANDLED_ERROR === '1') {
        process.stderr.write(
          `[CLI UNHANDLED ERROR] ${err instanceof Error ? err.stack || err.message : JSON.stringify(err)}\n`
        );
      }
      process.exitCode = 1;
    })
    .finally(async () => {
      markTiming('shutdown:start');
      if (process.env.STP_DEBUG_ACTIVE_HANDLES === '1') {
        const activeResources = processList('getActiveResourcesInfo');
        const activeHandles = processList('_getActiveHandles').map(constructorName);
        const activeRequests = processList('_getActiveRequests').map(constructorName);
        process.stderr.write(`[CLI EXIT DEBUG] active resources: ${JSON.stringify(activeResources)}\n`);
        process.stderr.write(`[CLI EXIT DEBUG] active handles: ${JSON.stringify(activeHandles)}\n`);
        process.stderr.write(`[CLI EXIT DEBUG] active requests: ${JSON.stringify(activeRequests)}\n`);
      }

      await finishProcess(startTiming);
    });
};

// A process started only to run a customer's script loads nothing of the CLI: its modules change the environment and
// the exit handling when they load (`script-file-runner.ts`).
if (isScriptFileRunner()) {
  await runScriptFile();
} else {
  runCli().catch((error: unknown) => {
    // Only loading the CLI's modules can fail here; `runCli` handles everything after that.
    console.error(error);
    process.exit(1);
  });
}
