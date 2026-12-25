import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { applicationManager } from '@application-services/application-manager';
import { AwsSdkManager } from './sdk-manager';

/** A bucket that answers batch deletes. `answer` decides about each request, which is counted from 1. */
let server: ReturnType<typeof Bun.serve>;
let answer: (request: number) => 'delete' | 'SlowDown' | 'refuse first key';
let requests: string[][];
let mostAtOnce: number;
let timers: { mockRestore: () => void };
let sdk: AwsSdkManager;

beforeEach(() => {
  answer = () => 'delete';
  requests = [];
  mostAtOnce = 0;
  let running = 0;
  // Pauses before a repeat take a thousandth of their time. The request timeout of 30 seconds stays: shortened too, it
  // ends requests on a slow machine, and the SDK sends them again.
  const setTimer = globalThis.setTimeout;
  timers = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) =>
    setTimer(run, ms < 30_000 ? ms / 1000 : ms)) as never);
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      const keys = [...(await request.text()).matchAll(/<Key>([^<]*)<\/Key>/g)].map(([, key = '']) => key);
      requests.push(keys);
      const decision = answer(requests.length);
      // A busy S3 answers sooner, so its request is already being repeated when another one is refused.
      await Bun.sleep(decision === 'SlowDown' ? 1 : 12);
      running -= 1;
      if (decision === 'SlowDown') {
        return new Response('<Error><Code>SlowDown</Code><Message>Too busy</Message></Error>', { status: 503 });
      }
      const error = `<Error><Key>${keys[0]}</Key><Code>AccessDenied</Code><Message>No</Message></Error>`;
      return new Response(`<DeleteResult>${decision === 'delete' ? '' : error}</DeleteResult>`);
    }
  });
  sdk = new AwsSdkManager();
  sdk.init({
    credentials: { accessKeyId: 'AKIATEST', secretAccessKey: 'secret', sessionToken: 'token' },
    endpoint: `http://127.0.0.1:${server.port}`,
    region: 'eu-west-1'
  });
});

afterEach(async () => {
  applicationManager.isInterrupted = false;
  timers.mockRestore();
  await server.stop(true);
});

const objects = (count: number) => Array.from({ length: count }, (_, index) => ({ Key: `${index}`, VersionId: 'v1' }));
/** Long enough for a request that should not be sent to arrive. */
const requestsAfterAWhile = async () => {
  await Bun.sleep(80);
  return requests.length;
};

test('deletes every object, four batches at a time', async () => {
  await sdk.s3.emptyBucket('my-bucket', objects(20_500), { beforeRequest: async () => {} });
  expect(new Set(requests.flat()).size).toBe(20_500);
  expect(requests).toHaveLength(21);
  expect(mostAtOnce).toBe(4);
});

test('sends no batch that still waits after S3 refused an object', async () => {
  answer = (request) => (request === 1 ? 'refuse first key' : 'delete');
  const emptied = sdk.s3.emptyBucket('my-bucket', objects(20_000), {
    checkEachKey: true,
    beforeRequest: async () => {}
  });
  await expect(emptied).rejects.toThrow('AccessDenied');
  // Up to three others were on their way, and each may have made room for one more before the first failed.
  expect(await requestsAfterAWhile()).toBeLessThanOrEqual(7);
});

test('checks before every request, those that the SDK repeats included, and stops when the check fails', async () => {
  let checks = 0;
  let unchecked = 0;
  answer = (request) => {
    if (checks < request) unchecked += 1;
    return 'SlowDown';
  };
  const beforeRequest = async () => {
    checks += 1;
    // The first four requests are repeated by then.
    if (requests.length >= 6) throw new Error('The lock is lost.');
  };
  await expect(sdk.s3.emptyBucket('my-bucket', objects(9000), { beforeRequest })).rejects.toThrow('The lock is lost.');
  expect(await requestsAfterAWhile()).toBeLessThanOrEqual(9);
  expect(unchecked).toBe(0);
});

test('a repeat whose check takes long is not sent once another batch has failed', async () => {
  answer = (request) => (request === 1 ? 'SlowDown' : 'refuse first key');
  const slowCheck = Promise.withResolvers<void>();
  const beforeRequest = async () => {
    if (requests.length >= 2) await slowCheck.promise;
  };
  const emptied = sdk.s3.emptyBucket('my-bucket', objects(2000), { checkEachKey: true, beforeRequest });
  await expect(emptied).rejects.toThrow('AccessDenied');
  slowCheck.resolve();
  expect(await requestsAfterAWhile()).toBe(2);
});

test('sends and repeats nothing after Ctrl+C', async () => {
  answer = () => {
    applicationManager.isInterrupted = true;
    return 'SlowDown';
  };
  void sdk.s3.emptyBucket('my-bucket', objects(9000), { beforeRequest: applicationManager.stopIfInterrupted });
  // Up to four were on their way when it came.
  expect(await requestsAfterAWhile()).toBeLessThanOrEqual(4);
});
