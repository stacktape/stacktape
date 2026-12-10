import { describe, expect, test } from 'bun:test';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { type FeatureState, type StageStateRecord, emptyStageState } from '../stage-runtime/stage-state';
import type { StagePowerSettings } from '../stagePower/contract';
import { powerDataOf } from '../stagePower/decide';
import { FAKE_STAGE_SETTINGS, FAKE_WHEN_IDLE } from '../stagePower/fake-aws.fixture';
import { type Visit, decideVisit, readVisit, respond } from './visit';
import { recordWake, wakingView } from './wake';

const SETTINGS = {
  power: { ...FAKE_STAGE_SETTINGS, awakeHours: undefined, whenIdle: FAKE_WHEN_IDLE } as StagePowerSettings,
  positivelyNonProduction: true
};

const httpApiEvent = (method: string, headers: Record<string, string>) => ({
  version: '2.0',
  requestContext: { http: { method, path: '/orders' } },
  headers,
  body: '{"secret":"never read"}'
});
const loadBalancerEvent = (
  method: string,
  headers: Record<string, string>,
  targetGroupArn = 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:targetgroup/shop-web-stp-waker/6d0ecf831eec9f09'
) => ({
  requestContext: { elb: { targetGroupArn } },
  httpMethod: method,
  path: '/orders',
  headers,
  body: 'never read'
});

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15';

describe('what the waker reads of a request', () => {
  test('method and three headers, from an HTTP API and from a load balancer', () => {
    const headers = { 'user-agent': BROWSER, accept: 'text/html,*/*', host: 'shop.example.com', cookie: 'a=b' };
    expect(readVisit(httpApiEvent('GET', headers))).toEqual({
      method: 'GET',
      userAgent: BROWSER.toLowerCase(),
      accept: 'text/html,*/*',
      host: 'shop.example.com',
      fetchMode: '',
      origin: '',
      preflightMethod: '',
      preflightHeaders: '',
      via: 'http-api',
      awsNameIsAddress: false
    });
    expect(readVisit(loadBalancerEvent('post', headers))).toMatchObject({ method: 'POST', via: 'load-balancer' });
  });

  test('which load balancer sent it, from the target group: one whose AWS address is in use', () => {
    const internal =
      'arn:aws:elasticloadbalancing:eu-west-1:111111111111:targetgroup/shop-ps-stp-waker/7d0ecf831eec9f09';
    const inUse = new Set(['shop-ps-stp-waker']);
    expect(readVisit(loadBalancerEvent('GET', {}, internal), inUse).awsNameIsAddress).toBe(true);
    expect(readVisit(loadBalancerEvent('GET', {}), inUse).awsNameIsAddress).toBe(false);
    // An HTTP API has no target group.
    expect(readVisit(httpApiEvent('GET', {}), inUse).awsNameIsAddress).toBe(false);
  });
});

describe('which requests wake the stage', () => {
  const visit = (overrides: Partial<Visit>): Visit => ({
    method: 'GET',
    userAgent: BROWSER.toLowerCase(),
    accept: 'text/html',
    host: 'shop.example.com',
    fetchMode: '',
    origin: '',
    preflightMethod: '',
    preflightHeaders: '',
    via: 'http-api',
    awsNameIsAddress: false,
    ...overrides
  });
  const cases: [string, Partial<Visit>, ReturnType<typeof decideVisit>][] = [
    ['a browser', {}, { wake: true }],
    ['an API client', { userAgent: 'okhttp/4.12.0', accept: 'application/json' }, { wake: true }],
    ['a write', { method: 'POST' }, { wake: true }],
    ['a request without a user agent', { userAgent: '' }, { wake: true }],
    ['a HEAD request', { method: 'HEAD' }, { wake: false, why: 'head' }],
    ["Stacktape's uptime check", { userAgent: 'stacktape-uptime-prober/1' }, { wake: false, why: 'monitor-or-bot' }],
    [
      'UptimeRobot',
      { userAgent: 'mozilla/5.0+(compatible; uptimerobot/2.0; http://www.uptimerobot.com/)' },
      { wake: false, why: 'monitor-or-bot' }
    ],
    [
      'Better Stack',
      { userAgent: 'better stack better uptime bot mozilla/5.0' },
      { wake: false, why: 'monitor-or-bot' }
    ],
    [
      'a search engine',
      { userAgent: 'mozilla/5.0 (compatible; googlebot/2.1; +http://www.google.com/bot.html)' },
      { wake: false, why: 'monitor-or-bot' }
    ],
    ['a link preview', { userAgent: 'slackbot-linkexpanding 1.0' }, { wake: false, why: 'monitor-or-bot' }],
    ['a scanner that names the IP address', { host: '52.18.1.20' }, { wake: false, why: 'ip-address' }],
    ['the same with a port', { host: '52.18.1.20:443' }, { wake: false, why: 'ip-address' }],
    [
      "a scanner that names the load balancer's AWS address",
      { host: 'stp-si-weblo-o1wim4e9nj3n-1234567890.eu-west-1.elb.amazonaws.com' },
      { wake: false, why: 'load-balancer-address' }
    ],
    [
      // The review's case: a function calls a private service through its internal load balancer, which has no other
      // address.
      'a function that calls an internal load balancer by its AWS address',
      {
        host: 'internal-stp-ps-lb-123.eu-west-1.elb.amazonaws.com:3000',
        via: 'load-balancer',
        awsNameIsAddress: true,
        userAgent: 'node'
      },
      { wake: true }
    ],
    [
      'a function that uses the `domain` parameter of a load balancer with custom domains',
      { host: 'stp-si-weblo-o1wim4e9nj3n-1234567890.eu-west-1.elb.amazonaws.com', awsNameIsAddress: true },
      { wake: true }
    ],
    ['a CDN in front, which names the origin by the stage domain', { host: 'web.example.com' }, { wake: true }],
    ['the HTTP API address people use', { host: 'abc123.execute-api.eu-west-1.amazonaws.com' }, { wake: true }]
  ];
  test.each(cases)('%s', (_name, overrides, decision) => {
    expect(decideVisit(visit(overrides))).toEqual(decision);
  });
});

