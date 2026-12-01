import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import type { PricingInfo } from './catalog';
import { readPricesFromDynamoTable } from './internal/dynamodb';
import {
  createPriceSnapshot,
  encodePriceSnapshot,
  InvalidPriceSnapshotError,
  parsePriceSnapshot,
  PRICE_SNAPSHOT_MIN_PRODUCTS,
  PRICE_SNAPSHOT_MIN_REGIONS,
  PRICE_SNAPSHOT_REQUIRED_PRODUCTS,
  PRICE_SNAPSHOT_REQUIRED_REGIONS
} from './snapshot';
import { createSnapshotPriceSource } from './source';

const REGIONS = [
  ...PRICE_SNAPSHOT_REQUIRED_REGIONS,
  ...Array.from({ length: PRICE_SNAPSHOT_MIN_REGIONS }, (_, index) => `xx-region-${index + 1}`)
];
const price = { currency: 'USD', pricePerUnit: '0.01', unit: 'Hrs' };
const everywhere = () => Object.fromEntries(REGIONS.map((region) => [region, price]));

/** The shape of a complete refresh: every required product in every region, and full instance families. */
const completeProducts = (): PricingInfo => ({
  ...Object.fromEntries(PRICE_SNAPSHOT_REQUIRED_PRODUCTS.map((productName) => [productName, everywhere()])),
  ...Object.fromEntries(
    Object.entries(PRICE_SNAPSHOT_MIN_PRODUCTS).flatMap(([prefix, minimum]) =>
      Array.from({ length: minimum }, (_, index) => [`${prefix}size${index}`, { 'us-east-1': price }])
    )
  )
});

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

  test('refuses prices that would read as free or as another currency (review P1-12)', () => {
    for (const pricePerUnit of ['', 'abc', '-1', 'NaN', '0.1 USD']) {
      expect(() =>
        createPriceSnapshot({
          products: { ...completeProducts(), broken: { 'us-east-1': { ...price, pricePerUnit } } },
          createdAt: new Date()
        })
      ).toThrow('product broken has a malformed price');
    }
    expect(() =>
      createPriceSnapshot({
        products: { ...completeProducts(), euros: { 'us-east-1': { ...price, currency: 'EUR' } } },
        createdAt: new Date()
      })
    ).toThrow('product euros has a malformed price');
  });

  test('refuses a snapshot without one product the estimator prices (re-check P1-12)', () => {
    const { 'DynamoDB-onDemand-read': _lost, ...withoutReads } = completeProducts();
    expect(() => createPriceSnapshot({ products: withoutReads, createdAt: new Date() })).toThrow(
      'it lacks DynamoDB-onDemand-read'
    );
    expect(() =>
      parsePriceSnapshot(
        encode({
          format: 'stacktape-aws-prices',
          formatVersion: 1,
          createdAt: '2026-12-01T00:00:00Z',
          products: withoutReads
        })
      )
    ).toThrow('it lacks DynamoDB-onDemand-read');
  });

  test('refuses a refresh that kept the sentinel products but lost regions or whole families (review P1-12)', () => {
    // The reviewer's file: only the required products, and only their N. Virginia rows.
    const virginiaOnly = Object.fromEntries(
      PRICE_SNAPSHOT_REQUIRED_PRODUCTS.map((productName) => [productName, { 'us-east-1': price }])
    );
    expect(() => createPriceSnapshot({ products: virginiaOnly, createdAt: new Date() })).toThrow(
      'so the refresh that produced it was partial'
    );
    const fewRegions = completeProducts();
    fewRegions['RDS-gp3-storage-postgres'] = { 'us-east-1': price, 'eu-west-1': price };
    expect(() => createPriceSnapshot({ products: fewRegions, createdAt: new Date() })).toThrow(
      'it lacks RDS-gp3-storage-postgres (or their regional prices)'
    );
    const thinFamily = Object.fromEntries(
      Object.entries(completeProducts()).filter(([name]) => !name.startsWith('RDS-instance-size'))
    );
    expect(() => createPriceSnapshot({ products: thinFamily, createdAt: new Date() })).toThrow(
      'it has too few RDS-instance-* products'
    );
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
