import { describe, expect, test } from 'bun:test';
import {
  emptySpendData,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop
} from '../../../spendStop/contract';
import { computeBaseline, decideSpend, markAlerted, MIN_HISTORY_HOURS, type SubjectRates } from './decide';
import { testPrices } from './spend.fixture';

const WINDOW = 300_000;
const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-01T12:05:00Z');
/** The two complete windows the check decides on: 11:55 and 12:00 minus the settle time are already over at NOW. */
const W1 = NOW - 3 * WINDOW;
const W2 = NOW - 2 * WINDOW;

const settings = (overrides: Partial<SpendProtectionSettings> = {}): SpendProtectionSettings => ({
  alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
  subjects: [
    {
      meter: 'lambda',
      resourceName: 'worker',
      functionName: 'shop-worker',
      functionLogicalId: 'WorkerFunction',
      memoryMb: 1024,
      arm: false,
      provisionedConcurrency: false,
      triggers: [{ mappingLogicalId: 'WorkerEventSourceMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }]
    },
    {
      meter: 'lambda',
      resourceName: 'api',
      functionName: 'shop-api',
      functionLogicalId: 'ApiFunction',
      memoryMb: 512,
      arm: false,
      provisionedConcurrency: false,
      triggers: []
    },
    {
      meter: 'lambda',
      resourceName: 'warm',
      functionName: 'shop-warm',
      functionLogicalId: 'WarmFunction',
      memoryMb: 512,
      arm: false,
      provisionedConcurrency: true,
      triggers: []
    },
    {
      meter: 'fargate',
      resourceName: 'web',
      clusterLogicalId: 'WebCluster',
      serviceLogicalId: 'WebService',
      scaling: { scalableTargetLogicalId: 'WebTarget', minInstances: 1, maxInstances: 10 },
      vcpu: 1,
      memoryGb: 2,
      arm: false
    },
    { meter: 'aurora-acu', resourceName: 'db', instanceLogicalIds: ['DbInstance0'] }
  ],
  discover: [],
  prices: testPrices,
  ...overrides
});

const rates = (key: string, first: number, second: number): SubjectRates => {
  const [resourceName, meter] = key.split(':') as [string, SubjectRates['meter']];
  return {
    key,
    resourceName,
    meter,
    rates: [
      { start: W1, usdPerHour: first },
      { start: W2, usdPerHour: second }
    ]
  };
};

const withHistory = (keys: string[], usdPerHour = 0.5, historyHours = 48): SpendData => {
  const data = emptySpendData();
  for (const key of keys) {
    data.baselines[key] = { usdPerHour, historyHours, computedAt: new Date(NOW - 10 * 60_000).toISOString() };
    data.firstSeen[key] = new Date(NOW - historyHours * HOUR).toISOString();
  }
  return data;
};

const decide = ({
  data = emptySpendData(),
  windows,
  nonProduction = false,
  overrides
}: {
  data?: SpendData;
  windows: SubjectRates[];
  nonProduction?: boolean;
  overrides?: Partial<SpendProtectionSettings>;
}) =>
  decideSpend({
    now: NOW,
    settings: settings(overrides),
    positivelyNonProduction: nonProduction,
    stageName: 'staging',
    data,
    rates: windows
  });

describe('when spend protection alerts', () => {
  test('without enough history only the absolute rule applies, and nothing is stopped', () => {
    const quiet = decide({ windows: [rates('worker:lambda', 0.9, 0.9)] });
    expect(quiet.alerts).toEqual([]);
    const { alerts, data, runs } = decide({ windows: [rates('worker:lambda', 3, 4)], nonProduction: true });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.message).toContain(`it has too little history for a normal`);
    expect(data.events[0]!.normalUsdPerHour).toBeNull();
    expect(data.events[0]!.noStopReason).toContain(`less than ${MIN_HISTORY_HOURS} hours of history`);
    expect(data.stops).toEqual([]);
    expect(runs).toEqual([]);
  });

  test('with a normal it alerts only above both times-normal and the minimum, for two windows in a row', () => {
    const data = () => withHistory(['worker:lambda'], 0.5);
    // 4.9 times the normal: no alert.
    expect(decide({ data: data(), windows: [rates('worker:lambda', 2.45, 2.45)] }).alerts).toEqual([]);
    // Above five times normal, but only one window: no alert yet.
    expect(decide({ data: data(), windows: [rates('worker:lambda', 0.4, 9)] }).alerts).toEqual([]);
    // A small normal: ten times it is still below the $1 minimum.
    expect(
      decide({ data: withHistory(['worker:lambda'], 0.05), windows: [rates('worker:lambda', 0.5, 0.6)] }).alerts
    ).toEqual([]);
    const { alerts, data: next } = decide({ data: data(), windows: [rates('worker:lambda', 9, 12)] });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.message).toContain('worker (function compute and requests) spends about $12.00 an hour');
    expect(alerts[0]!.message).toContain('about 24 times its normal of $0.50 an hour');
    expect(next.events[0]!.since).toBe(new Date(W1).toISOString());
  });

  test('names the last deploy before the spending started', () => {
    const data = withHistory(['worker:lambda']);
    data.deploys = [{ at: new Date(NOW - 5 * HOUR).toISOString(), operation: 'deploy' }];
    const { alerts, data: next } = decide({ data, windows: [rates('worker:lambda', 9, 12)] });
    expect(next.events[0]!.deployBefore).toEqual(data.deploys[0]!);
    expect(alerts[0]!.message).toContain('The last deploy before it started at 2026-12-01 07:05 UTC');
  });
});

