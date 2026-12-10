import { afterAll, beforeAll, expect, test } from 'bun:test';
import { readVisit, respond } from '../stageWaker/visit';
import { probe } from './index';
import type { UptimeCheckManifestEntry } from './manifest';

/**
 * The prober against a real HTTP server on loopback. The sleeping stage answers with the waker's own response, so the
 * test breaks when the waker and the prober stop agreeing on how a sleeping stage is recognized.
 */

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  const wakerAnswer = (waking: boolean) =>
    respond(
      readVisit({
        requestContext: { http: { method: 'GET' } },
        headers: { 'user-agent': 'stacktape-uptime-prober/1', accept: '*/*' }
      }),
      { waking, expectedSeconds: 90, stoppedDatabase: true, spotShortage: false, failed: false }
    );
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/asleep' || path === '/waking') {
        const answer = wakerAnswer(path === '/waking');
        return new Response(answer.body, { status: answer.statusCode, headers: answer.headers });
      }
      if (path === '/broken') return new Response('upstream failed', { status: 503 });
      return new Response('ok');
    }
  });
});
afterAll(() => server?.stop(true));

const check = (path: string): UptimeCheckManifestEntry => ({
  v: 1,
  revision: 'r1',
  project: 'shop',
  stage: 'staging',
  stackName: 'shop-staging',
  checkName: 'home',
  enabled: true,
  url: `${server.url.origin}${path}`,
  method: 'GET',
  intervalSeconds: 60,
  timeoutSeconds: 5,
  followRedirects: true
});

const probeOnce = (path: string) =>
  probe({
    entry: check(path),
    scheduledTick: '2026-12-03T19:00:00.000Z',
    probeOrdinal: 0,
    hardStopAt: Date.now() + 10_000
  });

test("the waker's answer is reported as asleep, so the Console counts it neither as down nor as up", async () => {
  expect(await probeOnce('/asleep')).toMatchObject({ status: 'down', httpStatus: 503, stageAsleep: true });
  expect(await probeOnce('/waking')).toMatchObject({ status: 'down', httpStatus: 503, stageAsleep: true });
});

test('any other 503 is a failure, and an answer is up, without the mark', async () => {
  const broken = await probeOnce('/broken');
  expect(broken).toMatchObject({ status: 'down', httpStatus: 503 });
  expect(broken).not.toHaveProperty('stageAsleep');
  const up = await probeOnce('/');
  expect(up).toMatchObject({ status: 'up', httpStatus: 200 });
  expect(up).not.toHaveProperty('stageAsleep');
});
