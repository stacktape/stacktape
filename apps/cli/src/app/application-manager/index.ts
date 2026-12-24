import { stacktapeConsoleUrl } from 'src/config/params';
import { pendingOperations } from '../command-lifecycle/pending-operations';
import type { CleanupHookFunction } from './types';
import { globalStateManager } from '@application-services/global-state-manager';
import { operationSession } from '@application-services/operation-manager';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { IS_TELEMETRY_DISABLED } from '@config';
import { propertyFromObjectOrNull } from '@utils/misc';
import {
  attemptToGetUsefulExpectedError,
  CliError,
  getErrorDetails,
  getReturnableError,
  type HandledError,
  type HandledErrorWithDetails,
  UnexpectedError
} from '@utils/errors';
import { drainOutput } from '@utils/drain-output';
import { stopChildProcesses } from '@utils/process-tree';
import { killPythonBridge } from '@utils/python-bridge';
import { reportErrorToPostHog, reportTelemetryEvent } from '@utils/telemetry';
import { deleteTempFolder } from '@utils/temp-files';
import { timeAsync } from '@utils/timings';
import { tuiDebug } from '@application-services/tui-manager/debug';
import { shouldWriteTerminalControlSequences } from '@application-services/tui-manager/output/mode';
import { explainFailure, failureExplanationText } from '@stacktape/console-api/failure-explanations';
import stripAnsi from 'strip-ansi';
import kill from 'tree-kill';

/** The start of a thrown value's message, for debug logs. */
const messagePreview = (err: unknown) =>
  typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
    ? err.message.slice(0, 200)
    : undefined;

export const normalizeCliError = (value: unknown): HandledErrorWithDetails => {
  let error: HandledError;
  if (value instanceof CliError || value instanceof UnexpectedError) {
    error = value;
  } else {
    const originalError = value instanceof Error ? value : new Error(String(value));
    error = attemptToGetUsefulExpectedError(originalError) || new UnexpectedError({ error: originalError });
  }
  if (error instanceof CliError) {
    // Raw AWS, CloudFormation and container text gets its plain explanation first; the message itself stays as it was.
    const explanations = explainFailure(stripAnsi(error.message))
      .map((explanation) => failureExplanationText(explanation, new URL(stacktapeConsoleUrl()).origin))
      .filter((hint) => !error.hints.includes(hint));
    error.hints.unshift(...explanations);
  }
  return Object.assign(error, { details: getErrorDetails(error) });
};

/** Shell convention for a process ended by a signal: 128 + the signal number (SIGINT 130, SIGTERM 143). */
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGQUIT: 131, SIGTERM: 143 } as const;
export type ExitSignal = keyof typeof SIGNAL_EXIT_CODES;

/** A wrapper such as npm passes Ctrl+C on to a process that the terminal has already sent it to. */
const SAME_CTRL_C_MS = 300;
/** How long child processes get to end after the cleanup of an interrupted command. */
const CHILD_PROCESSES_STOP_MS = 5000;

class ApplicationManager {
  cleanUpHooks: CleanupHookFunction[] = [];
  finalCleanUpHooks: (() => Promise<void>)[] = [];
  isInitialized = false;
  isErrored: boolean;
  // by SIGINT, etc.
  isInterrupted = false;
  /** Set when the process is asked to stop on purpose (`dev stop`); its stop then succeeds instead of being interrupted. */
  private stopRequested = false;
  usesStdinWatch = false;
  private interruptedAtMs = 0;
  private endsAtOnce = false;
  private interruptionEnding?: () => { finished: boolean };
  /**
   * How long the cleanup of an interrupted command may go on once the command itself has ended. Undoing a first deploy
   * takes 4 to 6 seconds.
   */
  cleanUpAfterCommandMs = 30_000;
  private lastWords: string[] = [];
  private hasCommandEnded = false;
  private resolveCommandEnd = () => {};
  private commandEnd = new Promise<void>((resolve) => {
    this.resolveCommandEnd = resolve;
  });

  init = async () => {
    if (!this.isInitialized) {
      process.env.NODE_NO_WARNINGS = '1';
      this.registerProcessListeners();
      this.isInitialized = true;
    }
    this.isErrored = false;
  };

  setUsesStdinWatch = () => {
    this.usesStdinWatch = true;
  };