describe('what spend protection stops', () => {
  const over = (key: string) => rates(key, 9, 12);

  test('a queue-fed function on a non-production stage: its trigger is disabled without asking', () => {
    const { data, runs } = decide({
      data: withHistory(['worker:lambda']),
      windows: [over('worker:lambda')],
      nonProduction: true
    });
    expect(data.stops[0]).toMatchObject({ lever: 'disable-trigger', state: 'proposed', automatic: true });
    expect(runs).toEqual([
      { runId: expect.stringMatching(/^stop-[0-9a-f]{12}-\d{12}$/), action: 'stop', subjectId: data.stops[0]!.stopId }
    ]);
  });

  test('on a stage not known to be non-production it asks, and the alert says how to approve', () => {
    const { data, runs, alerts } = decide({ data: withHistory(['worker:lambda']), windows: [over('worker:lambda')] });
    expect(data.stops[0]).toMatchObject({ lever: 'disable-trigger', automatic: false });
    expect(runs).toEqual([]);
    expect(alerts[0]!.message).toContain(`stacktape spend approve ${data.stops[0]!.stopId} --stage staging`);
  });

  test('`stop: automatic` stops without asking on any stage; `stop: ask` and `never` do not', () => {
    // A normal of $0.10 an hour is about two tasks of 1 vCPU and 2 GB: the stop keeps three.
    const automatic = decide({
      data: withHistory(['web:fargate'], 0.1),
      windows: [over('web:fargate')],
      overrides: { stop: 'automatic' }
    });
    expect(automatic.data.stops[0]).toMatchObject({ lever: 'cap-tasks', automatic: true, capTo: 3 });
    const ask = decide({
      data: withHistory(['worker:lambda']),
      windows: [over('worker:lambda')],
      nonProduction: true,
      overrides: { stop: 'ask' }
    });
    expect(ask.data.stops[0]!.automatic).toBe(false);
    const never = decide({
      data: withHistory(['worker:lambda']),
      windows: [over('worker:lambda')],
      overrides: { stop: 'never' }
    });
    expect(never.data.stops).toEqual([]);
    expect(never.data.events[0]!.noStopReason).toContain('stop: never');
  });

  test("setting a function's concurrency to 0 always asks, and never for provisioned concurrency", () => {
    const zero = decide({
      data: withHistory(['api:lambda']),
      windows: [over('api:lambda')],
      nonProduction: true,
      overrides: { stop: 'automatic' }
    });
    expect(zero.data.stops[0]).toMatchObject({ lever: 'zero-concurrency', automatic: false });
    expect(zero.runs).toEqual([]);
    const warm = decide({ data: withHistory(['warm:lambda']), windows: [over('warm:lambda')], nonProduction: true });
    expect(warm.data.stops).toEqual([]);
    expect(warm.data.events[0]!.noStopReason).toContain('provisioned concurrency');
  });

  test('a database and other alert-only meters are never stopped', () => {
    const { data, alerts } = decide({
      data: withHistory(['db:aurora-acu']),
      windows: [over('db:aurora-acu')],
      nonProduction: true
    });
    expect(alerts).toHaveLength(1);
    expect(data.stops).toEqual([]);
    expect(data.events[0]!.noStopReason).toContain('only alerts');
  });

  test('nothing is stopped within 30 minutes after a deploy', () => {
    const data = withHistory(['worker:lambda']);
    data.deploys = [{ at: new Date(NOW - 10 * 60_000).toISOString(), operation: 'deploy' }];
    const { data: next, alerts } = decide({ data, windows: [over('worker:lambda')], nonProduction: true });
    expect(alerts).toHaveLength(1);
    expect(next.stops).toEqual([]);
    expect(next.events[0]!.noStopReason).toContain('a deploy ran less than 30 minutes before');
  });

  test('nothing is stopped within 30 minutes after the check first saw a resource', () => {
    const data = withHistory(['worker:lambda']);
    data.firstSeen['worker:lambda'] = new Date(NOW - 10 * 60_000).toISOString();
    expect(decide({ data, windows: [over('worker:lambda')], nonProduction: true }).data.stops).toEqual([]);
  });

  test('a deploy that makes the stage production disarms an automatic proposal', () => {
    const first = decide({
      data: withHistory(['worker:lambda']),
      windows: [over('worker:lambda')],
      nonProduction: true
    });
    const again = decide({ data: first.data, windows: [over('worker:lambda')], nonProduction: false });
    expect(again.runs).toEqual([]);
    expect(again.data.stops[0]!.automatic).toBe(false);
  });
});

