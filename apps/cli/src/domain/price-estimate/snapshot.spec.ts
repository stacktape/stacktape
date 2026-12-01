import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PricingInfo } from '@stacktape/pricing/catalog';
import {
  createPriceSnapshot,
  encodePriceSnapshot,
  PRICE_SNAPSHOT_REQUIRED_PRODUCTS
} from '@stacktape/pricing/snapshot';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { loadPriceSnapshotUncached, PRICE_SNAPSHOT_URL } from './snapshot';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const snapshotBytes = (createdAt: string, natPrice = '0.045') => {
  const products: PricingInfo = Object.fromEntries(
    PRICE_SNAPSHOT_REQUIRED_PRODUCTS.map((productName) => [
      productName,
      { 'us-east-1': { currency: 'USD', pricePerUnit: '0.01', unit: 'Hrs' } }
    ])
  );
  products['VPC-nat-gateway'] = { 'us-east-1': { currency: 'USD', pricePerUnit: natPrice, unit: 'Hrs' } };
  return encodePriceSnapshot(createPriceSnapshot({ products, createdAt: new Date(createdAt) }));
};

/** A server stand-in that records every request it gets. */
const fakeFetch = (respond: () => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(String(input), init));
    return respond();
  }) as typeof fetch;
  return { fetchImpl, requests };
};

let directory: string;
let cacheFile: string;
let bundledPath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stacktape-prices-'));
  cacheFile = join(directory, 'cache', 'aws-prices.json.gz');
  bundledPath = join(directory, 'bundled.json.gz');
  await writeFile(bundledPath, snapshotBytes('2026-11-01T00:00:00Z', '0.040'));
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
    const loaded = await load({
      fetchImpl: fakeFetch(() => new Response(snapshotBytes('2026-10-01T00:00:00Z'))).fetchImpl
    });
    expect(loaded.origin).toBe('bundled');
    expect(loaded.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
  });

  test('a fresh copy is used without contacting the network', async () => {
    await load({ fetchImpl: fakeFetch(() => new Response(snapshotBytes('2026-12-01T03:00:00Z'))).fetchImpl });
    await utimes(cacheFile, new Date(NOW), new Date(NOW));
    const { fetchImpl, requests } = fakeFetch(() => new Response('unused'));
    const loaded = await load({ fetchImpl, now: () => NOW + 60 * 60 * 1000 });
    expect(loaded.origin).toBe('cached');
    expect(requests).toHaveLength(0);
  });

  test('a failed download keeps the last valid copy and says why', async () => {
    await load({ fetchImpl: fakeFetch(() => new Response(snapshotBytes('2026-11-28T03:00:00Z'))).fetchImpl });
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

  test('offline with no copy, the bundled prices are used and their age is reported', async () => {
    const offline = fakeFetch(() => Promise.reject(new TypeError('fetch failed: getaddrinfo ENOTFOUND')));
    const loaded = await load({ fetchImpl: offline.fetchImpl });
    expect(loaded.origin).toBe('bundled');
    expect(loaded.ageDays).toBe(30);
    expect(loaded.downloadProblem).toContain('ENOTFOUND');
  });

  test('a corrupt cached copy is ignored', async () => {
    await load({ fetchImpl: fakeFetch(() => new Response(snapshotBytes('2026-11-30T00:00:00Z'))).fetchImpl });
    await writeFile(cacheFile, 'truncated');
    const loaded = await load({ url: 'off' });
    expect(loaded.origin).toBe('bundled');
  });

  test('`off` never downloads, and a newer bundled copy wins over an older download', async () => {
    await load({ fetchImpl: fakeFetch(() => new Response(snapshotBytes('2026-10-01T00:00:00Z'))).fetchImpl });
    const stale = new Date(NOW - 2 * DAY);
    await utimes(cacheFile, stale, stale);
    const { fetchImpl, requests } = fakeFetch(() => new Response('unused'));
    const loaded = await load({ url: 'off', fetchImpl });
    expect(requests).toHaveLength(0);
    expect(loaded.origin).toBe('bundled');
    expect(loaded.snapshot.createdAt).toBe('2026-11-01T00:00:00.000Z');
  });

  test('the copy bundled with this CLI is a complete, readable snapshot', async () => {
    const loaded = await loadPriceSnapshotUncached({ url: 'off', cacheFile, bundledPath: bundledSnapshotPath });
    expect(loaded.origin).toBe('bundled');
    expect(Object.keys(loaded.snapshot.products).length).toBeGreaterThan(3000);
    expect(loaded.snapshot.products['VPC-nat-gateway']['eu-west-1']).toBeDefined();
    expect(PRICE_SNAPSHOT_URL).toBe('https://prices.stacktape.com/v1/aws-prices.json.gz');
  });
});