  /**
   * For a command that people normally leave with Ctrl+C: prints its own last words in place of "Received SIGINT.
   * Exiting." and the interruption's result line, and says whether the command had done its work, which then counts as stopping on purpose.
   */
  setInterruptionEnding = (ending: () => { finished: boolean }) => {
    this.interruptionEnding = ending;
  };

  /** Printed to stderr when an interrupted command ends, after its cleanup and once the terminal is restored. */
  addLastWords = (message: string) => {
    this.lastWords.push(message);
  };

  /** Call it once the command has finished or failed. From then on, only the cleanup keeps the process running. */
  markCommandEnded = () => {
    this.hasCommandEnded = true;
    this.resolveCommandEnd();
  };

  registerCleanUpHook = (hook: CleanupHookFunction) => {
    this.cleanUpHooks.push(hook);
  };

  cleanUpAfterSuccess = async () => {
    await this.reportTelemetryEvent({ outcome: 'SUCCESS' });
    await this.cleanUp({ success: true });
    killPythonBridge();
  };

  /**
   * The command did its work, and a hook that runs after it failed. Nothing is undone, so cleanup runs as after a
   * success: a failure cleanup would treat a finished deployment as an interrupted one. The error is printed, and the
   * command still ends as failed.
   */
  failAfterCompletedCommand = async (err: unknown) => {
    const stacktapeError = normalizeCliError(err);
    await this.reportTelemetryEvent({ outcome: stacktapeError.details.code, error: stacktapeError });
    await tuiManager.stop();
    tuiManager.error(stacktapeError);
    await this.cleanUp({ success: true, hookFailure: stacktapeError });
    killPythonBridge();
    return getReturnableError(stacktapeError);
  };

  gracefullyHandleError = async (err: unknown) => {
    tuiDebug('APP', 'gracefullyHandleError()', { message: messagePreview(err) });
    const stacktapeError = normalizeCliError(err);
    // Capture the error before teardown so every presenter can include it in
    // the final operation state.
    tuiManager.setFatalError(stacktapeError);
    await tuiManager.stop();
    this.cancelPendingPromises(stacktapeError);
    tuiManager.error(stacktapeError);
  };

  handleError = async (err: unknown, skipCleanup = false) => {
    tuiDebug('APP', 'handleError()', {
      message: messagePreview(err),
      isInterrupted: this.isInterrupted,
      skipCleanup
    });
    if (this.isInterrupted) {
      return;
    }
    if (err instanceof UserCancelledError) {
      return this.handleExitSignal('SIGINT');
    }
    const stacktapeError = normalizeCliError(err);
    this.cancelPendingPromises(stacktapeError);
    await this.reportTelemetryEvent({ outcome: stacktapeError.details.code, error: stacktapeError, thrown: err });
    if (!(stacktapeError instanceof CliError) && !IS_TELEMETRY_DISABLED) {
      const errorTrackingId = await timeAsync('telemetry:report-error', () =>
        reportErrorToPostHog({
          error: stacktapeError,
          args: propertyFromObjectOrNull(globalStateManager, 'args'),
          command: globalStateManager.command,
          invocationId: globalStateManager.invocationId,
          mechanism: 'command_handler'
        })
      );
      stacktapeError.details.errorTrackingId = errorTrackingId;
    }
    // Capture only after error reporting so the TTY snapshot includes its searchable error ID.
    tuiManager.setFatalError(stacktapeError);
    await tuiManager.stop();
    tuiManager.error(stacktapeError);
    if (!skipCleanup) {
      await this.cleanUp({ success: false, err });
    }
    const returnableError = getReturnableError(stacktapeError);
    // onError hooks are not supported yet; CommandLifecycle is the extension point for them.

    return returnableError;
  };

  /**
   * Stops the process on purpose, as `dev stop` does: the same cleanup as an interruption, but it ends with exit code 0
   * and a successful result.
   */
  requestStop = () => {
    this.stopRequested = true;
    // On Windows, process.kill(pid, 'SIGINT') doesn't emit the SIGINT event properly, so the handlers are run directly.
    // While the cleanup already runs, a second signal would cut it off.
    if (!this.isInterrupted) process.emit('SIGINT');
  };

  /** The final result of a command that was interrupted, or stopped on request. */
  interruptionResult = () =>
    this.stopRequested
      ? { ok: true, code: 'STOPPED', message: 'Stopped on request' }
      : { ok: false, code: 'USER_INTERRUPTION', message: 'Operation interrupted by user' };

