import { tuiManager } from '@application-services/tui-manager';
import { ApiKeyProtectedClient, type ApiKeyRequestExecutor } from '@stacktape-api/api-key-protected';
import { API_KEY_SCOPE_REFUSAL_REASON } from '@stacktape/console-api/api-key-scopes';
import { STACKTAPE_APP_NAME_REFUSAL_REASON } from '@stacktape/console-api/api-key';
import { TRPCClientError } from '@trpc/client';
import { CliError } from '@utils/errors';
import { timeAsync } from '@utils/timings';
import { IS_DEV } from '../../config/random';

const LOGIN_HINT = 'Run `stacktape login` to authenticate with a new API key.';

export const translateStacktapeApiError = ({ error, hasApiKey }: { error: unknown; hasApiKey: boolean }): CliError => {
  if (error instanceof CliError) {
    return error;
  }

  const errorCode = error instanceof TRPCClientError ? error.data?.code : undefined;
  const errorReason: unknown = error instanceof TRPCClientError ? error.data?.reason : undefined;
  const errorMessage = error instanceof Error && error.message ? error.message : 'Unknown error';
  const normalizedMessage = errorMessage.toLowerCase();

  // A name chosen in `customDomains` that the Console refuses is a configuration problem, explained by the Console.
  if (errorReason === STACKTAPE_APP_NAME_REFUSAL_REASON) {
    const problem: unknown = error instanceof TRPCClientError ? error.data?.problem : undefined;
    return new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'STACKTAPE_APP_NAME_REFUSED',
      message: errorMessage,
      hints:
        problem === 'TAKEN_IN_ORGANIZATION'
          ? [
              'If you deploy this configuration to more than one stage, give each stage its own name, such as `myshop-<stage>.stacktape-app.com`.'
            ]
          : problem === 'TAKEN' || problem === 'RESERVED' || problem === 'BLOCKED'
            ? ['Change the name in customDomains and deploy again.']
            : [],
      cause: error
    });
  }
  if (errorCode === 'UNAUTHORIZED' && normalizedMessage.includes('revoked')) {
    return new CliError({
      category: 'API_KEY',
      code: 'STACKTAPE_API_KEY_REVOKED',
      message: 'API key has been revoked.',
      hints: LOGIN_HINT,
      cause: error
    });
  }
  if (errorCode === 'UNAUTHORIZED' && normalizedMessage.includes('expired')) {
    return new CliError({
      category: 'API_KEY',
      code: 'STACKTAPE_API_KEY_EXPIRED',
      message: 'API key has expired.',
      hints: LOGIN_HINT,
      cause: error
    });
  }
  if (errorCode === 'UNAUTHORIZED') {
    return new CliError({
      category: 'API_KEY',
      code: hasApiKey ? 'STACKTAPE_API_KEY_INVALID' : 'STACKTAPE_API_KEY_MISSING',
      message: hasApiKey ? 'Invalid API key.' : 'No Stacktape API key was specified.',
      hints: LOGIN_HINT,
      cause: error
    });
  }
  // A key with scopes was refused outside them; the message names the area, and the role is not what to check.
  if (errorCode === 'FORBIDDEN' && errorReason === API_KEY_SCOPE_REFUSAL_REASON) {
    return new CliError({
      category: 'API_SERVER',
      code: 'STACKTAPE_API_KEY_SCOPE_DENIED',
      message: `Permission denied: ${errorMessage}`,
      hints: "A key's scopes are set when it is created. Use a key with the access this command needs.",
      cause: error
    });
  }
  if (errorCode === 'FORBIDDEN') {
    return new CliError({
      category: 'API_SERVER',
      code: 'STACKTAPE_API_PERMISSION_DENIED',
      message: `Permission denied: ${errorMessage}`,
      hints: 'Check your role with `stacktape whoami`.',
      cause: error
    });
  }

  return new CliError({
    category: 'API_SERVER',
    code: 'STACKTAPE_API_REQUEST_FAILED',
    message: errorMessage,
    cause: error
  });
};

export class StacktapeTrpcApiManager {
  readonly apiClient: ApiKeyProtectedClient;
  #hasApiKey = false;

  constructor() {
    const executeRequest: ApiKeyRequestExecutor = async (procedure, request) => {
      const start = Date.now();
      tuiManager.debug(`TRPC ${procedure}: start.`);
      try {
        return await timeAsync('console:request', request, { procedure });
      } catch (error) {
        if (IS_DEV) {
          tuiManager.warn(`Stacktape API request failed:\n${error}`);
        }
        throw translateStacktapeApiError({ error, hasApiKey: this.#hasApiKey });
      } finally {
        tuiManager.debug(`TRPC ${procedure}: ${Date.now() - start}ms.`);
      }
    };
    this.apiClient = new ApiKeyProtectedClient({ executeRequest });
  }

  /**
   * Without an API key the client stays uninitialized, so a request made in account-free mode fails in the CLI instead
   * of reaching the Stacktape API.
   */
  init = async ({ apiKey }: { apiKey: string | undefined }) => {
    this.#hasApiKey = Boolean(apiKey);
    if (!apiKey) return;
    await this.apiClient.init({ apiKey });
  };
}

export const stacktapeTrpcApiManager = new StacktapeTrpcApiManager();
