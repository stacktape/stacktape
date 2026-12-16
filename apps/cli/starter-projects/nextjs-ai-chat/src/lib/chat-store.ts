import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { UIMessage } from 'ai';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TableName = process.env.STP_CHATS_NAME!;

export const loadChat = async (id: string): Promise<UIMessage[]> => {
  const { Item } = await client.send(new GetCommand({ TableName, Key: { id } }));
  return Item ? JSON.parse(Item.messages) : [];
};

/** Keeps a whole chat in one item, which DynamoDB limits to 400 KB: about 100,000 words. */
export const saveChat = async (id: string, messages: UIMessage[]) => {
  await client.send(
    new PutCommand({ TableName, Item: { id, messages: JSON.stringify(messages), updatedAt: new Date().toISOString() } })
  );
};