  /**
   * Resolves once the interruption has been handled, which ends the process. Whatever would end the process while the
   * cleanup still runs, such as a command that fails because it was interrupted, waits for it.
   */
  interruptionHandled: Promise<void> | undefined;

  /**
   * Call it right before a request that creates or changes something the cleanup deletes or decides about. After Ctrl+C
   * the command's own steps end here: this never returns, and the exit ends the process.
   */
  stopIfInterrupted = async () => {
    if (this.isInterrupted) await new Promise<never>(() => {});
  };

  /**
   * A signal, or Ctrl+C read as a key press. The first one cleans up and ends the process. A second one ends it at once:
   * the cleanup can hang, for example on a Docker that does not answer.
   */
  handleSignal = async (signal: ExitSignal) => {
    const isSecond = this.isInterrupted && performance.now() - this.interruptedAtMs > SAME_CTRL_C_MS;
    // A closed terminal sends SIGHUP by itself, so it does not mean that somebody wants to skip the cleanup.
    if (isSecond && signal !== 'SIGHUP') {
      return this.endAtOnce(
        signal,
        `Received ${signal} again. Exiting before the cleanup finished, so something may be left behind.`
      );
    }
    return this.handleExitSignal(signal);
  };

  /** Cleans up after an interruption and ends the process. Called again, it waits for the same cleanup. */
  handleExitSignal = async (signal: ExitSignal) => {
    tuiDebug('APP', 'handleExitSignal()', { signal, alreadyInterrupted: this.isInterrupted });
    if (!this.isInterrupted) {
      this.isInterrupted = true;
      this.interruptedAtMs = performance.now();
      this.interruptionHandled = this.endInterruptedCommand(signal).catch((error) => {
        tuiDebug('APP', 'endInterruptedCommand() failed', { message: messagePreview(error) });
        process.exit(process.exitCode ?? SIGNAL_EXIT_CODES[signal]);
      });
    }
    await this.interruptionHandled;
  };

  private endAtOnce = async (signal: ExitSignal, reason: string) => {
    if (this.endsAtOnce) return;
    this.endsAtOnce = true;
    process.exitCode = SIGNAL_EXIT_CODES[signal];
    if (tuiManager.isTTY) {
      if (tuiManager.wasEverStarted) tuiManager.stopSync();
      // The full screen of `dev`, which its cleanup has not closed yet.
      if (tuiManager.devTuiActive) process.stdout.write('\x1B[?1049l');
    }
    tuiManager.forceRestoreTerminal();
    tuiManager.warn(reason);
    this.stopRequested = false;
    tuiManager.emitJsonlResult(this.interruptionResult());
    if (globalStateManager.command !== 'dev') void stopChildProcesses({ waitMs: 0 });
    this.writeLastWords();
    await Promise.race([drainOutput(), new Promise((resolve) => setTimeout(resolve, 500))]);
    process.exit(SIGNAL_EXIT_CODES[signal]);
  };

  private writeLastWords = () => {
    for (const message of this.lastWords.splice(0)) process.stderr.write(`\n${message}\n`);
  };

  private endOutputAndChildProcesses = async () => {
    // `dev` stops its workloads in its cleanup, and `dev --agent` leaves its daemon running.
    const stopsChildProcesses = globalStateManager.command !== 'dev';
    if (stopsChildProcesses) await stopChildProcesses({ waitMs: CHILD_PROCESSES_STOP_MS });
    this.writeLastWords();
    await drainOutput();
    // On Windows, `taskkill` ends the whole tree, this process included, so the exit code is 1. Finding only the child
    // processes takes PowerShell, which needed more than 5 seconds on GitHub's machines. A command that has already
    // ended keeps its own exit code instead.
    if (stopsChildProcesses && process.platform === 'win32' && !this.hasCommandEnded) {
      await new Promise<void>((resolve) => kill(process.pid, () => resolve()));
    }
  };

