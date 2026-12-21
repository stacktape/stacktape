// These import nothing but Node built-ins, so loading them first adds no application modules to startup.
import { isTelemetrySender, sendHandedOffTelemetryRequest } from '@utils/telemetry-sender';
import { markTiming, startTiming, timeAsync } from '@utils/timings';
import { TEMPLATE_PREVIEW_ARGUMENT } from '../init/template-preview/protocol';

// OpenTUI checks this process-wide flag when its modules initialize. Set it
// before dynamically loading either the CLI application or interactive launcher.
process.env.OTUI_USE_CONSOLE = 'false';
markTiming('cli:entry');

const main = async () => {
  // The detached child that posts a finished command's telemetry report does nothing else.
  if (isTelemetrySender()) {
    return sendHandedOffTelemetryRequest();
  }
  // The init wizard's CloudFormation view: one template compiled offline, in a process of its own.
  if (process.argv[2] === TEMPLATE_PREVIEW_ARGUMENT) {
    return (await import('../init/template-preview/child')).runTemplatePreviewChild();
  }
  // Each span covers loading and evaluating a module graph, whatever work the runtime does for that.
  const { configureNativeRuntimeForPlatform } = await timeAsync(
    'startup:load-native-runtime',
    () => import('@utils/bin-executable')
  );
  configureNativeRuntimeForPlatform();

  const { getCliInput, getBootstrapOptions } = await timeAsync(
    'startup:load-argument-reader',
    () => import('@utils/cli')
  );
  const { resolveOutputMode } = await timeAsync(
    'startup:load-output-mode',
    () => import('@application-services/tui-manager/output/mode')
  );
  const { runCommand } = await timeAsync('startup:load-dispatcher', () => import('../index'));
  const { addCallerStacksToFileErrors } = await import('@utils/file-error-stacks');
  addCallerStacksToFileErrors();

  const endReadArguments = startTiming('startup:read-arguments');
  let input: ReturnType<typeof getCliInput>;
  try {
    input = getCliInput();
  } catch (error) {
    endReadArguments();
    return runCommand(
      { commands: [], args: getBootstrapOptions(process.argv.slice(2)) },
      error instanceof Error ? error : new Error(String(error))
    );
  }
  const { commands, options, additionalArgs, warnings } = input;
  endReadArguments();
  const forceTty = process.env.FORCE_TTY === '1';
  const outputMode = resolveOutputMode({
    explicitMode: options.outputFormat,
    forceTty
  });
  const shouldRunInteractiveLauncher =
    !commands.length && !options.agent && outputMode === 'tty' && (process.stdin.isTTY || forceTty);

  if (shouldRunInteractiveLauncher) {
    const { runInteractiveLauncher } = await import('@application-services/tui-manager/launcher');
    const launcherResult = await runInteractiveLauncher();
    if (!launcherResult) {
      return;
    }
    const mergedArgs = { ...options, ...launcherResult.args };
    // Echo the equivalent non-interactive command so it lands in shell history
    // and teaches the flag form.
    const { formatCommandLine } = await import('@application-services/tui-manager/launcher/data');
    process.stdout.write(`\n→ ${formatCommandLine(launcherResult.command, mergedArgs)}\n\n`);
    return runCommand({
      args: mergedArgs,
      commands: [launcherResult.command],
      additionalArgs
    });
  }

  return timeAsync('cli:run-command', () =>
    runCommand({
      args: options,
      commands,
      additionalArgs,
      warnings
    })
  );
};

export const runUsingCli = main;

if (import.meta.main) {
  main().catch(() => {
    process.exit(1);
  });
}
