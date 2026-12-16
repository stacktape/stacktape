import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { Invoice } from './invoice';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true }
});
const TableName = process.env.STP_DOCUMENTS_NAME!;

export type StoredDocument = { id: string; createdAt: string; contentType: string } & (
  { status: 'waiting' } | { status: 'done'; invoice: Invoice } | { status: 'failed'; error: string }
);

export const saveDocument = async (document: StoredDocument) => {
  await client.send(new PutCommand({ TableName, Item: document }));
};

export const getDocument = async (id: string) => {
  const { Item } = await client.send(new GetCommand({ TableName, Key: { id } }));
  return Item as StoredDocument | undefined;
};
