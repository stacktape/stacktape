import { describe, expect, test } from 'bun:test';
import type { StageCheckEvent } from '../../stage-runtime/contracts';
import { createMemoryRecordStore } from '../../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../../stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../../stage-runtime/stage-state';
import type { StagePowerSettings } from '../../stagePower/contract';
import { powerDataOf } from '../../stagePower/decide';
import type { QueueDepth, RequestCounts } from '../../stagePower/idle';
import { runTick } from '../dispatch';
import { createPowerCheck } from './power';
import type { IdleReads } from './power-idle';

/**
 * `sleep.whenIdle` through the real dispatcher: what the check reads, the request it writes, and the run it starts.
 */

const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);

const whenIdle = {
  afterMinutes: 30,
  backgroundRequestsPerMinute: 3,
  entryPoints: [{ kind: 'http-api' as const, resourceName: 'api.httpApiGateway', logicalId: 'ApiHttpApi' }],
  queues: [{ resourceName: 'jobs', logicalId: 'JobsQueue' }],
  swaps: []
};

const settingsFor = ({ awakeHours = false, production = false } = {}) => {
  const power: StagePowerSettings = {
    ...(awakeHours && {
      // Monday to Friday, 08:00 to 19:00 in Prague: 07:00 to 18:00 UTC in December.
      awakeHours: {
        timezone: 'Europe/Prague',
        days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
        from: '08:00',
        to: '19:00'
      }
    }),
    whenIdle,
    targets: [],
    stillBilling: []
  };
  return buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-preview', projectName: 'shop', stage: 'preview', region: 'eu-west-1' },
    stageType: production
      ? { type: 'production', source: 'explicit', positivelyNonProduction: false }
      : { type: 'non-production', source: 'name', positivelyNonProduction: true },
    alertChannels: [],
    features: { 'stage-power': power }
  });
};

/** A stage that woke at 20:00 (UTC, a Tuesday) and has been awake since. */
const awakeSince = (iso: string): FeatureState => ({
  phase: 'awake',
  data: {
    since: iso,
    request: { id: `awake-visit-x`, target: 'awake', source: 'visit', at: iso },
    attempt: 1,
    heldAwakeUntil: null,
    heldAsleepUntil: null
  }
});

const asleepSince = (iso: string): FeatureState => ({
  phase: 'asleep',
  data: {
    since: iso,
    request: { id: 'asleep-idle-x', target: 'asleep', source: 'idle', at: iso },
    attempt: 1,
    heldAwakeUntil: null,
    heldAsleepUntil: null
  }
});

type Traffic = { requests?: RequestCounts[] | Error; queues?: QueueDepth[] | Error };

const harness = ({
  state: featureState,
  awakeHours = false,
  production = false,
  traffic = {}
}: {
  state?: FeatureState;
  awakeHours?: boolean;
  production?: boolean;
  traffic?: Traffic;
}) => {
  const settings = settingsFor({ awakeHours, production });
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
  const reads: { what: string; fromMs?: number; toMs?: number }[] = [];
  const current = { traffic };
  const idleReads = (): IdleReads => ({
    resources: async () =>
      new Map([
        ['ApiHttpApi', 'api123'],
        ['JobsQueue', 'https://sqs.eu-west-1.amazonaws.com/111111111111/shop-preview-jobs']
      ]),
    requestCounts: async (_entryPoints, { fromMs, toMs }) => {
      reads.push({ what: 'requests', fromMs, toMs });
      const { requests = [{ resourceName: 'api.httpApiGateway', complete: true, perMinute: [] }] } = current.traffic;
      if (requests instanceof Error) throw requests;
      return requests;
    },
    queueDepths: async () => {
      reads.push({ what: 'queues' });
      const { queues = [{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 0 }] } = current.traffic;
      if (queues instanceof Error) throw queues;
      return queues;
    }
  });
  const check = createPowerCheck({ databaseRunning: async () => false, putMetric: async () => {}, idleReads });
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
        startRun: async ({ runId, action, subjectId }) => {
          started.push({ runId, action, ...(subjectId && { subjectId }) });
          return 'accepted';
        },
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
    reads,
    setTraffic: (next: Traffic) => {
      current.traffic = next;
    },
    power: () => state.json<StageStateRecord>().features['stage-power']
  };
};

