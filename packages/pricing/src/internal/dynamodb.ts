import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { PricingInfo } from '../catalog';

const chunkArray = <Item>(items: Item[], chunkSize: number): Item[][] => {
  return Array.from({ length: Math.ceil(items.length / chunkSize) }, (_, index) =>
    items.slice(index * chunkSize, index * chunkSize + chunkSize)
  );
};

const serialize = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value));

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

type PriceWriteRequest = { PutRequest: { Item: { productName: string; prices: PricingInfo[string] } } };

/** DynamoDB's BatchWriteItem limit. */
const WRITE_BATCH_SIZE = 25;
const FIRST_RETRY_DELAY_MS = 50;
const MAX_RETRY_DELAY_MS = 2000;

const THROTTLING_ERROR_NAMES = new Set([
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
  'ThrottlingException'
]);

/** Errors the AWS SDK still throws after its own retries when DynamoDB throttles every item of a request. */
const isThrottlingError = (error: unknown) => {
  const { name, $retryable } = (error ?? {}) as { name?: string; $retryable?: { throttling?: boolean } };
  return THROTTLING_ERROR_NAMES.has(name ?? '') || $retryable?.throttling === true;
};

/**
 * Writes every product to the Console's price table, 25 items per request and `concurrency` requests at a time.
 * Items DynamoDB leaves unprocessed, and requests it throttles, are retried with exponential backoff and full jitter
 * until `timeLimitMs` has passed since the write started. A complete refresh is about 5,000 items, which an on-demand
 * table can throttle while it scales. Throws one error naming the products still unwritten after the time limit.
 */
export const loadProductPricesIntoDynamoTable = async ({
  prices,
  dynamoDbTableName,
  documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({})),
  concurrency = 8,
  timeLimitMs = 60_000
}: {
  prices: PricingInfo;
  dynamoDbTableName: string;
  documentClient?: Pick<DynamoDBDocumentClient, 'send'>;
  concurrency?: number;
  timeLimitMs?: number;
}): Promise<void> => {
  const batches = chunkArray(Object.entries(prices), WRITE_BATCH_SIZE).map((chunk) =>
    chunk.map(([productName, regionalPrices]): PriceWriteRequest => ({
      PutRequest: { Item: serialize({ productName, prices: regionalPrices }) }
    }))
  );
  const started = Date.now();
  const deadline = started + timeLimitMs;
  const unwritten: string[] = [];
  let nextBatch = 0;
  let failed = false;
  let throttledRequests = 0;

  const writeBatch = async (batch: PriceWriteRequest[]) => {
    let requests = batch;
    for (let attempt = 0; ; attempt++) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- retry only the writes DynamoDB did not process
        const response = await documentClient.send(
          new BatchWriteCommand({ RequestItems: { [dynamoDbTableName]: requests } })
        );
        requests = (response.UnprocessedItems?.[dynamoDbTableName] ?? []) as PriceWriteRequest[];
      } catch (error) {
        if (!isThrottlingError(error)) throw error;
      }
      if (!requests.length) return;
      throttledRequests++;
      const delay = Math.random() * Math.min(MAX_RETRY_DELAY_MS, FIRST_RETRY_DELAY_MS * 2 ** attempt);
      if (Date.now() + delay > deadline) {
        unwritten.push(...requests.map((request) => request.PutRequest.Item.productName));
        return;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- back off before retrying a throttled write
      await wait(delay);
    }
  };

  const writeBatches = async () => {
    while (!failed && nextBatch < batches.length) {
      const batch = batches[nextBatch++];
      if (Date.now() > deadline) {
        unwritten.push(...batch.map((request) => request.PutRequest.Item.productName));
        continue;
      }
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each worker writes one batch at a time
        await writeBatch(batch);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, writeBatches));
  const total = Object.keys(prices).length;
  if (unwritten.length) {
    const shown = unwritten.slice(0, 10).join(', ');
    throw new Error(
      `DynamoDB did not write ${unwritten.length} of ${total} pricing item(s) to "${dynamoDbTableName}" within ` +
        `${timeLimitMs / 1000} s of retries, because the table kept throttling them: ${shown}` +
        `${unwritten.length > 10 ? ', …' : ''}.`
    );
  }
  console.info(
    `Wrote ${total} pricing item(s) to "${dynamoDbTableName}" in ${((Date.now() - started) / 1000).toFixed(1)} s; ` +
      `DynamoDB throttled ${throttledRequests} request(s), which were retried.`
  );
};

/**
 * Reads the named products from the Console's price table, 100 keys per request (DynamoDB's limit), retrying the keys
 * it leaves unprocessed. Products that are missing or still unprocessed are absent from the result.
 */
export const readPricesFromDynamoTable = async ({
  productNames,
  dynamoDbTableName,
  documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}))
}: {
  productNames: string[];
  dynamoDbTableName: string;
  documentClient?: Pick<DynamoDBDocumentClient, 'send'>;
}): Promise<PricingInfo> => {
  const prices: PricingInfo = {};
  await Promise.all(
    chunkArray(Array.from(new Set(productNames)), 100).map(async (chunk) => {
      let keys = chunk.map((productName) => ({ productName }));
      for (let attempt = 0; keys.length && attempt < 4; attempt++) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- retry only the keys DynamoDB did not process
        const response = await documentClient.send(
          new BatchGetCommand({ RequestItems: { [dynamoDbTableName]: { Keys: keys } } })
        );
        if (!response.Responses?.[dynamoDbTableName] && !response.UnprocessedKeys?.[dynamoDbTableName]) {
          throw new Error(`DynamoDB returned no pricing response for table "${dynamoDbTableName}".`);
        }
        for (const item of response.Responses?.[dynamoDbTableName] ?? []) {
          prices[item.productName] = item.prices;
        }
        keys = (response.UnprocessedKeys?.[dynamoDbTableName]?.Keys ?? []) as typeof keys;
        if (keys.length && attempt < 3) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- bound throttling retries with exponential backoff
          await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
        }
      }
    })
  );
  return prices;
};
