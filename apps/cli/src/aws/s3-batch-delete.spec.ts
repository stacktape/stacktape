import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ObjectIdentifier } from '@aws-sdk/client-s3';
import { applicationManager } from '@application-services/application-manager';
import { AwsSdkManager } from './sdk-manager';

type Answer = 'delete' | 'SlowDown' | 'AccessDenied' | { failKeys: (key: string) => string | undefined };

/** A bucket that answers batch deletes. `answer` decides about each request, which is counted from 1. */
let server: ReturnType<typeof Bun.serve>;
let stored: Set<string>;
/** What the bucket had when its listing began. */
let listed: string[] | undefined;
let answer: (request: number, ids: string[]) => Answer;
let requests: string[][];
let latency: number;
let mostAtOnce: number;
let timers: { mockRestore: () => void };
let sdk: AwsSdkManager;
let directoryPath: string;

const idOf = ({ Key, VersionId }: ObjectIdentifier) => (VersionId ? `${Key}@${VersionId}` : `${Key}`);
const tagsOf = (xml: string, tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1];

beforeEach(async () => {
  directoryPath = await mkdtemp(join(tmpdir(), 'stp-s3-sync-'));
  stored = new Set();
  listed = undefined;
  answer = () => 'delete';
  requests = [];
  latency = 5;
  mostAtOnce = 0;
  let running = 0;
  // Pauses take a thousandth of their time.
  const setTimer = globalThis.setTimeout;
  timers = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) =>
    setTimer(run, ms / 1000)) as never);
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      // The sync lists the bucket first.
      if (request.method === 'GET') {
        listed ??= [...stored];
        const start = listed.indexOf(new URL(request.url).searchParams.get('marker') ?? '') + 1;
        const page = listed.slice(start, start + 1000);
        const contents = page.map((key) => `<Contents><Key>${key}</Key></Contents>`).join('');
        const next = start + 1000 < listed.length ? `<NextMarker>${page.at(-1)}</NextMarker>` : '';
        return new Response(
          `<ListBucketResult><IsTruncated>${Boolean(next)}</IsTruncated>${next}${contents}</ListBucketResult>`
        );
      }
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        const objects = [...(await request.text()).matchAll(/<Object>(.*?)<\/Object>/g)].map(([, xml = '']) => ({
          Key: tagsOf(xml, 'Key'),
          VersionId: tagsOf(xml, 'VersionId')
        }));
        requests.push(objects.map(idOf));
        const decision = answer(requests.length, requests.at(-1)!);
        await Bun.sleep(latency);
        if (decision === 'SlowDown' || decision === 'AccessDenied') {
          return new Response(`<Error><Code>${decision}</Code><Message>${decision} of the request</Message></Error>`, {
            status: decision === 'SlowDown' ? 503 : 403
          });
        }
        const errors = objects.flatMap(({ Key = '', VersionId }) => {
          const code = decision === 'delete' ? undefined : decision.failKeys(Key);
          if (!code) {
            stored.delete(idOf({ Key, VersionId }));
            return [];
          }
          return [`<Error><Key>${Key}</Key><Code>${code}</Code><Message>${code}</Message></Error>`];
        });
        return new Response(`<DeleteResult>${errors.join('')}</DeleteResult>`);
      } finally {
        running -= 1;
      }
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
  timers.mockRestore();
  await server.stop(true);
  await rm(directoryPath, { recursive: true, force: true });
});

const fill = (count: number): ObjectIdentifier[] => {
  const objects = Array.from({ length: count }, (_, index) => ({ Key: `file-${index}`, VersionId: `v${index}` }));
  objects.forEach((object) => stored.add(idOf(object)));
  return objects;
};

/** Long enough for a request that should not be sent to arrive. */
const requestsAfterAWhile = async () => {
  await Bun.sleep(80);
  return requests.length;
};

const syncEmptyDirectory = () =>
  sdk.s3.syncDirectory({
    bucketName: 'my-bucket',
    deleteRemoved: true,
    beforeDelete: applicationManager.stopIfInterrupted,
    onProgress: () => {},
    uploadConfiguration: { directoryPath, disableS3TransferAcceleration: true }
  });