describe('the answer', () => {
  const view = {
    waking: true,
    expectedSeconds: 90,
    stoppedDatabase: false,
    spotShortage: false,
    failed: false
  };

  test('a page load gets the waking page, as a 503 that no cache keeps', () => {
    const answer = respond(readVisit(httpApiEvent('GET', { 'user-agent': BROWSER, accept: 'text/html' })), view);
    expect(answer.statusCode).toBe(503);
    expect(answer.headers).toEqual({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-stacktape-stage': 'waking',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'retry-after, x-stacktape-stage',
      'retry-after': '10'
    });
    expect(answer.body).toContain('<meta http-equiv="refresh" content="10">');
    expect(answer.body).toContain('This stage is waking up. That takes about 2 minutes.');
    expect(answer.body).not.toContain('never read');
    expect(answer.statusDescription).toBeUndefined();
  });

  test('anything else gets JSON and Retry-After; a load balancer also gets the status text', () => {
    const answer = respond(readVisit(loadBalancerEvent('POST', { accept: 'application/json' })), view);
    expect(answer).toMatchObject({
      statusCode: 503,
      statusDescription: '503 Service Unavailable',
      isBase64Encoded: false
    });
    expect(answer.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': '30',
      'x-stacktape-stage': 'waking'
    });
    expect(JSON.parse(answer.body)).toEqual({
      stage: 'waking',
      message: 'This stage is waking up. That takes about 2 minutes.',
      retryAfterSeconds: 30,
      expectedSeconds: 90
    });
  });

  test('the JSON of a stage with a database: its last wake time and how long ago the wake started', () => {
    const visit = readVisit(httpApiEvent('GET', { accept: 'application/json' }));
    const body = JSON.parse(
      respond(visit, { ...view, expectedSeconds: 330, stoppedDatabase: true, elapsedSeconds: 40 }).body
    );
    expect(body).toMatchObject({ stage: 'waking', retryAfterSeconds: 30, expectedSeconds: 330, elapsedSeconds: 40 });
    const asleep = respond(visit, { ...view, waking: false });
    expect(asleep.headers['x-stacktape-stage']).toBe('asleep');
    expect(JSON.parse(asleep.body)).toMatchObject({ stage: 'asleep', retryAfterSeconds: 60, expectedSeconds: 90 });
  });

  test("a frontend's fetch gets JSON though its Accept allows HTML; a page load in the browser gets the page", () => {
    const fetchCall = { 'user-agent': BROWSER, accept: '*/*', 'sec-fetch-mode': 'cors' };
    expect(respond(readVisit(httpApiEvent('GET', fetchCall)), view).headers['content-type']).toStartWith(
      'application/json'
    );
    const pageLoad = { 'user-agent': BROWSER, accept: 'text/html,*/*', 'sec-fetch-mode': 'navigate' };
    expect(respond(readVisit(httpApiEvent('GET', pageLoad)), view).headers['content-type']).toStartWith('text/html');
  });

  test('a page on another origin can read the answer: `*` without an Origin, the origin with credentials', () => {
    const anonymous = respond(readVisit(loadBalancerEvent('GET', { accept: 'application/json' })), view);
    expect(anonymous.headers['access-control-allow-origin']).toBe('*');
    expect(anonymous.headers['access-control-allow-credentials']).toBeUndefined();
    expect(anonymous.headers['access-control-expose-headers']).toBe('retry-after, x-stacktape-stage');

    // `*` is not enough for a fetch with cookies: the browser wants its origin and `Allow-Credentials`.
    const fromApp = readVisit(
      loadBalancerEvent('GET', { origin: 'https://app.example.com', 'sec-fetch-mode': 'cors' })
    );
    expect(respond(fromApp, view).headers).toMatchObject({
      'access-control-allow-origin': 'https://app.example.com',
      'access-control-allow-credentials': 'true',
      vary: 'origin',
      'access-control-expose-headers': 'retry-after, x-stacktape-stage'
    });
    // A sandboxed page sends `null`; anything that is not an origin is not sent back.
    expect(
      respond(readVisit(httpApiEvent('GET', { origin: 'null' })), view).headers['access-control-allow-origin']
    ).toBe('null');
    const odd = respond(readVisit(httpApiEvent('GET', { origin: 'https://a.example.com\r\nx: y' })), view);
    expect(odd.headers['access-control-allow-origin']).toBe('*');
  });

  test('a preflight gets 204 and allows the method and headers it asks for', () => {
    const preflight = {
      origin: 'http://localhost:5173',
      'access-control-request-method': 'PUT',
      'access-control-request-headers': 'authorization, content-type'
    };
    const answer = respond(readVisit(loadBalancerEvent('OPTIONS', preflight)), view);
    expect(answer).toMatchObject({ statusCode: 204, statusDescription: '204 No Content', body: '' });
    expect(answer.headers).toEqual({
      'cache-control': 'no-store',
      'x-stacktape-stage': 'waking',
      'access-control-allow-origin': 'http://localhost:5173',
      'access-control-allow-credentials': 'true',
      vary: 'origin',
      'access-control-expose-headers': 'retry-after, x-stacktape-stage',
      'access-control-allow-methods': 'PUT',
      'access-control-allow-headers': 'authorization, content-type'
    });
    // Nothing asked, or nothing a header can carry: everything.
    const bare = respond(readVisit(httpApiEvent('OPTIONS', { 'access-control-request-headers': 'a b' })), view);
    expect(bare.statusCode).toBe(204);
    expect(bare.headers).toMatchObject({ 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' });
    expect(bare.statusDescription).toBeUndefined();
  });

  test('a stage with a database it stops says minutes, and why', () => {
    const answer = respond(readVisit(httpApiEvent('GET', { accept: 'text/html' })), {
      ...view,
      expectedSeconds: 330,
      stoppedDatabase: true,
      elapsedSeconds: 125
    });
    expect(answer.body).toContain('That takes about 6 minutes, because its database has to start.');
    expect(answer.body).toContain('It started 2 minutes ago.');
  });

  test('Spot without capacity and a failed attempt are said in plain words', () => {
    const spot = respond(readVisit(httpApiEvent('GET', {})), { ...view, spotShortage: true }).body;
    expect(spot).toContain('AWS has no Fargate Spot capacity for it right now.');
    const failed = respond(readVisit(httpApiEvent('GET', {})), { ...view, failed: true }).body;
    expect(failed).toContain('The last attempt to wake it failed. Loading this page starts another one.');
  });

  test("the review's case: a CDN that forwards only `User-Agent` drops `Accept`, and the browser still gets the page", () => {
    const answer = respond(readVisit(httpApiEvent('GET', { 'user-agent': BROWSER })), view);
    expect(answer.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(answer.body).toContain('<meta http-equiv="refresh" content="10">');
  });

  const accepts: [string, string, 'page' | 'json'][] = [
    ['no Accept', '', 'page'],
    ['a browser', 'text/html,application/xhtml+xml,*/*;q=0.8', 'page'],
    ['anything', '*/*', 'page'],
    ['any text', 'text/*', 'page'],
    ['JSON only', 'application/json', 'json'],
    ['JSON or plain text', 'application/json, text/plain', 'json'],
    ['anything but HTML', 'text/html;q=0, */*', 'json'],
    ['nothing at all', '*/*;q=0', 'json']
  ];
  test.each(accepts)('a GET with %s gets the %s', (_name, accept, answer) => {
    const type = respond(readVisit(httpApiEvent('GET', accept ? { accept } : {})), view).headers['content-type'];
    expect(type.startsWith(answer === 'page' ? 'text/html' : 'application/json')).toBe(true);
  });
});

const sleepingStage = (feature: FeatureState, record: Partial<StageStateRecord> = {}) => {
  const store = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation: 41, features: { 'stage-power': feature }, ...record }),
    runtime: true
  });
  const backup = createMemoryRecordStore({ runtime: true });
  return { store, backup, feature: () => store.json<StageStateRecord>().features['stage-power'] };
};

