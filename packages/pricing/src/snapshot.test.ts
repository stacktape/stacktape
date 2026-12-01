import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import type { PricingInfo } from './catalog';
import { readPricesFromDynamoTable } from './internal/dynamodb';
import {
  createPriceSnapshot,
  encodePriceSnapshot,
  InvalidPriceSnapshotError,
  parsePriceSnapshot,
  PRICE_SNAPSHOT_REQUIRED_PRODUCTS
} from './snapshot';
import { createSnapshotPriceSource } from './source';

const completeProducts = (): PricingInfo =>
  Object.fromEntries(
    PRICE_SNAPSHOT_REQUIRED_PRODUCTS.map((productName) => [
      productName,
      { 'us-east-1': { currency: 'USD', pricePerUnit: '0.01', unit: 'Hrs' } }
    ])
  );

const encode = (value: unknown) => gzipSync(JSON.stringify(value));

describe('price snapshot', () => {
  test('round-trips through the published gzip file, with the same bytes for the same prices', () => {
    const snapshot = createPriceSnapshot({ products: completeProducts(), createdAt: new Date('2026-11-30T03:00:00Z') });
    const bytes = encodePriceSnapshot(snapshot);
    expect(parsePriceSnapshot(bytes)).toEqual(snapshot);
    const reordered = createPriceSnapshot({
      products: Object.fromEntries(Object.entries(completeProducts()).toReversed()),
      createdAt: new Date('2026-11-30T03:00:00Z')
    });
    expect(Buffer.from(encodePriceSnapshot(reordered)).equals(Buffer.from(bytes))).toBe(true);
  });

  test('refuses a partial refresh, a truncated file, another format version and malformed prices', () => {
    const { 'VPC-nat-gateway': _missing, ...partial } = completeProducts();
    expect(() => createPriceSnapshot({ products: partial, createdAt: new Date() })).toThrow('VPC-nat-gateway');

    const bytes = encodePriceSnapshot(createPriceSnapshot({ products: completeProducts(), createdAt: new Date() }));
    expect(() => parsePriceSnapshot(bytes.slice(0, bytes.length - 20))).toThrow(InvalidPriceSnapshotError);
    expect(() => parsePriceSnapshot(new TextEncoder().encode('{}'))).toThrow('not a gzip file');

    const valid = {
      format: 'stacktape-aws-prices',
      formatVersion: 1,
      createdAt: '2026-11-30T00:00:00Z',
      products: completeProducts()
    };
    expect(() => parsePriceSnapshot(encode({ ...valid, formatVersion: 2 }))).toThrow('format version 2');
    expect(() => parsePriceSnapshot(encode({ ...valid, createdAt: 'yesterday' }))).toThrow('creation time');
    expect(() =>
      parsePriceSnapshot(
        encode({ ...valid, products: { ...valid.products, broken: { 'us-east-1': { unit: 'Hrs' } } } })
      )
    ).toThrow('broken');
  });

  test('a snapshot source returns only the products asked for', async () => {
    const snapshot = createPriceSnapshot({ products: completeProducts(), createdAt: new Date() });
    const prices = await createSnapshotPriceSource(snapshot).getPrices(['EC2-public-ip', 'EC2-public-ip', 'unknown']);
    expect(Object.keys(prices)).toEqual(['EC2-public-ip']);
  });
});

describe('DynamoDB price source', () => {
  test('reads at most 100 keys per request and retries the keys DynamoDB leaves unprocessed', async () => {
    const requests: string[][] = [];
    let throttledOnce = false;
    const documentClient = {
      send: async (command: { input: { RequestItems: Record<string, { Keys: { productName: string }[] }> } }) => {
        const keys = command.input.RequestItems.prices.Keys.map(({ productName }) => productName);
        requests.push(keys);
        // The first request of the first chunk leaves its last key unprocessed.
        const unprocessed = !throttledOnce && keys.length === 100 ? keys.slice(-1) : [];
        throttledOnce ||= unprocessed.length > 0;
        return {
          Responses: {
            prices: keys
              .filter((productName) => !unprocessed.includes(productName))
              .map((productName) => ({
                productName,
                prices: { 'us-east-1': { currency: 'USD', unit: 'Hrs', pricePerUnit: '1' } }
              }))
          },
          UnprocessedKeys: unprocessed.length
            ? { prices: { Keys: unprocessed.map((productName) => ({ productName })) } }
            : {}
        };
      }
    };
    const productNames = Array.from({ length: 230 }, (_, index) => `product-${index}`);
    const prices = await readPricesFromDynamoTable({
      productNames: [...productNames, 'product-0'],
      dynamoDbTableName: 'prices',
      documentClient: documentClient as never
    });
    expect(Object.keys(prices)).toHaveLength(230);
    expect(requests.every((keys) => keys.length <= 100)).toBe(true);
    expect(requests.map((keys) => keys.length).toSorted((a, b) => a - b)).toEqual([1, 30, 100, 100]);
  });
});
