import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ObjectIdentifier } from '@aws-sdk/client-s3';
import { AwsSdkManager } from './sdk-manager';

type Answer = 'delete' | 'SlowDown' | { failKeys: (key: string) => string | undefined };

/** A bucket that answers batch deletes. `answer` decides about each request, which is counted from 1. */
let server: ReturnType<typeof Bun.serve>;
let stored: Set<string>;
let answer: (request: number) => Answer;
let requests: string[][];
let mostAtOnce: number;
let pauses: number[];
let timers: { mockRestore: () => void };
let sdk: AwsSdkManager;

const idOf = ({ Key, VersionId }: ObjectIdentifier) => (VersionId ? `${Key}@${VersionId}` : `${Key}`);
const tagsOf = (xml: string, tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1];

beforeEach(() => {
  stored = new Set();
  answer = () => 'delete';
  requests = [];
  mostAtOnce = 0;
  pauses = [];
  let running = 0;
  // Pauses take a thousandth of their time.
  const setTimer = globalThis.setTimeout;
  timers = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) => {
    if (ms >= 200 && ms <= 20_000) pauses.push(ms);
    return setTimer(run, ms / 1000);
  }) as never);
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      // The sync lists the bucket first.
      if (request.method === 'GET') {
        const contents = [...stored].map((key) => `<Contents><Key>${key}</Key></Contents>`).join('');
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
      }
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        const objects = [...(await request.text()).matchAll(/<Object>(.*?)<\/Object>/g)].map(([, xml = '']) => ({
          Key: tagsOf(xml, 'Key'),
          VersionId: tagsOf(xml, 'VersionId')
        }));
        requests.push(objects.map(idOf));
        const decision = answer(requests.length);
        await Bun.sleep(5);
        if (decision === 'SlowDown') {
          return new Response(
            '<Error><Code>SlowDown</Code><Message>Please reduce your request rate.</Message></Error>',
            {
              status: 503
            }
          );
        }
        const errors = objects.flatMap(({ Key = '', VersionId }) => {
          const code = decision === 'delete' ? undefined : decision.failKeys(Key);
          if (!code) {
            stored.delete(idOf({ Key, VersionId }));
            return [];
          }
          const version = VersionId ? `<VersionId>${VersionId}</VersionId>` : '';
          return [`<Error><Key>${Key}</Key>${version}<Code>${code}</Code><Message>${code}</Message></Error>`];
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
});

const fill = (count: number): ObjectIdentifier[] => {
  const objects = Array.from({ length: count }, (_, index) => ({ Key: `file-${index}`, VersionId: `v${index}` }));
  objects.forEach((object) => stored.add(idOf(object)));
  return objects;
};

test('a large bucket is emptied four batches at a time, also when S3 is too busy at first', async () => {
  const objects = fill(20_500);
  answer = (request) => (request <= 14 ? 'SlowDown' : 'delete');
  await sdk.s3.deleteObjects('my-bucket', objects, { checkEachKey: true });
  expect(stored.size).toBe(0);
  expect(mostAtOnce).toBe(4);
});

test('a small bucket still sends all of its batches at once', async () => {
  await sdk.s3.deleteObjects('my-bucket', fill(3500));
  expect(stored.size).toBe(0);
  expect(requests).toHaveLength(4);
  expect(mostAtOnce).toBe(4);
  expect(pauses).toEqual([]);
});

test('only the keys that S3 was too busy for are sent again', async () => {
  const objects = fill(10);
  answer = (request) => ({
    failKeys: (key) => {
      if (key === 'file-9') return 'AccessDenied';
      if (request === 1) return key === 'file-1' ? 'SlowDown' : key === 'file-2' ? 'InternalError' : undefined;
      return request === 2 && key === 'file-2' ? 'ServiceUnavailable' : undefined;
    }
  });
  // A key that S3 refuses for good is reported only on request.
  await sdk.s3.deleteObjects('my-bucket', objects);
  expect(requests.slice(1)).toEqual([['file-1@v1', 'file-2@v2'], ['file-2@v2']]);
  expect([...stored]).toEqual(['file-9@v9']);
  await expect(sdk.s3.deleteObjects('my-bucket', objects.slice(-1), { checkEachKey: true })).rejects.toThrow(
    '1 of 1 objects could not be deleted. The first: file-9 (AccessDenied: AccessDenied).'
  );
  expect(requests).toHaveLength(4);
});

test('it gives up when S3 stays too busy, after pauses that grow', async () => {
  answer = () => ({ failKeys: () => 'SlowDown' });
  await expect(sdk.s3.deleteObjects('my-bucket', fill(2), { checkEachKey: true })).rejects.toThrow(
    '2 of 2 objects could not be deleted. The first: file-0 (SlowDown: SlowDown).'
  );
  expect(requests).toHaveLength(8);
  expect(pauses).toHaveLength(7);
  expect(pauses[4]!).toBeGreaterThan(pauses[0]! * 4);
  expect(Math.max(...pauses)).toBeLessThanOrEqual(20_000);

  answer = () => 'SlowDown';
  await expect(sdk.s3.deleteObjects('my-bucket', fill(8000))).rejects.toThrow('Please reduce your request rate.');
  // The other batches stop as well, apart from requests that were already on their way.
  await Bun.sleep(60);
  const sent = requests.length;
  await Bun.sleep(60);
  expect(requests.length).toBe(sent);
});

test('the stack lock is checked before every request, retries included, and a lost lock stops the rest', async () => {
  const objects = fill(9000);
  let checks = 0;
  const lost = new Error('The lock is lost.');
  let unchecked = 0;
  answer = (request) => {
    if (checks < request) unchecked += 1;
    return 'SlowDown';
  };
  const beforeBatch = async () => {
    checks += 1;
    // A repeat of the first requests is on its way by then.
    if (requests.length >= 6) throw lost;
  };
  await expect(sdk.s3.deleteObjects('my-bucket', objects, { beforeBatch })).rejects.toBe(lost);
  await Bun.sleep(60);
  expect(unchecked).toBe(0);
  expect(requests.length).toBeLessThanOrEqual(9);
  expect(stored.size).toBe(9000);
});

test('a directory sync that removes many files does the same', async () => {
  Array.from({ length: 12_000 }, (_, index) => stored.add(`file-${index}`));
  answer = (request) => {
    if (request <= 14) return 'SlowDown';
    return { failKeys: (key) => (request < 20 && key.endsWith('7') ? 'SlowDown' : undefined) };
  };
  const directoryPath = await mkdtemp(join(tmpdir(), 'stp-s3-sync-'));
  try {
    await sdk.s3.syncDirectory({
      bucketName: 'my-bucket',
      deleteRemoved: true,
      onProgress: () => {},
      uploadConfiguration: { directoryPath, disableS3TransferAcceleration: true }
    });
  } finally {
    await rm(directoryPath, { recursive: true, force: true });
  }
  expect(stored.size).toBe(0);
  expect(mostAtOnce).toBe(4);
});
