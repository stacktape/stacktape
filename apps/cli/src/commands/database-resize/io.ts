import { setTimeout as sleep } from 'node:timers/promises';
import { createResizeRdsApi } from '@domain-services/database-resize/rds-api';
import { parseDatabaseResizeRecord } from '@domain-services/database-resize/shared';
import { DATABASE_RESIZE_RECORD_S3_KEY, type ResizeIo } from '@domain-services/database-resize/types';
import { awsSdkManager } from '@utils/aws-sdk-manager';

/**
 * The resize steps with this command's AWS credentials. The state record is one object in the stack's deployment
 * bucket, next to the stack's operation lock.
 */
export const createCliResizeIo = ({
  bucketName,
  confirmLock
}: {
  bucketName: string;
  /** Renews the stack's operation lock and throws when another operation took it over. */
  confirmLock?: () => Promise<void>;
}): ResizeIo => ({
  rds: createResizeRdsApi(awsSdkManager.rds.client()),
  record: {
    read: async () => {
      const stored = await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: DATABASE_RESIZE_RECORD_S3_KEY });
      return stored ? parseDatabaseResizeRecord(stored.body) : undefined;
    },
    write: async (record) => {
      await awsSdkManager.s3.putObject({
        bucketName,
        s3Key: DATABASE_RESIZE_RECORD_S3_KEY,
        body: JSON.stringify(record, null, 2),
        contentType: 'application/json'
      });
    }
  },
  now: Date.now,
  sleep: async (ms) => {
    await sleep(ms);
  },
  replicaLagSeconds: async (instanceId) => {
    const endTime = new Date();
    const [result] = await awsSdkManager.observability.getMetricData({
      startTime: new Date(endTime.getTime() - 5 * 60_000),
      endTime,
      metricQueries: [
        {
          Id: 'lag',
          MetricStat: {
            Metric: {
              Namespace: 'AWS/RDS',
              MetricName: 'ReplicaLag',
              Dimensions: [{ Name: 'DBInstanceIdentifier', Value: instanceId }]
            },
            Period: 60,
            Stat: 'Maximum'
          }
        }
      ]
    });
    // Newest first.
    return result?.Values?.[0];
  },
  logGroups: {
    list: (prefix) => awsSdkManager.observability.listLogGroupNames({ prefix }),
    delete: (logGroupName) => awsSdkManager.observability.deleteLogGroup({ logGroupName })
  },
  confirmLock
});
