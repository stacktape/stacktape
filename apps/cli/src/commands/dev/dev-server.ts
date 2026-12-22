import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { globalStateManager } from '@application-services/global-state-manager';
import { isMcpInvocation } from '@application-services/operation-invocation-context';
import { serialize } from '@utils/misc';
import { createCleanupHook } from './cleanup-utils';
import { terminateDevServerProcess } from './dev-server-process';
import { DEV_CONFIG } from './dev-config';
import { createFrameworkParser, detectFramework, stripAnsi, type FrameworkType } from './framework-parsers';
import { ensureNamedProxyRoute, removeNamedProxyRoute } from './named-proxy/manager';
import { injectFrameworkFlags } from './named-proxy/utils';
import { findOtherDevSessions } from './agent-daemon';
import { getAgentLogFilePath, type LogLevel } from './agent-logger';
import {
  createLogLineGrouper,
  isAccessLogLine,
  isFrontendServerFailure,
  isSuccessfulRequestLine
} from './log-grouping';
import { createEnvironmentMasker } from './agent-env-masking';
import type { LocalPortReservation } from '@utils/ports';
import { acceptsTcpConnection, extractPortFromCommand, getDefaultPort, reserveAvailablePort } from './port-utils';
import { describePortTaken, findOtherListeners, type LoopbackHost, waitForOwnListener } from './port-owners';

const { serveTimeoutMs: DEV_SERVER_SERVE_TIMEOUT_MS, listenerCheckIntervalMs: LISTENER_CHECK_INTERVAL_MS } =
  DEV_CONFIG.devServer;
/** How long a server whose listener came back has to show that it, not another program, receives the connections. */
const LISTENER_REGAIN_CHECK_MS = 5_000;

type DevServerConfig = {
  command: string;
  workingDirectory?: string;
  /** Override auto-detected framework for parsing output */
  framework?: FrameworkType;
  /** Port to use (will be passed via PORT env var) */
  port?: number;
  /**
   * Injected variables handed to the dev-server process as real environment variables. A written
   * `.env.local` is not enough: mode-specific env files (Vite's `.env.<mode>`) outrank it, while
   * actual process environment outranks every file in all the supported frameworks.
   */
  environment?: Record<string, string>;
  /**
   * Variables of `environment` read from secrets. The server's output can quote them, so the errors made from its
   * output mask them, and every other value that the dev agent's `/env` masks, as container crash summaries do.
   */
  secretEnvNames?: ReadonlySet<string>;
  /** How often the port of a serving server is checked; see `DEV_CONFIG.devServer.listenerCheckIntervalMs`. */
  listenerCheckIntervalMs?: number;
  /**
   * Variables of this process that the dev server must not inherit: those of local databases and services the
   * frontend does not connect to. Dev mode sets them on its own process for hooks and other workloads.
   */
  withheldEnvNames?: string[];
};

export type DevServerState = {
  status: 'starting' | 'ready' | 'compiling' | 'error';
  url?: string;
  /** Backend listener behind the named proxy. */
  port?: number;
  /**
   * The loopback address and port where dev mode verified that this server itself receives connections. Set only
   * while it is `ready` after such a check: a public URL leads here and nowhere else.
   */
  listener?: { host: LoopbackHost; port: number };
  lastCompileTime?: string;
  /** Why the server does not run: it failed to start or exited. */
  error?: string;
  /**
   * The last error the running server printed (a failed request, a failed compile), already in the log. The server
   * still serves; the next successful compile, code update or request clears it.
   */
  requestError?: string;
};

type DevServerCallbacks = {
  onStateChange?: (state: DevServerState) => void;
  /** One log entry: the lines of one message (a stack trace, a printed object) with the level its text shows. */
  onOutput?: (message: string, level: LogLevel) => void;
};

