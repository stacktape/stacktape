import { describe, expect, test } from 'bun:test';
import {
  emptySpendData,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop
} from '@helper-lambdas/spendStop/contract';
import type { LeverClients } from '@helper-lambdas/spendStop/levers';
import { testPrices } from '@helper-lambdas/stageCheck/checks/spend/spend.fixture';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { reasonToEndStop, reconcileSpendProtection } from './reconciler';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;

const stop = (overrides: Partial<SpendStop> = {}): SpendStop => ({
  stopId: 'worker.lambda.202612011100.disable-trigger',
  eventId: 'worker.lambda.202612011100',
  resourceName: 'worker',
  meter: 'lambda',
  lever: 'disable-trigger',
  state: 'active',
  automatic: true,
  proposedAt: new Date(NOW - HOUR).toISOString(),
  startedAt: new Date(NOW - HOUR).toISOString(),
  expiresAt: new Date(NOW + 5 * HOUR).toISOString(),
  estimatedUsdPerHour: 12,
  heldBack: null,
  projectedUsdNotSpent: null,
  before: {
    lever: 'disable-trigger',
    mappings: [{ uuid: 'uuid-1', logicalId: 'WorkerEvent0EventSourceMapping', state: 'Enabled' }]
  },
  approvedAt: null,
  endedAt: null,
  endedBy: null,
  note: null,
  ...overrides
});

const settings = ({
  nonProduction = true,
  stopOption
}: { nonProduction?: boolean; stopOption?: SpendProtectionSettings['stop'] } = {}) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: nonProduction
      ? { type: 'non-production', source: 'name', positivelyNonProduction: true }
      : { type: 'production', source: 'explicit', positivelyNonProduction: false },
    alertChannels: [],
    features: {
      'spend-stop': {
        alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
        ...(stopOption ? { stop: stopOption } : {}),
        subjects: [],
        discover: [],
        prices: testPrices
      }
    }
  });

describe('which stops a deploy ends', () => {
  test.each([
    ['keeps a stop the new settings still allow', {}, undefined],
    ['ends every stop when the feature is turned off', { removingFeature: true }, 'feature-off'],
    ['ends an expired stop', { stop: stop({ expiresAt: new Date(NOW - 1).toISOString() }) }, 'expiry'],
    [
      'ends a stop taken without a person when the stage becomes production',
      { newSettings: settings({ nonProduction: false }) },
      'stage-type'
    ],
    [
      'keeps an approved stop on a production stage',
      { newSettings: settings({ nonProduction: false }), stop: stop({ approvedAt: new Date(NOW).toISOString() }) },
      undefined
    ],
    ['ends every stop with `stop: never`', { newSettings: settings({ stopOption: 'never' }) }, 'deploy'],
    ['keeps a stop through a rollback, whose settings it cannot read', { newSettings: undefined }, undefined]
  ] as const)('%s', (_title, overrides, endedBy) => {
    const input = {
      stop: stop(),
      removingFeature: false,
      newSettings: settings(),
      now: NOW,
      halfDone: false,
      ...overrides
    };
    expect(reasonToEndStop(input as Parameters<typeof reasonToEndStop>[0])?.endedBy).toBe(endedBy);
  });
});

describe('the reconcile before an operation', () => {
  const run = async ({
    stops,
    operation = 'deploy',
    removingFeature = false,
    newSettings = settings(),
    operationInState
  }: {
    stops: SpendStop[];
    operation?: 'deploy' | 'rollback' | 'delete';
    removingFeature?: boolean;
    newSettings?: ReturnType<typeof settings>;
    operationInState?: FeatureState['operation'];
  }) => {
    let state: FeatureState = {
      phase: 'stopped',
      data: { ...emptySpendData(), stops } as unknown as Record<string, unknown>,
      ...(operationInState ? { operation: operationInState } : {})
    };
    const enabled: string[] = [];
    const lambda = {
      send: async (command: { constructor: { name: string }; input: Record<string, any> }) => {
        if (command.constructor.name === 'GetEventSourceMappingCommand') return { State: 'Disabled' };
        if (command.constructor.name === 'UpdateEventSourceMappingCommand') enabled.push(command.input.UUID);
        return {};
      }
    };
    const info: string[] = [];
    await reconcileSpendProtection(
      {
        operation,
        removingFeature,
        stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '1' },
        settings: settings(),
        state,
        updateState: async (update) => {
          state = update(state) ?? state;
        },
        info: (message) => info.push(message),
        signal: new AbortController().signal,
        deadline: NOW + 60_000,
        stateWasReset: false
      },
      { clients: () => ({ lambda }) as unknown as LeverClients, newSettings, now: NOW }
    );
    return { state, data: state.data as unknown as SpendData, enabled, info };
  };

  test('says what is stopped, keeps it, and records the deploy', async () => {
    const { data, enabled, info, state } = await run({ stops: [stop()] });
    expect(enabled).toEqual([]);
    expect(data.stops[0]!.state).toBe('active');
    expect(info[0]).toContain('Spend protection stopped worker at 2026-12-01 11:00 UTC');
    expect(info[0]).toContain('The deploy keeps the stop unless it changes worker itself.');
    expect(info[0]).toContain('`stacktape spend undo worker.lambda.202612011100.disable-trigger --stage staging`');
    expect(data.deploys[0]).toEqual({ at: new Date(NOW).toISOString(), operation: 'deploy' });
    expect(state.phase).toBe('stopped');
  });

  test('restores exactly what was there when the feature is turned off', async () => {
    const { data, enabled, state } = await run({ stops: [stop()], removingFeature: true });
    expect(enabled).toEqual(['uuid-1']);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'feature-off' });
    expect(state.phase).toBe('watching');
  });

  test('a delete changes nothing in AWS: the resources go with their stop', async () => {
    const { enabled } = await run({ stops: [stop()], operation: 'delete', removingFeature: true });
    expect(enabled).toEqual([]);
  });

  test('a run that died half-way through a stop is undone and its operation cleared', async () => {
    const halfDone = stop({ state: 'proposed', startedAt: null });
    const { data, enabled, state } = await run({
      stops: [halfDone],
      operationInState: {
        id: `stop-${halfDone.stopId}`,
        kind: 'stop',
        startedAt: new Date(NOW - 60_000).toISOString(),
        dueBy: new Date(NOW + 60_000).toISOString()
      }
    });
    expect(enabled).toEqual(['uuid-1']);
    expect(data.stops[0]!.state).toBe('released');
    expect(state.operation).toBeUndefined();
  });
});