describe('whenIdle: an awake stage that nobody uses goes to sleep', () => {
  test('after afterMinutes without requests or queued work, an idle request and a sleep run', async () => {
    const { tick, started, reads, power } = harness({ state: awakeSince('2026-12-01T20:00:00Z') });
    await tick('2026-12-01T20:35:00Z');
    // The window ends two minutes before the tick and is 30 minutes long: it starts after the wake.
    expect(reads).toEqual([
      { what: 'requests', fromMs: at('2026-12-01T20:03:00Z'), toMs: at('2026-12-01T20:33:00Z') },
      { what: 'queues' }
    ]);
    expect(powerDataOf(power()).request).toMatchObject({ target: 'asleep', source: 'idle' });
    expect(powerDataOf(power())).toMatchObject({ heldAwakeUntil: null, heldAsleepUntil: null });
    expect(started).toEqual([
      { runId: 'sleep-20261201T203500Z-1', action: 'sleep', subjectId: 'asleep-idle-20261201T203500Z' }
    ]);
  });

  test('not before a whole window has passed since the wake', async () => {
    const { tick, started, reads } = harness({ state: awakeSince('2026-12-01T20:00:00Z') });
    await tick('2026-12-01T20:30:00Z');
    expect(reads).toEqual([]);
    expect(started).toEqual([]);
  });

  test('a stage that never changed state is watched from the first check on', async () => {
    const { tick, started, reads, power } = harness({});
    await tick('2026-12-01T20:00:00Z');
    expect(powerDataOf(power()).idleWatchSince).toBe('2026-12-01T20:00:00.000Z');
    expect(reads).toEqual([]);
    await tick('2026-12-01T20:35:00Z');
    expect(started.map(({ action }) => action)).toEqual(['sleep']);
  });

  const busy: [string, Traffic][] = [
    [
      'a minute with more requests than a monitor makes',
      {
        requests: [
          {
            resourceName: 'api.httpApiGateway',
            complete: true,
            perMinute: [
              { at: at('2026-12-01T20:10:00Z'), count: 3 },
              { at: at('2026-12-01T20:20:00Z'), count: 9 }
            ]
          }
        ]
      }
    ],
    ['a message waiting in a queue', { queues: [{ resourceName: 'jobs', visible: 1, inFlight: 0, delayed: 0 }] }],
    ['a message being worked on', { queues: [{ resourceName: 'jobs', visible: 0, inFlight: 1, delayed: 0 }] }],
    ['a delayed message', { queues: [{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 2 }] }],
    ['request counts that could not be read', { requests: new Error('throttled') }],
    [
      'request counts that came back incomplete',
      { requests: [{ resourceName: 'api', complete: false, perMinute: [] }] }
    ],
    ['queues that could not be read', { queues: new Error('AccessDenied') }]
  ];
  test.each(busy)('stays awake with %s', async (_name, traffic) => {
    const { tick, started, power } = harness({ state: awakeSince('2026-12-01T20:00:00Z'), traffic });
    await tick('2026-12-01T20:35:00Z');
    expect(started).toEqual([]);
    expect(powerDataOf(power()).request?.source).toBe('visit');
  });

  test('an uptime monitor alone does not keep it awake', async () => {
    // Three probes a minute, every minute: one check from three regions.
    const perMinute = Array.from({ length: 30 }, (_, index) => ({
      at: at('2026-12-01T20:03:00Z') + index * MINUTE,
      count: 3
    }));
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      traffic: { requests: [{ resourceName: 'api.httpApiGateway', complete: true, perMinute }] }
    });
    await tick('2026-12-01T20:35:00Z');
    expect(started.map(({ action }) => action)).toEqual(['sleep']);
  });

  test('two entry points count together', async () => {
    const minute = at('2026-12-01T20:10:00Z');
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      traffic: {
        requests: [
          { resourceName: 'api', complete: true, perMinute: [{ at: minute, count: 2 }] },
          { resourceName: 'web', complete: true, perMinute: [{ at: minute, count: 2 }] }
        ]
      }
    });
    await tick('2026-12-01T20:35:00Z');
    expect(started).toEqual([]);
  });

  test('reads nothing while a wake by hand or a deploy holds the stage awake', async () => {
    const state = awakeSince('2026-12-01T20:00:00Z');
    state.data = { ...state.data, heldAwakeUntil: '2026-12-01T22:00:00.000Z' };
    const { tick, started, reads } = harness({ state });
    await tick('2026-12-01T21:00:00Z');
    expect(reads).toEqual([]);
    expect(started).toEqual([]);
  });

  test('reads nothing inside the awake hours, and sleeps once unused after them', async () => {
    // Tuesday 10:00 UTC is 11:00 in Prague: awake hours.
    const state = awakeSince('2026-12-01T07:00:00Z');
    const { tick, started, reads } = harness({ state, awakeHours: true });
    await tick('2026-12-01T10:00:00Z');
    expect(reads).toEqual([]);
    // 18:00 UTC is 19:00 in Prague: the hours end, but the stage does not sleep at that minute.
    await tick('2026-12-01T18:00:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261201T180000Z-1', action: 'sleep', subjectId: 'asleep-idle-20261201T180000Z' }
    ]);
  });

  test('used at the end of the awake hours, it stays awake past them', async () => {
    const minute = at('2026-12-01T17:55:00Z');
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T07:00:00Z'),
      awakeHours: true,
      traffic: { requests: [{ resourceName: 'api', complete: true, perMinute: [{ at: minute, count: 40 }] }] }
    });
    await tick('2026-12-01T18:00:00Z');
    expect(started).toEqual([]);
  });

  test('never in production', async () => {
    const { tick, started, reads } = harness({ state: awakeSince('2026-12-01T20:00:00Z'), production: true });
    await tick('2026-12-01T20:35:00Z');
    expect(reads).toEqual([]);
    expect(started).toEqual([]);
  });
});