const ASLEEP: FeatureState = {
  phase: 'asleep',
  data: { request: { id: 'asleep-idle-1', target: 'asleep', source: 'idle', at: '2026-12-01T21:00:00.000Z' } }
};

describe('recording a wake', () => {
  test('twenty requests at once: one wake request, one run name, one input', async () => {
    const { store, backup, feature } = sleepingStage(ASLEEP);
    const runs: string[] = [];
    const inputs = new Set<string>();
    const nowMs = Date.parse('2026-12-01T23:00:00Z');
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        recordWake({
          store: store.store,
          backupStore: backup.store,
          settings: SETTINGS,
          nowMs: nowMs + index,
          startRun: async ({ runId, input }) => {
            runs.push(runId);
            inputs.add(JSON.stringify(input));
          }
        })
      )
    );
    const data = powerDataOf(feature());
    expect(data.request).toMatchObject({ target: 'awake', source: 'visit' });
    expect(data.attempt).toBe(1);
    expect(new Set(runs)).toEqual(new Set([`wake-${data.request!.id.split('-').at(-1)}-1`]));
    expect([...inputs]).toEqual([
      JSON.stringify({ action: 'wake', subjectId: data.request!.id, authorizedBy: { generation: 41 } })
    ]);
  });

  test('a visit while the stage goes to sleep replaces the sleep request, and holds nothing', async () => {
    const { store, backup, feature } = sleepingStage({
      ...ASLEEP,
      phase: 'going-to-sleep',
      operation: {
        id: 'sleep-op',
        kind: 'sleep',
        startedAt: '2026-12-01T21:00:00.000Z',
        dueBy: '2026-12-01T21:40:00.000Z'
      }
    });
    const runs: string[] = [];
    await recordWake({
      store: store.store,
      backupStore: backup.store,
      settings: SETTINGS,
      nowMs: Date.parse('2026-12-01T21:01:00Z'),
      startRun: async ({ runId }) => {
        runs.push(runId);
      }
    });
    expect(powerDataOf(feature())).toMatchObject({
      request: { target: 'awake', source: 'visit' },
      heldAwakeUntil: null,
      heldAsleepUntil: null
    });
    expect(runs).toEqual(['wake-20261201T210100Z-1']);
  });

  test('a stage the record marks as production gets no time to sleep again, whatever the restored settings say', async () => {
    // Awake hours without `whenIdle`: the request says when the stage sleeps next.
    const settings = { ...SETTINGS, power: { ...FAKE_STAGE_SETTINGS } };
    const wakeAt = async (record: Partial<StageStateRecord>) => {
      const { store, backup, feature } = sleepingStage(ASLEEP, record);
      await recordWake({
        store: store.store,
        backupStore: backup.store,
        settings,
        nowMs: Date.parse('2026-12-01T23:00:00Z'),
        startRun: async () => {}
      });
      return powerDataOf(feature()).nextChangeAt;
    };
    expect(await wakeAt({})).toBeTruthy();
    expect(
      await wakeAt({ production: { since: '2026-12-01T10:00:00.000Z', why: 'A deploy said the stage is production.' } })
    ).toBeNull();
  });

  test('a stage that is fully awake gets no request and no run', async () => {
    const { store, backup, feature } = sleepingStage({ phase: 'awake', data: {} });
    const runs: string[] = [];
    const outcome = await recordWake({
      store: store.store,
      backupStore: backup.store,
      settings: SETTINGS,
      nowMs: Date.now(),
      startRun: async ({ runId }) => {
        runs.push(runId);
      }
    });
    expect(outcome.runId).toBeUndefined();
    expect(runs).toEqual([]);
    expect(powerDataOf(feature()).request).toBeUndefined();
  });

  test("the review's case: a visit after the wake failed starts the next attempt at once, under a new name", async () => {
    const { store, backup, feature } = sleepingStage({
      phase: 'waking',
      failure: {
        operationId: 'wake-op',
        kind: 'wake',
        at: '2026-12-01T23:20:00.000Z',
        message: 'AWS had no Fargate Spot capacity for api, so it did not start in time. Stacktape keeps trying.'
      },
      data: {
        request: { id: 'awake-visit-20261201T230000Z', target: 'awake', source: 'visit', at: '2026-12-01T23:00:00Z' },
        // The check retried twice and now waits 30 minutes before the next attempt.
        attempt: 3,
        attemptAt: '2026-12-01T23:10:00.000Z'
      }
    });
    const runs: string[] = [];
    const visit = (iso: string) =>
      recordWake({
        store: store.store,
        backupStore: backup.store,
        settings: SETTINGS,
        nowMs: Date.parse(iso),
        startRun: async ({ runId }) => {
          runs.push(runId);
        }
      });
    // Twenty visitors at once start the fourth attempt once.
    await Promise.all(Array.from({ length: 20 }, () => visit('2026-12-01T23:25:00Z')));
    expect(new Set(runs)).toEqual(new Set(['wake-20261201T230000Z-4']));
    expect(powerDataOf(feature())).toMatchObject({ attempt: 4, attemptAt: '2026-12-01T23:25:00.000Z' });
    // A reload ten seconds later finds that attempt under way, also before its run recorded its operation.
    runs.length = 0;
    await visit('2026-12-01T23:25:10Z');
    expect(runs).toEqual(['wake-20261201T230000Z-4']);
    // The page says what happened.
    expect(
      wakingView({ state: feature(), settings: SETTINGS, woke: true, nowMs: Date.parse('2026-12-01T23:25:10Z') }).failed
    ).toBe(true);
  });

  test('a failure of the stage check itself starts no new attempt', async () => {
    const { store, backup } = sleepingStage({
      phase: 'asleep',
      failure: { operationId: 'stage-check', kind: 'wake', at: '2026-12-01T23:20:00.000Z', message: 'x' },
      data: {
        request: { id: 'awake-visit-20261201T230000Z', target: 'awake', source: 'visit', at: '2026-12-01T23:00:00Z' },
        attempt: 1,
        attemptAt: '2026-12-01T23:00:00.000Z'
      }
    });
    const runs: string[] = [];
    await recordWake({
      store: store.store,
      backupStore: backup.store,
      settings: SETTINGS,
      nowMs: Date.parse('2026-12-01T23:25:00Z'),
      startRun: async ({ runId }) => {
        runs.push(runId);
      }
    });
    expect(runs).toEqual(['wake-20261201T230000Z-1']);
  });

  test('a wake the check already retries keeps its attempt', async () => {
    const { store, backup } = sleepingStage({
      phase: 'asleep',
      data: {
        request: { id: 'awake-visit-20261201T230000Z', target: 'awake', source: 'visit', at: '2026-12-01T23:00:00Z' },
        attempt: 2
      }
    });
    const runs: string[] = [];
    await recordWake({
      store: store.store,
      backupStore: backup.store,
      settings: SETTINGS,
      nowMs: Date.parse('2026-12-01T23:10:00Z'),
      startRun: async ({ runId }) => {
        runs.push(runId);
      }
    });
    expect(runs).toEqual(['wake-20261201T230000Z-2']);
  });
});

