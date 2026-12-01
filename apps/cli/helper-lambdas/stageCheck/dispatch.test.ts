import { describe, expect, test } from 'bun:test';
import type { AlarmNotificationEventRuleInput } from '@domain-services/config-manager/resolved-types/alarms';
import type { StageCheckEvent, StacktapeFeature } from '../stage-runtime/contracts';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../stage-runtime/stage-state';
import { exampleCheck } from './checks/example';
import { MAX_DELIVERY_AGE_MS, runTick, TICK_BUDGET_MS } from './dispatch';
import { type FailedRun, decideAlert } from './failure-alerts';
import type { StageCheck } from './types';

const NOW = Date.parse('2026-12-01T10:05:03Z');
const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [{ type: 'console-channel', properties: { channelName: 'ops' } }],
  features: { example: { targetFunctionArn: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-staging-api' } }
});
const environment = { stackId: 'stack-id-1', settingsRevision: settings.revision, region: 'eu-west-1' };
const event = (overrides: Partial<StageCheckEvent['stacktapeStageCheck']> = {}): StageCheckEvent => ({
  stacktapeStageCheck: {
    stackId: environment.stackId,
    settingsRevision: settings.revision,
    time: '2026-12-01T10:05:00Z',
    ...overrides
  }
});

const harness = ({
  features = {},
  failedRuns = {},
  now = () => NOW
}: {
  features?: StageStateRecord['features'];
  failedRuns?: { [feature in StacktapeFeature]?: FailedRun[] };
  now?: () => number;
} = {}) => {
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation: 3, features }),
    runtime: true
  });
  const started: { feature: StacktapeFeature; runId: string; action: string }[] = [];
  const alerts: AlarmNotificationEventRuleInput[] = [];
  const logs: Record<string, unknown>[] = [];
  return {
    state,
    started,
    alerts,
    logs,
    dependencies: {
      readSettings: async (revision: string) => (revision === settings.revision ? settings : undefined),
      stateStore: state.store,
      startRun: async (run: { feature: StacktapeFeature; runId: string; action: string }) => {
        started.push(run);
        return 'accepted' as const;
      },
      listFailedRuns: async (feature: StacktapeFeature) => failedRuns[feature] ?? [],
      sendAlert: async (alert: AlarmNotificationEventRuleInput) => {
        alerts.push(alert);
      },
      now,
      log: (entry: Record<string, unknown>) => logs.push(entry)
    }
  };
};

