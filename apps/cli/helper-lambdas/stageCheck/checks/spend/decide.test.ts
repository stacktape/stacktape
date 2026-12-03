import { describe, expect, test } from 'bun:test';
import {
  emptySpendData,
  MAX_ENDED_KEPT,
  readSpendData,
  type SpendData,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendSubject,
  spendScheduleName
} from '../../../spendStop/contract';
import {
  computeBaseline,
  decideSpend,
  type LiveStop,
  leverFor,
  markAlerted,
  MIN_HISTORY_HOURS,
  type SubjectRates
} from './decide';
import { testPrices } from './spend.fixture';

const WINDOW = 300_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-01T12:05:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

const fn = (
  resourceName: string,
  overrides: Partial<Extract<SpendSubject, { meter: 'lambda' }>> = {}
): Extract<SpendSubject, { meter: 'lambda' }> => ({
  meter: 'lambda',
  resourceName,
  functionName: `shop-${resourceName}`,
  functionLogicalId: `${resourceName}Function`,
  memoryMb: 1024,
  arm: false,
  provisionedConcurrency: false,
  triggers: [],
  otherIngress: [],
  publicIngress: false,
  ...overrides
});

const sqs = (resourceName: string, index = 0) => ({
  mappingLogicalId: `${resourceName}EventSourceMapping${index}`,
  source: 'sqs' as const,
  sourceLogicalId: `${resourceName}Queue${index}`
});

const SUBJECTS: SpendSubject[] = [
  // One queue of this stack is its only way in: lever 1.
  fn('worker', { triggers: [sqs('worker')] }),
  // The same function with an HTTP route as well.
  fn('mixed', { triggers: [sqs('mixed')], otherIngress: ['http-api-gateway event'], publicIngress: true }),
  // Two queue consumers on one function.
  fn('twoqueues', { triggers: [sqs('twoqueues', 0), sqs('twoqueues', 1)] }),
  // The only handler of a public HTTP API.
  fn('api', { otherIngress: ['http-api-gateway event'], publicIngress: true }),
  // Invoked by another resource of the stack.
  fn('job', { otherIngress: ['connectTo of web'] }),
  fn('warm', { provisionedConcurrency: true, otherIngress: ['schedule event'] }),
  {
    meter: 'fargate',
    resourceName: 'web',
    clusterLogicalId: 'WebCluster',
    serviceLogicalId: 'WebService',
    scaling: { minInstances: 1, maxInstances: 10 },
    vcpu: 1,
    memoryGb: 2,
    arm: false
  },
  { meter: 'aurora-acu', resourceName: 'db', instanceLogicalIds: ['DbInstance0'] }
];

const TARGETS: Record<string, { logicalId: string; physicalId: string }[]> = {
  'worker:lambda': [{ logicalId: 'workerEventSourceMapping0', physicalId: 'uuid-A' }],
  'mixed:lambda': [{ logicalId: 'mixedFunction', physicalId: 'shop-mixed' }],
  'twoqueues:lambda': [{ logicalId: 'twoqueuesFunction', physicalId: 'shop-twoqueues' }],
  'api:lambda': [{ logicalId: 'apiFunction', physicalId: 'shop-api' }],
  'job:lambda': [{ logicalId: 'jobFunction', physicalId: 'shop-job' }]
};

const settings = (overrides: Partial<SpendProtectionSettings> = {}): SpendProtectionSettings => ({
  alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
  subjects: SUBJECTS,
  discover: [],
  prices: testPrices,
  scheduleGroupName: 'shop-staging-spend',
  ...overrides
});

/** Complete windows of one subject, the last one starting 10 minutes before `now`. */
const windowsAt = (now: number, key: string, ...values: number[]): SubjectRates => {
  const [resourceName, meter] = key.split(':') as [string, SubjectRates['meter']];
  const lastStart = now - 2 * WINDOW;
  return {
    key,
    resourceName,
    meter,
    rates: values.map((usdPerHour, index) => ({ start: lastStart - (values.length - 1 - index) * WINDOW, usdPerHour }))
  };
};
const windows = (key: string, ...values: number[]) => windowsAt(NOW, key, ...values);
const over = (key: string) => windows(key, 9, 12);