describe('emptying a bucket', () => {
  test('sends four batches at a time, and all of a small bucket at once', async () => {
    await sdk.s3.deleteObjects('my-bucket', fill(20_500), { checkEachKey: true });
    expect(stored.size).toBe(0);
    expect(requests).toHaveLength(21);
    expect(mostAtOnce).toBe(4);
    mostAtOnce = 0;
    await sdk.s3.deleteObjects('my-bucket', fill(3500));
    expect(stored.size).toBe(0);
    expect(mostAtOnce).toBe(4);
  });

  test('reports a key that S3 refuses for good at once, also next to one it was too busy for', async () => {
    const objects = fill(11_000);
    answer = (request) => ({
      failKeys: (key) =>
        request > 1 ? undefined : key === 'file-1' ? 'InternalError' : key === 'file-2' ? 'AccessDenied' : undefined
    });
    await expect(sdk.s3.deleteObjects('my-bucket', objects, { checkEachKey: true })).rejects.toThrow(
      '2 objects could not be deleted. The first: file-2 (AccessDenied: AccessDenied).'
    );
    // Three more were on their way. Nothing is sent again, and nothing by its name alone.
    expect(await requestsAfterAWhile()).toBe(4);
    expect(requests.flat().every((id) => id.includes('@'))).toBe(true);
    expect(stored).toContain('file-1@v1');
  });

  test('ignores a key that S3 refuses unless asked to check', async () => {
    answer = () => ({ failKeys: (key) => (key === 'file-9' ? 'AccessDenied' : undefined) });
    await sdk.s3.deleteObjects('my-bucket', fill(10));
    expect([...stored]).toEqual(['file-9@v9']);
    expect(requests).toHaveLength(1);
  });

  test('gives up with the message of S3 when it stays too busy, and sends no other batch', async () => {
    answer = () => 'SlowDown';
    await expect(sdk.s3.deleteObjects('my-bucket', fill(20_000))).rejects.toThrow('SlowDown of the request');
    const sent = await requestsAfterAWhile();
    expect(new Set(requests.map(([first]) => first)).size).toBe(4);
    // The AWS SDK tries each of the four up to three times.
    expect(sent).toBeLessThanOrEqual(12);
    expect(await requestsAfterAWhile()).toBe(sent);
  });

  test('checks the stack lock before every request, retries included, and stops when it is lost', async () => {
    const objects = fill(9000);
    let checks = 0;
    let unchecked = 0;
    const lost = new Error('The lock is lost.');
    answer = (request) => {
      if (checks < request) unchecked += 1;
      return 'SlowDown';
    };
    const beforeBatch = async () => {
      checks += 1;
      // The first four requests are repeated by then.
      if (requests.length >= 6) throw lost;
    };
    await expect(sdk.s3.deleteObjects('my-bucket', objects, { beforeBatch })).rejects.toBe(lost);
    expect(await requestsAfterAWhile()).toBeLessThanOrEqual(9);
    expect(unchecked).toBe(0);
    expect(stored.size).toBe(9000);
  });
});

describe('a directory sync that removes files', () => {
  test('deletes four batches at a time', async () => {
    Array.from({ length: 12_000 }, (_, index) => stored.add(`file-${index}`));
    // The listing is done before the first answer.
    latency = 15;
    expect(await syncEmptyDirectory()).toMatchObject({ deleteAmount: 12_000, deleteTotal: 12_000 });
    expect(stored.size).toBe(0);
    expect(mostAtOnce).toBe(4);
  });

  test('never deletes a file again that somebody uploaded after S3 refused to delete the old one', async () => {
    stored.add('index.html').add('old.html');
    answer = () => ({ failKeys: (key) => (key === 'index.html' ? 'SlowDown' : undefined) });
    expect(await syncEmptyDirectory()).toMatchObject({ deleteAmount: 1, deleteTotal: 1 });
    expect(await requestsAfterAWhile()).toBe(1);
    expect([...stored]).toEqual(['index.html']);
  });

  test.each([
    ['one batch', (ids: string[]) => ids.includes('file-0')],
    ['every batch', () => true]
  ])('sends no delete that still waits once S3 has refused %s for good', async (_, isRefused) => {
    Array.from({ length: 12_000 }, (_file, index) => stored.add(`file-${index}`));
    // The listing is done before the first answer.
    latency = 15;
    answer = (_request, ids) => (isRefused(ids) ? 'AccessDenied' : 'delete');
    const failure = await syncEmptyDirectory().catch((error: unknown) => error);
    const sent = requests.length;
    expect(String(failure)).toContain('AccessDenied of the request');
    // Up to three others were on their way. All tries of all twelve batches would be 60 requests.
    expect(await requestsAfterAWhile()).toBeLessThanOrEqual(Math.min(sent + 3, 55));
  });
});

test.each([
  [
    'emptying a bucket',
    () => sdk.s3.deleteObjects('my-bucket', fill(9000), { beforeBatch: applicationManager.stopIfInterrupted })
  ],
  ['a directory sync', () => (fill(9000), syncEmptyDirectory())]
])('after Ctrl+C, %s sends no other delete and repeats none', async (_, run) => {
  answer = (request) => {
    applicationManager.isInterrupted = true;
    return request % 2 ? 'SlowDown' : 'delete';
  };
  try {
    const ended = Promise.race([run().then(() => 'ended'), Bun.sleep(200).then(() => 'waits for the exit')]);
    expect(await ended).toBe('waits for the exit');
    // Up to four were on their way when it came.
    expect(requests.length).toBeLessThanOrEqual(4);
  } finally {
    applicationManager.isInterrupted = false;
  }
});
