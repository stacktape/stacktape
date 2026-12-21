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

const settingsFor = (positivelyNonProduction = true, featureSettings: StagePowerSettings = power) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: positivelyNonProduction
      ? { type: 'non-production', source: 'name', positivelyNonProduction: true }
      : { type: 'production', source: 'explicit', positivelyNonProduction: false },
    alertChannels: [],
    features: { 'stage-power': featureSettings }
  });

const harness = ({
  state: featureState,
  production = false,
  databaseRunning = false,
  featureSettings = power,
  ages = async () => ({}),
  waiting = async () => ({}),
  beforeWrite,
  failStart = false
}: {
  state?: FeatureState;
  production?: boolean;
  databaseRunning?: boolean;
  featureSettings?: StagePowerSettings;
  ages?: () => Promise<Record<string, number>>;
  /** Messages visible or delayed, by queue name, as `GetQueueAttributes` reports them. */
  waiting?: () => Promise<Record<string, number>>;
  /** Runs between the check's read of the record and its write: someone else writing in between. */
  beforeWrite?: (store: ReturnType<typeof createMemoryRecordStore>) => void;
  /** AWS refuses to start the workflow. */
  failStart?: boolean;
} = {}) => {
  const settings = settingsFor(!production, featureSettings);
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
  /** The targets each metric write reported as kept running. */
  const keptRunningSeries: string[][] = [];
  const databaseChecks: (Partial<PowerBefore> | undefined)[] = [];
  const check = createPowerCheck({
    databaseRunning: async (before) => {
      databaseChecks.push(before);
      return databaseRunning;
    },
    putMetric: async ({ time }, keptRunning = []) => {
      metrics.push(time.toISOString());
      keptRunningSeries.push([...keptRunning]);
    },
    oldestMessageAges: ages,
    waitingMessages: waiting
  });
  let wroteInBetween = false;
  const stateStore = {
    ...state.store,
    replace: async (body: string, etag: string) => {
      if (beforeWrite && !wroteInBetween) {
        wroteInBetween = true;
        beforeWrite(state);
      }
      return state.store.replace(body, etag);
    }
  };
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
        stateStore,
        startRun: async ({ runId, action, subjectId, generation }) => {
          if (failStart) throw Object.assign(new Error('refused'), { name: 'AccessDeniedException' });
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
    keptRunningSeries,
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

  test('wakes the stage in the morning, early enough to have it up at the start of the awake hours', async () => {
    const { tick, started } = harness({ state: { phase: 'asleep', data: { since: '2026-12-01T18:02:00.000Z' } } });
    // 08:00 in Prague is 07:00 UTC. A wake of containers only starts 8 minutes before.
    await tick('2026-12-02T06:51:00Z');
    expect(started).toEqual([]);
    await tick('2026-12-02T06:52:00Z');
    expect(started).toEqual([
      { runId: 'wake-20261202T065200Z-1', action: 'wake', subjectId: 'awake-schedule-20261202T065200Z' }
    ]);
  });

  test('leaves a stage alone that someone woke by hand, then puts it to sleep again under a new run ID', async () => {
    const woken = withRequest(
      { phase: 'awake' },
      {
        target: 'awake',
        source: 'manual',
        awakeHours: power.awakeHours,
        stopsDatabase: false,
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

    expect(quiet.keptRunningSeries).toEqual([[]]);

    // The sleep left the database running (a read replica outside the stack): its hours count as awake (review P1 7).
    const kept = harness({ state: { ...asleep, before: {}, data: { ...asleep.data, keptRunning: ['mainDb'] } } });
    await kept.tick('2026-12-01T20:00:00Z');
    expect(kept.keptRunningSeries).toEqual([['mainDb']]);

    const restarted = harness({ state: asleep, databaseRunning: true });
    await restarted.tick('2026-12-01T20:00:00Z');
    // A run of its own, which stops the databases again and nothing else.
    expect(restarted.started).toEqual([
      { runId: 'restop-20261201T200000Z-1', action: 'sleep', subjectId: 'asleep-restop-20261201T200000Z' }
    ]);
    expect(powerDataOf(restarted.power()).request).toMatchObject({ scope: 'databases' });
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
    // With them, when the awake hours next start: the Console's Sleep dialog says until when a sleep lasts.
    expect(powerDataOf(state())).toMatchObject({
      asleepHoursLast7Days: 1.1,
      statsAt: '2026-12-01T19:05:00.000Z',
      nextAwakeHoursAt: '2026-12-02T07:00:00.000Z'
    });
  });

  test('a deploy that turned whenIdle off clears its minutes at the next check, not an hour later', async () => {
    const { tick, power: state } = harness({
      state: {
        phase: 'awake',
        data: {
          since: '2026-12-01T07:00:00.000Z',
          asleepHoursLast7Days: 0,
          statsAt: '2026-12-01T09:00:00.000Z',
          nextChangeAt: '2026-12-01T18:00:00.000Z',
          idleAfterMinutes: 30
        }
      }
    });
    await tick('2026-12-01T09:05:00Z');
    expect(powerDataOf(state())).toMatchObject({ idleAfterMinutes: null, nextChangeAt: '2026-12-01T18:00:00.000Z' });
  });
});

describe('the power check and the review of PR #587', () => {
  const queues: StagePowerSettings = {
    ...power,
    queues: [{ resourceName: 'jobs', queueName: 'shop-staging-jobs', retentionSeconds: 3600, consumers: ['worker'] }]
  };
  const asleep: FeatureState = { phase: 'asleep', data: { since: '2026-12-01T18:02:00.000Z', lastWakeSeconds: 300 } };

  test('a queue message close to its retention wakes the stage outside the awake hours (finding 4)', async () => {
    // Retention one hour, margin 2 × 300 + 900 + 180 = 1680 s: a message older than 32 minutes is due.
    const young = harness({
      state: asleep,
      featureSettings: queues,
      ages: async () => ({ 'shop-staging-jobs': 1800 })
    });
    await young.tick('2026-12-01T22:00:00Z');
    expect(young.started).toEqual([]);
    const old = harness({ state: asleep, featureSettings: queues, ages: async () => ({ 'shop-staging-jobs': 1950 }) });
    await old.tick('2026-12-01T22:00:00Z');
    expect(old.started).toEqual([
      { runId: 'wake-20261201T220000Z-1', action: 'wake', subjectId: 'awake-queue-20261201T220000Z' }
    ]);
    expect(powerDataOf(old.power())).toMatchObject({
      request: { source: 'queue', target: 'awake' },
      heldAwakeUntil: '2026-12-01T22:30:00.000Z'
    });
  });

  test('a message that waits while CloudWatch has no age for its queue wakes the stage (Opus review, P1 1)', async () => {
    // SQS stops publishing the metrics of a queue nobody touched for six hours. The message's age is unknown.
    const waiting = harness({
      state: asleep,
      featureSettings: queues,
      ages: async () => ({}),
      waiting: async () => ({ 'shop-staging-jobs': 1 })
    });
    await waiting.tick('2026-12-02T01:30:00Z');
    expect(waiting.started).toEqual([
      { runId: 'wake-20261202T013000Z-1', action: 'wake', subjectId: 'awake-queue-20261202T013000Z' }
    ]);
    // An empty queue without a datapoint, and a queue whose young message CloudWatch already ages, wake nothing.
    const quietCases: [Record<string, number>, number][] = [
      [{}, 0],
      [{ 'shop-staging-jobs': 120 }, 1]
    ];
    for (const [ages, count] of quietCases) {
      const quiet = harness({
        state: asleep,
        featureSettings: queues,
        ages: async () => ages,
        waiting: async () => ({ 'shop-staging-jobs': count })
      });
      await quiet.tick('2026-12-02T01:30:00Z');
      expect(quiet.started).toEqual([]);
    }
  });

  test('the queues are not read while the stage is awake and should stay awake', async () => {
    let reads = 0;
    let counts = 0;
    const { tick } = harness({
      featureSettings: queues,
      ages: async () => {
        reads++;
        return {};
      },
      waiting: async () => {
        counts++;
        return {};
      }
    });
    await tick('2026-12-01T10:00:00Z');
    expect([reads, counts]).toEqual([0, 0]);
    await tick('2026-12-01T18:00:00Z');
    expect([reads, counts]).toEqual([1, 1]);
  });

  test('a wake by hand that comes in while the check decides is not overwritten, and no sleep starts (finding 5)', async () => {
    const {
      tick,
      started,
      power: state
    } = harness({
      beforeWrite: (store) => {
        const record = store.json<StageStateRecord>();
        record.features['stage-power'] = withRequest(undefined, {
          target: 'awake',
          source: 'manual',
          awakeHours: power.awakeHours,
          stopsDatabase: false,
          positivelyNonProduction: true,
          nowMs: Date.parse('2026-12-01T18:00:01Z')
        });
        store.set(JSON.stringify(record));
      }
    });
    await tick('2026-12-01T18:00:00Z');
    expect(started).toEqual([]);
    expect(powerDataOf(state())).toMatchObject({
      request: { target: 'awake', source: 'manual' },
      heldAwakeUntil: '2026-12-01T20:00:01.000Z'
    });
  });

  test('a check that keeps failing records a failure after three ticks, and the next tick that works removes it (finding 11)', async () => {
    const failing = harness({ state: { phase: 'awake' }, failStart: true });
    for (const time of ['2026-12-01T18:00:00Z', '2026-12-01T18:05:00Z']) {
      await failing.tick(time);
      expect(failing.power()!.failure).toBeUndefined();
    }
    await failing.tick('2026-12-01T18:10:00Z');
    expect(failing.power()).toMatchObject({
      data: { checkFailures: { count: 3, since: '2026-12-01T18:00:00.000Z', error: 'AccessDeniedException' } },
      failure: { operationId: 'stage-check', message: expect.stringContaining('The stage check has failed since') }
    });
    const working = harness({ state: failing.power() });
    await working.tick('2026-12-01T18:15:00Z');
    expect(working.power()!.failure).toBeUndefined();
    expect(powerDataOf(working.power()).checkFailures).toBeUndefined();
  });

  test('a stage marked as production by a rollback is woken, whatever the schedule says (finding 3)', async () => {
    // The dispatcher hands the check settings with the stage type in effect (`withStageTypeInEffect`): the record's
    // production mark turns the restored "non-production" off.
    const { tick, started } = harness({ state: asleep, production: true });
    await tick('2026-12-01T22:00:00Z');
    expect(started).toEqual([{ runId: 'wake-production-1', action: 'wake', subjectId: 'awake-production-production' }]);
  });
});

// PR "cross-feature interactions" P0 3: while the stage is paused (a lost CLI command left the lease), nothing wakes
// it for its queues. The check says so as soon as messages wait, with how long SQS keeps them.
describe('the power check while the stage is paused', () => {
  const featureSettings: StagePowerSettings = {
    ...power,
    queues: [
      {
        resourceName: 'jobs',
        queueName: 'shop-staging-jobs',
        queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/shop-staging-jobs',
        retentionSeconds: 4 * 86_400,
        consumers: ['worker']
      }
    ]
  };
  const warn = ({
    state,
    ages = {},
    waiting = {}
  }: {
    state: FeatureState | undefined;
    ages?: Record<string, number>;
    waiting?: Record<string, number>;
  }) =>
    createPowerCheck({
      oldestMessageAges: async () => ages,
      waitingMessages: async () => waiting
    }).whilePaused!({
      time: new Date('2026-12-01T22:00:00Z'),
      settings: settingsFor(),
      featureSettings: featureSettings as unknown as Record<string, unknown>,
      state,
      signal: new AbortController().signal,
      deadline: Number.MAX_SAFE_INTEGER,
      clientConfig: {
        region: 'eu-west-1',
        maxAttempts: 1,
        requestHandler: { requestTimeout: 1, connectionTimeout: 1 }
      },
      generation: 3,
      updateState: async () => {
        throw new Error('the paused power check writes nothing');
      },
      pause: { message: 'A deploy of this stage stopped without finishing.', recovery: 'stacktape deploy' },
      log: () => {}
    });
  const asleep: FeatureState = { phase: 'asleep', data: { since: '2026-12-01T18:02:00.000Z' } };

  test('a sleeping stage with waiting messages gets a warning long before they expire', async () => {
    expect(await warn({ state: asleep, ages: { 'shop-staging-jobs': 3 * 3600 } })).toBe(
      'The stage sleeps while messages wait for its stopped services: queue shop-staging-jobs (read by worker): the oldest has waited 3 hours, and SQS deletes a message after 4 days. While Stacktape is paused here, nothing wakes the stage for them. Once the pause ends, Stacktape wakes it before SQS deletes them.'
    );
    // CloudWatch has no age for a queue nobody touched for hours: the count from SQS counts.
    expect(await warn({ state: asleep, waiting: { 'shop-staging-jobs': 40 } })).toContain(
      'queue shop-staging-jobs (read by worker): 40 wait'
    );
  });

  test('an awake stage, and an empty queue, need no warning', async () => {
    expect(await warn({ state: { phase: 'awake' }, ages: { 'shop-staging-jobs': 3 * 3600 } })).toBeUndefined();
    expect(await warn({ state: undefined, waiting: { 'shop-staging-jobs': 40 } })).toBeUndefined();
    expect(await warn({ state: asleep, ages: { 'shop-staging-jobs': 0 }, waiting: { 'shop-staging-jobs': 0 } })).toBe(
      undefined
    );
  });
});
