import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { PricingInfo } from './catalog';
import { readPricesFromDynamoTable } from './internal/dynamodb';
import type { PriceSnapshot } from './snapshot';

/**
 * Where the estimator and the cost rules get prices from. A product that has no price is absent from the result; the
 * call does not throw for an unknown name.
 */
export type PriceSource = {
  getPrices: (productNames: string[]) => Promise<PricingInfo>;
};

/** Prices from a snapshot already in memory: the CLI's published or bundled copy. No I/O. */
export const createSnapshotPriceSource = (snapshot: PriceSnapshot): PriceSource => ({
  getPrices: async (productNames) =>
    Object.fromEntries(
      Array.from(new Set(productNames)).flatMap((productName) =>
        snapshot.products[productName] ? [[productName, snapshot.products[productName]]] : []
      )
    )
});

/** Prices from the Console's DynamoDB price table, read 100 keys at a time. */
export const createDynamoDbPriceSource = ({
  dynamoDbTableName,
  documentClient
}: {
  dynamoDbTableName: string;
  documentClient?: Pick<DynamoDBDocumentClient, 'send'>;
}): PriceSource => ({
  getPrices: (productNames) => readPricesFromDynamoTable({ productNames, dynamoDbTableName, documentClient })
});