describe('what the page says, from the state record', () => {
  test('the last wake of this stage, or the measured time for its kind when that is longer', () => {
    const nowMs = Date.parse('2026-12-01T23:01:00Z');
    const withDatabase = { power: SETTINGS.power };
    expect(wakingView({ state: ASLEEP, settings: withDatabase, woke: true, nowMs })).toMatchObject({
      waking: true,
      stoppedDatabase: true,
      expectedSeconds: 320
    });
    const containersOnly = {
      power: { ...SETTINGS.power, targets: SETTINGS.power.targets.filter(({ kind }) => kind === 'service') }
    };
    expect(wakingView({ state: ASLEEP, settings: containersOnly, woke: true, nowMs })).toMatchObject({
      stoppedDatabase: false,
      expectedSeconds: 100
    });
    const slow = { ...ASLEEP, data: { ...ASLEEP.data, lastWakeSeconds: 410 } };
    expect(wakingView({ state: slow, settings: withDatabase, woke: true, nowMs }).expectedSeconds).toBe(410);
    // A wake of a stage that had not finished going to sleep was quick; the next one is not promised as quick.
    const quick = { ...ASLEEP, data: { ...ASLEEP.data, lastWakeSeconds: 24 } };
    expect(wakingView({ state: quick, settings: containersOnly, woke: true, nowMs }).expectedSeconds).toBe(100);
  });

  test('a monitor that finds the stage asleep is told it sleeps', () => {
    expect(wakingView({ state: ASLEEP, settings: SETTINGS, woke: false, nowMs: Date.now() }).waking).toBe(false);
  });
});