  private cleanUpAfterInterruption = async ({ stopped }: { stopped: boolean }) => {
    if (globalStateManager.isInitialized) {
      // This exit ends the CLI's whole process tree below, a detached telemetry sender included, so the report is sent
      // from this process.
      await this.reportTelemetryEvent({ outcome: stopped ? 'SUCCESS' : 'USER_INTERRUPTION', waitForDelivery: true });
    }
    if (this.usesStdinWatch) {
      try {
        if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
      } catch {
        // stdin may already be closed; leaving raw mode is best effort.
      }
      try {
        process.stdin.destroy();
      } catch {
        // stdin may already be destroyed.
      }
    }

    // Run cleanup hooks. For dev command, the cleanup hook tears down the dev TUI
    // (exits alternate screen, restores cursor) and then prints cleanup progress.
    await this.cleanUp({ success: false, interrupted: true });
  };

  private endInterruptedCommand = async (signal: ExitSignal) => {
    const ending = this.interruptionEnding?.();
    if (ending?.finished) this.stopRequested = true;
    const stopped = this.stopRequested;
    // An interrupted command did not finish, so it must not report shell success. Set first: any path that ends the
    // process while cleanup still runs exits with it too.
    const exitCode = stopped ? 0 : SIGNAL_EXIT_CODES[signal];
    process.exitCode = exitCode;
    const wasDevTuiActive = tuiManager.devTuiActive;
    // Before the output stops: a reader of the stream sees the work in flight end before the interruption's result.
    tuiManager.markInterrupted({ stopped });

    if (!wasDevTuiActive) {
      await tuiManager.stop();
      if (!ending) tuiManager.info(stopped ? 'Stopping on request.' : `Received ${signal}. Exiting.`);
    }
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const cleanedUp = await Promise.race([
      this.cleanUpAfterInterruption({ stopped }).then(() => true),
      this.commandEnd.then(
        () =>
          new Promise<false>((resolve) => {
            deadline = setTimeout(resolve, this.cleanUpAfterCommandMs, false);
          })
      )
    ]);
    clearTimeout(deadline);
    if (!cleanedUp) {
      const seconds = this.cleanUpAfterCommandMs / 1000;
      return this.endAtOnce(
        signal,
        `The cleanup did not finish within ${seconds} seconds, so something may be left behind.`
      );
    }

    // Only restore terminal state if the dev TUI was NOT active. When the dev TUI
    // is active, devTuiManager.stop() (called from the cleanup hook) already
    // handled mouse mode disable and cursor restoration — doing it again would
    // produce garbage escape output.
    if (!wasDevTuiActive) {
      tuiManager.forceRestoreTerminal();
    }

    // A command with its own last words has said how it ended; only a program still needs the result.
    if (!ending || tuiManager.writesJsonl) tuiManager.emitJsonlResult(this.interruptionResult());

    await this.endOutputAndChildProcesses();
    process.exit(exitCode);
  };

  private reportTelemetryEvent = ({
    outcome,
    error,
    thrown,
    waitForDelivery
  }: {
    outcome: string;
    error?: ReturnType<typeof normalizeCliError>;
    /** What `error` was made from, when they differ. */
    thrown?: unknown;
    waitForDelivery?: boolean;
  }) => {
    if (!IS_TELEMETRY_DISABLED) {
      return timeAsync('telemetry:report', () =>
        reportTelemetryEvent({
          outcome,
          ...(error
            ? {
                error: {
                  category: error.details.errorType,
                  message: error.message,
                  thrown: thrown ?? error,
                  phase: operationSession.store.getSnapshot().currentPhase
                }
              }
            : {}),
          args: propertyFromObjectOrNull(globalStateManager, 'args'),
          command: propertyFromObjectOrNull(globalStateManager, 'command'),
          invocationId: propertyFromObjectOrNull(globalStateManager, 'invocationId'),
          waitForDelivery
        })
      );
    }
  };

  private cleanUp = async ({
    success,
    interrupted = false,
    err,
    hookFailure
  }: {
    success: boolean;
    interrupted?: boolean;
    err?: unknown;
    hookFailure?: Error;
  }) => {
    const { command, args } = globalStateManager;
    globalStateManager.stopCredentialRefresh();
    const shouldCleanTemp = !args.preserveTempFiles && command !== 'package' && !(this.usesStdinWatch && success);
    const promiseResults = await timeAsync(
      'cleanup:run',
      () =>
        Promise.allSettled([
          ...this.cleanUpHooks.map((hook) => hook({ success, interrupted, err, hookFailure })),
          shouldCleanTemp && deleteTempFolder()
        ]),
      { hooks: this.cleanUpHooks.length, deleteTemp: Boolean(shouldCleanTemp) }
    );
    for (const hook of this.finalCleanUpHooks) {
      try {
        await hook();
      } catch (error) {
        promiseResults.push({ status: 'rejected', reason: error });
      }
    }
    const cleanupErrorMessages: string[] = [];
    promiseResults.forEach((result) => {
      if (result.status === 'rejected') {
        cleanupErrorMessages.push(result.reason);
      }
    });
    if (cleanupErrorMessages.length) {
      // Reported in the background, as before: the command does not wait for the error report. A failure here stays an
      // unhandled rejection, which the CLI's own handler reports.
      void this.handleError(new Error(cleanupErrorMessages.join('\n')), true);
    }
    return promiseResults;
  };

