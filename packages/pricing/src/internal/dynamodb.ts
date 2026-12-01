import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { PricingInfo } from '../catalog';

const chunkArray = <Item>(items: Item[], chunkSize: number): Item[][] => {
  return Array.from({ length: Math.ceil(items.length / chunkSize) }, (_, index) =>
    items.slice(index * chunkSize, index * chunkSize + chunkSize)
  );
};

const serialize = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value));

export const loadProductPricesIntoDynamoTable = async ({
  prices,
  dynamoDbTableName,
  documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}))
}: {
  prices: PricingInfo;
  dynamoDbTableName: string;
  documentClient?: Pick<DynamoDBDocumentClient, 'send'>;
}) => {
  return Promise.all(
    chunkArray(Object.entries(prices), 25).map(async (chunk) => {
      try {
        let requests = chunk.map(([productName, regionalPrices]) => ({
          PutRequest: { Item: serialize({ productName, prices: regionalPrices }) }
        }));
        for (let attempt = 0; attempt < 4; attempt++) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- retry only writes DynamoDB did not process
          const response = await documentClient.send(
            new BatchWriteCommand({ RequestItems: { [dynamoDbTableName]: requests } })
          );
          requests = (response.UnprocessedItems?.[dynamoDbTableName] ?? []) as typeof requests;
          if (!requests.length) return response;
          if (attempt < 3) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- bound throttling retries with exponential backoff
            await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
          }
        }
        throw new Error(`DynamoDB did not write ${requests.length} pricing item(s) to "${dynamoDbTableName}".`);
      } catch (err) {
        console.info(chunk.map(([productName, value]) => `${productName}: ${JSON.stringify(value)}`).join('\n'));
        throw err;
      }
    })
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
