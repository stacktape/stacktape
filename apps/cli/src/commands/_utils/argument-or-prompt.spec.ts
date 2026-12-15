import { describe, expect, test } from 'bun:test';
import { GlobalStateManager } from '@application-services/global-state-manager';
import { resolveInfoStackTarget } from '../info-stack';
import { argumentOrPrompt } from './argument-or-prompt';

describe('an argument a command can also ask for', () => {
  const resolve = (value: string | undefined, canAsk: boolean, answer = 'typed') => {
    const asked: string[] = [];
    const result = argumentOrPrompt({
      argName: 'secretName',
      value,
      ask: async () => {
        asked.push('asked');
        return answer;
      },
      canAsk: () => canAsk
    });
    return { asked, result };
  };

  // `stacktape secret delete my-secret` in a terminal asked for the name it was given.
  test('is never asked for when it was given, in a terminal or not', async () => {
    for (const canAsk of [true, false]) {
      const { asked, result } = resolve('my-secret', canAsk);
      expect(await result).toBe('my-secret');
      expect(asked).toEqual([]);
    }
  });

  test('is asked for only in a terminal, and named when it is missing', async () => {
    expect(await resolve(undefined, true).result).toBe('typed');
    const missing = { code: 'CLI_ARGUMENT_REQUIRED', message: 'Missing required flag `--secret-name`.' };
    expect(await resolve(undefined, false).result.catch((error: unknown) => error)).toMatchObject(missing);
    expect(await resolve(undefined, true, ' ').result.catch((error: unknown) => error)).toMatchObject(missing);
  });
});

describe('the AWS account of an organization with several', () => {
  const manager = (args: Record<string, unknown>, savedAccount?: string) => {
    const state = new GlobalStateManager();
    state.rawCommands = ['deploy'];
    state.rawArgs = args as never;
    state.persistedState = { cliArgsDefaults: { awsAccount: savedAccount } } as never;
    state.organizationData = { id: 'org-1', name: 'acme' } as never;
    state.connectedAwsAccounts = [
      { name: 'production', awsAccountId: '111111111111' },
      { name: 'staging', awsAccountId: '222222222222' }
    ] as never;
    return state;
  };

  // A deploy asked for the account, and failed in CI, although `stacktape defaults set` had saved one.
  test('is chosen by the flag, then by the saved default', () => {
    expect(manager({}).hasChosenAwsAccount).toBe(false);
    expect(manager({}, 'staging').hasChosenAwsAccount).toBe(true);
    expect(manager({}, 'staging').targetAwsAccount.name).toBe('staging');
    expect(manager({ awsAccount: 'production' }, 'staging').targetAwsAccount.name).toBe('production');
  });
});

// `info stack` accepted a saved region and then sent none. A default that was never set is stored as `null`.
test('`info stack` uses the saved defaults, and leaves out the ones never set', () => {
  const state = { region: 'eu-west-1', stage: 'prod' } as const;
  expect(
    resolveInfoStackTarget({
      ...state,
      args: {},
      persistedState: { cliArgsDefaults: { projectName: 'shop', awsAccount: 'staging' } } as never
    })
  ).toEqual({ stackName: 'shop-prod', region: 'eu-west-1', awsAccountName: 'staging' });
  expect(
    resolveInfoStackTarget({
      ...state,
      args: { projectName: 'shop' },
      persistedState: { cliArgsDefaults: { projectName: null, awsAccount: null } } as never
    })
  ).toEqual({ stackName: 'shop-prod', region: 'eu-west-1', awsAccountName: undefined });
});
