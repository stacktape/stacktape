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
import { type ActivitySource, type IdleReads, type StackResource, entryPointsOf } from './power-idle';

/**
 * `sleep.whenIdle` through the real dispatcher: what the check reads, the request it writes, and the run it starts.
 */

const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);

const whenIdle = {
  afterMinutes: 30,
  backgroundRequestsPerMinute: 0,
  queues: [{ resourceName: 'jobs', logicalId: 'JobsQueue' }],
  swaps: []
};

const settingsFor = ({ awakeHours = false, production = false, uptimeProbes = 0 } = {}) => {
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
    whenIdle: { ...whenIdle, backgroundRequestsPerMinute: uptimeProbes },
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

/** One entry point's counts per minute. */
const counts = (
  resourceName: string,
  perMinute: { at: number; count: number }[],
  layer: RequestCounts['layer'] = 'origin'
): RequestCounts => ({ resourceName, layer, complete: true, perMinute });

/** The same count in every minute of a window. */
const everyMinute = (fromIso: string, minutes: number, count: number) =>
  Array.from({ length: minutes }, (_, index) => ({ at: at(fromIso) + index * MINUTE, count }));

const STACK_RESOURCES = new Map<string, StackResource>([
  ['ApiHttpApi', { physicalId: 'api123', type: 'AWS::ApiGatewayV2::Api' }],
  [
    'JobsQueue',
    { physicalId: 'https://sqs.eu-west-1.amazonaws.com/111111111111/shop-preview-jobs', type: 'AWS::SQS::Queue' }
  ]
]);

const harness = ({
  state: featureState,
  awakeHours = false,
  production = false,
  uptimeProbes = 0,
  traffic = {}
}: {
  state?: FeatureState;
  awakeHours?: boolean;
  production?: boolean;
  uptimeProbes?: number;
  traffic?: Traffic;
}) => {
  const settings = settingsFor({ awakeHours, production, uptimeProbes });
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
  const reads: { what: string; fromMs?: number; toMs?: number; sources?: ActivitySource[] }[] = [];
  const current = { traffic };
  const idleReads = (): IdleReads => ({
    resources: async () => STACK_RESOURCES,
    requestCounts: async (sources, { fromMs, toMs }) => {
      reads.push({ what: 'requests', fromMs, toMs, sources });
      const { requests = [counts('ApiHttpApi', [])] } = current.traffic;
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
    // The window ends at the tick: a request of the last minutes counts once CloudWatch has published it. It holds 30
    // minutes that surely are published, and starts after the wake. It covers the stack's HTTP API, and the messages
    // the worker's queue received and deleted.
    expect(reads).toEqual([
      {
        what: 'requests',
        fromMs: at('2026-12-01T20:03:00Z'),
        toMs: at('2026-12-01T20:35:00Z'),
        sources: [
          { kind: 'http-api', resourceName: 'ApiHttpApi', dimension: 'api123' },
          { kind: 'queue', resourceName: 'jobs', dimension: 'shop-preview-jobs' }
        ]
      },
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
    ['a single request', { requests: [counts('ApiHttpApi', [{ at: at('2026-12-01T20:20:00Z'), count: 1 }])] }],
    [
      // The review's case: a dashboard that polls every 30 seconds makes 2 requests a minute.
      'a dashboard that polls every 30 seconds',
      { requests: [counts('ApiHttpApi', everyMinute('2026-12-01T20:03:00Z', 32, 2))] }
    ],
    [
      // A request at 20:34 is in the window of the 20:35 check once published; before, the window ended at 20:33.
      'a page opened a minute before the check',
      { requests: [counts('ApiHttpApi', [{ at: at('2026-12-01T20:34:00Z'), count: 1 }])] }
    ],
    [
      'a request through a CDN only',
      { requests: [counts('CdnDistribution', [{ at: at('2026-12-01T20:20:00Z'), count: 1 }], 'edge')] }
    ],
    [
      // The review's case: the worker received a job at 20:30 and deleted it at 20:34. The queue is empty now.
      'a worker that finished a job a minute ago',
      {
        requests: [
          counts('ApiHttpApi', []),
          counts(
            'jobs',
            [
              { at: at('2026-12-01T20:30:00Z'), count: 1 },
              { at: at('2026-12-01T20:34:00Z'), count: 1 }
            ],
            'queue'
          )
        ]
      }
    ],
    ['a message waiting in a queue', { queues: [{ resourceName: 'jobs', visible: 1, inFlight: 0, delayed: 0 }] }],
    ['a message being worked on', { queues: [{ resourceName: 'jobs', visible: 0, inFlight: 1, delayed: 0 }] }],
    ['a delayed message', { queues: [{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 2 }] }],
    ['request counts that could not be read', { requests: new Error('throttled') }],
    ['request counts that came back incomplete', { requests: [{ ...counts('ApiHttpApi', []), complete: false }] }],
    ['queues that could not be read', { queues: new Error('AccessDenied') }]
  ];
  test.each(busy)('stays awake with %s', async (_name, traffic) => {
    const { tick, started, power } = harness({ state: awakeSince('2026-12-01T20:00:00Z'), traffic });
    await tick('2026-12-01T20:35:00Z');
    expect(started).toEqual([]);
    expect(powerDataOf(power()).request?.source).toBe('visit');
  });

  test("the config's uptime checks alone do not keep it awake, one request more does", async () => {
    // One uptime check from three regions: three probes a minute, every minute.
    const probes = everyMinute('2026-12-01T20:03:00Z', 32, 3);
    const quiet = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: { requests: [counts('ApiHttpApi', probes)] }
    });
    await quiet.tick('2026-12-01T20:35:00Z');
    expect(quiet.started.map(({ action }) => action)).toEqual(['sleep']);

    const used = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: {
        requests: [
          counts(
            'ApiHttpApi',
            probes.map((minute, index) => ({ ...minute, count: index === 9 ? 4 : 3 }))
          )
        ]
      }
    });
    await used.tick('2026-12-01T20:35:00Z');
    expect(used.started).toEqual([]);
  });

  test('an uptime check of a CDN address counts once, though the CDN and the API behind it both see it', async () => {
    const probes = everyMinute('2026-12-01T20:03:00Z', 32, 3);
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: { requests: [counts('CdnDistribution', probes, 'edge'), counts('ApiHttpApi', probes)] }
    });
    await tick('2026-12-01T20:35:00Z');
    expect(started.map(({ action }) => action)).toEqual(['sleep']);
  });

  test('two entry points count together', async () => {
    const minute = at('2026-12-01T20:10:00Z');
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: {
        requests: [
          counts('ApiHttpApi', [{ at: minute, count: 2 }]),
          counts('WebLoadBalancer', [{ at: minute, count: 2 }])
        ]
      }
    });
    await tick('2026-12-01T20:35:00Z');
    expect(started).toEqual([]);
  });

  test('reads nothing while a wake runs', async () => {
    const state: FeatureState = {
      ...awakeSince('2026-12-01T20:00:00Z'),
      phase: 'waking',
      operation: {
        id: 'wake-1',
        kind: 'wake',
        startedAt: '2026-12-01T20:33:00Z',
        dueBy: '2026-12-01T21:33:00Z',
        runId: 'run'
      }
    };
    const { tick, started, reads } = harness({ state });
    await tick('2026-12-01T20:35:00Z');
    expect(reads).toEqual([]);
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
      traffic: { requests: [counts('ApiHttpApi', [{ at: minute, count: 40 }])] }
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

describe('whenIdle: work that arrives while the stage goes to sleep stops the sleep', () => {
  /** A sleep that began at 21:00 and is still stopping the database: its run wrote a heartbeat a minute ago. */
  const goingToSleep = (): FeatureState => ({
    phase: 'going-to-sleep',
    operation: {
      id: 'sleep-1',
      kind: 'sleep',
      startedAt: '2026-12-01T21:00:00Z',
      dueBy: '2026-12-01T22:00:00Z',
      runId: 'run-sleep'
    },
    data: {
      since: '2026-12-01T21:00:00Z',
      request: { id: 'asleep-idle-20261201T210000Z', target: 'asleep', source: 'idle', at: '2026-12-01T21:00:00Z' },
      attempt: 1,
      attemptAt: '2026-12-01T21:00:00Z',
      heartbeatAt: '2026-12-01T21:09:00Z',
      heldAwakeUntil: null,
      heldAsleepUntil: null
    }
  });

  test("the review's case: a message during the database's stop starts the wake at this check, not after the sleep", async () => {
    const { tick, started, power } = harness({
      state: goingToSleep(),
      traffic: { queues: [{ resourceName: 'jobs', visible: 1, inFlight: 0, delayed: 0 }] }
    });
    await tick('2026-12-01T21:10:00Z');
    // The request replaces the sleep's, so the sleep's run stops at its next round. The wake's run starts now and
    // takes the operation over, as a visit's does.
    expect(powerDataOf(power()).request).toMatchObject({ target: 'awake', source: 'work' });
    expect(started).toEqual([
      { runId: 'wake-20261201T211000Z-1', action: 'wake', subjectId: 'awake-work-20261201T211000Z' }
    ]);
    // A check while the runs work does not start it again.
    await tick('2026-12-01T21:11:00Z');
    expect(started).toHaveLength(1);
  });

  test('an empty queue lets the sleep go on', async () => {
    const { tick, started, power } = harness({ state: goingToSleep() });
    await tick('2026-12-01T21:10:00Z');
    expect(started).toEqual([]);
    expect(powerDataOf(power()).request?.source).toBe('idle');
  });
});

describe('whenIdle: where requests reach the stack', () => {
  test('every HTTP API, application load balancer, function URL and CDN, and nothing else', () => {
    const resources = new Map<string, StackResource>([
      ['ApiHttpApi', { physicalId: 'abc123', type: 'AWS::ApiGatewayV2::Api' }],
      [
        'WebLoadBalancer',
        {
          physicalId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-web/50dc6c495c0c9188',
          type: 'AWS::ElasticLoadBalancingV2::LoadBalancer'
        }
      ],
      [
        'InternalLoadBalancer',
        {
          physicalId:
            'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/internal-shop-ps/60dc6c495c0c9188',
          type: 'AWS::ElasticLoadBalancingV2::LoadBalancer'
        }
      ],
      [
        'TcpLoadBalancer',
        {
          physicalId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/net/shop-tcp/70dc6c495c0c9188',
          type: 'AWS::ElasticLoadBalancingV2::LoadBalancer'
        }
      ],
      [
        'WebFunctionUrl',
        {
          physicalId: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-preview-web:stp-live',
          type: 'AWS::Lambda::Url'
        }
      ],
      ['WebCdn', { physicalId: 'E2QWRUHAPOMQZL', type: 'AWS::CloudFront::Distribution' }],
      ['DbInstance', { physicalId: 'shop-preview-db', type: 'AWS::RDS::DBInstance' }]
    ]);
    expect(entryPointsOf(resources)).toEqual([
      { kind: 'http-api', resourceName: 'ApiHttpApi', dimension: 'abc123' },
      { kind: 'load-balancer', resourceName: 'WebLoadBalancer', dimension: 'app/shop-web/50dc6c495c0c9188' },
      {
        kind: 'load-balancer',
        resourceName: 'InternalLoadBalancer',
        dimension: 'app/internal-shop-ps/60dc6c495c0c9188'
      },
      { kind: 'function-url', resourceName: 'WebFunctionUrl', dimension: 'shop-preview-web' },
      { kind: 'cdn', resourceName: 'WebCdn', dimension: 'E2QWRUHAPOMQZL' }
    ]);
  });
});

describe('whenIdle: what the Console reads', () => {
  test('the record says how long the stage must go unused, so the end of the awake hours is not read as a sleep', async () => {
    // Tuesday 10:00 in Prague: inside the awake hours, which end at 19:00 (18:00 UTC).
    const { tick, started, power } = harness({ state: awakeSince('2026-12-01T08:00:00Z'), awakeHours: true });
    await tick('2026-12-01T09:00:00Z');
    expect(started).toEqual([]);
    expect(powerDataOf(power())).toMatchObject({ idleAfterMinutes: 30, nextChangeAt: '2026-12-01T18:00:00.000Z' });
  });
});
