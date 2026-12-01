import { describe, expect, test } from 'bun:test';
import { CloudWatchClient, GetMetricDataCommand, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DescribeServicesCommand, ECSClient, ListClustersCommand, UpdateServiceCommand } from '@aws-sdk/client-ecs';
import { EC2Client, GetConsoleScreenshotCommand } from '@aws-sdk/client-ec2';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readOnlyGuard } from './read-only-guard';

/** A client whose requests never leave the process: the handler records what reached it and answers 400. */
const recordingClient = <TClient extends { middlewareStack: { use: (plugin: typeof readOnlyGuard) => void } }>(
  Client: new (config: object) => TClient
) => {
  const sent: string[] = [];
  const client = new Client({
    region: 'eu-west-1',
    credentials: { accessKeyId: 'test-key-id', secretAccessKey: 'test-key' },
    requestHandler: {
      handle: async (request: { headers: Record<string, string>; path: string }) => {
        sent.push(request.headers['x-amz-target'] ?? request.path);
        throw Object.assign(new Error('stopped by the test'), { name: 'StoppedByTest' });
      }
    }
  });
  client.middlewareStack.use(readOnlyGuard);
  return { client, sent };
};

const nameOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'sent',
    (error: { name: string }) => error.name
  );

describe('readOnlyGuard', () => {
  test('reads go through to AWS', async () => {
    const ecs = recordingClient(ECSClient);
    expect(await nameOf(ecs.client.send(new DescribeServicesCommand({ cluster: 'c', services: ['s'] })))).toBe(
      'StoppedByTest'
    );
    expect(ecs.sent).toHaveLength(1);

    const cloudWatch = recordingClient(CloudWatchClient);
    const now = new Date();
    expect(
      await nameOf(
        cloudWatch.client.send(new GetMetricDataCommand({ MetricDataQueries: [], StartTime: now, EndTime: now }))
      )
    ).toBe('StoppedByTest');
    expect(cloudWatch.sent).toHaveLength(1);

    const s3 = recordingClient(S3Client);
    expect(await nameOf(s3.client.send(new GetObjectCommand({ Bucket: 'b', Key: 'k' })))).toBe('StoppedByTest');
    expect(s3.sent).toHaveLength(1);
  });

  test('a create, change or delete is refused before any request is made', async () => {
    const ecs = recordingClient(ECSClient);
    expect(
      await nameOf(ecs.client.send(new UpdateServiceCommand({ cluster: 'c', service: 's', desiredCount: 0 })))
    ).toBe('CostScanWriteRefused');
    expect(ecs.sent).toEqual([]);

    const cloudWatch = recordingClient(CloudWatchClient);
    expect(await nameOf(cloudWatch.client.send(new PutMetricDataCommand({ Namespace: 'n', MetricData: [] })))).toBe(
      'CostScanWriteRefused'
    );
    expect(cloudWatch.sent).toEqual([]);

    const s3 = recordingClient(S3Client);
    expect(await nameOf(s3.client.send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: 'x' })))).toBe(
      'CostScanWriteRefused'
    );
    expect(await nameOf(s3.client.send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' })))).toBe(
      'CostScanWriteRefused'
    );
    expect(s3.sent).toEqual([]);
  });

  test('a read the scan does not use is refused too, even one named Get or List (reviewer: GetConsoleScreenshot)', async () => {
    // EC2's console screenshot wakes an instance from hibernation.
    const ec2 = recordingClient(EC2Client);
    expect(await nameOf(ec2.client.send(new GetConsoleScreenshotCommand({ InstanceId: 'i-1' })))).toBe(
      'CostScanWriteRefused'
    );
    expect(ec2.sent).toEqual([]);
    const ecs = recordingClient(ECSClient);
    expect(await nameOf(ecs.client.send(new ListClustersCommand({})))).toBe('CostScanWriteRefused');
    expect(ecs.sent).toEqual([]);
  });
});
