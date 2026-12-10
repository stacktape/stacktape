import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { bundledPriceSnapshot } from './bundled';
import { BUNDLED_SNAPSHOT_MODULE, bundledSnapshotModuleSource } from './refresh';
import { parsePriceSnapshot, PRICE_SNAPSHOT_REQUIRED_PRODUCTS } from './snapshot';

test('the bundled snapshot is complete and decoded once', () => {
  const snapshot = bundledPriceSnapshot();
  expect(Number.isNaN(Date.parse(snapshot.createdAt))).toBe(false);
  for (const productName of PRICE_SNAPSHOT_REQUIRED_PRODUCTS) expect(snapshot.products[productName]).toBeDefined();
  expect(bundledPriceSnapshot()).toBe(snapshot);
});

test('the refresh writes a module that reads back as the same snapshot', async () => {
  const snapshot = bundledPriceSnapshot();
  const source = bundledSnapshotModuleSource(snapshot);
  const base64 = /'([A-Za-z0-9+/=]+)';\n$/.exec(source)?.[1];
  expect(parsePriceSnapshot(Buffer.from(base64!, 'base64'))).toEqual(snapshot);
  expect((await readFile(BUNDLED_SNAPSHOT_MODULE, 'utf8')).split('\n').slice(0, 4)).toEqual(
    source.split('\n').slice(0, 4)
  );
});
