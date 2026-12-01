import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { encodePriceSnapshot, parsePriceSnapshot, type PriceSnapshot } from '@stacktape/pricing/snapshot';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { loadPriceSnapshotUncached, loadPriceSnapshotWithin, PRICE_SNAPSHOT_URL } from './snapshot';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

let complete: PriceSnapshot;
const snapshotBytes = (createdAt: string) =>
  encodePriceSnapshot({ ...complete, createdAt: new Date(createdAt).toISOString() });

/** A server stand-in that records every request it gets. */
const fakeFetch = (respond: (init?: RequestInit) => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(String(input), init));
    return respond(init);
  }) as typeof fetch;
  return { fetchImpl, requests };
};

let directory: string;
let cacheFile: string;
let bundledPath: string;

beforeAll(async () => {
  complete = parsePriceSnapshot(new Uint8Array(await readFile(bundledSnapshotPath)));
});
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stacktape-prices-'));
  cacheFile = join(directory, 'cache', 'aws-prices.json.gz');
  bundledPath = join(directory, 'bundled.json.gz');
  await writeFile(bundledPath, snapshotBytes('2026-11-01T00:00:00Z'));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const load = (options: Partial<Parameters<typeof loadPriceSnapshotUncached>[0]> = {}) =>
  loadPriceSnapshotUncached({
    url: 'https://prices.example/v1/aws-prices.json.gz',
    cacheFile,
    bundledPath,
    now: () => NOW,
    ...options
  });

const respondWith = (createdAt: string) => fakeFetch(() => new Response(snapshotBytes(createdAt))).fetchImpl;