const runningDevServers: Map<string, ChildProcess> = new Map();
/** The port each server runs on, reserved so no other Stacktape process on this machine picks it meanwhile. */
const portReservations = new Map<string, LocalPortReservation>();
/** How many times a server moves to another port when other programs hold the one it got. */
const MAX_PORT_MOVES = 3;
/** Ports a server may move up from its preferred one. */
const PORT_SEARCH_RANGE = 300;
/** Servers dev mode stops itself (a restart, the end of the session), whose exit is no error. */
const stoppingDevServers = new WeakSet<ChildProcess>();

const overrideCommandPortArgs = (args: string[], port: number): string[] => {
  const output: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--port' || arg === '-p') {
      output.push(arg, String(port));
      if (args[i + 1] && !args[i + 1].startsWith('-')) {
        i++;
      }
      continue;
    }

    if (arg.startsWith('--port=')) {
      output.push(`--port=${port}`);
      continue;
    }

    if (arg.startsWith('-p=')) {
      output.push(`-p=${port}`);
      continue;
    }

    output.push(arg);
  }

  return output;
};

/** A host option on a command line: `--hostname`/`-H` (Next.js), `--host` (Vite and most others), or `HOST=...`. */
const HOST_OPTION = /(?:^|[\s"'])(?:--hostname|--host|-H)(?=[=\s"']|$)|(?:^|[\s"'])HOST=/;

/** `npm|pnpm|bun run <script>` or `yarn <script>`: the name of the package script a command runs. */
const getRunScriptName = (commandWithArgs: string[]): string | undefined => {
  const [cmd, ...rest] = commandWithArgs;
  if ((cmd === 'bun' || cmd === 'npm' || cmd === 'pnpm') && rest[0] === 'run') return rest[1];
  if (cmd === 'yarn' && rest[0] && rest[0] !== 'run' && !rest[0].startsWith('-')) return rest[0];
  return cmd === 'yarn' && rest[0] === 'run' ? rest[1] : undefined;
};

/**
 * Whether a dev command, or the package script it runs (following scripts that run other scripts), chooses the address
 * the server listens on. Dev mode then keeps that address, such as `next dev --hostname 0.0.0.0` for testing on a phone,
 * and its proxy reaches the server on the loopback address that leads to it.
 */
export const commandSetsHost = (command: string, workingDir: string): boolean => {
  let current = command;
  for (let depth = 0; depth < 4; depth++) {
    if (HOST_OPTION.test(current)) return true;
    const scriptName = getRunScriptName(current.trim().split(/\s+/));
    if (!scriptName) return false;
    let scripts: Record<string, string> | undefined;
    try {
      scripts = JSON.parse(readFileSync(join(workingDir, 'package.json'), 'utf8')).scripts;
    } catch {
      return false;
    }
    const script = scripts?.[scriptName];
    if (typeof script !== 'string') return false;
    current = script;
  }
  return false;
};

const injectPackageScriptFlags = ({
  commandWithArgs,
  port,
  framework,
  addHost
}: {
  commandWithArgs: string[];
  port: number;
  framework: FrameworkType;
  /** False when the command or its script already chooses the address (`commandSetsHost`). */
  addHost: boolean;
}): void => {
  const [cmd, ...rest] = commandWithArgs;
  if (cmd !== 'bun' && cmd !== 'npm' && cmd !== 'pnpm' && cmd !== 'yarn') return;

  const isRunCommand = (cmd === 'bun' || cmd === 'npm' || cmd === 'pnpm') && rest.length >= 2 && rest[0] === 'run';
  const isYarnScriptCommand = cmd === 'yarn' && rest.length >= 1 && rest[0] !== 'run';
  if (!isRunCommand && !isYarnScriptCommand) return;

  if (commandWithArgs.includes('--port') || commandWithArgs.some((arg) => arg.startsWith('--port='))) return;

  const needsStrictPort = framework === 'vite' || framework === 'sveltekit' || framework === 'turbopack';
  // Next.js names the option `--hostname`; it ignores `HOST` and otherwise listens on every interface.
  const hostFlag = framework === 'next' ? '--hostname' : '--host';

  commandWithArgs.push(
    ...(cmd === 'yarn' ? [] : ['--']),
    '--port',
    String(port),
    ...(addHost ? [hostFlag, '127.0.0.1'] : [])
  );
  if (needsStrictPort) {
    commandWithArgs.push('--strictPort');
  }
};

