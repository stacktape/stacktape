import { closeSync, readSync } from 'node:fs';
import { CliError } from '@utils/errors';
import { isRecord } from '@utils/misc';

let environmentApiKey: string | undefined;

/**
 * Remembers the key this invocation took from its environment (`STACKTAPE_API_KEY`, a runner descriptor or a GitHub
 * Actions exchange), so the CLI processes it starts itself can authenticate the same way. A stored login is not
 * remembered: those children read it themselves.
 */
export const rememberEnvironmentApiKey = (apiKey: string | undefined) => {
  environmentApiKey = apiKey || undefined;
};

/**
 * The environment a child CLI process (the dev agent daemon, an MCP or init run) needs to authenticate as this one.
 * `consumeRunnerCredentials` removed the key from `process.env` so project code never inherits it; the child consumes
 * it again the same way. The key travels only in the child's environment, never in its arguments or a file.
 */
export const childCliCredentialEnvironment = (): Record<string, string> =>
  environmentApiKey === undefined ? {} : { STACKTAPE_API_KEY: environmentApiKey };

/**
 * A run that ignores this machine's Stacktape API key, set by the init wizard for a person who is signed in while the
 * AWS account they deploy to is not connected to their organization. The run works as without an account, on local AWS
 * credentials, so signing up never changes a deploy. The IDs only say whom its telemetry belongs to.
 */
export type AccountFreeRun = { userId?: string; organizationId?: string };

const ACCOUNT_FREE_RUN_ENV = 'STP_ACCOUNT_FREE_RUN';

/**
 * The account-free run this process is, if it is one. Left in the environment: a CLI that a hook of this run starts is
 * part of the same run.
 */
export const readAccountFreeRun = (environment: NodeJS.ProcessEnv = process.env): AccountFreeRun | undefined => {
  const value = environment[ACCOUNT_FREE_RUN_ENV];
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    const { userId, organizationId } = isRecord(parsed) ? parsed : {};
    return {
      ...(typeof userId === 'string' && userId !== '' ? { userId } : {}),
      ...(typeof organizationId === 'string' && organizationId !== '' ? { organizationId } : {})
    };
  } catch {
    // Still account-free: whatever set the variable asked for that.
    return {};
  }
};

/** The credentials of a child CLI process: as this one, or none at all for an account-free run. */
export const childCliAccountEnvironment = (accountFreeRun: AccountFreeRun | undefined): Record<string, string> =>
  accountFreeRun === undefined
    ? childCliCredentialEnvironment()
    : { [ACCOUNT_FREE_RUN_ENV]: JSON.stringify(accountFreeRun) };

/** Consume credentials before project code runs. No key or descriptor is inherited by CLI children. */
export const consumeRunnerCredentials = () => {
  const descriptor = process.env.STACKTAPE_API_KEY_FD;
  const environmentKey = process.env.STACKTAPE_API_KEY;
  const githubActionsToken = process.env.STACKTAPE_GITHUB_ACTIONS_TOKEN;
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('STACKTAPE_API_KEY') || name === 'STACKTAPE_GITHUB_ACTIONS_TOKEN') delete process.env[name];
  }
  if (descriptor === undefined) return { apiKey: environmentKey, githubActionsToken };
  if (!/^(?:[3-9]|[1-9][0-9]{1,2})$/.test(descriptor)) {
    throw new CliError({
      category: 'API_KEY',
      code: 'INVALID_RUNNER_CREDENTIAL',
      message: 'Invalid runner credential descriptor.'
    });
  }
  const fd = Number(descriptor);
  const buffer = Buffer.alloc(1025);
  let length = 0;
  try {
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    const apiKey = buffer.subarray(0, length).toString('utf8').trim();
    if (!apiKey || length === buffer.length || /\s/.test(apiKey)) throw new Error('Invalid credential format');
    return { apiKey, githubActionsToken: undefined };
  } catch {
    throw new CliError({
      category: 'API_KEY',
      code: 'INVALID_RUNNER_CREDENTIAL',
      message: 'Could not read the runner credential.'
    });
  } finally {
    buffer.fill(0);
    try {
      closeSync(fd);
    } catch {
      /* A missing descriptor has already produced an actionable error. */
    }
  }
};
