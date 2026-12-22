import { describe, expect, test } from 'bun:test';
import { type ReportAlarmEventParams, reportAlarmEventInputSchema } from '@stacktape/console-api/aws-identity';
import type { StageCheckEvent, StacktapeFeature } from '../stage-runtime/contracts';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../stage-runtime/stage-state';
import { exampleCheck } from './checks/example';
import {
  type LeaseView,
  type TickResult,
  ALERT_RESERVE_MS,
  MAX_DELIVERY_AGE_MS,
  MAX_DELIVERY_EARLY_MS,
  RELEASE_MISMATCH_ALERT_AFTER_MS,
  runTick,
  TICK_TIME_MS
} from './dispatch';
import { type FailedRun, decideAlert } from './failure-alerts';
import type { PausedCheckContext, StageCheck } from './types';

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

const deployLease = (ended: boolean): LeaseView => ({
  holder: {
    invocationId: 'deploy-1',
    operation: 'deploy',
    renewedAtMs: NOW - 10 * 60_000,
    heldBy: 'jane@laptop',
    tenureId: 'tenure-of-the-killed-deploy'
  },
  ended
});

const harness = ({
  features = {},
  failedRuns = {},
  now = () => NOW,
  production
}: {
  features?: StageStateRecord['features'];
  failedRuns?: { [feature in StacktapeFeature]?: FailedRun[] };
  now?: () => number;
  production?: StageStateRecord['production'];
} = {}) => {
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation: 3,
      settingsRevision: settings.revision,
      features,
      ...(production && { production })
    }),
    runtime: true
  });
  const started: { feature: StacktapeFeature; runId: string; action: string; generation: number }[] = [];
  const alerts: ReportAlarmEventParams[] = [];
  const logs: Record<string, unknown>[] = [];
  const lock: { lease: LeaseView } = { lease: undefined };
  return {
    state,
    started,
    alerts,
    logs,
    lock,
    dependencies: {
      readSettings: async (revision: string) => (revision === settings.revision ? settings : undefined),
      stateStore: state.store,
      readLease: async () => lock.lease,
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
      listFailedRuns: async (feature: StacktapeFeature) => failedRuns[feature] ?? [],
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
    expect(result).toMatchObject({
      status: 'ran',
      checks: [{ check: 'example', outcome: 'ok' }],
      runsStarted: [{ feature: 'example', runId: 'example-20261201100503', outcome: 'accepted' }],
      alerts: []
    });
    // The run is started for the generation this tick read, so it stops if a deploy runs before it gets the lease.
    expect(started).toEqual([{ feature: 'example', runId: 'example-20261201100503', action: 'touch', generation: 3 }]);
  });

  test("the checks decide by the function's clock, whatever time the event names", async () => {
    const { dependencies } = harness();
    let seen: Date | undefined;
    const watching: StageCheck = {
      feature: 'example',
      name: 'watching',
      run: async ({ time }) => {
        seen = time;
      }
    };
    // Whoever may invoke the function can send any time that is not too old or too early.
    await runTick({ event: event({ time: '2026-12-01T10:02:00Z' }), environment, checks: [watching], dependencies });
    expect(seen?.getTime()).toBe(NOW);
    await runTick({ event: event({ time: '2026-12-01T10:05:50Z' }), environment, checks: [watching], dependencies });
    expect(seen?.getTime()).toBe(NOW);
  });

  // PR "cross-feature interactions" P0 1: a failed promotion to production restored settings that say otherwise.
  test("the checks get the stage type in effect: the record's production mark outweighs the restored settings", async () => {
    const seen: boolean[] = [];
    const watching: StageCheck = {
      feature: 'example',
      name: 'watching',
      run: async (context) => {
        seen.push(context.settings.stageType.positivelyNonProduction);
      }
    };
    await runTick({ event: event(), environment, checks: [watching], dependencies: harness().dependencies });
    const production = { since: '2026-12-01T09:00:00.000Z', why: 'A deploy said the stage is production.' };
    const marked = harness({ production }).dependencies;
    await runTick({ event: event(), environment, checks: [watching], dependencies: marked });
    expect(seen).toEqual([true, false]);
  });

  test('a delivery that is late, early, for another stack or for another release is dropped before anything is read', async () => {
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

  test('a lost or unreadable state record is reported once an hour, without a record to remember it in (PR #587 review, finding 11)', async () => {
    const onTheHour = Date.parse('2026-12-01T11:00:30Z');
    const { dependencies, state, alerts } = harness({ now: () => onTheHour });
    state.set(undefined);
    const result = await runTick({
      event: event({ time: '2026-12-01T11:00:00Z' }),
      environment,
      checks: [exampleCheck],
      dependencies
    });
    expect(result).toEqual({
      status: 'dropped',
      reason: 'no-state',
      alerts: [{ feature: 'stage', action: 'raise', delivered: true }]
    });
    // Always the same event: the Console keeps one alert for it.
    expect(alerts).toHaveLength(1);
    expect(JSON.stringify(alerts[0])).toContain('paused:state-record-lost');
    expect(JSON.stringify(alerts[0])).toContain('is missing');

    // The other ticks of the hour say nothing more.
    const later = harness({ now: () => onTheHour + 10 * 60_000 });
    later.state.set(undefined);
    await runTick({
      event: event({ time: '2026-12-01T11:10:00Z' }),
      environment,
      checks: [exampleCheck],
      dependencies: later.dependencies
    });
    expect(later.alerts).toEqual([]);

    // A record that cannot be read is reported the same way.
    const unreadable = harness({ now: () => onTheHour });
    unreadable.state.set('{ not json');
    expect(
      await runTick({
        event: event({ time: '2026-12-01T11:00:00Z' }),
        environment,
        checks: [exampleCheck],
        dependencies: unreadable.dependencies
      })
    ).toMatchObject({ status: 'dropped', reason: 'no-state' });
    expect(JSON.stringify(unreadable.alerts[0])).toContain('is unreadable');
  });

  test('while a deploy holds the lock, nothing is started and nothing is decided', async () => {
    const { dependencies, lock, started, state } = harness();
    lock.lease = deployLease(false);
    const before = state.get();
    let ran = false;
    const check: StageCheck = {
      feature: 'example',
      name: 'any',
      run: async () => {
        ran = true;
      },
      // The paused form is for a lock a CLI operation left behind, not for one at work: it changes the state now.
      whilePaused: async () => {
        ran = true;
        return undefined;
      }
    };
    expect(await runTick({ event: event(), environment, checks: [check, exampleCheck], dependencies })).toEqual({
      status: 'dropped',
      reason: 'operation-in-progress'
    });
    expect(ran).toBe(false);
    expect(started).toEqual([]);
    expect(state.get()).toBe(before);
    // A run of an internal workflow holds the same lock while it works. That stops nothing here.
    lock.lease = {
      holder: { invocationId: 'run-1', operation: 'example touch', renewedAtMs: NOW, kind: 'runtime' },
      ended: false
    };
    expect(await runTick({ event: event(), environment, checks: [exampleCheck], dependencies })).toMatchObject({
      status: 'ran'
    });
    expect(started).toHaveLength(1);
  });

  test('a deploy that begins during the tick finds no run that was started behind its back', async () => {
    const { dependencies, lock, started } = harness();
    const slow: StageCheck = {
      feature: 'example',
      name: 'slow',
      run: async ({ startRun }) => {
        // The deploy takes the lock after the tick looked, and before the check starts its run.
        lock.lease = deployLease(false);
        await startRun({ runId: 'sleep-tonight-1', action: 'touch' });
      }
    };
    const result = await runTick({ event: event(), environment, checks: [slow], dependencies });
    expect(result).toMatchObject({ status: 'ran', checks: [{ check: 'slow', outcome: 'failed' }], runsStarted: [] });
    expect(started).toEqual([]);
  });

  test('a deploy that was killed is reported once, under its tenure, and nothing is started', async () => {
    const { dependencies, lock, started, alerts, state } = harness();
    lock.lease = deployLease(true);
    const tick = () => runTick({ event: event(), environment, checks: [exampleCheck], dependencies });

    // The example check needs a run to do anything, so it has no paused form and does not run.
    expect(await tick()).toEqual({
      status: 'ran',
      paused: 'operation-abandoned',
      checks: [],
      runsStarted: [],
      alerts: [{ feature: 'stage', action: 'raise', delivered: true }],
      alertsNotSent: []
    });
    expect(started).toEqual([]);
    expect(reportAlarmEventInputSchema.parse(alerts[0])).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:paused:lease:tenure-of-the-killed-deploy:alarm',
      type: 'ALARM_TRIGGERED',
      alarmName: 'Stacktape automatic actions'
    });
    expect(alerts[0]!.details?.description).toBe(
      "Sleep, database resizing and spend protection's stops are paused in this stage. A deploy of this stage stopped without finishing (run by jane@laptop). They start again after the next deploy, rollback or delete of the stage."
    );
    expect(state.json<StageStateRecord>().paused).toMatchObject({
      key: 'lease:tenure-of-the-killed-deploy',
      alert: { reported: true }
    });
    // The same killed deploy is not reported again.
    expect(await tick()).toMatchObject({ status: 'ran', paused: 'operation-abandoned', alerts: [] });
    expect(alerts).toHaveLength(1);

    // The next deploy took the lock over, finished and gave it back.
    lock.lease = undefined;
    expect(await tick()).toMatchObject({ status: 'ran', alerts: [{ feature: 'stage', action: 'resolve' }] });
    expect(alerts[1]).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:paused:lease:tenure-of-the-killed-deploy:ok',
      type: 'ALARM_RESOLVED'
    });
    expect(state.json<StageStateRecord>().paused).toBeUndefined();
    expect(started).toHaveLength(1);
  });

  // PR "cross-feature interactions" P0 3, the reviewer's scenario: a stage with an SQS worker sleeps, and the CLI that
  // ran `database resize --finish` was lost before it gave the lease back. Runs never take over a CLI's lease, so
  // nothing would wake the worker before SQS deletes the messages.
  test('a pause that would let queued messages expire is reported in time, with the command that ends it', async () => {
    const { dependencies, lock, started, alerts, state } = harness();
    lock.lease = {
      holder: {
        invocationId: 'resize-1',
        operation: 'database resize',
        renewedAtMs: NOW - 10 * 60_000,
        heldBy: 'jane@laptop',
        tenureId: 'tenure-of-the-lost-resize'
      },
      ended: true
    };
    let waiting: string | undefined;
    const seen: PausedCheckContext[] = [];
    const watching: StageCheck = {
      ...exampleCheck,
      run: async () => {
        throw new Error('a paused stage runs no check');
      },
      whilePaused: async (context) => {
        seen.push(context);
        return waiting;
      }
    };
    const tick = () => runTick({ event: event(), environment, checks: [watching], dependencies });

    // No message waits: only the pause itself is reported.
    expect(await tick()).toMatchObject({
      paused: 'operation-abandoned',
      checks: [{ check: 'example', outcome: 'ok' }],
      alerts: [{ feature: 'stage' }]
    });
    waiting = 'The stage sleeps while messages wait for its stopped services.';
    expect(await tick()).toMatchObject({
      status: 'ran',
      paused: 'operation-abandoned',
      runsStarted: [],
      alerts: [{ feature: 'example', action: 'raise', delivered: true }]
    });
    expect(started).toEqual([]);
    // The paused form runs on every tick. It can write its own state and send its own alerts, and cannot start a run.
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      settings: { stack: { stage: 'staging' } },
      state: undefined,
      generation: 3,
      pause: { recovery: 'stacktape database resize --finish --stage staging --region eu-west-1' }
    });
    expect(typeof seen[0]!.updateState).toBe('function');
    expect('startRun' in seen[0]!).toBe(false);
    expect(reportAlarmEventInputSchema.parse(alerts[1])).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:paused:lease:tenure-of-the-lost-resize:example:alarm',
      type: 'ALARM_TRIGGERED',
      channels: [{ name: 'ops', type: 'console-channel' }]
    });
    expect(alerts[1]!.details?.description).toBe(
      'A database resize of this stage stopped without finishing (run by jane@laptop). The stage sleeps while messages wait for its stopped services. Run `stacktape database resize --finish --stage staging --region eu-west-1` to end the pause.'
    );
    // Once per pause.
    expect(await tick()).toMatchObject({ paused: 'operation-abandoned', alerts: [] });
    expect(alerts).toHaveLength(2);

    // `database resize --finish` took the lease over, finished and gave it back.
    lock.lease = undefined;
    await tick();
    expect(alerts.slice(2).map(({ sourceEventId }) => sourceEventId)).toEqual([
      'stacktape:eu-west-1:shop-staging:paused:lease:tenure-of-the-lost-resize:ok',
      'stacktape:eu-west-1:shop-staging:paused:lease:tenure-of-the-lost-resize:example:ok'
    ]);
    expect(state.json<StageStateRecord>().paused).toBeUndefined();
  });

  test('a deploy killed after it named its release is ended by the next deploy', async () => {
    let clock = NOW;
    const { dependencies, state, alerts } = harness({ now: () => clock });
    state.set(JSON.stringify({ ...state.json<StageStateRecord>(), settingsRevision: 'rev-of-the-killed-deploy' }));
    const watching: StageCheck = { ...exampleCheck, whilePaused: async () => 'Messages wait.' };
    const tick = () =>
      runTick({
        event: event({ time: new Date(clock - 3000).toISOString() }),
        environment,
        checks: [watching],
        dependencies
      });
    // A deploy between two steps can look like this for a moment: no warning yet.
    await tick();
    expect(alerts).toEqual([]);
    clock += RELEASE_MISMATCH_ALERT_AFTER_MS;
    expect(await tick()).toMatchObject({
      alerts: [
        { feature: 'stage', action: 'raise' },
        { feature: 'example', action: 'raise' }
      ]
    });
    expect(alerts.map(({ details }) => details?.description).at(-1)).toContain(
      'Messages wait. Run `stacktape deploy --stage staging --region eu-west-1` to end the pause.'
    );
  });

  test('a function of a release that is not in effect does nothing, and says so when that lasts', async () => {
    let clock = NOW;
    const { dependencies, state, started, alerts } = harness({ now: () => clock });
    const tick = () =>
      runTick({
        event: event({ time: new Date(clock - 3000).toISOString() }),
        environment,
        checks: [exampleCheck],
        dependencies
      });
    // A deploy named the next release and died while CloudFormation rolled back: this function is the old release.
    state.set(JSON.stringify({ ...state.json<StageStateRecord>(), settingsRevision: 'the-next-release' }));
    const paused = (sentAlerts: Extract<TickResult, { status: 'ran' }>['alerts']): TickResult => ({
      status: 'ran',
      paused: 'not-active-release',
      checks: [],
      runsStarted: [],
      alerts: sentAlerts,
      alertsNotSent: []
    });
    expect(await tick()).toEqual(paused([]));
    expect(started).toEqual([]);
    expect(alerts).toEqual([]);
    expect(state.json<StageStateRecord>().paused).toEqual({
      key: 'release:the-next-release',
      since: new Date(NOW).toISOString()
    });
    // An update that was only interrupted would have finished by now.
    clock = NOW + RELEASE_MISMATCH_ALERT_AFTER_MS + 1000;
    expect(await tick()).toEqual(paused([{ feature: 'stage', action: 'raise', delivered: true }]));
    expect(alerts[0]!.details?.description).toContain('The last deploy of this stage did not finish');
    clock += 5 * 60_000;
    expect(await tick()).toEqual(paused([]));
    expect(alerts).toHaveLength(1);
    // While a deploy is at work, another release being named is what is expected. It is not counted as a pause.
    const fresh = harness();
    fresh.state.set(JSON.stringify({ ...fresh.state.json<StageStateRecord>(), settingsRevision: 'the-next-release' }));
    fresh.lock.lease = deployLease(false);
    expect(
      await runTick({ event: event(), environment, checks: [exampleCheck], dependencies: fresh.dependencies })
    ).toEqual({ status: 'dropped', reason: 'operation-in-progress' });
    expect(fresh.state.json<StageStateRecord>().paused).toBeUndefined();
  });

  test('a check may not change what a restore needs, also not by changing it in place', async () => {
    const asleep: FeatureState = { phase: 'asleep', before: { desiredCount: 2 }, data: {} };
    const { dependencies, state } = harness({ features: { example: asleep } });
    const meddling: StageCheck = {
      feature: 'example',
      name: 'meddling',
      run: async ({ updateState }) => {
        await updateState((current) => ({ ...current!, data: { wakeRequestedAt: 'now' } }));
        // The same object comes back, with the saved wake settings changed inside it.
        await updateState((current) => {
          (current!.before as { desiredCount: number }).desiredCount = 0;
          return current;
        });
      }
    };
    const result = await runTick({ event: event(), environment, checks: [meddling], dependencies });
    expect(result).toMatchObject({ checks: [{ check: 'meddling', outcome: 'failed' }] });
    expect(state.json<StageStateRecord>().features.example).toEqual({ ...asleep, data: { wakeRequestedAt: 'now' } });

    const replacing: StageCheck = {
      feature: 'example',
      name: 'replacing',
      run: async ({ updateState }) => updateState((current) => ({ ...current!, before: { desiredCount: 0 } }))
    };
    expect(await runTick({ event: event(), environment, checks: [replacing], dependencies })).toMatchObject({
      checks: [{ check: 'replacing', outcome: 'failed' }]
    });
    expect(state.json<StageStateRecord>().features.example?.before).toEqual({ desiredCount: 2 });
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
          signal.addEventListener('abort', () => reject(new Error('The check stopped when its time was up.')));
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
    const { dependencies } = harness();
    const budgets: number[] = [];
    const measuring: StageCheck = {
      feature: 'example',
      name: 'measuring',
      run: async ({ deadline }) => {
        budgets.push(deadline - NOW);
      }
    };
    // The function was invoked 20 seconds before the records were read.
    const slowReads = { ...dependencies, startedAtMs: NOW - 20_000 };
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
            reject(new Error('The check stopped when its time was up.'));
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
    expect(state.json<StageStateRecord>().alerts?.['stage-power']).toMatchObject({
      operationId: 'op-7',
      raisedAt: new Date(NOW).toISOString(),
      reason: 'failed',
      reported: true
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

  test('an alert about failed runs is closed by an operation that finished, not by a run that merely ended', async () => {
    // What a workflow whose code cannot even load leaves behind: failed runs, and no state at all.
    const failedRuns = { example: [{ runId: 'example-20261201100000', status: 'FAILED' }] };
    const { dependencies, alerts, state } = harness({ failedRuns });
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies });

    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'raise' }] });
    expect(alerts[0]!.details?.description).toContain('A run of its workflow ended as failed before it recorded');
    expect(await tick()).toMatchObject({ alerts: [] });

    // The failed run is no longer among the recent ones. That it got older is not a recovery. Neither is a later run
    // that backed off and ended without an error: the dispatcher does not even ask whether runs "succeeded".
    failedRuns.example = [];
    expect(await tick()).toMatchObject({ alerts: [] });
    expect(state.json<StageStateRecord>().alerts?.example).toBeDefined();

    // A run finished an operation after the alert.
    const current = state.json<StageStateRecord>();
    state.set(
      JSON.stringify({
        ...current,
        features: { example: { phase: 'idle', finishedAt: new Date(NOW + 60_000).toISOString() } }
      })
    );
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'resolve' }] });
  });

  test('a problem that cannot be reported is kept until it is, also after the failed run is long gone', async () => {
    const failedRuns = { example: [{ runId: 'example-20261201100000', status: 'FAILED' }] };
    const { dependencies, state } = harness({ failedRuns });
    const sent: ReportAlarmEventParams[] = [];
    let consoleIsDown = true;
    const flaky = {
      ...dependencies,
      reportAlert: async (alert: ReportAlarmEventParams) => {
        if (consoleIsDown) throw new Error('503');
        sent.push(alert);
      }
    };
    const tick = () => runTick({ event: event(), environment, checks: [], dependencies: flaky });

    expect(await tick()).toMatchObject({
      status: 'ran',
      alerts: [],
      alertsNotSent: [{ feature: 'example', error: 'Error' }]
    });
    // Recorded before it was sent, and marked as not yet with the Console.
    expect(state.json<StageStateRecord>().alerts?.example).toMatchObject({
      operationId: 'example-20261201100000',
      reason: 'run-failed',
      reported: false
    });
    // The Console stays down for longer than failed runs are looked back for.
    failedRuns.example = [];
    expect(await tick()).toMatchObject({ alerts: [], alertsNotSent: [{ feature: 'example' }] });
    consoleIsDown = false;
    expect(await tick()).toMatchObject({ alerts: [{ feature: 'example', action: 'raise', delivered: true }] });
    expect(sent[0]).toMatchObject({
      sourceEventId: 'stacktape:eu-west-1:shop-staging:example:example-20261201100000:alarm'
    });
    expect(sent[0]!.details?.description).toContain('A run of its workflow ended as failed');
    expect(state.json<StageStateRecord>().alerts?.example?.reported).toBe(true);
    expect(await tick()).toMatchObject({ alerts: [] });
    expect(sent).toHaveLength(1);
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

describe("the Console's copy of the state", () => {
  test('a tick sends the record as the checks left it, a missing record as missing, and a failure never fails the tick', async () => {
    const { dependencies, state } = harness({ features: { example: { phase: 'idle', data: { touched: 1 } } } });
    const reports: { record: StageStateRecord | undefined; problem?: string }[] = [];
    const reportState = async ({ record, problem }: { record: StageStateRecord | undefined; problem?: string }) => {
      reports.push({ record, ...(problem && { problem }) });
      return 'sent' as const;
    };
    const ran = await runTick({
      event: event(),
      environment,
      checks: [exampleCheck],
      dependencies: { ...dependencies, reportState }
    });
    expect(ran).toMatchObject({ status: 'ran', stateReport: 'sent' });
    expect(reports[0]?.record?.features.example?.phase).toBe('idle');
    state.set(undefined);
    await runTick({
      event: event(),
      environment,
      checks: [exampleCheck],
      dependencies: { ...dependencies, reportState }
    });
    expect(reports[1]).toEqual({ record: undefined, problem: 'missing' });
    const failing = await runTick({
      event: event(),
      environment,
      checks: [exampleCheck],
      dependencies: {
        ...harness().dependencies,
        reportState: async () => {
          throw Object.assign(new Error('Console down'), { name: 'TRPCClientError' });
        }
      }
    });
    expect(failing).toMatchObject({ status: 'ran', stateReport: { error: 'TRPCClientError' } });
  });
  test('without the Console nothing is sent and the result says nothing about it', async () => {
    const result = await runTick({
      event: event(),
      environment,
      checks: [exampleCheck],
      dependencies: harness().dependencies
    });
    expect(result).not.toHaveProperty('stateReport');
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

  test('an operation that finished before the alert is no evidence that the failed runs are over', () => {
    const alert = { operationId: 'run-1', raisedAt: '2026-12-01T10:00:00Z', reason: 'run-failed' as const };
    const finished = (finishedAt: string): FeatureState => ({ phase: 'idle', finishedAt });
    expect(decideAlert({ state: finished('2026-12-01T09:59:59Z'), alert, nowMs: NOW })).toBeUndefined();
    expect(decideAlert({ state: finished('2026-12-01T10:00:01Z'), alert, nowMs: NOW })).toEqual({
      action: 'resolve',
      operationId: 'run-1'
    });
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