describe('a stage check tick', () => {
  test('runs the checks of the features that are on, and the example check starts one run', async () => {
    const { dependencies, started } = harness();
    const other: StageCheck = {
      feature: 'spend-stop',
      name: 'spend',
      run: async () => {
        throw new Error('a check of a feature that is off must not run');
      }
    };
    const result = await runTick({ event: event(), environment, checks: [exampleCheck, other], dependencies });
    expect(result).toMatchObject({ status: 'ran', checks: [{ check: 'example', outcome: 'ok' }], alerts: [] });
    expect(started).toEqual([{ feature: 'example', runId: 'example-20261201100500', action: 'touch' }]);
  });

  test('a delivery that is late, for another stack or for another release is dropped before anything is read', async () => {
    const reads: string[] = [];
    const { dependencies, started } = harness();
    const guarded = {
      ...dependencies,
      readSettings: async (revision: string) => {
        reads.push(revision);
        return settings;
      }
    };
    const run = (stacktapeStageCheck: Partial<StageCheckEvent['stacktapeStageCheck']>) =>
      runTick({ event: event(stacktapeStageCheck), environment, checks: [exampleCheck], dependencies: guarded });

    const late = new Date(NOW - MAX_DELIVERY_AGE_MS - 1000).toISOString();
    expect(await run({ time: late })).toEqual({ status: 'dropped', reason: 'stale' });
    expect(await run({ time: 'not a time' })).toEqual({ status: 'dropped', reason: 'stale' });
    expect(await run({ stackId: 'the-stack-before-it-was-recreated' })).toEqual({
      status: 'dropped',
      reason: 'other-stack'
    });
    expect(await run({ settingsRevision: 'an-older-revision' })).toEqual({
      status: 'dropped',
      reason: 'other-revision'
    });
    expect(reads).toEqual([]);
    expect(started).toEqual([]);
  });

  test('without the settings or the state record nothing runs', async () => {
    const { dependencies, state, started } = harness();
    const noSettings = { ...dependencies, readSettings: async () => undefined };
    expect(await runTick({ event: event(), environment, checks: [exampleCheck], dependencies: noSettings })).toEqual({
      status: 'dropped',
      reason: 'no-settings'
    });
    state.set(undefined);
    expect(await runTick({ event: event(), environment, checks: [exampleCheck], dependencies })).toEqual({
      status: 'dropped',
      reason: 'no-state'
    });
    expect(started).toEqual([]);
  });

  test('a check that fails does not stop the next one, and only its error name is logged', async () => {
    const { dependencies, started, logs } = harness();
    const failing: StageCheck = {
      feature: 'example',
      name: 'failing',
      run: async () => {
        throw Object.assign(new Error('the request body with a secret in it'), { name: 'ThrottlingException' });
      }
    };
    const result = await runTick({ event: event(), environment, checks: [failing, exampleCheck], dependencies });
    expect(result).toMatchObject({
      status: 'ran',
      checks: [
        { check: 'failing', outcome: 'failed', error: 'ThrottlingException' },
        { check: 'example', outcome: 'ok' }
      ]
    });
    expect(started).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('secret');
  });

  test('a check that takes too long is cut off, and the next one still gets time', async () => {
    let clock = NOW;
    const { dependencies, started } = harness({ now: () => clock });
    const budgets: number[] = [];
    const slow: StageCheck = {
      feature: 'example',
      name: 'slow',
      run: ({ signal, deadline }) => {
        budgets.push(deadline - clock);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
          // The whole tick's time passes while this check waits.
          clock += TICK_BUDGET_MS;
          signal.dispatchEvent(new Event('abort'));
        });
      }
    };
    const quick: StageCheck = {
      ...exampleCheck,
      run: async (context) => {
        budgets.push(context.deadline - clock);
        await exampleCheck.run(context);
      }
    };
    // The real timer would wait for the budget; the abort above stands in for it.
    const result = await runTick({ event: event(), environment, checks: [slow, quick], dependencies });
    expect(result).toMatchObject({ status: 'ran', checks: [{ check: 'slow' }, { check: 'example', outcome: 'ok' }] });
    // Two checks share the tick, and the second still gets a minimum when the first used everything.
    expect(budgets[0]).toBe(TICK_BUDGET_MS / 2);
    expect(budgets[1]).toBeGreaterThanOrEqual(3000);
    expect(started).toHaveLength(1);
  });

  test("a failed operation is reported once, to the stack's alert channels, and its recovery once", async () => {
    const failed: FeatureState = {
      phase: 'idle',
      failure: { operationId: 'op-7', kind: 'touch', at: '2026-12-01T10:01:00Z', message: 'AWS refused the change.' }
    };
    const { dependencies, alerts, state } = harness({ features: { 'stage-power': failed } });
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies });

    expect(await tick()).toMatchObject({ alerts: [{ feature: 'stage-power', action: 'raise' }] });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      sourceEventId: 'stacktape-stage-power-op-7-alarm',
      stateValue: 'ALARM',
      stackName: 'shop-staging',
      alarmAwsResourceName: 'shop-staging-stacktape-stage-power',
      alarmConfig: { name: 'Stage sleep and wake', notificationChannels: settings.alertChannels }
    });
    expect(alerts[0]!.description).toContain('AWS refused the change.');
    expect(state.json<StageStateRecord>().alerts).toEqual({
      'stage-power': { operationId: 'op-7', raisedAt: new Date(NOW).toISOString() }
    });
    // The check keeps the alert beside the feature's state and leaves that state alone.
    expect(state.json<StageStateRecord>().features['stage-power']).toEqual(failed);

    // The same problem, and a later attempt that fails again, send nothing more.
    expect(await tick()).toMatchObject({ alerts: [] });
    const current = state.json<StageStateRecord>();
    state.set(
      JSON.stringify({
        ...current,
        features: { 'stage-power': { ...failed, failure: { ...failed.failure, operationId: 'op-8' } } }
      })
    );
    expect(await tick()).toMatchObject({ alerts: [] });
    expect(alerts).toHaveLength(1);

    // The feature finished an operation: the failure is gone, and the alert is closed.
    state.set(JSON.stringify({ ...current, features: { 'stage-power': { phase: 'awake' } } }));
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'stage-power', action: 'resolve' }] });
    expect(alerts[1]).toMatchObject({ sourceEventId: 'stacktape-stage-power-op-7-ok', stateValue: 'OK' });
    expect(state.json<StageStateRecord>().alerts).toEqual({});
    expect(await tick()).toMatchObject({ alerts: [] });
  });

  test('a run that failed before it recorded anything is reported too', async () => {
    // What a workflow whose code cannot even load leaves behind: failed runs, and no state at all.
    const failedRuns = { example: [{ runId: 'example-20261201100000', status: 'FAILED' }] };
    const { dependencies, alerts, state } = harness({ failedRuns });
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies });

    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'raise' }] });
    expect(alerts[0]!.description).toContain('A run of its workflow ended as failed before it recorded');
    expect(state.json<StageStateRecord>().alerts?.example?.operationId).toBe('example-20261201100000');
    expect(await tick()).toMatchObject({ alerts: [] });

    failedRuns.example = [];
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'resolve' }] });
  });

  test('an alert that cannot be sent is tried again on the next tick', async () => {
    const { dependencies, state } = harness({
      features: {
        example: { phase: 'idle', failure: { operationId: 'op-1', kind: 'touch', at: 'earlier', message: 'm' } }
      }
    });
    let attempts = 0;
    const flaky = {
      ...dependencies,
      sendAlert: async () => {
        if (++attempts === 1) throw new Error('throttled');
      }
    };
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies: flaky });
    expect(await tick()).toMatchObject({
      status: 'ran',
      alerts: [],
      alertsNotSent: [{ feature: 'example', error: 'Error' }]
    });
    expect(state.json<StageStateRecord>().alerts).toBeUndefined();
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'raise' }] });
  });
});