/**
 * Keeps a directly started `next dev` on IPv4 loopback. Without `--hostname` it listens on `::` (every interface), and
 * on Windows another program can then take the port's loopback addresses and receive the requests meant for it.
 */
const injectNextHostname = (commandWithArgs: string[], framework: FrameworkType, addHost: boolean): void => {
  if (framework !== 'next' || !addHost) return;
  const startsNextDev = commandWithArgs.some(
    (arg, index) => /(?:^|[\\/])next(?:\.cmd|\.exe)?$/i.test(arg) && commandWithArgs[index + 1] === 'dev'
  );
  if (startsNextDev) commandWithArgs.push('--hostname', '127.0.0.1');
};

/**
 * Formats the dev server state into a status message for display.
 */
export const formatDevServerStatus = (state: DevServerState): string => {
  switch (state.status) {
    case 'starting':
      return 'Starting...';
    case 'compiling':
      return 'Compiling...';
    case 'error':
      return `Error: ${state.error || 'Build failed'}`;
    case 'ready': {
      const parts: string[] = ['Ready'];
      if (state.lastCompileTime) {
        parts.push(`(${state.lastCompileTime})`);
      }
      if (state.url) {
        parts.push(`→ ${state.url}`);
      }
      return parts.join(' ');
    }
    default:
      return '';
  }
};

/** Stop a dev server and all package-manager/framework descendants. */
const stopDevServer = async (name: string): Promise<void> => {
  const proc = runningDevServers.get(name);
  if (proc) {
    stoppingDevServers.add(proc);
    await terminateDevServerProcess(proc);
    runningDevServers.delete(name);
    removeNamedProxyRoute(name);
  }
  // A server that exited on its own still holds its port's reservation until it is restarted or the session ends.
  await releasePortReservation(name);
};

const releasePortReservation = async (name: string) => {
  const reservation = portReservations.get(name);
  portReservations.delete(name);
  await reservation?.release();
};