const withHistory = (keys: string[], usdPerHour = 0.5, historyHours = 48): SpendData => {
  const data = emptySpendData();
  for (const key of keys) {
    data.baselines[key] = { usdPerHour, historyHours, computedAt: iso(NOW - 10 * MINUTE) };
    data.firstSeen[key] = iso(NOW - historyHours * HOUR);
  }
  return data;
};

type DecideInput = Partial<Parameters<typeof decideSpend>[0]> & {
  nonProduction?: boolean;
  overrides?: Partial<SpendProtectionSettings>;
};

const decide = ({ nonProduction = false, overrides, ...input }: DecideInput) =>
  decideSpend({
    now: NOW,
    settings: settings(overrides),
    settingsRevision: 'rev-1',
    generation: 3,
    positivelyNonProduction: nonProduction,
    stageName: 'staging',
    data: emptySpendData(),
    rates: [],
    targets: TARGETS,
    ...input
  });

describe('when spend protection alerts', () => {
  test('without enough history only the absolute rule applies, and nothing is stopped', () => {
    expect(decide({ rates: [windows('worker:lambda', 0.9, 0.9)] }).alerts).toEqual([]);
    const { alerts, data, runs } = decide({ rates: [windows('worker:lambda', 3, 4)], nonProduction: true });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.message).toContain('it has too little history for a normal');
    expect(data.events[0]!.noStopReason).toContain(`less than ${MIN_HISTORY_HOURS} hours of history`);
    expect(data.stops).toEqual([]);
    expect(runs).toEqual([]);
  });

  test('with a normal it alerts only above both times-normal and the minimum, for two windows in a row', () => {
    const data = () => withHistory(['worker:lambda'], 0.5);
    expect(decide({ data: data(), rates: [windows('worker:lambda', 2.45, 2.45)] }).alerts).toEqual([]);
    expect(decide({ data: data(), rates: [windows('worker:lambda', 0.4, 9)] }).alerts).toEqual([]);
    expect(
      decide({ data: withHistory(['worker:lambda'], 0.05), rates: [windows('worker:lambda', 0.5, 0.6)] }).alerts
    ).toEqual([]);
    const { alerts } = decide({ data: data(), rates: [over('worker:lambda')] });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.message).toContain('about 24 times its normal of $0.50 an hour');
  });

  // P1-4: three high windows arrive late, and the newest two are quiet.
  test('late high windows open an event that is reported and already over, and nothing is stopped', () => {
    const { data, alerts, runs } = decide({
      data: withHistory(['worker:lambda']),
      rates: [windows('worker:lambda', 0.2, 9, 12, 11, 0.2, 0.1)],
      nonProduction: true
    });
    expect(data.events).toHaveLength(1);
    expect(data.events[0]!.endedAt).not.toBeNull();
    expect(data.events[0]!.noStopReason).toContain('arrived late');
    expect(alerts).toEqual([expect.objectContaining({ action: 'raise' })]);
    expect(alerts[0]!.message).toContain('Its data arrived late');
    expect(data.stops).toEqual([]);
    expect(runs).toEqual([]);
  });

  // P1-4: a failed or partial read is not zero.
  test('a subject whose metrics could not be read keeps its open event', () => {
    const opened = decide({ data: withHistory(['db:aurora-acu']), rates: [over('db:aurora-acu')] });
    const sent = markAlerted(opened.data, opened.alerts, iso(NOW));
    const unread = decide({ data: sent, rates: [] });
    expect(unread.data.events[0]!.endedAt).toBeNull();
    expect(unread.alerts).toEqual([]);
  });

  // P1-7: a resolution that did not go out is sent again on the next tick, whatever that tick could read.
  test('a raise or a resolution that was not delivered is sent again', () => {
    const opened = decide({ data: withHistory(['db:aurora-acu']), rates: [over('db:aurora-acu')] });
    expect(decide({ data: opened.data, rates: [] }).alerts).toEqual([expect.objectContaining({ action: 'raise' })]);
    const sent = markAlerted(opened.data, opened.alerts, iso(NOW));
    const ended = decide({ data: sent, rates: [windows('db:aurora-acu', 9, 12, 0.3, 0.2)] });
    expect(ended.alerts).toEqual([expect.objectContaining({ action: 'resolve' })]);
    // Delivery failed: nothing was marked. The next tick reads nothing and still resolves it.
    const retried = decide({ data: ended.data, rates: [] });
    expect(retried.alerts).toEqual([
      expect.objectContaining({ action: 'resolve', eventId: ended.data.events[0]!.eventId })
    ]);
    const delivered = markAlerted(retried.data, retried.alerts, iso(NOW));
    expect(decide({ data: delivered, rates: [] }).alerts).toEqual([]);
  });
});

