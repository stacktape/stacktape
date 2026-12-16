import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TableName = process.env.STP_CONVERSATIONS_NAME!;
const HISTORY_LENGTH = 30;

export type ConversationMessage = { role: 'user' | 'assistant'; content: string };

/** The latest messages of a conversation, oldest first. */
export const loadConversation = async (conversationId: string): Promise<ConversationMessage[]> => {
  const { Items = [] } = await client.send(
    new QueryCommand({
      TableName,
      KeyConditionExpression: 'conversationId = :id',
      ExpressionAttributeValues: { ':id': conversationId },
      ScanIndexForward: false,
      Limit: HISTORY_LENGTH
    })
  );
  const messages = Items.reverse().map(({ role, content }) => ({ role, content }) as ConversationMessage);
  // The limit can cut a pair in half, and a conversation sent to the model has to start with the user.
  return messages.slice(Math.max(0, messages.findIndex(({ role }) => role === 'user')));
};

export const saveMessage = async (conversationId: string, message: ConversationMessage) => {
  await client.send(
    new PutCommand({ TableName, Item: { conversationId, timestamp: new Date().toISOString(), ...message } })
  );
};
