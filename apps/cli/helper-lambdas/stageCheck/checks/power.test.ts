import { describe, expect, test } from 'bun:test';
import type { StageCheckEvent } from '../../stage-runtime/contracts';
import { createMemoryRecordStore } from '../../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../../stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../../stage-runtime/stage-state';
import type { PowerBefore, StagePowerSettings } from '../../stagePower/contract';
import { powerDataOf, withRequest } from '../../stagePower/decide';
import { runTick } from '../dispatch';
import { createPowerCheck } from './power';

// Monday to Friday, 08:00 to 19:00 in Prague: 07:00 to 18:00 UTC in December.
const power: StagePowerSettings = {
  awakeHours: {
    timezone: 'Europe/Prague',
    days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    from: '08:00',
    to: '19:00'
  },
  targets: [],
  stillBilling: []
};

const settingsFor = (positivelyNonProduction = true) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: positivelyNonProduction
      ? { type: 'non-production', source: 'name', positivelyNonProduction: true }
      : { type: 'production', source: 'explicit', positivelyNonProduction: false },
    alertChannels: [],
    features: { 'stage-power': power }
  });

const harness = ({
  state: featureState,
  production = false,
  databaseRunning = false
}: { state?: FeatureState; production?: boolean; databaseRunning?: boolean } = {}) => {
  const settings = settingsFor(!production);
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation: 3,
      settingsRevision: settings.revision,
      features: featureState ? { 'stage-power': featureState } : {}
    }),
    runtime: true
  });
  const started: { runId: string; action: string; subjectId?: string }[] = [];
  const metrics: string[] = [];
  const databaseChecks: (Partial<PowerBefore> | undefined)[] = [];
  const check = createPowerCheck({
    databaseRunning: async (before) => {
      databaseChecks.push(before);
      return databaseRunning;
    },
    putMetric: async ({ time }) => {
      metrics.push(time.toISOString());
    }
  });
  const tick = (time: string) => {
    const event: StageCheckEvent = {
      stacktapeStageCheck: { stackId: 'stack-1', settingsRevision: settings.revision, time }
    };
    return runTick({
      event,
      environment: { stackId: 'stack-1', settingsRevision: settings.revision, region: 'eu-west-1' },
      checks: [check],
      dependencies: {
        readSettings: async () => settings,
        stateStore: state.store,
        startRun: async ({ runId, action, subjectId, generation }) => {
          // Every run is started for the state of the stack the tick read.
          expect(generation).toBe(3);
          started.push({ runId, action, ...(subjectId && { subjectId }) });
          return 'accepted';
        },
        // No CLI operation holds the stack's lock.
        readLease: async () => undefined,
        listFailedRuns: async () => [],
        reportAlert: async () => {},
        now: () => Date.parse(time),
        log: () => {}
      }
    });
  };
  return {
    tick,
    started,
    metrics,
    databaseChecks,
    power: () => state.json<StageStateRecord>().features['stage-power']
  };
};