describe('how events and stops end', () => {
  const activeStop = (overrides: Partial<SpendStop> = {}): SpendStop => ({
    stopId: 'worker.lambda.202612011150.disable-trigger',
    eventId: 'worker.lambda.202612011150',
    resourceName: 'worker',
    meter: 'lambda',
    lever: 'disable-trigger',
    state: 'active',
    automatic: true,
    proposedAt: new Date(NOW - HOUR).toISOString(),
    startedAt: new Date(NOW - HOUR).toISOString(),
    expiresAt: new Date(NOW + HOUR).toISOString(),
    estimatedUsdPerHour: 12,
    heldBack: null,
    projectedUsdNotSpent: null,
    before: {
      lever: 'disable-trigger',
      mappings: [{ uuid: 'u-1', logicalId: 'WorkerEventSourceMapping0', state: 'Enabled' }]
    },
    approvedAt: null,
    endedAt: null,
    endedBy: null,
    note: null,
    ...overrides
  });
  const withStop = (stop: SpendStop) => {
    const opened = decide({
      data: withHistory(['worker:lambda']),
      windows: [rates('worker:lambda', 9, 12)],
      nonProduction: true
    });
    const data = markAlerted(opened.data, opened.alerts, new Date(NOW).toISOString());
    data.events[0]!.stopId = stop.stopId;
    data.events[0]!.eventId = stop.eventId;
    data.stops = [stop];
    return data;
  };

  test('two windows back under the level end the event and send one more message', () => {
    const opened = decide({ data: withHistory(['db:aurora-acu']), windows: [rates('db:aurora-acu', 9, 12)] });
    const sent = markAlerted(opened.data, opened.alerts, new Date(NOW).toISOString());
    const ended = decide({ data: sent, windows: [rates('db:aurora-acu', 0.4, 0.3)] });
    expect(ended.data.events[0]!.endedAt).toBe(new Date(W2 + WINDOW).toISOString());
    expect(ended.alerts).toEqual([expect.objectContaining({ action: 'resolve' })]);
  });

  test('while a stop holds the cause back, low spending does not end the event; the projection and the waiting messages are kept', () => {
    const data = withStop(activeStop());
    const next = decideSpend({
      now: NOW,
      settings: settings(),
      positivelyNonProduction: true,
      stageName: 'staging',
      data,
      rates: [rates('worker:lambda', 0, 0)],
      liveStops: { [activeStop().stopId]: { status: 'in-effect', messagesWaiting: 420 } }
    });
    expect(next.data.events[0]!.endedAt).toBeNull();
    expect(next.data.stops[0]!.heldBack).toEqual({ messagesWaiting: 420, description: 'messages wait in the queue' });
    expect(next.data.stops[0]!.projectedUsdNotSpent).toBe(12);
  });

  test('an expired stop is released by a run; a stop a deploy changed or replaced is recorded as ended', () => {
    const expired = decideSpend({
      now: NOW,
      settings: settings(),
      positivelyNonProduction: true,
      stageName: 'staging',
      data: withStop(activeStop({ expiresAt: new Date(NOW - 1).toISOString() })),
      rates: []
    });
    expect(expired.runs).toEqual([expect.objectContaining({ action: 'release', subjectId: activeStop().stopId })]);
    for (const [status, endedBy] of [
      ['changed', 'deploy'],
      ['missing', 'replaced']
    ] as const) {
      const next = decideSpend({
        now: NOW,
        settings: settings(),
        positivelyNonProduction: true,
        stageName: 'staging',
        data: withStop(activeStop()),
        rates: [],
        liveStops: { [activeStop().stopId]: { status, messagesWaiting: null } }
      });
      expect(next.data.stops[0]).toMatchObject({ state: 'released', endedBy });
    }
  });

  test('a run in flight keeps the live values from being compared', () => {
    const next = decideSpend({
      now: NOW,
      settings: settings(),
      positivelyNonProduction: true,
      stageName: 'staging',
      data: withStop(activeStop()),
      rates: [],
      liveStops: { [activeStop().stopId]: { status: 'changed', messagesWaiting: null } },
      operationInFlight: true
    });
    expect(next.data.stops[0]!.state).toBe('active');
  });

  test('a proposal that nobody answered is withdrawn when it expires', () => {
    const proposed = decide({ data: withHistory(['worker:lambda']), windows: [rates('worker:lambda', 9, 12)] });
    const later = decideSpend({
      now: NOW + 7 * HOUR,
      settings: settings(),
      positivelyNonProduction: false,
      stageName: 'staging',
      data: proposed.data,
      rates: []
    });
    expect(later.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'not-answered' });
  });
});

describe('the normal of a resource', () => {
  test('is the 99th percentile of its five-minute rates, counting missing windows as 0 and leaving out earlier events', () => {
    const now = NOW;
    const day = Array.from({ length: 288 }, (_, index) => ({ start: now - (288 - index) * WINDOW, usdPerHour: 1 }));
    // A runaway three hours ago, recorded as an event: it must not become the new normal.
    const runaway = day.map((window) =>
      window.start >= now - 3 * HOUR && window.start < now - 2 * HOUR ? { ...window, usdPerHour: 500 } : window
    );
    const baseline = computeBaseline({
      rates: runaway,
      earliestDataAt: day[0]!.start,
      firstSeenAt: null,
      excluded: [[now - 3 * HOUR, now - 2 * HOUR]],
      now
    });
    expect(baseline.usdPerHour).toBe(1);
    expect(baseline.historyHours).toBe(24);
    const sparse = computeBaseline({
      rates: [],
      earliestDataAt: null,
      firstSeenAt: now - 30 * HOUR,
      excluded: [],
      now
    });
    expect(sparse).toMatchObject({ usdPerHour: 0, historyHours: 30 });
  });
});
