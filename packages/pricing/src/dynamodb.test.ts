import { describe, expect, test } from 'bun:test';
import type { BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { PricingInfo } from './catalog';
import { loadProductPricesIntoDynamoTable } from './internal/dynamodb';

const TABLE = 'prices';

const createPrices = (count: number): PricingInfo =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `product-${index}`,
      { 'eu-west-1': { currency: 'USD', pricePerUnit: String(index), unit: 'Hrs' } }
    ])
  );

type WriteRequest = { PutRequest: { Item: { productName: string; prices: unknown } } };

/**
 * A price table that writes at most `itemsPerWindow` items every `windowMs`, like an on-demand table that is still
 * scaling. It returns the rest of a request as UnprocessedItems and, when it can write none of them, throws
 * ProvisionedThroughputExceededException, as BatchWriteItem does.
 */
const createThrottledTable = ({
  itemsPerWindow,
  windowMs = 10,
  failWith
}: {
  itemsPerWindow: number;
  windowMs?: number;
  failWith?: Error;
}) => {
  const stored = new Map<string, unknown>();
  const stats = { requests: 0, partialResponses: 0, throttlingErrors: 0, inFlight: 0, maxInFlight: 0 };
  let windowStart = Date.now();
  let writtenInWindow = 0;
  const send = async (command: BatchWriteCommand) => {
    stats.requests++;
    stats.maxInFlight = Math.max(stats.maxInFlight, ++stats.inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (failWith) throw failWith;
      if (Date.now() - windowStart >= windowMs) {
        windowStart = Date.now();
        writtenInWindow = 0;
      }
      const requests = command.input.RequestItems![TABLE] as WriteRequest[];
      const accepted = requests.slice(0, Math.max(0, itemsPerWindow - writtenInWindow));
      if (!accepted.length) {
        stats.throttlingErrors++;
        throw Object.assign(new Error('The level of configured provisioned throughput for the table was exceeded.'), {
          name: 'ProvisionedThroughputExceededException'
        });
      }
      writtenInWindow += accepted.length;
      for (const { PutRequest } of accepted) stored.set(PutRequest.Item.productName, PutRequest.Item.prices);
      const unprocessed = requests.slice(accepted.length);
      if (unprocessed.length) stats.partialResponses++;
      return { UnprocessedItems: unprocessed.length ? { [TABLE]: unprocessed } : {} };
    } finally {
      stats.inFlight--;
    }
  };
  return { stored, stats, documentClient: { send } as never };
};

describe('writing the price table', () => {
  test('every product is written while the table throttles parts of requests and whole requests', async () => {
    const prices = createPrices(400);
    const table = createThrottledTable({ itemsPerWindow: 40 });
    await loadProductPricesIntoDynamoTable({ prices, dynamoDbTableName: TABLE, documentClient: table.documentClient });
    expect(Object.fromEntries(table.stored)).toEqual(prices);
    // Both kinds of throttling happened, so both were retried.
    expect(table.stats.partialResponses).toBeGreaterThan(0);
    expect(table.stats.throttlingErrors).toBeGreaterThan(0);
  });

  test('no more than `concurrency` requests are in flight', async () => {
    const table = createThrottledTable({ itemsPerWindow: 10_000 });
    await loadProductPricesIntoDynamoTable({
      prices: createPrices(25 * 20),
      dynamoDbTableName: TABLE,
      documentClient: table.documentClient,
      concurrency: 3
    });
    expect(table.stored.size).toBe(500);
    expect(table.stats.maxInFlight).toBe(3);
  });

  test('products still throttled after the time limit are named in one error, and the write stops in time', async () => {
    const prices = createPrices(30);
    const table = createThrottledTable({ itemsPerWindow: 5, windowMs: 60_000 });
    const started = Date.now();
    const write = loadProductPricesIntoDynamoTable({
      prices,
      dynamoDbTableName: TABLE,
      documentClient: table.documentClient,
      timeLimitMs: 300
    });
    await expect(write).rejects.toThrow(
      'DynamoDB did not write 25 of 30 pricing item(s) to "prices" within 0.3 s of retries, because the table kept throttling them: product-'
    );
    expect(Date.now() - started).toBeLessThan(1000);
    // The 5 products the table accepted stay written; the rest are retried on the next refresh.
    expect(table.stored.size).toBe(5);
  });

  test('an error other than throttling fails the write without retries or further batches', async () => {
    const accessDenied = Object.assign(new Error('not authorized to perform: dynamodb:BatchWriteItem'), {
      name: 'AccessDeniedException'
    });
    const table = createThrottledTable({ itemsPerWindow: 10_000, failWith: accessDenied });
    await expect(
      loadProductPricesIntoDynamoTable({
        prices: createPrices(25 * 4),
        dynamoDbTableName: TABLE,
        documentClient: table.documentClient,
        concurrency: 1
      })
    ).rejects.toBe(accessDenied);
    expect(table.stats.requests).toBe(1);
  });
});