describe('what spend protection stops without a person (P0-3, P1-1)', () => {
  test('a function whose only way in is one queue of this stack, on a non-production stage', () => {
    const { data, runs } = decide({
      data: withHistory(['worker:lambda']),
      rates: [over('worker:lambda')],
      nonProduction: true
    });
    expect(data.stops[0]).toMatchObject({ lever: 'disable-trigger', state: 'proposed', automatic: true });
    expect(data.stops[0]!.plan).toMatchObject({
      settingsRevision: 'rev-1',
      generation: 3,
      targets: [{ logicalId: 'workerEventSourceMapping0', physicalId: 'uuid-A' }],
      automatic: true
    });
    expect(runs).toEqual([
      { runId: expect.stringMatching(/^stop-[0-9a-f]{12}$/), action: 'stop', subjectId: data.stops[0]!.stopId }
    ]);
  });

  test('the same function with an HTTP route as well waits for a person', () => {
    const { data, alerts } = decide({
      data: withHistory(['mixed:lambda']),
      rates: [over('mixed:lambda')],
      nonProduction: true,
      overrides: { stop: 'automatic' }
    });
    expect(data.stops[0]).toMatchObject({ lever: 'zero-concurrency', automatic: false });
    expect(alerts[0]!.message).toContain('A stop waits for a person');
    expect(alerts[0]!.message).toContain(`stacktape spend approve ${data.stops[0]!.stopId}`);
  });

  test('a function with two queue consumers is not stopped by disabling one, and waits for a person', () => {
    expect(leverFor(SUBJECTS[2], true)).toEqual({ lever: 'zero-concurrency' });
    const { data } = decide({
      data: withHistory(['twoqueues:lambda']),
      rates: [over('twoqueues:lambda')],
      nonProduction: true,
      overrides: { stop: 'automatic' }
    });
    expect(data.stops[0]).toMatchObject({ lever: 'zero-concurrency', automatic: false });
  });

  test('the only handler of a public API on a production stage is never offered a stop', () => {
    const { data } = decide({
      data: withHistory(['api:lambda']),
      rates: [over('api:lambda')],
      overrides: { stop: 'automatic' }
    });
    expect(data.stops).toEqual([]);
    expect(data.events[0]!.noStopReason).toContain('answers public requests');
    // On a stage known to be non-production it can be offered, and always asks.
    const staging = decide({ data: withHistory(['api:lambda']), rates: [over('api:lambda')], nonProduction: true });
    expect(staging.data.stops[0]).toMatchObject({ lever: 'zero-concurrency', automatic: false });
  });

  test('a function another resource invokes waits for a person, even with `stop: automatic`', () => {
    const { data } = decide({
      data: withHistory(['job:lambda']),
      rates: [over('job:lambda')],
      overrides: { stop: 'automatic' }
    });
    expect(data.stops[0]).toMatchObject({ lever: 'zero-concurrency', automatic: false });
  });

  test('provisioned concurrency is never set to 0', () => {
    const { data, alerts } = decide({
      data: withHistory(['warm:lambda']),
      rates: [over('warm:lambda')],
      nonProduction: true
    });
    expect(data.stops).toEqual([]);
    expect(data.events[0]!.noStopReason).toContain('provisioned concurrency');
    // P1-3: its estimate prices provisioned execution at the on-demand rate, and the alert says so.
    expect(alerts[0]!.message).toContain('provisioned concurrency is priced at the on-demand rate');
  });

  test('a container service is only alerted on, and the alert says how to lower its maximum number of tasks', () => {
    const { data, alerts, runs } = decide({
      data: withHistory(['web:fargate'], 0.1),
      rates: [over('web:fargate')],
      nonProduction: true,
      overrides: { stop: 'automatic' }
    });
    expect(data.stops).toEqual([]);
    expect(runs).toEqual([]);
    expect(alerts[0]!.message).toContain('approximate');
    expect(alerts[0]!.message).toContain(
      'Spend protection does not stop it: spend protection only alerts on container services. It can run up to 10 tasks: to lower that, set a smaller `scaling.maxInstances` for web in the config and deploy.'
    );
    expect(alerts[0]!.facts.stop).toBeNull();
    // The Console shows the reason as it is, so it fits its 300 characters.
    expect(alerts[0]!.facts.noStopReason!.length).toBeLessThanOrEqual(300);
  });

  test('a stop of the removed task-cap lever, recorded by a development build, is dropped and its event goes on', () => {
    const recorded = withHistory(['web:fargate'], 0.1);
    const eventId = 'web:fargate:2026-12-01T11:00:00.000Z';
    const raw = {
      ...recorded,
      events: [
        {
          eventId,
          resourceName: 'web',
          meter: 'fargate',
          since: iso(NOW - HOUR),
          usdPerHourNow: 12,
          peakUsdPerHour: 12,
          normalUsdPerHour: 0.1,
          alertAtUsdPerHour: 1,
          deployBefore: null,
          alertedAt: iso(NOW - HOUR),
          endAlertedAt: null,
          endedAt: null,
          stopId: `${eventId}.cap-tasks`,
          noStopReason: null
        }
      ],
      stops: [
        {
          stopId: `${eventId}.cap-tasks`,
          eventId,
          resourceName: 'web',
          meter: 'fargate',
          lever: 'cap-tasks',
          state: 'active',
          plan: { planId: 'p', lever: 'cap-tasks', capTo: 3 },
          before: { lever: 'cap-tasks', resourceId: 'service/c/web', cappedAt: 3 }
        }
      ]
    };
    const data = readSpendData(JSON.parse(JSON.stringify(raw)) as Record<string, unknown>)!;
    expect(data.stops).toEqual([]);
    expect(data.events[0]).toMatchObject({ eventId, stopId: null });
    const { data: next, alerts, runs } = decide({ data, rates: [over('web:fargate')], nonProduction: true });
    expect(next.stops).toEqual([]);
    expect(runs).toEqual([]);
    expect(next.events[0]!.noStopReason).toContain('only alerts on container services');
    expect(alerts).toEqual([]);
  });

  test('`stop: ask` and `stop: never` take nothing without a person', () => {
    const ask = decide({
      data: withHistory(['worker:lambda']),
      rates: [over('worker:lambda')],
      nonProduction: true,
      overrides: { stop: 'ask' }
    });
    expect(ask.data.stops[0]!.automatic).toBe(false);
    const never = decide({
      data: withHistory(['worker:lambda']),
      rates: [over('worker:lambda')],
      nonProduction: true,
      overrides: { stop: 'never' }
    });
    expect(never.data.stops).toEqual([]);
    expect(never.data.events[0]!.noStopReason).toContain('stop: never');
  });

  test('alert-only meters are never stopped', () => {
    const { data } = decide({
      data: withHistory(['db:aurora-acu']),
      rates: [over('db:aurora-acu')],
      nonProduction: true
    });
    expect(data.stops).toEqual([]);
    expect(data.events[0]!.noStopReason).toContain('only alerts');
  });
});

