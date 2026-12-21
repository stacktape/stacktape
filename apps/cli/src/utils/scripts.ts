import type { Activity } from '@application-services/operation-manager';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { globalStateManager } from '@application-services/global-state-manager';
import { stpErrors } from '@errors';
import { checkExecutableInPath } from '@utils/bin-executable';
import { exec, type ChildStdioMode, type EnvValue } from '@utils/exec';
import type { StdTransformer } from '@utils/streams';
import { getFileExtension } from '@utils/fs-utils';
import { ExpectedError } from './errors';
import { getPythonExecutable } from './file-loaders';
import { SCRIPT_FILE_RUNNER_ARGUMENT } from './script-file-runner';
import type { EnvironmentVar } from '@stacktape/config/shared';

export const getScriptEnv = ({
  userDefinedEnv = [],
  connectToEnv = [],
  assumedRoleAWSEnvVars = [],
  errorData,
  command,
  fullHookTrigger,
  hookType,
  region
}: {
  /**
   * The command's AWS region. A local script runs in it, as a deployed workload runs in its stack's region: without it,
   * an SDK in the script fell back to the shell's or the profile's default region. Values in `userDefinedEnv` win.
   */
  region?: string;
  errorData?: Record<string, unknown>;
  userDefinedEnv?: EnvironmentVar[];
  connectToEnv?: EnvironmentVar[];
  assumedRoleAWSEnvVars?: EnvironmentVar[];
  command: string;
  hookType?: HookType;
  fullHookTrigger?: string;
}) => {
  const finalEnv = {
    ...(region && { AWS_REGION: region, AWS_DEFAULT_REGION: region }),
    ...(hookType && {
      STP_HOOK_TYPE: hookType,
      STP_HOOK_TRIGGER: fullHookTrigger,
      STP_COMMAND: command
    }),
    // A script on a bastion gets only this environment. A Stacktape command it runs on a stack this command holds must
    // fail instead of waiting for this command forever (see `STACK_LOCK_HOLDERS_ENV`).
    ...(process.env.STP_STACK_LOCK_HOLDERS && { STP_STACK_LOCK_HOLDERS: process.env.STP_STACK_LOCK_HOLDERS }),
    ...(errorData && { STP_ERROR: JSON.stringify(errorData) }),
    ...Object.fromEntries(
      [...userDefinedEnv, ...connectToEnv, ...assumedRoleAWSEnvVars].map((variable) => [variable.name, variable.value])
    )
  };

  // remove all env variables with non-standardized name
  Object.keys(finalEnv).forEach((envName) => {
    if (!/^[a-z_]\w*$/i.test(envName)) {
      delete finalEnv[envName];
    }
  });

  return finalEnv;
};

export type HookType = 'before' | 'after' | 'onError';
export type ScriptFn = {
  errorData?: Record<string, unknown>;
  hookType?: HookType;
  /** The script's activity, when the caller declared it ahead (a hook); the script begins and ends it. */
  activity?: Activity;
};

export const executeCommandHook = ({
  command,
  safeCommandDescription,
  env,
  cwd,
  stdioMode,
  onOutputLine,
  timeoutMs
}: {
  command: string;
  /** How errors name the command when its resolved text can hold a secret. */
  safeCommandDescription?: string;
  env: Record<string, EnvValue>;
  cwd: string;
  stdioMode: ChildStdioMode;
  onOutputLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  /** Stops the command after this long. */
  timeoutMs?: number;
}) => {
  // When using onOutputLine callback, don't use prefix transformer
  // When piping directly to stdout (no callback), use prefix for visual hierarchy
  const usePrefix = stdioMode === 'capture' && !onOutputLine;
  return exec(command, [], {
    cwd,
    env,
    safeCommandDescription,
    // maybe use powershell.exe for windows? Originally cmd.exe was used so it could be a breaking change
    rawOptions: { shell: process.platform === 'win32' ? undefined : '/bin/bash', timeout: timeoutMs },
    stdioMode,
    disableStderr: stdioMode === 'ignore',
    disableStdout: stdioMode === 'ignore',
    transformStderrLine: usePrefix ? getStdioPrefixTransformer('  └ ') : undefined,
    transformStdoutLine: usePrefix ? getStdioPrefixTransformer('  └ ') : undefined,
    onOutputLine: onOutputLine ? (line, stream) => onOutputLine(line, stream) : undefined
  }).then((execResult) => {
    if (execResult.failed) {
      throw new Error(execResult.stderr);
    }
  });
};

