import { publicCommandName, publicFlag } from '../../config/cli/public-names';
import { cliCommands, commandDefinitions, type StacktapeCommand } from '../../config/cli/commands';
import { getArgInfo } from '../../config/cli/utils';
import { spawn } from 'node:child_process';
import { basename, isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { getMcpOperationInvocationEnv } from '@application-services/operation-invocation-context';
import { childCliCredentialEnvironment } from '@application-services/global-state-manager/runner-credentials';
import killProcessTree from 'tree-kill';
import type {
  JsonlEvent,
  JsonlEventEvent,
  JsonlLogEvent,
  JsonlOutputEvent,
  JsonlResultEvent
} from '@application-services/tui-manager/output/jsonl-types';

type RunStacktapeResult = {
  ok: boolean;
  code: string;
  message: string;
  data?: Record<string, unknown>;
  rawTail?: string;
  /** Whether the CLI ended with its own result, whose message explains the outcome without the raw output. */
  cliReportedResult?: boolean;
  events: JsonlEventEvent[];
  logEvents: JsonlLogEvent[];
  outputEvents: JsonlOutputEvent[];
  resolvedContext: {
    cwd: string;
    currentWorkingDirectory?: string;
  };
};

const MAX_TAIL_LINES = 80;
const MAX_RETAINED_EVENTS = 200;
const PROCESS_EXIT_GRACE_MS = 3000;

const pushTailLine = (tail: string[], line: string) => {
  const clean = line.trim();
  if (!clean) return;
  tail.push(clean);
  if (tail.length > MAX_TAIL_LINES) {
    tail.shift();
  }
};

const pushBounded = <T>(items: T[], item: T) => {
  items.push(item);
  if (items.length > MAX_RETAINED_EVENTS) items.shift();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const parseJsonlLine = (line: string): { event?: JsonlEvent; malformedResult: boolean } => {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return { malformedResult: false };
    if (parsed.type === 'event') {
      const valid =
        typeof parsed.ts === 'string' &&
        typeof parsed.phase === 'string' &&
        typeof parsed.eventType === 'string' &&
        ['started', 'running', 'completed'].includes(String(parsed.status)) &&
        typeof parsed.message === 'string';
      return { event: valid ? (parsed as JsonlEventEvent) : undefined, malformedResult: false };
    }
    if (parsed.type === 'log') {
      const valid =
        typeof parsed.ts === 'string' &&
        ['info', 'warn', 'error'].includes(String(parsed.level)) &&
        typeof parsed.source === 'string' &&
        typeof parsed.message === 'string';
      return { event: valid ? (parsed as JsonlLogEvent) : undefined, malformedResult: false };
    }
    if (parsed.type === 'output') {
      const valid =
        typeof parsed.ts === 'string' &&
        Array.isArray(parsed.lines) &&
        parsed.lines.every((item) => typeof item === 'string');
      return { event: valid ? (parsed as JsonlOutputEvent) : undefined, malformedResult: false };
    }
    if (parsed.type === 'result') {
      const valid =
        typeof parsed.ts === 'string' &&
        typeof parsed.ok === 'boolean' &&
        typeof parsed.code === 'string' &&
        typeof parsed.message === 'string' &&
        (parsed.data === undefined || isRecord(parsed.data));
      return { event: valid ? (parsed as JsonlResultEvent) : undefined, malformedResult: !valid };
    }
    return { malformedResult: false };
  } catch {
    return { malformedResult: false };
  }
};

const normalizeSpawnCommandPath = (command: string): string => {
  if (process.platform !== 'win32') return command;
  return /^[a-z]:\\/i.test(command) ? command.replace(/\\/g, '/') : command;
};

const inferFailureFromTail = (rawTail?: string): { code: string; message: string } | null => {
  if (!rawTail) return null;
  const lower = rawTail.toLowerCase();
  const hasErrorSignal =
    lower.includes('[x]') ||
    lower.includes(' error') ||
    lower.includes('invalid argument') ||
    lower.includes('failed') ||
    lower.includes('exception');
  if (!hasErrorSignal) return null;

  const lines = rawTail
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const bestLine =
    lines.find((line) => /\[x\]|error|invalid argument|failed|exception/i.test(line)) ||
    lines[lines.length - 1] ||
    'Command failed';

  const codeMatch = rawTail.match(/\(([A-Z_]+)\)\s*$/m);
  const inferredCode = codeMatch?.[1] || 'INTERNAL_ERROR';

  return {
    code: inferredCode,
    message: bestLine
  };
};

const getStacktapeSpawnBase = (): { command: string; prefixArgs: string[] } => {
  const commandFromEnv = process.env.STACKTAPE_MCP_CLI_COMMAND;
  if (commandFromEnv) {
    return { command: normalizeSpawnCommandPath(commandFromEnv), prefixArgs: [] };
  }

  const scriptArg = process.argv[1] ? resolve(process.argv[1]) : undefined;
  const looksLikeScriptPath = scriptArg ? /\.(mjs|cjs|js|ts)$/.test(scriptArg) : false;

  if (looksLikeScriptPath) {
    // The source CLI (`scripts/dev.ts`) runs from any directory, so the command runs in the project like the installed CLI.
    return { command: normalizeSpawnCommandPath(process.execPath), prefixArgs: [scriptArg!] };
  }

  const localDevEntrypoint = resolve(process.cwd(), 'scripts', 'dev.ts');
  if (existsSync(localDevEntrypoint)) {
    return {
      command: 'bun',
      prefixArgs: [localDevEntrypoint]
    };
  }

  const execName = basename(process.execPath || '').toLowerCase();
  if (execName === 'bun' || execName === 'bun.exe' || execName === 'node' || execName === 'node.exe') {
    return {
      command: 'stacktape',
      prefixArgs: []
    };
  }

  return {
    command: normalizeSpawnCommandPath(process.execPath),
    prefixArgs: []
  };
};

/**
 * Flags whose explicit `false` means something else than leaving them out: `--websockets false` moves a public URL back
 * to a function URL, while no flag keeps the kind it has.
 */
const EXPLICIT_FALSE_FLAGS = new Set(['websockets']);

const normalizeCliArgs = (args: Record<string, unknown> = {}): string[] => {
  const cliArgs: string[] = [];

  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;

    const flag = `--${key}`;
    if (typeof value === 'boolean') {
      if (value) cliArgs.push(flag);
      else if (EXPLICIT_FALSE_FLAGS.has(key)) cliArgs.push(`${flag}=false`);
      continue;
    }

    // One inline `--flag=item` per item: the CLI collects repeated array flags, keeps commas inside an item and does
    // not mistake an item such as `--build-arg` for a flag of its own.
    if (Array.isArray(value)) {
      for (const item of value) cliArgs.push(`${flag}=${String(item)}`);
      continue;
    }

    // Inline like array items, so a value that starts with a dash (`--comment` SQL, a `--help` filter) stays a value.
    cliArgs.push(`${flag}=${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }

  return cliArgs;
};

const resolveUserProjectArgs = ({
  args,
  cwd
}: {
  args: Record<string, unknown>;
  cwd: string;
}): { args: Record<string, unknown>; currentWorkingDirectory?: string } => {
  const currentWorkingDirectory = args.currentWorkingDirectory;
  if (typeof currentWorkingDirectory !== 'string') return { args };
  const resolvedCurrentWorkingDirectory = isAbsolute(currentWorkingDirectory)
    ? resolve(currentWorkingDirectory)
    : resolve(cwd, currentWorkingDirectory);

  return {
    args: {
      ...args,
      currentWorkingDirectory: resolvedCurrentWorkingDirectory
    },
    currentWorkingDirectory: resolvedCurrentWorkingDirectory
  };
};

const killTree = async (pid: number, signal: NodeJS.Signals): Promise<void> =>
  new Promise((resolveKill) => {
    killProcessTree(pid, signal, () => resolveKill());
  });

const waitForClose = async (
  closePromise: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>,
  timeoutMs: number
): Promise<boolean> =>
  Promise.race([
    closePromise.then(() => true),
    new Promise<boolean>((resolveWait) => {
      const timer = setTimeout(() => resolveWait(false), timeoutMs);
      timer.unref?.();
    })
  ]);

const terminateProcessTree = async ({
  pid,
  closePromise
}: {
  pid?: number;
  closePromise: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
}) => {
  if (!pid) return;
  await killTree(pid, 'SIGTERM');
  if (await waitForClose(closePromise, PROCESS_EXIT_GRACE_MS)) return;
  await killTree(pid, 'SIGKILL');
  await waitForClose(closePromise, PROCESS_EXIT_GRACE_MS);
};

/** Why `directory` cannot be a command's working directory, or undefined when it can. */
export const describeInvalidWorkingDirectory = (directory: string): string | undefined => {
  try {
    return statSync(directory).isDirectory() ? undefined : `Working directory is not a directory: ${directory}`;
  } catch {
    return `Working directory does not exist or is not accessible: ${directory}`;
  }
};

/**
 * `--agent` for the commands that take it. The others (version, help) still answer in JSONL: `--agent` only implies
 * that output format, and those commands reject an argument they do not declare.
 */
const getMachineOutputArg = (command: string) =>
  (cliCommands as readonly string[]).includes(command) &&
  !('agent' in commandDefinitions[command as StacktapeCommand].args)
    ? '--output-format=jsonl'
    : '--agent';

// The CLI keeps the last value of a repeated single-value flag, so a list sent for one would silently pick its last item.
const findListForSingleValueFlag = (command: string, args: Record<string, unknown>): string | undefined =>
  (cliCommands as readonly string[]).includes(command)
    ? Object.keys(args).find(
        (key) =>
          Array.isArray(args[key]) && !getArgInfo(command as StacktapeCommand, key).allowedTypes.includes('array')
      )
    : undefined;

export const runStacktapeCommandJsonl = async ({
  command,
  args,
  cwd,
  timeoutMs = 10 * 60 * 1000,
  signal,
  tool = 'stacktape_cli',
  clientName,
  onProgress,
  env
}: {
  command: string;
  args?: Record<string, unknown>;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tool?: 'stacktape_cli' | 'stacktape_dev';
  clientName?: string;
  onProgress?: (event: JsonlEventEvent) => void | Promise<void>;
  /** Extra environment for the CLI process. */
  env?: Record<string, string>;
}): Promise<RunStacktapeResult> => {
  const { command: spawnCommand, prefixArgs } = getStacktapeSpawnBase();
  const requestedCwd = resolve(cwd || process.cwd());
  const invalidCwd = describeInvalidWorkingDirectory(requestedCwd);
  if (invalidCwd) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: invalidCwd,
      events: [],
      logEvents: [],
      outputEvents: [],
      resolvedContext: { cwd: requestedCwd }
    };
  }
  // macOS exposes /tmp through /private/tmp. Use the filesystem's canonical path so the
  // context reported to callers is exactly the directory observed by the child process.
  const resolvedCwd = realpathSync(requestedCwd);
  const resolvedProjectArgs = resolveUserProjectArgs({ args: args || {}, cwd: resolvedCwd });
  const resolvedArgs = resolvedProjectArgs.args;
  const listForSingleValue = findListForSingleValueFlag(command, resolvedArgs);
  if (listForSingleValue) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `--${publicFlag(listForSingleValue)} takes one value, not a list.`,
      events: [],
      logEvents: [],
      outputEvents: [],
      resolvedContext: { cwd: resolvedCwd }
    };
  }
  const cliArgs = normalizeCliArgs(resolvedArgs);
  const spawnArgs = [...prefixArgs, command, getMachineOutputArg(command), ...cliArgs];
  const operationInvocationEnv = getMcpOperationInvocationEnv({
    client: clientName || process.env.STACKTAPE_MCP_CLIENT_NAME || process.env.STACKTAPE_MCP_CLIENT,
    tool
  });
  const resolvedContext = {
    cwd: resolvedCwd,
    ...(resolvedProjectArgs.currentWorkingDirectory
      ? { currentWorkingDirectory: resolvedProjectArgs.currentWorkingDirectory }
      : {})
  };

  const child = spawn(spawnCommand, spawnArgs, {
    cwd: resolvedCwd,
    env: {
      ...process.env,
      ...childCliCredentialEnvironment(),
      ...operationInvocationEnv,
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(process.platform === 'win32' && spawnCommand === 'stacktape' ? { shell: true } : {})
  });

  const tailLines: string[] = [];
  const events: JsonlEventEvent[] = [];
  const logEvents: JsonlLogEvent[] = [];
  const outputEvents: JsonlOutputEvent[] = [];
  let resultEvent: JsonlResultEvent | undefined;
  let resultEventCount = 0;
  let malformedResult = false;

  const stdoutRl = createInterface({ input: child.stdout! });
  const stderrRl = createInterface({ input: child.stderr! });

  stdoutRl.on('line', (line) => {
    pushTailLine(tailLines, line);
    const parsedLine = parseJsonlLine(line);
    malformedResult ||= parsedLine.malformedResult;
    const parsed = parsedLine.event;
    if (!parsed) return;
    if (parsed.type === 'event') {
      pushBounded(events, parsed);
      if (onProgress) {
        void Promise.resolve(onProgress(parsed)).catch(() => {
          // Progress reporting must never change the command outcome.
        });
      }
      return;
    }
    if (parsed.type === 'log') {
      pushBounded(logEvents, parsed);
      return;
    }
    if (parsed.type === 'output') {
      pushBounded(outputEvents, parsed);
      return;
    }
    if (parsed.type === 'result') {
      resultEventCount += 1;
      resultEvent = parsed;
    }
  });

  stderrRl.on('line', (line) => {
    pushTailLine(tailLines, `[stderr] ${line}`);
  });

  const closePromise = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolveClose) => {
    child.on('close', (exitCode, closeSignal) => {
      resolveClose({ exitCode, signal: closeSignal });
    });
  });

  const errorPromise = new Promise<{ kind: 'spawn-error'; error: Error }>((resolveError) => {
    child.on('error', (error) => {
      resolveError({ kind: 'spawn-error', error });
    });
  });

  let timeout: NodeJS.Timeout | undefined;
  let removeAbortListener = () => {};
  const interruptedPromise = new Promise<{ kind: 'timeout' | 'cancelled' }>((resolveInterrupted) => {
    timeout = setTimeout(() => resolveInterrupted({ kind: 'timeout' }), timeoutMs);
    timeout.unref?.();

    if (signal) {
      const onAbort = () => resolveInterrupted({ kind: 'cancelled' });
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener('abort', onAbort);
      }
    }
  });

  const closeOutcome = closePromise.then((value) => ({ kind: 'close' as const, ...value }));
  const outcome = await Promise.race([closeOutcome, interruptedPromise, errorPromise]);
  if (timeout) clearTimeout(timeout);
  removeAbortListener();

  if (outcome.kind === 'timeout' || outcome.kind === 'cancelled') {
    await terminateProcessTree({ pid: child.pid, closePromise });
    stdoutRl.close();
    stderrRl.close();
    const rawTail = tailLines.length > 0 ? tailLines.join('\n') : undefined;
    return {
      ok: false,
      code: outcome.kind === 'timeout' ? 'TIMEOUT' : 'CANCELLED',
      message:
        outcome.kind === 'timeout'
          ? `Stacktape command timed out after ${timeoutMs}ms: ${publicCommandName(command)}.`
          : `Stacktape command was cancelled: ${publicCommandName(command)}.`,
      rawTail,
      events,
      logEvents,
      outputEvents,
      resolvedContext
    };
  }

  if (outcome.kind === 'spawn-error') {
    const message =
      outcome.error.message || `Failed to start Stacktape CLI subprocess for ${publicCommandName(command)}.`;
    return {
      ok: false,
      code: 'SPAWN_FAILED',
      message,
      rawTail: message,
      events,
      logEvents,
      outputEvents,
      resolvedContext
    };
  }

  if (outcome.kind !== 'close') {
    throw new Error(`Unexpected Stacktape CLI process outcome: ${outcome.kind}`);
  }

  const { exitCode, signal: exitSignal } = outcome;

  if (malformedResult || resultEventCount > 1) {
    return {
      ok: false,
      code: 'AGENT_PROTOCOL_ERROR',
      message: malformedResult
        ? 'Stacktape CLI emitted a malformed final agent result.'
        : 'Stacktape CLI emitted more than one final agent result.',
      rawTail: tailLines.length > 0 ? tailLines.join('\n') : undefined,
      events,
      logEvents,
      outputEvents,
      resolvedContext
    };
  }

  // A process that reported success and then failed did not finish what it reported: its exit decides.
  if (resultEvent?.ok && (exitCode !== 0 || exitSignal)) {
    return {
      ok: false,
      code: 'CLI_EXIT_FAILED',
      message: `Stacktape CLI reported success for ${publicCommandName(command)} but then exited with ${exitSignal ? `signal ${exitSignal}` : `code ${exitCode}`}. Its last output lines are in rawTail.`,
      data: resultEvent.data,
      rawTail: tailLines.length > 0 ? tailLines.join('\n') : undefined,
      events,
      logEvents,
      outputEvents,
      resolvedContext
    };
  }

  if (resultEvent) {
    return {
      ok: resultEvent.ok,
      code: resultEvent.code,
      message: resultEvent.message,
      data: resultEvent.data,
      rawTail: tailLines.length > 0 ? tailLines.join('\n') : undefined,
      cliReportedResult: true,
      events,
      logEvents,
      outputEvents,
      resolvedContext
    };
  }

  const rawTail = tailLines.length > 0 ? tailLines.join('\n') : undefined;
  const inferredFailure = inferFailureFromTail(rawTail);
  return {
    ok: false,
    code: 'AGENT_RESULT_MISSING',
    message: inferredFailure
      ? `Stacktape CLI exited without its required final agent result: ${inferredFailure.message}`
      : `Stacktape CLI exited without its required final agent result (exit=${exitCode}, signal=${exitSignal || 'none'}).`,
    rawTail,
    events,
    logEvents,
    outputEvents,
    resolvedContext
  };
};

export type { JsonlEventEvent, RunStacktapeResult };