describe('price snapshot loading', () => {
  test('downloads with a plain GET that says nothing about the user, and keeps the copy', async () => {
    const { fetchImpl, requests } = fakeFetch(() => new Response(snapshotBytes('2026-12-01T03:00:00Z')));
    const loaded = await load({ fetchImpl });
    expect(loaded.origin).toBe('downloaded');
    expect(loaded.ageDays).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('GET');
    expect(requests[0].url).toBe('https://prices.example/v1/aws-prices.json.gz');
    expect([...requests[0].headers.keys()]).toEqual([]);
    expect(await readFile(cacheFile)).toEqual(Buffer.from(snapshotBytes('2026-12-01T03:00:00Z')));
  });

  test('a published file older than the bundled prices does not replace them', async () => {
    const loaded = await load({ fetchImpl: respondWith('2026-10-01T00:00:00Z') });
    expect(loaded.origin).toBe('bundled');
    expect(loaded.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
  });

  test('a published file older than the cache neither replaces the cache nor is used (review P1-13)', async () => {
    await load({ fetchImpl: respondWith('2026-11-28T00:00:00Z') });
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    // A CDN that still serves an older copy.
    const loaded = await load({ fetchImpl: respondWith('2026-11-20T00:00:00Z') });
    expect(loaded.origin).toBe('cached');
    expect(loaded.snapshot.createdAt).toBe('2026-11-28T00:00:00.000Z');
    expect(await readFile(cacheFile)).toEqual(Buffer.from(snapshotBytes('2026-11-28T00:00:00Z')));
  });

  test('a download older than the bundled copy does not become the next run’s prices (review P1-13)', async () => {
    const first = await load({ fetchImpl: respondWith('2026-10-15T00:00:00Z') });
    expect(first.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
    // The next run finds a fresh cache and still uses the newest copy.
    const next = await load({ fetchImpl: fakeFetch(() => new Response('unused')).fetchImpl });
    expect(next.origin).toBe('bundled');
    expect(next.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
  });

  test('two overlapping downloads leave the newer prices in the cache (re-check P1-13)', async () => {
    await load({ fetchImpl: respondWith('2026-11-20T00:00:00Z') });
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    // While this command downloads an older file, another command caches newer prices.
    const overlapping = fakeFetch(async () => {
      await writeFile(cacheFile, snapshotBytes('2026-11-30T00:00:00Z'));
      return new Response(snapshotBytes('2026-11-25T00:00:00Z'));
    });
    const loaded = await load({ fetchImpl: overlapping.fetchImpl });
    expect(loaded.snapshot.createdAt).toBe('2026-11-30T00:00:00.000Z');
    expect(await readFile(cacheFile)).toEqual(Buffer.from(snapshotBytes('2026-11-30T00:00:00Z')));
  });

  test('a published file without a product the estimator prices is refused and replaces nothing (re-check P1-12)', async () => {
    await load({ fetchImpl: respondWith('2026-11-28T00:00:00Z') });
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    const { 'DynamoDB-onDemand-read': _lost, ...products } = complete.products;
    const incomplete = gzipSync(JSON.stringify({ ...complete, createdAt: '2026-11-30T00:00:00.000Z', products }));
    const loaded = await load({ fetchImpl: fakeFetch(() => new Response(incomplete)).fetchImpl });
    expect(loaded.origin).toBe('cached');
    expect(loaded.snapshot.createdAt).toBe('2026-11-28T00:00:00.000Z');
    expect(loaded.downloadProblem).toContain('it lacks DynamoDB-onDemand-read');
    expect(await readFile(cacheFile)).toEqual(Buffer.from(snapshotBytes('2026-11-28T00:00:00Z')));
  });

  test('init waits about a second for a stalled price server, then uses the local prices', async () => {
    const stalled = fakeFetch(() => new Promise<Response>(() => undefined));
    const started = performance.now();
    const loaded = await loadPriceSnapshotWithin(1000, {
      load: () => load({ fetchImpl: stalled.fetchImpl }),
      loadLocal: () => load({ network: false })
    });
    expect(performance.now() - started).toBeLessThan(1500);
    expect(loaded.origin).toBe('bundled');
  });

  test('a fresh copy is used without contacting the network', async () => {
    await load({ fetchImpl: respondWith('2026-12-01T03:00:00Z') });
    await utimes(cacheFile, new Date(NOW), new Date(NOW));
    const { fetchImpl, requests } = fakeFetch(() => new Response('unused'));
    const loaded = await load({ fetchImpl, now: () => NOW + 60 * 60 * 1000 });
    expect(loaded.origin).toBe('cached');
    expect(requests).toHaveLength(0);
  });

  test('a copy written in the future (a clock set back) is not fresh (review P1-13)', async () => {
    await load({ fetchImpl: respondWith('2026-11-28T00:00:00Z') });
    const future = new Date(NOW + 30 * DAY);
    await utimes(cacheFile, future, future);
    const { fetchImpl, requests } = fakeFetch(() => new Response(snapshotBytes('2026-12-01T03:00:00Z')));
    const loaded = await load({ fetchImpl });
    expect(requests).toHaveLength(1);
    expect(loaded.origin).toBe('downloaded');
  });

  test('a failed download keeps the last valid copy and says why', async () => {
    await load({ fetchImpl: respondWith('2026-11-28T03:00:00Z') });
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    for (const response of [new Response('nope', { status: 503 }), new Response('not gzip')]) {
      const loaded = await load({ fetchImpl: fakeFetch(() => response).fetchImpl });
      expect(loaded.origin).toBe('cached');
      expect(loaded.snapshot.createdAt).toBe('2026-11-28T03:00:00.000Z');
      expect(loaded.ageDays).toBe(3);
      expect(loaded.downloadProblem).toBeString();
    }
    // A broken download never replaces the good copy.
    expect(await readFile(cacheFile)).toEqual(Buffer.from(snapshotBytes('2026-11-28T03:00:00Z')));
  });

  test('a download that hangs is abandoned within its time limit, body included (rule 1)', async () => {
    const hanging = fakeFetch(
      (init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0x1f, 0x8b]));
              init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
            }
          })
        )
    );
    const started = performance.now();
    const loaded = await load({ fetchImpl: hanging.fetchImpl, downloadTimeoutMs: 200 });
    expect(performance.now() - started).toBeLessThan(1500);
    expect(loaded.origin).toBe('bundled');
    expect(loaded.downloadProblem).toBe('the price download took longer than 0.2 s');
  });

  test('an unwritable cache directory only means the next run downloads again (rule 1)', async () => {
    await mkdir(join(directory, 'cache'), { recursive: true });
    await chmod(join(directory, 'cache'), 0o500);
    try {
      const loaded = await load({ fetchImpl: respondWith('2026-12-01T03:00:00Z') });
      expect(loaded.origin).toBe('downloaded');
    } finally {
      await chmod(join(directory, 'cache'), 0o700);
    }
  });

  test('offline with no copy, the bundled prices are used and their age is reported', async () => {
    const offline = fakeFetch(() => Promise.reject(new TypeError('fetch failed: getaddrinfo ENOTFOUND')));
    const loaded = await load({ fetchImpl: offline.fetchImpl });
    expect(loaded.origin).toBe('bundled');
    expect(loaded.ageDays).toBe(30);
    expect(loaded.downloadProblem).toContain('ENOTFOUND');
  });

  test('a corrupt cached copy is ignored', async () => {
    await load({ fetchImpl: respondWith('2026-11-30T00:00:00Z') });
    await writeFile(cacheFile, 'truncated');
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    const loaded = await load({ fetchImpl: fakeFetch(() => Promise.reject(new Error('offline'))).fetchImpl });
    expect(loaded.origin).toBe('bundled');
  });

  test('`off` never downloads and reads only the bundled copy, even with a newer cache (review P1-13)', async () => {
    await load({ fetchImpl: respondWith('2026-11-30T00:00:00Z') });
    const { fetchImpl, requests } = fakeFetch(() => new Response('unused'));
    const loaded = await load({ url: 'off', fetchImpl });
    expect(requests).toHaveLength(0);
    expect(loaded.origin).toBe('bundled');
    expect(loaded.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
  });

  test('a corrupt bundled copy with no download fails with a reason instead of prices that read as free', async () => {
    await writeFile(bundledPath, 'corrupt');
    await expect(load({ url: 'off' })).rejects.toThrow('the bundled copy is unreadable');
  });

  test('the copy bundled with this CLI is a complete, readable snapshot', async () => {
    const loaded = await loadPriceSnapshotUncached({ url: 'off', cacheFile, bundledPath: bundledSnapshotPath });
    expect(loaded.origin).toBe('bundled');
    expect(Object.keys(loaded.snapshot.products).length).toBeGreaterThan(4000);
    expect(loaded.snapshot.products['VPC-nat-gateway']['eu-west-1']).toBeDefined();
    expect(PRICE_SNAPSHOT_URL).toBe('https://prices.stacktape.com/v1/aws-prices.json.gz');
  });
});