describe('deciding an alert', () => {
  const operation = { id: 'op-2', kind: 'wake', startedAt: '2026-12-01T09:00:00Z', dueBy: '2026-12-01T09:10:00Z' };
  const state: FeatureState = { phase: 'waking', operation };

  test('an operation is stuck only after the time it should have finished by', () => {
    expect(decideAlert({ state, alert: undefined, nowMs: Date.parse('2026-12-01T09:09:59Z') })).toBeUndefined();
    expect(decideAlert({ state, alert: undefined, nowMs: Date.parse('2026-12-01T09:10:01Z') })).toMatchObject({
      action: 'raise',
      operationId: 'op-2',
      reason: 'stuck'
    });
  });

  test('a healthy feature, and a feature without state, need nothing', () => {
    expect(decideAlert({ state: undefined, alert: undefined, nowMs: NOW })).toBeUndefined();
    expect(decideAlert({ state: { phase: 'awake' }, alert: undefined, nowMs: NOW })).toBeUndefined();
  });
});

describe('the example check', () => {
  test('leaves an operation that is still running alone', async () => {
    const running: FeatureState = {
      phase: 'touching',
      operation: { id: 'op-1', kind: 'touch', startedAt: '2026-12-01T10:04:00Z', dueBy: '2026-12-01T10:07:00Z' }
    };
    const { dependencies, started } = harness({ features: { example: running } });
    await runTick({ event: event(), environment, checks: [exampleCheck], dependencies });
    expect(started).toEqual([]);
  });
});
