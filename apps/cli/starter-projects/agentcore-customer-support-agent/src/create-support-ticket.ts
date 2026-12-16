import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const dynamodb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

/** The gateway calls this function with the arguments of the tool as the event. */
export const handler = async ({
  customerId,
  priority,
  summary
}: {
  customerId: string;
  priority: string;
  summary: string;
}) => {
  const ticket = {
    ticketId: `T-${randomUUID().slice(0, 8)}`,
    customerId,
    priority,
    summary,
    status: 'open',
    createdAt: new Date().toISOString()
  };
  await dynamodb.send(new PutCommand({ TableName: process.env.STP_TICKETS_NAME!, Item: ticket }));
  return ticket;
};
