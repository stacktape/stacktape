import { describe, expect, test } from 'bun:test';
import { type ReportAlarmEventParams, reportAlarmEventInputSchema } from '@stacktape/console-api/aws-identity';
import type { StageCheckEvent, StacktapeFeature } from '../stage-runtime/contracts';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../stage-runtime/stage-state';
import { exampleCheck } from './checks/example';
import { ALERT_RESERVE_MS, MAX_DELIVERY_AGE_MS, MAX_DELIVERY_EARLY_MS, runTick, TICK_TIME_MS } from './dispatch';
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
  succeeded = false,
  now = () => NOW
}: {
  features?: StageStateRecord['features'];
  failedRuns?: { [feature in StacktapeFeature]?: FailedRun[] };
  succeeded?: boolean;
  now?: () => number;
} = {}) => {
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation: 3, settingsRevision: settings.revision, features }),
    runtime: true
  });
  const started: { feature: StacktapeFeature; runId: string; action: string; generation: number }[] = [];
  const alerts: ReportAlarmEventParams[] = [];
  const logs: Record<string, unknown>[] = [];
  const runs = { succeeded };
  return {
    state,
    started,
    alerts,
    logs,
    runs,
    dependencies: {
      readSettings: async (revision: string) => (revision === settings.revision ? settings : undefined),
      stateStore: state.store,
      startRun: async ({
        signal: _signal,
        ...run
      }: {
        feature: StacktapeFeature;
        runId: string;
        action: string;
        generation: number;
        signal: AbortSignal;
      }) => {
        started.push(run);
        return 'accepted' as const;
      },
      listRuns: async (feature: StacktapeFeature, { succeededAfterMs }: { succeededAfterMs?: number }) => ({
        failed: failedRuns[feature] ?? [],
        succeeded: succeededAfterMs !== undefined && runs.succeeded
      }),
      reportAlert: async (alert: ReportAlarmEventParams) => {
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
    // The run is started for the generation this tick read, so it stops if a deploy runs before it gets the lease.
    expect(started).toEqual([{ feature: 'example', runId: 'example-20261201100500', action: 'touch', generation: 3 }]);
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
    // A tick from the future is not EventBridge's: whoever sent it chose its time, and with it the IDs of the runs.
    const early = new Date(NOW + MAX_DELIVERY_EARLY_MS + 1000).toISOString();
    expect(await run({ time: early })).toEqual({ status: 'dropped', reason: 'early' });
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

  test('a function of a release that is not in effect does nothing', async () => {
    const { dependencies, state, started } = harness();
    // A deploy wrote the settings of the next release and is updating the stack: this function is still the old one.
    state.set(JSON.stringify({ ...state.json<StageStateRecord>(), settingsRevision: 'the-next-release' }));
    expect(await runTick({ event: event(), environment, checks: [exampleCheck], dependencies })).toEqual({
      status: 'dropped',
      reason: 'not-active-release'
    });
    expect(started).toEqual([]);
  });

  test('a check may not change what a restore needs', async () => {
    const running: FeatureState = {
      phase: 'asleep',
      before: { desiredCount: 2 },
      data: {}
    };
    const { dependencies, state } = harness({ features: { example: running } });
    const meddling: StageCheck = {
      feature: 'example',
      name: 'meddling',
      run: async ({ updateState }) => {
        await updateState((current) => ({ ...current!, data: { wakeRequestedAt: 'now' } }));
        await updateState((current) => ({ ...current!, before: { desiredCount: 0 } }));
      }
    };
    const result = await runTick({ event: event(), environment, checks: [meddling], dependencies });
    expect(result).toMatchObject({ checks: [{ check: 'meddling', outcome: 'failed' }] });
    expect(state.json<StageStateRecord>().features.example).toEqual({
      ...running,
      data: { wakeRequestedAt: 'now' }
    });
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
          clock += TICK_TIME_MS;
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
    // Two checks share the tick's time less what is kept for alerts, and the second still gets a minimum.
    expect(budgets[0]).toBe((TICK_TIME_MS - ALERT_RESERVE_MS) / 2);
    expect(budgets[1]).toBeGreaterThanOrEqual(3000);
    expect(started).toHaveLength(1);
  });

  test('the time counts from the invocation, so slow reads leave the checks less and the alerts their share', async () => {
    let clock = NOW;
    const { dependencies } = harness({ now: () => clock });
    const budgets: number[] = [];
    const measuring: StageCheck = {
      feature: 'example',
      name: 'measuring',
      run: async ({ deadline }) => {
        budgets.push(deadline - clock);
      }
    };
    const slowReads = {
      ...dependencies,
      // The function was invoked 20 seconds before the records were read.
      startedAtMs: NOW - 20_000
    };
    await runTick({ event: event(), environment, checks: [measuring], dependencies: slowReads });
    expect(budgets[0]).toBe(TICK_TIME_MS - ALERT_RESERVE_MS - 20_000);
  });

  test('once its time is up, a check that is still running starts nothing and writes nothing', async () => {
    const { dependencies, started, state } = harness();
    const before = state.get();
    let late: Promise<unknown> | undefined;
    const overrunning: StageCheck = {
      feature: 'example',
      name: 'overrunning',
      run: ({ signal, startRun, updateState }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            // The check's own code goes on after the dispatcher stopped waiting for it.
            late = Promise.allSettled([
              startRun({ runId: 'late-run', action: 'touch' }),
              updateState(() => ({ phase: 'late' }))
            ]);
            reject(signal.reason);
          });
          Object.defineProperty(signal, 'aborted', { value: true });
          signal.dispatchEvent(new Event('abort'));
        })
    };
    await runTick({ event: event(), environment, checks: [overrunning], dependencies });
    expect(await late).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(started).toEqual([]);
    expect(state.get()).toBe(before);
  });

  test('a failed operation is reported once, to the Console, and its recovery once', async () => {
    const failed: FeatureState = {
      phase: 'idle',
      failure: { operationId: 'op-7', kind: 'touch', at: '2026-12-01T10:01:00Z', message: 'AWS refused the change.' }
    };
    const { dependencies, alerts, state } = harness({ features: { 'stage-power': failed } });
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies });

    expect(await tick()).toMatchObject({ alerts: [{ feature: 'stage-power', action: 'raise', delivered: true }] });
    expect(alerts).toHaveLength(1);
    // What the Console's public contract accepts, with the stack in the event's identity.
    expect(reportAlarmEventInputSchema.parse(alerts[0])).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:stage-power:op-7:alarm',
      type: 'ALARM_TRIGGERED',
      alarmName: 'Stage sleep and wake',
      sourceConfigName: 'Stage sleep and wake',
      triggerType: 'stacktape-operation-failed',
      title: 'Alarm "Stage sleep and wake" triggered',
      details: { alarmArn: 'shop-staging-stacktape-stage-power', stackName: 'shop-staging' },
      project: 'shop',
      stage: 'staging',
      region: 'eu-west-1',
      channels: [{ name: 'ops', type: 'console-channel' }]
    });
    expect(alerts[0]!.details?.description).toContain('AWS refused the change.');
    expect(state.json<StageStateRecord>().alerts).toEqual({
      'stage-power': { operationId: 'op-7', raisedAt: new Date(NOW).toISOString(), reason: 'failed' }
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
    expect(alerts[1]).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:stage-power:op-7:ok',
      type: 'ALARM_RESOLVED'
    });
    expect(state.json<StageStateRecord>().alerts).toEqual({});
    expect(await tick()).toMatchObject({ alerts: [] });
  });

  test('a run that failed before it recorded anything is reported, and closed only after a later run succeeded', async () => {
    // What a workflow whose code cannot even load leaves behind: failed runs, and no state at all.
    const failedRuns = { example: [{ runId: 'example-20261201100000', status: 'FAILED' }] };
    const { dependencies, alerts, state, runs } = harness({ failedRuns });
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies });

    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'raise' }] });
    expect(alerts[0]!.details?.description).toContain('A run of its workflow ended as failed before it recorded');
    expect(state.json<StageStateRecord>().alerts?.example).toMatchObject({
      operationId: 'example-20261201100000',
      reason: 'run-failed'
    });
    expect(await tick()).toMatchObject({ alerts: [] });

    // The failed run is no longer among the recent ones. That it got older is not a recovery.
    failedRuns.example = [];
    expect(await tick()).toMatchObject({ alerts: [] });
    expect(state.json<StageStateRecord>().alerts?.example).toBeDefined();
    // A run that started after the alert succeeded.
    runs.succeeded = true;
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'resolve' }] });
  });

  test('an alert is recorded only once the Console has it', async () => {
    const { dependencies, state } = harness({
      features: {
        example: { phase: 'idle', failure: { operationId: 'op-1', kind: 'touch', at: 'earlier', message: 'm' } }
      }
    });
    let attempts = 0;
    const flaky = {
      ...dependencies,
      // The Console is down for the first tick.
      reportAlert: async () => {
        if (++attempts === 1) throw new Error('503');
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

  test('a stack without the Console keeps the problem in its state record and log', async () => {
    const { dependencies, state, logs } = harness({
      features: {
        example: { phase: 'idle', failure: { operationId: 'op-1', kind: 'touch', at: 'earlier', message: 'm' } }
      }
    });
    const { reportAlert: _none, ...withoutConsole } = dependencies;
    expect(await runTick({ event: event(), environment, checks: [], dependencies: withoutConsole })).toMatchObject({
      alerts: [{ feature: 'example', action: 'raise', delivered: false }]
    });
    expect(state.json<StageStateRecord>().alerts?.example?.operationId).toBe('op-1');
    expect(JSON.stringify(logs)).toContain('"delivered":false');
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