describe('the power check', () => {
  test('does nothing inside the awake hours', async () => {
    const { tick, started, power: state } = harness();
    await tick('2026-12-01T10:00:00Z');
    expect(started).toEqual([]);
    expect(state()).toBeUndefined();
  });

  test('records the request, then starts the sleep run that is due', async () => {
    const { tick, started, power: state } = harness();
    await tick('2026-12-01T18:00:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261201T180000Z-1', action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' }
    ]);
    expect(powerDataOf(state())).toMatchObject({
      request: { id: 'asleep-schedule-20261201T180000Z', target: 'asleep', source: 'schedule' },
      attempt: 1,
      attemptAt: '2026-12-01T18:00:00.000Z'
    });
  });

  test('a check that was missed is made up for by the next one', async () => {
    const { tick, started } = harness();
    // Nothing ran at 18:00, 18:05 and 18:10.
    await tick('2026-12-01T18:15:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261201T180000Z-1', action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' }
    ]);
  });

  test('two checks at once start the same run, which AWS starts once', async () => {
    const { tick, started } = harness();
    await Promise.all([tick('2026-12-01T18:00:00Z'), tick('2026-12-01T18:00:00Z')]);
    expect(new Set(started.map(({ runId }) => runId))).toEqual(new Set(['sleep-20261201T180000Z-1']));
  });

  test('finishes a sleep that a stopped run left half-way', async () => {
    const { tick, started } = harness({
      state: {
        phase: 'going-to-sleep',
        operation: {
          id: 'op-1',
          kind: 'sleep',
          startedAt: '2026-12-01T18:00:10.000Z',
          dueBy: '2026-12-01T18:40:10.000Z'
        },
        data: {
          request: {
            id: 'asleep-schedule-20261201T180000Z',
            target: 'asleep',
            source: 'schedule',
            at: '2026-12-01T18:00:00.000Z'
          },
          attempt: 1,
          attemptAt: '2026-12-01T18:00:00.000Z',
          heartbeatAt: '2026-12-01T18:00:50.000Z'
        }
      }
    });
    await tick('2026-12-01T18:05:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261201T180000Z-2', action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' }
    ]);
  });

  test('wakes the stage in the morning', async () => {
    const { tick, started } = harness({ state: { phase: 'asleep', data: { since: '2026-12-01T18:02:00.000Z' } } });
    await tick('2026-12-02T07:00:00Z');
    expect(started).toEqual([
      { runId: 'wake-20261202T070000Z-1', action: 'wake', subjectId: 'awake-schedule-20261202T070000Z' }
    ]);
  });

  test('leaves a stage alone that someone woke by hand, then puts it to sleep again under a new run ID', async () => {
    const woken = withRequest(
      { phase: 'awake' },
      {
        target: 'awake',
        source: 'manual',
        awakeHours: power.awakeHours,
        positivelyNonProduction: true,
        nowMs: Date.parse('2026-12-01T21:00:00Z')
      }
    );
    const { tick, started } = harness({ state: woken });
    await tick('2026-12-01T21:05:00Z');
    await tick('2026-12-01T22:55:00Z');
    expect(started).toEqual([]);
    await tick('2026-12-01T23:00:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261201T230000Z-1', action: 'sleep', subjectId: 'asleep-schedule-20261201T230000Z' }
    ]);
  });

  test('while asleep it writes the time asleep, and stops a database again that AWS started', async () => {
    const asleep: FeatureState = {
      phase: 'asleep',
      before: { clusters: [], instances: [{ resourceName: 'mainDb', instanceId: 'shop-staging-maindb' }] },
      data: {
        since: '2026-12-01T18:02:00.000Z',
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        },
        attempt: 1,
        attemptAt: '2026-12-01T18:00:00.000Z'
      }
    };
    const quiet = harness({ state: asleep });
    await quiet.tick('2026-12-01T20:00:00Z');
    expect(quiet.started).toEqual([]);
    expect(quiet.metrics).toEqual(['2026-12-01T20:00:00.000Z']);
    expect(quiet.databaseChecks).toEqual([asleep.before as Partial<PowerBefore>]);

    const restarted = harness({ state: asleep, databaseRunning: true });
    await restarted.tick('2026-12-01T20:00:00Z');
    expect(restarted.started).toEqual([
      { runId: 'sleep-20261201T180000Z-2', action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' }
    ]);
  });

  test('wakes a sleeping stage that a deploy classified as production, and never puts it to sleep', async () => {
    const asleep = harness({ production: true, state: { phase: 'asleep', data: {} } });
    await asleep.tick('2026-12-01T20:00:00Z');
    expect(asleep.started).toEqual([
      { runId: 'wake-production-1', action: 'wake', subjectId: 'awake-production-production' }
    ]);
    const awake = harness({ production: true });
    await awake.tick('2026-12-01T20:00:00Z');
    expect(awake.started).toEqual([]);
  });

  test('refreshes the numbers people read at most once an hour', async () => {
    const { tick, power: state } = harness({
      state: {
        phase: 'asleep',
        data: {
          since: '2026-12-01T18:02:00.000Z',
          sleeps: [{ from: '2026-12-01T18:02:00.000Z' }],
          asleepHoursLast7Days: 0,
          statsAt: '2026-12-01T18:02:00.000Z',
          nextChangeAt: '2026-12-02T07:00:00.000Z'
        }
      }
    });
    await tick('2026-12-01T18:30:00Z');
    expect(powerDataOf(state()).asleepHoursLast7Days).toBe(0);
    await tick('2026-12-01T19:05:00Z');
    expect(powerDataOf(state())).toMatchObject({ asleepHoursLast7Days: 1.1, statsAt: '2026-12-01T19:05:00.000Z' });
  });
});