describe('whenIdle: work that arrives while the stage sleeps wakes it', () => {
  test('a message in a worker queue: a work request and a wake run', async () => {
    const { tick, started, power } = harness({
      state: asleepSince('2026-12-01T21:00:00Z'),
      traffic: { queues: [{ resourceName: 'jobs', visible: 1, inFlight: 0, delayed: 0 }] }
    });
    await tick('2026-12-01T23:00:00Z');
    expect(powerDataOf(power()).request).toMatchObject({ target: 'awake', source: 'work' });
    expect(started).toEqual([
      { runId: 'wake-20261201T230000Z-1', action: 'wake', subjectId: 'awake-work-20261201T230000Z' }
    ]);
  });

  test('also a delayed message', async () => {
    const { tick, started } = harness({
      state: asleepSince('2026-12-01T21:00:00Z'),
      traffic: { queues: [{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 1 }] }
    });
    await tick('2026-12-01T23:00:00Z');
    expect(started.map(({ action }) => action)).toEqual(['wake']);
  });

  test('an empty queue, or one that cannot be read, leaves it asleep', async () => {
    for (const queues of [[{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 0 }], new Error('timeout')]) {
      const { tick, started } = harness({ state: asleepSince('2026-12-01T21:00:00Z'), traffic: { queues } });
      await tick('2026-12-01T23:00:00Z');
      expect(started).toEqual([]);
    }
  });

  test('no message waits for the stage longer than one check, whenever it arrives in a week of sleep', async () => {
    // A message's retention is at least a minute and 4 days by default; the stage starts waking at the first check
    // after the message arrived, so a message never reaches the end of its retention because the stage slept.
    const retentionMs = 4 * 24 * 60 * MINUTE;
    const sleptAt = at('2026-12-01T21:00:00Z');
    for (const arrivalMinutes of [1, 7, 61, 24 * 60 + 3, 3 * 24 * 60 + 59, 6 * 24 * 60 + 58]) {
      const arrival = sleptAt + arrivalMinutes * MINUTE;
      const { tick, started, setTraffic } = harness({ state: asleepSince(new Date(sleptAt).toISOString()) });
      let wokeAt: number | undefined;
      for (let time = sleptAt + 5 * MINUTE; time <= sleptAt + 7 * 24 * 60 * MINUTE && !wokeAt; time += 5 * MINUTE) {
        setTraffic({
          queues: [{ resourceName: 'jobs', visible: time >= arrival ? 1 : 0, inFlight: 0, delayed: 0 }]
        });
        await tick(new Date(time).toISOString());
        if (started.length) wokeAt = time;
      }
      expect(wokeAt).toBeDefined();
      expect(wokeAt! - arrival).toBeLessThan(5 * MINUTE);
      expect(wokeAt! - arrival).toBeLessThan(retentionMs);
    }
  });
});