  private cancelPendingPromises = (err: Error) => {
    pendingOperations.cancelAll(err);
  };

  private handleUnhandledError = async ({
    err,
    type
  }: {
    err: Error;
    type: 'UNCAUGHT EXCEPTION' | 'UNHANDLED PROMISE REJECTION';
  }) => {
    tuiDebug('APP', 'handleUnhandledError()', {
      type,
      message: err?.message?.slice?.(0, 200),
      isErrored: this.isErrored,
      isInterrupted: this.isInterrupted
    });
    if (this.isErrored || this.isInterrupted) {
      return;
    }
    if (err instanceof UserCancelledError) {
      // Runs on its own, as before; its failure stays an unhandled rejection.
      void this.handleExitSignal('SIGINT');
      return;
    }
    this.isErrored = true;
    this.cancelPendingPromises(err);

    const errorTrackingId = await reportErrorToPostHog({
      error: err,
      command: globalStateManager.command,
      invocationId: globalStateManager.invocationId,
      mechanism: type === 'UNCAUGHT EXCEPTION' ? 'uncaught_exception' : 'unhandled_rejection'
    });

    // stopSync's renderer destroy is fire-and-forget (this is a sync context),
    // so restore the terminal synchronously before writing the fatal error.
    tuiManager.stopSync();

    if (tuiManager.wasEverStarted || tuiManager.devTuiActive) {
      tuiManager.forceRestoreTerminal();
    }

    try {
      const label = type === 'UNCAUGHT EXCEPTION' ? 'Uncaught exception' : 'Unhandled promise rejection';
      process.stderr.write(`\n[${label}] ${err.message || err}\n`);
      if (err.stack) {
        process.stderr.write(`${err.stack}\n`);
      }
      if (errorTrackingId) {
        process.stderr.write(`Error ID: ${errorTrackingId}\n`);
      }
    } catch {
      // stderr is gone, so the error cannot be shown anywhere.
    }
  };

  private registerProcessListeners = () => {
    process.removeAllListeners('uncaughtException');
    process.removeAllListeners('unhandledRejection');

    const onUncaughtException = (err: Error) => {
      void this.handleUnhandledError({ err, type: 'UNCAUGHT EXCEPTION' });
    };
    const onUnhandledRejection = (err: unknown) => {
      void this.handleUnhandledError({
        err: err instanceof Error ? err : new Error(`Unknown error: ${JSON.stringify(err)}`),
        type: 'UNHANDLED PROMISE REJECTION'
      });
    };
    const onSigint = () => this.handleSignal('SIGINT');
    const onSigterm = () => this.handleSignal('SIGTERM');
    const onSighup = () => this.handleSignal('SIGHUP');
    const onSigquit = () => this.handleSignal('SIGQUIT');
    const onExit = () => {
      // Only an interactive renderer may have hidden the cursor. Machine output
      // must remain valid JSONL through the final byte written by the process.
      if (shouldWriteTerminalControlSequences({ outputMode: tuiManager.mode, stdoutIsTty: process.stdout.isTTY })) {
        try {
          process.stdout.write('\x1B[?25h');
        } catch {
          // stdout is gone, so there is no cursor to show.
        }
      }
    };

    process.on('uncaughtException', onUncaughtException);
    process.on('unhandledRejection', onUnhandledRejection);
    process.on('SIGINT', onSigint); // catch ctrl-c
    process.on('SIGTERM', onSigterm); // catch kill
    process.on('SIGHUP', onSighup); // when console is closed. on windows this forces node process to exit within 10 seconds even if you have handler so better hurry up
    process.on('SIGQUIT', onSigquit);
    process.on('exit', onExit);
  };
}

export const applicationManager = new ApplicationManager();