export const executeScriptHook = ({
  filePath,
  cwd,
  env,
  stdioMode,
  onOutputLine,
  timeoutMs
}: {
  filePath: string;
  cwd: string;
  env: Record<string, EnvValue>;
  stdioMode: ChildStdioMode;
  onOutputLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  /** Stops the script after this long. */
  timeoutMs?: number;
}) => {
  // When using onOutputLine callback, don't use prefix transformer
  const usePrefix = stdioMode === 'capture' && !onOutputLine;
  return execScriptInNewProcess({
    absoluteScriptPath: join(globalStateManager.workingDir, filePath),
    scriptCwd: cwd,
    env,
    stdioMode,
    transformStderrLine: usePrefix ? getStdioPrefixTransformer('  └ ') : undefined,
    transformStdoutLine: usePrefix ? getStdioPrefixTransformer('  └ ') : undefined,
    onOutputLine,
    timeoutMs
  });
};

/**
 * How a `.js` or `.ts` script starts: with the customer's own `bun` when it is on `PATH`, otherwise with the runtime this
 * CLI runs on. Run from source that runtime is Bun. A released executable has no Bun command line, so it runs the script
 * itself (`script-file-runner.ts`).
 */
const getJsScriptCommand = (absoluteScriptPath: string): { command: string; args: string[] } => {
  const bun = checkExecutableInPath('bun');
  if (bun) {
    return { command: bun, args: ['run', absoluteScriptPath] };
  }
  if (/[\\/]bun(\.exe)?$/i.test(process.execPath)) {
    return { command: process.execPath, args: ['run', absoluteScriptPath] };
  }
  return { command: process.execPath, args: [SCRIPT_FILE_RUNNER_ARGUMENT, absoluteScriptPath] };
};

const execScriptInNewProcess = async ({
  absoluteScriptPath,
  scriptCwd,
  env,
  stdioMode,
  transformStderrLine,
  transformStdoutLine,
  onOutputLine,
  timeoutMs
}: {
  absoluteScriptPath: string;
  scriptCwd: string;
  env?: Record<string, EnvValue>;
  stdioMode: ChildStdioMode;
  transformStderrLine?: StdTransformer;
  transformStdoutLine?: StdTransformer;
  onOutputLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  timeoutMs?: number;
}) => {
  const ext = getFileExtension(absoluteScriptPath);
  const stdioOpts = {
    rawOptions: { timeout: timeoutMs },
    stdioMode,
    disableStderr: stdioMode === 'ignore',
    disableStdout: stdioMode === 'ignore'
  };
  const outputCallback = onOutputLine
    ? { onOutputLine: (line: string, stream: 'stdout' | 'stderr') => onOutputLine(line, stream) }
    : {};
  if (!existsSync(absoluteScriptPath)) {
    throw stpErrors.e18({ absoluteScriptPath });
  }
  switch (ext) {
    case 'js':
    case 'ts': {
      const { command, args } = getJsScriptCommand(absoluteScriptPath);
      await exec(command, args, {
        env,
        ...stdioOpts,
        ...outputCallback,
        cwd: scriptCwd,
        transformStderrLine,
        transformStdoutLine
      });
      break;
    }
    case 'py': {
      await exec(getPythonExecutable(), [absoluteScriptPath], {
        env,
        ...stdioOpts,
        ...outputCallback,
        cwd: scriptCwd,
        transformStderrLine,
        transformStdoutLine
      });
      break;
    }
    default: {
      throw new ExpectedError(
        'SCRIPT',
        `Failed to execute script at ${absoluteScriptPath}. Executing script files with extension ${ext} is not supported.`
      );
    }
  }
};

const getStdioPrefixTransformer = (prefix: string) => (line: string) => {
  return `${prefix} ${line}`;
};