export const startDevServer = async ({
  name,
  config,
  defaultWorkingDirectory,
  callbacks
}: {
  name: string;
  config: DevServerConfig;
  defaultWorkingDirectory?: string;
  callbacks?: DevServerCallbacks;
}): Promise<DevServerState> => {
  // Stop existing if running. Its address leads nowhere from here on: another program could take its port.
  if (runningDevServers.has(name)) callbacks?.onStateChange?.({ status: 'starting' });
  await stopDevServer(name);

  const workingDir = config.workingDirectory
    ? isAbsolute(config.workingDirectory)
      ? config.workingDirectory
      : join(globalStateManager.workingDir, config.workingDirectory)
    : defaultWorkingDirectory
      ? isAbsolute(defaultWorkingDirectory)
        ? defaultWorkingDirectory
        : join(globalStateManager.workingDir, defaultWorkingDirectory)
      : globalStateManager.workingDir;

  // Detect framework for parsing output
  const framework = config.framework || detectFramework(workingDir);

  // Parse command
  const commandParts = config.command.match(/(?:[^\s"]+|"[^"]*")+/g) || [config.command];
  const [command, ...args] = commandParts.map((part) => part.replace(/^"|"$/g, ''));

  // Determine port preference - from config, command, or framework default
  const commandPort = extractPortFromCommand(config.command);
  const preferredPort = config.port || commandPort || getDefaultPort(framework);
  // A port held on any loopback or wildcard address, or reserved by another Stacktape process, is skipped.
  const reservation = await reserveAvailablePort(preferredPort, { maxAttempts: PORT_SEARCH_RANGE });
  if (!reservation) {
    const state: DevServerState = {
      status: 'error',
      error: `No free port from ${preferredPort} to ${preferredPort + PORT_SEARCH_RANGE - 1}.`
    };
    callbacks?.onStateChange?.(state);
    return state;
  }
  portReservations.set(name, reservation);
  let targetPort = reservation.port;

  // Build environment with PORT for frameworks that support it
  // The dev server runs in the session's region, as the deployed server runs in its stack's region and a dev container
  // gets it (r2bf: a Next server on Windows called Cognito in the profile's default region). A value the frontend's
  // configuration sets wins.
  const region = globalStateManager.region;
  const env: Record<string, string> = {
    ...serialize(process.env),
    ...(region && { AWS_REGION: region, AWS_DEFAULT_REGION: region }),
    ...(config.environment || {}),
    FORCE_COLOR: '1'
  };
  for (const withheldName of config.withheldEnvNames ?? []) {
    if (!config.environment || !(withheldName in config.environment)) delete env[withheldName];
  }

  env.PORT = String(targetPort);
  // A host the configuration or the command chooses stays; otherwise servers that read `HOST` listen on IPv4 loopback.
  const userSetsHost = Boolean(config.environment?.HOST) || commandSetsHost(config.command, workingDir);
  if (!config.environment?.HOST) env.HOST = '127.0.0.1';

  /**
   * Errors quoted from the server's output go to the agent's status and MCP results. Output is masked as it arrives,
   * before an error trims it or picks lines from it, and the error again.
   */
  const maskOutput = createEnvironmentMasker(config.environment ?? {}, config.secretEnvNames);

  let currentState: DevServerState = { status: 'starting', port: targetPort };
  callbacks?.onStateChange?.(currentState);
  const fail = async (error: string) => {
    await releasePortReservation(name);
    currentState = { status: 'error', error };
    callbacks?.onStateChange?.(currentState);
    return currentState;
  };

  // A second `next dev` in the directory prints "Ready", serves for a second and then exits: refuse it before it starts
  // when another dev session of this project runs the same app.
  if (framework === 'next') {
    const holder = findOtherDevSessions().find(({ workloads }) => workloads?.includes(name));
    if (holder) return fail(describeNextDevServerHolder(holder, workingDir));
  }

  let routedTargetPort = targetPort;
  /** The loopback address the server listens on, which its URL's proxy connects to. */
  let routedHost: LoopbackHost = '127.0.0.1';
  let proxyRoute = await ensureNamedProxyRoute({ resourceName: name, targetPort: routedTargetPort });
  const takenPorts: number[] = [];
  /** One move per server process: its exit and its readiness check can both find the port taken. */
  const moves = new WeakMap<ChildProcess, Promise<DevServerState>>();

  /**
   * Another program receives the local connections to the server's port (`PORT_TAKEN_BY_OTHER_PROCESS`): the server
   * stops and starts again on the next free port, or fails once it moved `MAX_PORT_MOVES` times.
   */
  const moveToAnotherPort = (
    proc: ChildProcess,
    taken: { port: number; owners: Parameters<typeof describePortTaken>[0]['owners'] }
  ): Promise<DevServerState> => {
    const move = moves.get(proc) ?? restartOnAnotherPort(proc, taken);
    moves.set(proc, move);
    return move;
  };
  const restartOnAnotherPort = async (
    proc: ChildProcess,
    taken: { port: number; owners: Parameters<typeof describePortTaken>[0]['owners'] }
  ): Promise<DevServerState> => {
    stoppingDevServers.add(proc);
    await terminateDevServerProcess(proc).catch(() => {});
    if (runningDevServers.get(name) === proc) runningDevServers.delete(name);
    takenPorts.push(taken.port);
    const reason = describePortTaken({ ...taken, workload: name });
    if (takenPorts.length > MAX_PORT_MOVES) {
      return fail(`${reason} Ports ${takenPorts.join(', ')} were all taken; stop the program that holds them.`);
    }
    await releasePortReservation(name);
    const next = await reserveAvailablePort(taken.port + 1, { maxAttempts: PORT_SEARCH_RANGE, skip: takenPorts });
    if (!next) return fail(`${reason} No other free port was found.`);
    portReservations.set(name, next);
    targetPort = next.port;
    routedTargetPort = targetPort;
    routedHost = '127.0.0.1';
    env.PORT = String(targetPort);
    callbacks?.onOutput?.(`${reason} Dev mode moved ${name} to port ${targetPort}.`, 'warn');
    proxyRoute = await ensureNamedProxyRoute({ resourceName: name, targetPort });
    currentState = { status: 'starting', port: targetPort };
    callbacks?.onStateChange?.(currentState);
    return spawnDevServer();
  };

  const spawnDevServer = (): Promise<DevServerState> => {
    return new Promise((resolve) => {
      // Parser keeps per-process accumulated state (URL/compileTime across lines)
      // so create a fresh one for each spawn/retry attempt.
      const parseOutput = createFrameworkParser(framework);

      const patchedArgs = overrideCommandPortArgs(args, targetPort);
      const commandWithArgs = [command, ...patchedArgs];
      injectFrameworkFlags(commandWithArgs, targetPort, !userSetsHost);
      injectPackageScriptFlags({ commandWithArgs, port: targetPort, framework, addHost: !userSetsHost });
      injectNextHostname(commandWithArgs, framework, !userSetsHost);

      const [spawnCommandName, ...spawnArgs] = commandWithArgs;

      const proc = spawn(spawnCommandName, spawnArgs, {
        cwd: workingDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: true,
        // Keep terminal Ctrl+C from killing the shell before cleanup can discover its watchers.
        detached: process.platform !== 'win32',
        windowsHide: true
      });

      runningDevServers.set(name, proc);

      let resolved = false;
      const resolveOnce = (state: DevServerState) => {
        if (!resolved) {
          resolved = true;
          resolve(state);
        }
      };
      const setState = (state: DevServerState) => {
        currentState = state;
        callbacks?.onStateChange?.(currentState);
      };

      // A server is running once its port accepts connections, not when it prints "Ready": Next.js prints its URL
      // also when it refuses to start because another dev server runs in the directory.
      let serving = false;
      let exited = false;
      const recentLines: string[] = [];

      // A server error printed over many lines (a stack trace, a code frame) is one entry with its level, as for a
      // container; logged line by line at `info`, an agent filtering by level never saw a frontend's server fail.
      // A request that fails prints its cause first and then the access log line (` POST / 500 in 2536ms`); the line
      // alone says nothing about the cause, so it joins the cause printed just before it.
      let requestErrorAt = 0;
      const onEntry = (message: string, level: LogLevel) => {
        callbacks?.onOutput?.(message, level);
        if (!serving) return;
        if (level === 'error') {
          const lines = maskOutput(stripAnsi(message))
            .split('\n')
            .filter((line) => line.trim())
            .slice(0, SERVER_ERROR_LINES);
          const text = lines.join('\n').trimStart();
          const joinsCause =
            isAccessLogLine(text) &&
            currentState.requestError !== undefined &&
            !isAccessLogLine(currentState.requestError) &&
            Date.now() - requestErrorAt < REQUEST_CAUSE_WINDOW_MS;
          requestErrorAt = Date.now();
          setState({ ...currentState, requestError: joinsCause ? `${currentState.requestError}\n${text}` : text });
        } else if (isSuccessfulRequestLine(stripAnsi(message))) {
          clearRequestError();
        }
      };
      const clearRequestError = () => {
        if (currentState.requestError === undefined) return;
        setState({ ...currentState, requestError: undefined });
      };
      const outputGroupers = {
        stdout: createLogLineGrouper({ stream: 'stdout', onEntry }),
        stderr: createLogLineGrouper({
          stream: 'stderr',
          onEntry: (message, level) => {
            // A failed request the page's code logs is an error in the log, but the server itself still serves.
            if (level === 'warn' && isFrontendServerFailure(message)) {
              callbacks?.onOutput?.(message, 'error');
              return;
            }
            onEntry(message, level);
          }
        })
      };

      const processLine = (line: string) => {
        recentLines.push(maskOutput(stripAnsi(line)).trimEnd());
        if (recentLines.length > RECENT_OUTPUT_LINES) recentLines.shift();

        // Use framework-aware parser
        const parsed = parseOutput(line);
        // A compile or code update after a server error: the next request runs the new code.
        if (serving && (parsed.status === 'ready' || parsed.hmrUpdate)) clearRequestError();

        // Build new state from parsed output
        const newState = { ...currentState };
        if (parsed.status && (serving || parsed.status !== 'ready')) {
          newState.status = parsed.status;
        }
        if (parsed.url) newState.url = serving ? proxyRoute.url : parsed.url;
        if (parsed.port) newState.port = parsed.port;
        if (parsed.port && parsed.port !== routedTargetPort) {
          routedTargetPort = parsed.port;
          ensureNamedProxyRoute({ resourceName: name, targetPort: routedTargetPort, targetHost: routedHost })
            .then((updatedRoute) => {
              proxyRoute = updatedRoute;
            })
            .catch(() => {
              // Best effort - keep existing route
            });
        }
        if (parsed.compileTime) {
          newState.lastCompileTime = parsed.compileTime;
        }

        const stateChanged =
          newState.status !== currentState.status ||
          newState.url !== currentState.url ||
          newState.lastCompileTime !== currentState.lastCompileTime;

        if (!stateChanged) return;
        if (newState.status === 'ready') newState.url = proxyRoute.url;
        if (serving) setState(newState);
        // Before it serves, the URL and compile time wait in the state until the port accepts connections.
        else currentState = newState;
      };

      for (const stream of ['stdout', 'stderr'] as const) {
        proc[stream]?.on('data', (data) => {
          for (const line of data.toString().split('\n').filter(Boolean)) {
            outputGroupers[stream].push(line);
            processLine(line);
          }
        });
      }

      proc.on('error', (err) => {
        exited = true;
        setState({ status: 'error', error: err.message });
        runningDevServers.delete(name);
        removeNamedProxyRoute(name);
        resolveOnce(currentState);
      });

      proc.on('exit', (code, signal) => {
        exited = true;
        clearInterval(listenerWatch);
        outputGroupers.stdout.flush();
        outputGroupers.stderr.flush();
        const stoppedByDevMode = stoppingDevServers.has(proc);
        if (runningDevServers.get(name) === proc) runningDevServers.delete(name);
        removeNamedProxyRoute(name);
        // A server stopped to move to another port resolves with the restarted one.
        if (stoppedByDevMode) return moves.has(proc) ? undefined : resolveOnce(currentState);
        // A server that could not listen because another program took its port since it was chosen starts again on
        // another one; any other exit dev mode did not cause is an error, also after it was ready.
        const failExit = () => {
          setState({
            status: 'error',
            port: currentState.port,
            error: maskOutput(
              describeDevServerExit({
                code,
                signal,
                serving,
                lines: recentLines,
                framework,
                workingDir,
                logFile: getAgentLogFilePath() ?? undefined
              })
            )
          });
          resolveOnce(currentState);
        };
        if (serving || resolved) return failExit();
        const exitedPort = routedTargetPort;
        void findOtherListeners(exitedPort).then((owners) =>
          owners ? moveToAnotherPort(proc, { port: exitedPort, owners }).then(resolveOnce) : failExit()
        );
      });

      // Ready once the server dev mode started receives the connections to its port, not merely when the port accepts
      // them: another program can listen on its loopback addresses (r2bd2).
      const waitUntilServing = (timeoutMs: number) =>
        waitForOwnListener({ port: () => routedTargetPort, rootPid: proc.pid!, timeoutMs, shouldStop: () => exited });
      const markServing = async (host: LoopbackHost) => {
        routedHost = host;
        proxyRoute = await ensureNamedProxyRoute({
          resourceName: name,
          targetPort: routedTargetPort,
          targetHost: host
        });
        if (exited) return;
        serving = true;
        setState({
          ...currentState,
          status: 'ready',
          port: routedTargetPort,
          url: proxyRoute.url,
          listener: { host, port: routedTargetPort },
          error: undefined
        });
        resolveOnce(currentState);
        watchListener();
      };

      // A process that runs is not a server that serves: one can close its listener and stay alive. Its port is checked
      // while it serves; two refused checks in a row make it an error, and an accepted one makes it ready again.
      let listenerLost = false;
      let refusedChecks = 0;
      let checking = false;
      let listenerWatch: ReturnType<typeof setInterval> | undefined;
      const watchListener = () => {
        if (listenerWatch || exited) return;
        const checkListener = async () => {
          if (checking) return;
          if (exited) {
            clearInterval(listenerWatch);
            return;
          }
          checking = true;
          try {
            const port = routedTargetPort;
            const accepted = await acceptsTcpConnection({ port, host: routedHost });
            if (exited) return;
            if (accepted) {
              refusedChecks = 0;
              if (listenerLost) {
                // Another program may have taken the port meanwhile: ready again only once the server itself has it.
                const regained = await waitUntilServing(LISTENER_REGAIN_CHECK_MS);
                if (exited || regained.result !== 'ready') return;
                listenerLost = false;
                setState({
                  ...currentState,
                  status: 'ready',
                  url: proxyRoute.url,
                  listener: { host: regained.host, port },
                  error: undefined
                });
              }
            } else if (++refusedChecks >= 2 && !listenerLost) {
              listenerLost = true;
              setState({
                ...currentState,
                listener: undefined,
                status: 'error',
                error: `The dev server process still runs, but nothing accepts connections on port ${port} anymore. Rebuild the workload to restart it.`
              });
            }
          } finally {
            checking = false;
          }
        };
        // A check that fails unexpectedly is retried on the next tick instead of ending dev mode as an unhandled rejection.
        listenerWatch = setInterval(() => {
          checkListener().catch(() => {});
        }, config.listenerCheckIntervalMs ?? LISTENER_CHECK_INTERVAL_MS);
        listenerWatch.unref?.();
      };
      void waitUntilServing(DEV_SERVER_SERVE_TIMEOUT_MS).then((outcome) => {
        if (outcome.result === 'ready') return markServing(outcome.host);
        if (outcome.result === 'taken') return moveToAnotherPort(proc, outcome).then(resolveOnce);
        if (outcome.result !== 'timeout') return;
        setState({
          ...currentState,
          status: 'error',
          error: `The dev server runs, but nothing accepted connections on port ${routedTargetPort} within ${
            DEV_SERVER_SERVE_TIMEOUT_MS / 1000
          } s. Dev mode keeps checking and marks it running once it serves.`
        });
        resolveOnce(currentState);
        void waitUntilServing(Number.POSITIVE_INFINITY).then((late) => {
          if (late.result === 'ready') return markServing(late.host);
          if (late.result === 'taken')
            setState({ ...currentState, error: describePortTaken({ ...late, workload: name }) });
        });
      });
    });
  };

  return spawnDevServer();
};

/** Enough output to keep a package manager's error above the stack trace it prints after it. */
const RECENT_OUTPUT_LINES = 200;
/** Lines of a server error entry that the workload's error quotes; the whole entry is in the log. */
const SERVER_ERROR_LINES = 3;
/** How soon after its cause a failed request's access log line arrives; Next.js printed both within 1 ms. */
const REQUEST_CAUSE_WINDOW_MS = 2000;
/** Lines of a dev server's last output that its error quotes. */
const EXIT_REASON_LINES = 8;
/** Stack frames quoted below the error line they belong to. */
const EXIT_REASON_FRAMES = 2;

const STACK_FRAME = /^\s*at\s/;
/**
 * An error a package manager prints with its code: pnpm `ERR_PNPM_*`, npm `npm error code` (`npm ERR! code` before
 * npm 9) and Yarn Berry's `YN0001`-style lines that report an error. It names the cause, and the lines after it usually
 * say how to fix it, such as pnpm's "Run pnpm approve-builds".
 */
const PACKAGE_MANAGER_ERROR = /\bERR_PNPM_[A-Z0-9_]+|^npm (?:error|ERR!) code\b|\bYN\d{4}:.*\b(?:error|failed)\b/i;

/**
 * The lines of a dev server's last output that explain its exit. A package manager's error code and the instruction
 * after it come first: its stack trace follows them and pushed them out of a plain tail. Otherwise the last error line
 * stays above at most a few of the stack frames that follow it.
 */
export const selectDevServerExitOutput = (lines: string[]): string[] => {
  const output = lines.map((line) => line.trimEnd()).filter((line) => line.trim());
  const errorIndex = output.findLastIndex((line) => PACKAGE_MANAGER_ERROR.test(line));
  if (errorIndex !== -1) {
    const block = [output[errorIndex]];
    for (const line of output.slice(errorIndex + 1)) {
      if (STACK_FRAME.test(line) || block.length === EXIT_REASON_LINES) break;
      block.push(line);
    }
    return block;
  }
  const tail = output.slice(-EXIT_REASON_LINES * 4);
  const selected: string[] = [];
  let frames = 0;
  for (const line of tail) {
    if (!STACK_FRAME.test(line)) {
      frames = 0;
      selected.push(line);
    } else if (frames++ < EXIT_REASON_FRAMES) {
      selected.push(line);
    }
  }
  return selected.slice(-EXIT_REASON_LINES);
};

/**
 * Why a dev server exited, from its last output. Next.js 16 runs one dev server per app directory: when another dev
 * session of this project runs it there, the error names that session.
 */
type OtherDevSession = { stage: string; port: number; pid: number; workloads?: string[]; sessionId?: string };

/**
 * Next.js runs one dev server per app directory (16 holds a lock, older versions share `.next`). Called through MCP, the
 * way to stop the holder is the `stacktape_dev` tool, not the CLI.
 */
const describeNextDevServerHolder = (
  other: OtherDevSession | undefined,
  workingDir: string,
  mcp = isMcpInvocation()
) => {
  const holder = other
    ? `the dev session of stage ${other.stage} (${other.port ? `agent port ${other.port}, ` : ''}process ${other.pid}) runs it`
    : 'another process runs it';
  const stop =
    mcp && other?.sessionId
      ? `Stop that session (stacktape_dev with action=stop and args.devSessionId=${other.sessionId})`
      : other?.port
        ? `Stop that session (\`stacktape dev stop --agent-port ${other.port}\`)`
        : `Stop ${other ? 'that session' : 'the other one'}`;
  return `Next.js runs one dev server per app directory, and ${holder} in ${workingDir}. ${stop}, or run this stage from another Git worktree.`;
};

/**
 * Why a dev server exited, from its last output. When Next.js refuses to start because another dev server runs in its
 * directory, the error names the dev session of this project that runs it.
 */
export const describeDevServerExit = ({
  code,
  signal,
  serving,
  lines,
  framework,
  workingDir,
  logFile,
  findOtherSessions = findOtherDevSessions
}: {
  code: number | null;
  signal: NodeJS.Signals | null;
  serving: boolean;
  lines: string[];
  framework: FrameworkType;
  workingDir: string;
  /** The log the dev server's whole output went to. */
  logFile?: string;
  findOtherSessions?: () => OtherDevSession[];
}): string => {
  const how = signal ? `was stopped by ${signal}` : `exited with code ${code}`;
  const when = serving ? ' after it was ready' : '';
  if (framework === 'next' && lines.some((line) => /another next dev server is already running/i.test(line))) {
    return describeNextDevServerHolder(findOtherSessions()[0], workingDir);
  }
  const output = selectDevServerExitOutput(lines);
  const logs = logFile ? `\nIts whole output is in ${logFile}.` : '';
  return `The dev server ${how}${when}.${output.length ? ` Its output:\n${output.join('\n')}` : ''}${logs}`;
};

/**
 * Register cleanup hook for dev servers.
 * Must be called explicitly when dev command starts.
 */
export const registerDevServerCleanupHook = createCleanupHook('dev-server', async () => {
  const names = new Set([...runningDevServers.keys(), ...portReservations.keys()]);
  await Promise.all([...names].map((name) => stopDevServer(name)));
});