describe('a proposal is bound to its release, resource and policy (P0-2, rule 3)', () => {
  const proposed = () =>
    decide({ data: withHistory(['worker:lambda']), rates: [over('worker:lambda')], nonProduction: true }).data;

  test.each([
    ['a redeploy', { settingsRevision: 'rev-2' }, 'deployed or rolled back'],
    [
      'a replaced queue trigger',
      { targets: { ...TARGETS, 'worker:lambda': [{ logicalId: 'workerEventSourceMapping0', physicalId: 'uuid-B' }] } },
      'replaced'
    ],
    ['a changed `stop` setting', { overrides: { stop: 'ask' as const } }, '`stop` setting changed'],
    ['a stage that is now production', { nonProduction: false }, 'stage type']
  ])('%s makes it void: nothing is started', (_, change, reason) => {
    const data = proposed();
    const next = decide({ data, rates: [over('worker:lambda')], nonProduction: true, ...change });
    expect(next.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
    expect(next.data.stops[0]!.note).toContain(reason);
    expect(next.runs).toEqual([]);
  });

  test('a proposal whose run already started is not started again', () => {
    const data = proposed();
    data.stops[0]!.runArn = 'arn:run-1';
    expect(decide({ data, rates: [over('worker:lambda')], nonProduction: true }).runs).toEqual([]);
  });
});

describe('the grace period after a deploy (P1-5)', () => {
  test('starts when the deploy finished, and a runaway first seen during it gets its stop when it ends', () => {
    const data = withHistory(['worker:lambda']);
    // The deploy started 40 minutes ago and finished 10 minutes ago.
    data.deploys = [{ at: iso(NOW - 40 * MINUTE), operation: 'deploy' }];
    const during = decide({
      data,
      rates: [over('worker:lambda')],
      nonProduction: true,
      deployFinishedAt: NOW - 10 * MINUTE
    });
    expect(during.data.stops).toEqual([]);
    expect(during.data.events[0]!.noStopReason).toContain('a deploy finished less than 30 minutes before');
    const later = NOW + 25 * MINUTE;
    const after = decideSpend({
      now: later,
      settings: settings(),
      settingsRevision: 'rev-1',
      generation: 3,
      positivelyNonProduction: true,
      stageName: 'staging',
      data: during.data,
      rates: [windowsAt(later, 'worker:lambda', 9, 12, 11, 12, 13, 12)],
      targets: TARGETS,
      deployFinishedAt: NOW - 10 * MINUTE
    });
    expect(after.data.events).toHaveLength(1);
    expect(after.data.stops[0]).toMatchObject({ eventId: during.data.events[0]!.eventId, automatic: true });
    expect(after.runs).toHaveLength(1);
  });

  test('starts again when the check first sees a resource', () => {
    const data = withHistory(['worker:lambda']);
    data.firstSeen['worker:lambda'] = iso(NOW - 10 * MINUTE);
    expect(decide({ data, rates: [over('worker:lambda')], nonProduction: true }).data.stops).toEqual([]);
  });
});

describe('a stop proposed after the first alert', () => {
  const tickAt = (now: number, data: SpendData) =>
    decideSpend({
      now,
      settings: settings(),
      settingsRevision: 'rev-1',
      generation: 3,
      positivelyNonProduction: false,
      stageName: 'staging',
      data,
      rates: [windowsAt(now, 'worker:lambda', 9, 12, 11, 12, 13, 12)],
      targets: TARGETS,
      deployFinishedAt: NOW - 10 * MINUTE
    });

  test('is announced once, with the proposal’s time, until the follow-up went out', () => {
    // Caught in the grace period after a deploy: the first alert can offer no stop.
    const data = withHistory(['worker:lambda']);
    data.deploys = [{ at: iso(NOW - 40 * MINUTE), operation: 'deploy' }];
    const during = tickAt(NOW, data);
    expect(during.alerts.map(({ action }) => action)).toEqual(['raise']);
    expect(during.alerts[0]!.facts).toMatchObject({ kind: 'raise', stop: null, usdPerHour: 12, normalUsdPerHour: 0.5 });
    const alerted = markAlerted(during.data, during.alerts, iso(NOW));

    const later = NOW + 25 * MINUTE;
    const offered = tickAt(later, alerted);
    const stop = offered.data.stops[0]!;
    expect(stop).toMatchObject({ state: 'proposed', automatic: false });
    expect(offered.alerts).toEqual([
      expect.objectContaining({
        action: 'offer',
        time: iso(later),
        facts: expect.objectContaining({
          kind: 'offer',
          stop: expect.objectContaining({
            stopId: stop.stopId,
            state: 'proposed',
            expiresAt: stop.expiresAt,
            approveCommand: `stacktape spend approve ${stop.stopId} --stage staging`
          })
        })
      })
    ]);
    expect(offered.alerts[0]!.message).toBe(
      `worker (function compute and requests) still spends about $12.00 an hour, since 2026-12-01 11:30 UTC. A stop now waits for a person: disable its only trigger, a queue of this stack, so new messages wait in the queue. Approve it with \`stacktape spend approve ${stop.stopId} --stage staging\` or refuse it with \`stacktape spend reject ${stop.stopId} --stage staging\`. It is offered until 2026-12-01 18:30 UTC. Nothing is stopped unless someone approves it.`
    );

    // Not delivered: the next tick sends the same report again, with the same time.
    const retried = tickAt(later + 5 * MINUTE, offered.data);
    expect(retried.alerts.map(({ action, time }) => [action, time])).toEqual([['offer', iso(later)]]);
    const sent = markAlerted(retried.data, retried.alerts, iso(later + 5 * MINUTE));
    expect(sent.stops[0]!.offerAlertedAt).toBe(iso(later + 5 * MINUTE));
    expect(tickAt(later + 10 * MINUTE, sent).alerts).toEqual([]);
  });

  test('a stop the first alert already named gets no follow-up', () => {
    const first = tickAt(NOW + 25 * MINUTE, withHistory(['worker:lambda']));
    expect(first.alerts[0]!.facts.stop).toMatchObject({ state: 'proposed', automatic: false });
    const alerted = markAlerted(first.data, first.alerts, iso(NOW + 25 * MINUTE));
    expect(tickAt(NOW + 30 * MINUTE, alerted).alerts).toEqual([]);
  });
});

describe('a replaced or reshaped resource starts a new history (P1-3)', () => {
  test('its old normal and first-seen date are dropped', () => {
    const data = withHistory(['worker:lambda']);
    data.identities = { 'worker:lambda': 'mapping-uuid-A|1024|x86' };
    const next = decide({
      data,
      rates: [over('worker:lambda')],
      nonProduction: true,
      identities: { 'worker:lambda': 'mapping-uuid-B|1024|x86' },
      baselineUpdates: { 'worker:lambda': { usdPerHour: 0.5, historyHours: 48, computedAt: iso(NOW) } }
    });
    expect(next.data.firstSeen['worker:lambda']).toBe(iso(NOW));
    expect(next.data.baselines['worker:lambda']).toBeUndefined();
    expect(next.data.stops).toEqual([]);
    expect(next.data.events[0]!.noStopReason).toContain('history');
  });
});

const STOP_ID = 'worker.lambda.202612011150.disable-trigger';
const EVENT_ID = 'worker.lambda.202612011150';

const activeStop = (overrides: Partial<SpendStop> = {}): SpendStop => ({
  stopId: STOP_ID,
  eventId: EVENT_ID,
  resourceName: 'worker',
  meter: 'lambda',
  lever: 'disable-trigger',
  state: 'active',
  automatic: true,
  plan: {
    planId: 'plan-1',
    settingsRevision: 'rev-1',
    generation: 3,
    lever: 'disable-trigger',
    targets: [{ logicalId: 'workerEventSourceMapping0', physicalId: 'uuid-A' }],
    positivelyNonProduction: true,
    automatic: true
  },
  runArn: 'arn:run-1',
  awaiting: 'undo',
  proposedAt: iso(NOW - HOUR),
  startedAt: iso(NOW - HOUR),
  expiresAt: iso(NOW + HOUR),
  scheduleName: 'spend-worker',
  estimatedUsdPerHour: 12,
  heldBack: null,
  projectedUsdNotSpent: null,
  before: {
    lever: 'disable-trigger',
    mappings: [{ uuid: 'uuid-A', logicalId: 'workerEventSourceMapping0', state: 'Enabled', restored: false }]
  },
  approvedAt: null,
  endedAt: null,
  endedBy: null,
  note: null,
  ...overrides
});

/** The worker's event, alerted, with this stop. */
const withStop = (stop: SpendStop) => {
  const data = withHistory(['worker:lambda']);
  data.events = [
    {
      eventId: EVENT_ID,
      resourceName: 'worker',
      meter: 'lambda',
      since: iso(NOW - 75 * MINUTE),
      usdPerHourNow: 12,
      peakUsdPerHour: 12,
      normalUsdPerHour: 0.5,
      alertAtUsdPerHour: 2.5,
      deployBefore: null,
      alertedAt: iso(NOW - 70 * MINUTE),
      endAlertedAt: null,
      endedAt: null,
      stopId: stop.stopId,
      noStopReason: null
    }
  ];
  data.stops = [stop];
  return data;
};

describe('the final review’s P2s', () => {
  test('a stop the check finds ended outside spend protection gets a run that removes its end schedule', () => {
    const data = withStop(activeStop());
    const ended = decide({
      data,
      nonProduction: true,
      liveStops: { [STOP_ID]: { items: ['changed'], messagesWaiting: null } }
    });
    expect(ended.data.stops[0]).toMatchObject({ state: 'released', scheduleName: 'spend-worker' });
    const next = decide({ data: ended.data, nonProduction: true });
    expect(next.runs).toEqual([expect.objectContaining({ action: 'expire', subjectId: STOP_ID })]);
  });

  test('a proposal whose run recorded its change is never voided; past its end a run restores it', () => {
    const started = activeStop({ state: 'proposed', startedAt: null, expiresAt: iso(NOW + HOUR) });
    const redeployed = decide({ data: withStop(started), nonProduction: true, settingsRevision: 'rev-2' });
    expect(redeployed.data.stops[0]!.state).toBe('proposed');
    expect(redeployed.runs).toEqual([]);
    const late = decide({
      data: withStop({ ...started, expiresAt: iso(NOW - 11 * MINUTE) }),
      nonProduction: true,
      settingsRevision: 'rev-2'
    });
    expect(late.data.stops[0]!.state).toBe('proposed');
    expect(late.runs).toEqual([expect.objectContaining({ action: 'expire', subjectId: STOP_ID })]);
  });

  test('long resource names get schedule names of at most 64 characters that never collide', () => {
    const first = spendScheduleName(`${'a'.repeat(60)}one`);
    const second = spendScheduleName(`${'a'.repeat(60)}two`);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(second.length).toBeLessThanOrEqual(64);
    expect(first).not.toBe(second);
    expect(spendScheduleName('worker')).toBe('spend-worker');
  });
});

describe('a stop in effect', () => {
  const live = (items: LiveStop['items'], messagesWaiting: number | null = null) => ({
    [STOP_ID]: { items, messagesWaiting }
  });

  test('low spending does not end its event; the waiting messages and the projection are kept', () => {
    const next = decide({
      data: withStop(activeStop()),
      rates: [windows('worker:lambda', 0, 0)],
      nonProduction: true,
      liveStops: live(['in-effect'], 420)
    });
    expect(next.data.events[0]!.endedAt).toBeNull();
    expect(next.data.stops[0]!.heldBack).toEqual({ messagesWaiting: 420, description: 'messages wait in the queue' });
    expect(next.data.stops[0]!.projectedUsdNotSpent).toBe(12);
  });

  // P0-7: a stop of two items with one restored outside spend protection.
  test('stays in effect until every item is no longer in effect', () => {
    const two = activeStop({
      before: {
        lever: 'disable-trigger',
        mappings: [
          { uuid: 'uuid-A', logicalId: 'A', state: 'Enabled', restored: false },
          { uuid: 'uuid-B', logicalId: 'B', state: 'Enabled', restored: false }
        ]
      }
    });
    const half = decide({ data: withStop(two), nonProduction: true, liveStops: live(['changed', 'in-effect']) });
    expect(half.data.stops[0]!.state).toBe('active');
    expect(half.data.stops[0]!.note).toContain('1 of 2 changes were undone outside spend protection');
    const all = decide({ data: withStop(two), nonProduction: true, liveStops: live(['changed', 'changed']) });
    expect(all.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'deploy' });
    const gone = decide({ data: withStop(two), nonProduction: true, liveStops: live(['missing', 'changed']) });
    expect(gone.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'replaced' });
  });

  test('live values are not compared while a run is changing them', () => {
    const next = decide({
      data: withStop(activeStop()),
      nonProduction: true,
      liveStops: live(['changed']),
      operationInFlight: true
    });
    expect(next.data.stops[0]!.state).toBe('active');
  });

  test('past its end, the check starts a run to end it, ten minutes after the end schedule should have', () => {
    const justEnded = decide({ data: withStop(activeStop({ expiresAt: iso(NOW - MINUTE) })), nonProduction: true });
    expect(justEnded.runs).toEqual([]);
    const late = decide({ data: withStop(activeStop({ expiresAt: iso(NOW - 11 * MINUTE) })), nonProduction: true });
    expect(late.runs).toEqual([expect.objectContaining({ action: 'expire', subjectId: STOP_ID })]);
  });

  // P0-6: one active stop followed by more than the history budget of newer ended stops.
  test('is never pruned, nor is its event, however many ended stops follow it', () => {
    const data = withStop(activeStop());
    for (let index = 0; index < MAX_ENDED_KEPT + 5; index++) {
      data.stops.unshift(
        activeStop({
          stopId: `other.${index}`,
          eventId: `other-event.${index}`,
          resourceName: `other${index}`,
          state: 'released',
          endedAt: iso(NOW - MINUTE),
          endedBy: 'person',
          recovered: true
        })
      );
    }
    const next = decide({ data, nonProduction: true });
    expect(next.data.stops.filter(({ state }) => state === 'active').map(({ stopId }) => stopId)).toEqual([STOP_ID]);
    expect(next.data.stops.filter(({ state }) => state === 'released')).toHaveLength(MAX_ENDED_KEPT);
    expect(next.data.events.map(({ eventId }) => eventId)).toContain(EVENT_ID);
  });
});

