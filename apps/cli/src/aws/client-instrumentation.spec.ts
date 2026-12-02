import { describe, expect, test } from 'bun:test';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { HttpResponse } from '@smithy/protocol-http';
import { createAwsLoggingPlugin, omitRequestInputFromDebugLog } from './client-instrumentation';

const sentinel = 'SENTINEL-tunnel-traffic';

const debugLines = async (omitInput: boolean) => {
  const lines: string[] = [];
  const client = new DynamoDBClient({
    region: 'eu-west-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    requestHandler: {
      handle: async () => ({
        response: new HttpResponse({
          statusCode: 200,
          headers: { 'content-type': 'application/x-amz-json-1.0' },
          body: Buffer.from('{}')
        })
      })
    }
  });
  client.middlewareStack.use(
    createAwsLoggingPlugin({
      printer: { colorize: (_color: string, text: string) => text, debug: (line: string) => lines.push(line) } as never,
      isDebug: () => true
    })
  );
  if (omitInput) omitRequestInputFromDebugLog(client);
  await client.send(
    new PutItemCommand({
      TableName: 'tunnel',
      Item: { pk: { S: 'request.0' }, h: { S: JSON.stringify([['set-cookie', sentinel]]) } }
    })
  );
  return lines.join('\n');
};

describe('AWS debug logging', () => {
  test('prints request inputs of ordinary clients', async () => {
    expect(await debugLines(false)).toContain(sentinel);
  });

  test('prints only the operation and its time for clients that carry tunnel traffic', async () => {
    const logged = await debugLines(true);
    expect(logged).not.toContain(sentinel);
    expect(logged).toContain('DynamoDB.PutItem');
    expect(logged).toMatch(/Done in \d+ms/);
  });
});
