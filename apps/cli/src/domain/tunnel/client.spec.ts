import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DeleteItemCommand, DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import type { SQSClient } from '@aws-sdk/client-sqs';
import type { HttpRequest } from '@smithy/protocol-http';
import { HttpResponse } from '@smithy/protocol-http';
import { startTunnelClient } from './client';
import { createLeaseStore, trackAwsClock } from './lease';
import { valueAt } from '../../../tests/value-at';

/**
 * The client's lease handling against stand-ins for SQS and DynamoDB; the whole trip runs in
 * `tests/ministack/tunnel.spec.ts`.
 */

/** A DynamoDB client that records its requests and answers each with `{}` and the `Date` of `serverTime`. */
const dynamoWithServerClock = ({
  serverTime,
  requests
}: {
  serverTime: () => number;
  requests: Array<{ operation: string; body: unknown }>;
}) =>
  new DynamoDBClient({
    region: 'eu-west-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    requestHandler: {
      handle: async (request: HttpRequest) => {
        requests.push({
          operation: String(request.headers['x-amz-target']).split('.')[1],
          body: JSON.parse(Buffer.from(request.body as Uint8Array).toString('utf8'))
        });
        return {
          response: new HttpResponse({
            statusCode: 200,
            headers: { 'content-type': 'application/x-amz-json-1.0', date: new Date(serverTime()).toUTCString() },
            body: Buffer.from('{}')
          })
        };
      }
    }
  });

/** An SQS client whose long polls return nothing until they are aborted. */
const idleSqs = {
  send: (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
    new Promise((resolve) => options?.abortSignal?.addEventListener('abort', () => resolve({ Messages: [] })))
} as unknown as SQSClient;

afterEach(() => {
  setSystemTime();
});

describe('the tunnel lease', () => {
  test('the first acquire compares with AWS time, not the laptop clock', async () => {
    const requests: Array<{ operation: string; body: unknown }> = [];
    // A laptop clock two minutes behind AWS: a lease written in its time would look expired to the ingress.
    const dynamo = dynamoWithServerClock({ serverTime: () => Date.now() + 120_000, requests });
    const clock = trackAwsClock(dynamo);
    const leases = createLeaseStore({ dynamo, tableName: 'tunnel', now: clock.now });
    expect((await leases.acquire({ identity: { session: 's', label: 'Tester' }, takeOver: false })).acquired).toBe(
      true
    );
    const put = requests.find(({ operation }) => operation === 'PutItem')!;
    const comparedWith = Number(valueAt(put.body, 'ExpressionAttributeValues.:now.N'));
    expect(comparedWith - Date.now()).toBeGreaterThan(115_000);
    expect(Number(valueAt(put.body, 'Item.exp.N')) - Date.now()).toBeGreaterThan(115_000 + 40_000);
  });

  test('the first clock measurement counts, even when it is under a second', async () => {
    // This machine at 12:00:00.600; AWS answers 12:00:01, which means AWS is between 0.4 and 1.4 s ahead.
    setSystemTime(new Date('2026-12-01T12:00:00.600Z'));
    const dynamo = dynamoWithServerClock({ serverTime: () => Date.parse('2026-12-01T12:00:01.000Z'), requests: [] });
    const clock = trackAwsClock(dynamo);
    await createLeaseStore({ dynamo, tableName: 'tunnel', now: clock.now }).read();
    expect(clock.offsetMs()).toBe(1000);
  });
});

describe('the tunnel client', () => {
  test('stop() waits for a renewal in flight, so the released lease is not written again', async () => {
    const events: string[] = [];
    let putCount = 0;
    let renewalStarted!: () => void;
    const renewalRunning = new Promise<void>((resolve) => (renewalStarted = resolve));
    const dynamo = {
      send: async (command: unknown) => {
        if (command instanceof GetItemCommand) return {};
        if (command instanceof PutItemCommand) {
          // The first write takes the lease; the later ones renew it.
          if (putCount++ === 0) return {};
          events.push('renewal started');
          renewalStarted();
          await delay(300);
          events.push('renewal written');
          return {};
        }
        if (command instanceof DeleteItemCommand) {
          events.push('released');
          return {};
        }
        throw new Error(`unexpected ${(command as object).constructor.name}`);
      }
    } as unknown as DynamoDBClient;
    const started = await startTunnelClient({
      sqs: idleSqs,
      dynamo,
      endpoint: { queueUrl: 'https://sqs.eu-west-1.amazonaws.com/123456789012/tunnel', tableName: 'tunnel' },
      port: 1,
      identity: { session: randomUUID(), label: 'Tester' },
      takeOver: false,
      now: Date.now,
      leaseRenewMs: 20
    });
    if (!('client' in started)) throw new Error('refused');
    await renewalRunning;
    await started.client.stop();
    await delay(100);
    expect(events).toEqual(['renewal started', 'renewal written', 'released']);
  });
});