describe('after an undo, the backlog drains first (P1-6)', () => {
  const undone = () => {
    const data = withStop(
      // Its run removed the end schedule when it ended the stop.
      activeStop({
        state: 'released',
        endedAt: iso(NOW - 30 * MINUTE),
        endedBy: 'person',
        awaiting: null,
        scheduleName: null
      })
    );
    return data;
  };

  test('high windows while the backlog drains neither close the event nor start another stop', () => {
    const next = decide({ data: undone(), rates: [windows('worker:lambda', 9, 12)], nonProduction: true });
    expect(next.data.events[0]!.endedAt).toBeNull();
    expect(next.data.stops).toHaveLength(1);
    expect(next.runs).toEqual([]);
  });

  test('a new runaway after a deploy closed the event still waits for two quiet windows after the end', () => {
    const data = undone();
    data.events[0]!.endedAt = iso(NOW - 25 * MINUTE);
    data.events[0]!.endAlertedAt = iso(NOW - 25 * MINUTE);
    const draining = decide({ data, rates: [windows('worker:lambda', 9, 12)], nonProduction: true });
    expect(draining.data.stops.filter(({ state }) => state === 'proposed')).toEqual([]);
    expect(draining.data.events[0]!.noStopReason).toContain('a stop of it ended a short while ago');
  });

  test('two quiet windows after the end close the event; a later runaway can be stopped again', () => {
    const quiet = decide({ data: undone(), rates: [windows('worker:lambda', 0.1, 0.1)], nonProduction: true });
    expect(quiet.data.events[0]!.endedAt).not.toBeNull();
    expect(quiet.data.stops[0]!.recovered).toBe(true);
    const sent = markAlerted(quiet.data, quiet.alerts, iso(NOW));
    const later = NOW + 30 * MINUTE;
    const again = decideSpend({
      now: later,
      settings: settings(),
      settingsRevision: 'rev-1',
      generation: 3,
      positivelyNonProduction: true,
      stageName: 'staging',
      data: sent,
      rates: [windowsAt(later, 'worker:lambda', 9, 12)],
      targets: TARGETS
    });
    expect(again.data.stops[0]).toMatchObject({ state: 'proposed', automatic: true });
  });
});

