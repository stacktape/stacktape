import type { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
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
import { type ActivitySource, type IdleReads, type StackResource, createIdleReads, entryPointsOf } from './power-idle';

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
  traffic = {},
  reads: givenReads
}: {
  state?: FeatureState;
  awakeHours?: boolean;
  production?: boolean;
  uptimeProbes?: number;
  traffic?: Traffic;
  /** Reads to use instead of the counts in `traffic`. */
  reads?: IdleReads;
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
  const check = createPowerCheck({
    databaseRunning: async () => false,
    putMetric: async () => {},
    idleReads: givenReads ? () => givenReads : idleReads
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
    [
      // The review's case: a dashboard that polls every 30 seconds makes 2 requests a minute.
      'a dashboard that polls every 30 seconds',
      { requests: [counts('ApiHttpApi', everyMinute('2026-12-01T20:03:00Z', 32, 2))] }
    ],
    [
      // A page load at 20:34 is in the window of the 20:35 check once published; before, the window ended at 20:33.
      'a page opened a minute before the check',
      { requests: [counts('ApiHttpApi', [{ at: at('2026-12-01T20:34:00Z'), count: 4 }])] }
    ],
    [
      'a page load through a CDN only',
      { requests: [counts('CdnDistribution', [{ at: at('2026-12-01T20:20:00Z'), count: 4 }], 'edge')] }
    ],
    [
      'three answered requests spread over the window',
      {
        requests: [
          counts('ApiHttpApi', [
            { at: at('2026-12-01T20:05:00Z'), count: 1 },
            { at: at('2026-12-01T20:17:00Z'), count: 1 },
            { at: at('2026-12-01T20:30:00Z'), count: 1 }
          ])
        ]
      }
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

  test('one or two stray answered requests in the window do not keep it awake', async () => {
    // Internet scanners reach a public address alone or in pairs, every 10 to 20 minutes.
    for (const requests of [
      [{ at: at('2026-12-01T20:20:00Z'), count: 1 }],
      [{ at: at('2026-12-01T20:11:00Z'), count: 2 }],
      [
        { at: at('2026-12-01T20:04:00Z'), count: 1 },
        { at: at('2026-12-01T20:31:00Z'), count: 1 }
      ]
    ]) {
      const { tick, started } = harness({
        state: awakeSince('2026-12-01T20:00:00Z'),
        traffic: { requests: [counts('ApiHttpApi', requests)] }
      });
      await tick('2026-12-01T20:35:00Z');
      expect(started.map(({ action }) => action)).toEqual(['sleep']);
    }
  });

  test("the config's uptime checks alone do not keep it awake, three requests more do", async () => {
    // One uptime check from three regions: three probes a minute, every minute.
    const probes = everyMinute('2026-12-01T20:03:00Z', 32, 3);
    const quiet = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: { requests: [counts('ApiHttpApi', probes)] }
    });
    await quiet.tick('2026-12-01T20:35:00Z');
    expect(quiet.started.map(({ action }) => action)).toEqual(['sleep']);

    // A probe that falls into the next minute leaves 4 in one minute and 2 in the other: not use.
    const jittered = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: {
        requests: [
          counts(
            'ApiHttpApi',
            probes.map((minute, index) => ({ ...minute, count: index === 9 ? 4 : index === 10 ? 2 : 3 }))
          )
        ]
      }
    });
    await jittered.tick('2026-12-01T20:35:00Z');
    expect(jittered.started.map(({ action }) => action)).toEqual(['sleep']);

    const used = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      uptimeProbes: 3,
      traffic: {
        requests: [
          counts(
            'ApiHttpApi',
            probes.map((minute, index) => ({ ...minute, count: index === 9 ? 6 : 3 }))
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
    // Two requests at the API and one at the load balancer: three in the window, though neither has three alone.
    const { tick, started } = harness({
      state: awakeSince('2026-12-01T20:00:00Z'),
      traffic: {
        requests: [
          counts('ApiHttpApi', [{ at: at('2026-12-01T20:10:00Z'), count: 2 }]),
          counts('WebLoadBalancer', [{ at: at('2026-12-01T20:25:00Z'), count: 1 }])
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

  test('unused shortly before the awake hours, it stays awake for them', async () => {
    // Woken at 05:00 UTC on Wednesday and unused since. The awake hours start at 07:00 UTC and their wake, of
    // containers only, at 06:52.
    const { tick, started } = harness({ state: awakeSince('2026-12-02T05:00:00Z'), awakeHours: true });
    // More than 30 minutes before that wake, an unused stage goes to sleep.
    await tick('2026-12-02T06:20:00Z');
    expect(started).toEqual([
      { runId: 'sleep-20261202T062000Z-1', action: 'sleep', subjectId: 'asleep-idle-20261202T062000Z' }
    ]);
    // Within 30 minutes of it, the check reads nothing and asks for no sleep: it would end before it saved anything.
    const later = harness({ state: awakeSince('2026-12-02T05:00:00Z'), awakeHours: true });
    await later.tick('2026-12-02T06:25:00Z');
    expect(later.reads).toEqual([]);
    expect(later.started).toEqual([]);
    expect(powerDataOf(later.power()).request?.source).toBe('visit');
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

describe('whenIdle: what the check reads from CloudWatch counts as use', () => {
  /**
   * One request: where it arrived, when, and the status it got. `answeredBy: 'load-balancer'` is a response the load
   * balancer gave itself (no rule matched, a redirect to HTTPS), which never reached the app.
   */
  type Request = {
    at: string;
    status: number;
    via: 'api123' | 'app/shop-web/50dc6c495c0c9188' | 'E2QWRUHAPOMQZL';
    answeredBy?: 'app' | 'load-balancer';
  };

  /** What CloudWatch publishes for these requests, per metric and minute, as AWS names and computes them. */
  const fakeCloudWatch = (requests: Request[]) => {
    const asked: string[] = [];
    const valueOf = (name: string, inMinute: Request[]): number | undefined => {
      const classOf = (status: number) => Math.floor(status / 100);
      const byApp = inMinute.filter(({ answeredBy = 'app' }) => answeredBy === 'app');
      const targetCode = /^HTTPCode_Target_(\d)XX_Count$/.exec(name);
      if (targetCode) return byApp.filter(({ status }) => classOf(status) === Number(targetCode[1])).length;
      if (name === 'RequestCount' || name === 'Count' || name === 'Requests') return inMinute.length;
      if (name === '4xx') return inMinute.filter(({ status }) => classOf(status) === 4).length;
      if (name === '4xxErrorRate') {
        return (100 * inMinute.filter(({ status }) => classOf(status) === 4).length) / inMinute.length;
      }
      return undefined;
    };
    const send = async (command: unknown) => {
      const input = (command as GetMetricDataCommand).input;
      const MetricDataResults = (input.MetricDataQueries ?? []).map(({ Id, MetricStat }) => {
        const name = MetricStat!.Metric!.MetricName!;
        const dimension = MetricStat!.Metric!.Dimensions![0]!.Value;
        asked.push(name);
        const minutes = new Map<number, Request[]>();
        for (const request of requests.filter(({ via }) => via === dimension)) {
          const minute = Math.floor(at(request.at) / MINUTE) * MINUTE;
          if (minute < input.StartTime!.getTime() || minute >= input.EndTime!.getTime()) continue;
          minutes.set(minute, [...(minutes.get(minute) ?? []), request]);
        }
        // A minute without requests has no datapoint; a metric AWS does not publish has none at all.
        const points = [...minutes].flatMap(([minute, inMinute]) => {
          const value = valueOf(name, inMinute);
          return value === undefined || value === 0 ? [] : [{ minute, value }];
        });
        return {
          Id,
          StatusCode: 'Complete' as const,
          Timestamps: points.map(({ minute }) => new Date(minute)),
          Values: points.map(({ value }) => value)
        };
      });
      return { MetricDataResults };
    };
    return { asked, cloudWatchIn: () => ({ send }) as unknown as Pick<CloudWatchClient, 'send'> };
  };

  const resources = new Map<string, StackResource>([
    ['ApiHttpApi', { physicalId: 'api123', type: 'AWS::ApiGatewayV2::Api' }],
    [
      'WebLoadBalancer',
      {
        physicalId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-web/50dc6c495c0c9188',
        type: 'AWS::ElasticLoadBalancingV2::LoadBalancer'
      }
    ],
    ['WebCdn', { physicalId: 'E2QWRUHAPOMQZL', type: 'AWS::CloudFront::Distribution' }],
    [
      'JobsQueue',
      { physicalId: 'https://sqs.eu-west-1.amazonaws.com/111111111111/shop-preview-jobs', type: 'AWS::SQS::Queue' }
    ]
  ]);

  /** The stage, awake since 20:00, with these requests in CloudWatch, checked at 20:35. */
  const checkWith = async (
    requests: Request[],
    { since = '2026-12-01T20:00:00Z', time = '2026-12-01T20:35:00Z' } = {}
  ) => {
    const cloudWatch = fakeCloudWatch(requests);
    const real = createIdleReads({
      clientConfig: {
        region: 'eu-west-1',
        maxAttempts: 1,
        requestHandler: { requestTimeout: 1, connectionTimeout: 1 }
      },
      signal: new AbortController().signal,
      cloudWatchIn: cloudWatch.cloudWatchIn
    });
    const reads: IdleReads = {
      ...real,
      resources: async () => resources,
      queueDepths: async () => [{ resourceName: 'jobs', visible: 0, inFlight: 0, delayed: 0 }]
    };
    const { tick, started } = harness({ state: awakeSince(since), reads });
    await tick(time);
    return { slept: started.some(({ action }) => action === 'sleep'), asked: cloudWatch.asked };
  };

  const LOAD_BALANCER = 'app/shop-web/50dc6c495c0c9188' as const;

  test('4 stray requests the app answered with a 404 over 30 minutes: the stage sleeps', async () => {
    const { slept, asked } = await checkWith([
      { at: '2026-12-01T20:05:10Z', status: 404, via: LOAD_BALANCER },
      { at: '2026-12-01T20:14:40Z', status: 404, via: LOAD_BALANCER },
      { at: '2026-12-01T20:22:05Z', status: 404, via: 'api123' },
      { at: '2026-12-01T20:31:30Z', status: 404, via: LOAD_BALANCER }
    ]);
    expect(slept).toBe(true);
    // The load balancer's total `RequestCount` would count the 404s; the per-target counts by status do not.
    expect(asked).not.toContain('RequestCount');
    expect(asked).toEqual(
      expect.arrayContaining([
        'HTTPCode_Target_2XX_Count',
        'HTTPCode_Target_3XX_Count',
        'HTTPCode_Target_5XX_Count',
        'Count',
        '4xx',
        'Requests',
        '4xxErrorRate'
      ])
    );
  });

  test("the rehearsal's preview: what reached its load balancer after the deploy lets it sleep", async () => {
    // B10, 2 Dec 2026, `pr-10` (`afterMinutes: 30`), from CloudWatch per minute: the app answered 21:51 with a 200 and a
    // 404, 22:12 with a 200, 22:26 with a 404; at 21:33 the load balancer itself answered a 4xx and a redirect. Counted
    // by `RequestCount`, every check saw use and the preview never slept. Counted as answered, no window holds 3.
    const recorded: Request[] = [
      { at: '2026-12-02T21:33:20Z', status: 404, via: LOAD_BALANCER, answeredBy: 'load-balancer' },
      { at: '2026-12-02T21:33:21Z', status: 301, via: LOAD_BALANCER, answeredBy: 'load-balancer' },
      { at: '2026-12-02T21:51:10Z', status: 200, via: LOAD_BALANCER },
      { at: '2026-12-02T21:51:11Z', status: 404, via: LOAD_BALANCER },
      { at: '2026-12-02T22:12:40Z', status: 200, via: LOAD_BALANCER },
      { at: '2026-12-02T22:26:05Z', status: 404, via: LOAD_BALANCER }
    ];
    for (const time of ['2026-12-02T21:53:00Z', '2026-12-02T22:23:00Z', '2026-12-02T22:28:00Z']) {
      expect((await checkWith(recorded, { since: '2026-12-02T21:17:30Z', time })).slept).toBe(true);
    }
  });

  test('a dashboard that polls every 30 seconds: the stage stays awake', async () => {
    const polls = Array.from({ length: 64 }, (_, index) => ({
      at: new Date(at('2026-12-01T20:03:00Z') + index * 30_000).toISOString(),
      status: 200,
      via: 'api123' as const
    }));
    expect((await checkWith(polls)).slept).toBe(false);
  });

  test('one page load, several 200s in a minute: the stage stays awake', async () => {
    const pageLoad = ['20:20:01', '20:20:01', '20:20:02', '20:20:02', '20:20:03'].map((time) => ({
      at: `2026-12-01T${time}Z`,
      status: 200,
      via: LOAD_BALANCER
    }));
    expect((await checkWith(pageLoad)).slept).toBe(false);
  });

  test('a page load through the CDN stays awake; 4xx answers at the CDN do not count', async () => {
    const throughCdn = (status: number) =>
      ['20:20:01', '20:20:01', '20:20:02', '20:20:02'].map((time) => ({
        at: `2026-12-01T${time}Z`,
        status,
        via: 'E2QWRUHAPOMQZL' as const
      }));
    expect((await checkWith(throughCdn(200))).slept).toBe(false);
    expect((await checkWith(throughCdn(403))).slept).toBe(true);
  });

  test("answers the load balancer gave itself do not count, an app's 5xx does", async () => {
    const minute = (status: number, answeredBy: Request['answeredBy']) =>
      ['20:20:01', '20:20:02', '20:20:03', '20:20:04'].map((time) => ({
        at: `2026-12-01T${time}Z`,
        status,
        via: LOAD_BALANCER,
        answeredBy
      }));
    // No rule matched, or a redirect to HTTPS: the app never saw these.
    expect((await checkWith([...minute(404, 'load-balancer'), ...minute(301, 'load-balancer')])).slept).toBe(true);
    // A page that fails is still someone using the stage.
    expect((await checkWith(minute(500, 'app'))).slept).toBe(false);
  });
});