describe('a proposal nobody answered', () => {
  test('is withdrawn after it expires', () => {
    const proposed = decide({ data: withHistory(['worker:lambda']), rates: [over('worker:lambda')] });
    const later = decideSpend({
      now: NOW + 7 * HOUR,
      settings: settings(),
      settingsRevision: 'rev-1',
      generation: 3,
      positivelyNonProduction: false,
      stageName: 'staging',
      data: proposed.data,
      rates: [windowsAt(NOW + 7 * HOUR, 'worker:lambda', 9, 12)],
      targets: TARGETS
    });
    expect(later.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'not-answered' });
  });
});

describe('the normal of a resource', () => {
  test('is the 99th percentile of its five-minute rates since first seen, counting missing windows as 0 and leaving out earlier events', () => {
    const day = Array.from({ length: 288 }, (_, index) => ({ start: NOW - (288 - index) * WINDOW, usdPerHour: 1 }));
    const runaway = day.map((window) =>
      window.start >= NOW - 3 * HOUR && window.start < NOW - 2 * HOUR ? { ...window, usdPerHour: 500 } : window
    );
    const baseline = computeBaseline({
      rates: runaway,
      historyFrom: day[0]!.start,
      excluded: [[NOW - 3 * HOUR, NOW - 2 * HOUR]],
      now: NOW
    });
    expect(baseline).toMatchObject({ usdPerHour: 1, historyHours: 24 });
    // A resource first seen 2 hours ago: the runaway before it (another resource under the same name) does not count.
    const replaced = computeBaseline({ rates: runaway, historyFrom: NOW - 2 * HOUR, excluded: [], now: NOW });
    expect(replaced).toMatchObject({ usdPerHour: 1, historyHours: 2 });
  });
});
