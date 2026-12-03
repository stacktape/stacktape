import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  type CloudWatchLogsClient,
  DeleteLogGroupCommand,
  DescribeLogGroupsCommand,
  ResourceNotFoundException
} from '@aws-sdk/client-cloudwatch-logs';
import {
  AddTagsToResourceCommand,
  CreateBlueGreenDeploymentCommand,
  CreateDBInstanceCommand,
  DeleteBlueGreenDeploymentCommand,
  DeleteDBInstanceAutomatedBackupCommand,
  DeleteDBInstanceCommand,
  FailoverDBClusterCommand,
  ModifyDBClusterCommand,
  ModifyDBInstanceCommand,
  type RDSClient,
  SwitchoverBlueGreenDeploymentCommand
} from '@aws-sdk/client-rds';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { createResizeRdsApi } from '@domain-services/database-resize/rds-api';
import { parseDatabaseResizeRecord } from '@domain-services/database-resize/shared';
import { DATABASE_RESIZE_RECORD_S3_KEY, type ResizeIo } from '@domain-services/database-resize/types';
import type { RuntimeWriter } from '../stage-runtime/runtime-writer';

/**
 * The resize steps of `src/domain/database-resize` inside the workflow: every call that changes the database goes
 * through the writer's `mutate`, which checks the stack's lease right before it, gives the call 15 seconds and says what
 * became of it. Reads go straight to RDS.
 */

/** A change of this run got no clear answer: AWS may still apply it. The run records nothing more and lets the lease end. */
export class ResizeOutcomeUnknownError extends Error {
  constructor(description: string) {
    super(`AWS did not answer clearly whether "${description}" was applied.`);
    this.name = 'ResizeOutcomeUnknownError';
  }
}

/** The record changed between this run's read and its write: another writer has it now. */
export class ResizeRecordConflictError extends Error {
  constructor() {
    super('The database resize record changed while this run wrote it.');
    this.name = 'ResizeRecordConflictError';
  }
}

/**
 * Every call of the steps that changes something, with what it does in plain words for the state record when its
 * outcome is unknown. Matched by class, not by name: a bundler may rename classes. Anything else is a read.
 */
const CHANGES: [abstract new (...args: never[]) => unknown, string][] = [
  [CreateDBInstanceCommand, 'create the temporary instance of the cluster'],
  [ModifyDBInstanceCommand, 'change an instance of the database'],
  [ModifyDBClusterCommand, 'change the cluster'],
  [FailoverDBClusterCommand, 'fail the cluster over'],
  [DeleteDBInstanceCommand, 'delete an instance the resize added or kept'],
  [AddTagsToResourceCommand, 'tag an instance the resize added or kept'],
  [CreateBlueGreenDeploymentCommand, 'create the copy of the database on the new size'],
  [SwitchoverBlueGreenDeploymentCommand, 'switch the database to its copy'],
  [DeleteBlueGreenDeploymentCommand, 'delete the Blue/Green deployment object'],
  [DeleteDBInstanceAutomatedBackupCommand, 'delete the automated backups of a deleted previous instance']
];

type Command = { input: Record<string, unknown> };

const changeOf = (command: Command) => CHANGES.find(([type]) => command instanceof type)?.[1];

/** The tags that say which stack an instance or deployment belongs to: the role may act only on what carries them. */
export type StackTags = { Key: string; Value: string }[];

export const createWorkflowResizeIo = ({
  writer,
  rdsReads,
  rdsChanges,
  cloudWatch,
  logsReads,
  logsChanges,
  s3,
  bucketName,
  stackTags,
  watchWindowMs,
  now = Date.now,
  sleep = async () => {}
}: {
  writer: RuntimeWriter;
  /** For reads, which may retry. */
  rdsReads: Pick<RDSClient, 'send'>;
  /** One attempt per call: a change is sent through `writer.mutate`, which must see a throttle as a refusal. */
  rdsChanges: Pick<RDSClient, 'send'>;
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  /** For the log groups RDS created for the instances a resize removed: lists, which may retry. */
  logsReads: Pick<CloudWatchLogsClient, 'send'>;
  /** One attempt per call, as `rdsChanges`. */
  logsChanges: Pick<CloudWatchLogsClient, 'send'>;
  s3: Pick<S3Client, 'send'>;
  bucketName: string;
  stackTags: StackTags;
  watchWindowMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): ResizeIo => {
  const send = async (command: Command) => {
    const description = changeOf(command);
    if (!description) return rdsReads.send(command as never);
    // What this run creates carries the stack's tags in the request, so the role reaches it, and only it.
    if (command instanceof CreateBlueGreenDeploymentCommand) {
      const tags = (command.input.Tags as StackTags | undefined) ?? [];
      command.input.Tags = [...tags.filter(({ Key }) => !stackTags.some((tag) => tag.Key === Key)), ...stackTags];
    }
    const result = await writer.mutate(description, (signal) =>
      rdsChanges.send(command as never, { abortSignal: signal })
    );
    if (result.outcome === 'succeeded') return result.value;
    // AWS answered no: the steps handle it as they handle the same error in a person's run.
    if (result.outcome === 'refused') throw result.error;
    throw new ResizeOutcomeUnknownError(description);
  };
  let etag: string | undefined;
  return {
    rds: createResizeRdsApi({ send } as unknown as RDSClient),
    record: {
      read: async () => {
        try {
          const response = await s3.send(
            new GetObjectCommand({ Bucket: bucketName, Key: DATABASE_RESIZE_RECORD_S3_KEY })
          );
          etag = response.ETag;
          return parseDatabaseResizeRecord(await response.Body?.transformToString());
        } catch (error) {
          const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
          if (name === 'NoSuchKey' || $metadata?.httpStatusCode === 404 || name === 'AccessDenied') {
            etag = undefined;
            return undefined;
          }
          throw error;
        }
      },
      // Only over the version this run read last, or as a new object when there was none: a writer that lost the
      // race gets an error instead of writing over another's record.
      write: async (record) => {
        try {
          const response = await s3.send(
            new PutObjectCommand({
              Bucket: bucketName,
              Key: DATABASE_RESIZE_RECORD_S3_KEY,
              Body: JSON.stringify(record, null, 2),
              ContentType: 'application/json',
              ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' })
            })
          );
          etag = response.ETag;
        } catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
          if (status === 412 || status === 409) throw new ResizeRecordConflictError();
          throw error;
        }
      }
    },
    now,
    sleep,
    replicaLagSeconds: async (instanceId) => {
      const endTime = new Date(now());
      const { MetricDataResults } = await cloudWatch.send(
        new GetMetricDataCommand({
          StartTime: new Date(endTime.getTime() - 5 * 60_000),
          EndTime: endTime,
          ScanBy: 'TimestampDescending',
          MetricDataQueries: [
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
        })
      );
      return MetricDataResults?.[0]?.Values?.[0];
    },
    confirmLock: async () => {
      await writer.confirm();
    },
    watchWindowMs,
    logGroups: createWorkflowLogGroups({ writer, logsReads, logsChanges })
  };
};

/**
 * The log groups RDS created for the instances a resize removed (`<db>-old1`, `<db>-green-<random>`). The steps decide
 * which go (`deleteRemovedInstanceLogGroups`); a delete goes through `writer.mutate` like every other change. A refused
 * delete, such as one the role is not allowed, leaves the log groups and the resize still finishes.
 */
export const createWorkflowLogGroups = ({
  writer,
  logsReads,
  logsChanges
}: {
  writer: Pick<RuntimeWriter, 'mutate'>;
  logsReads: Pick<CloudWatchLogsClient, 'send'>;
  logsChanges: Pick<CloudWatchLogsClient, 'send'>;
}): NonNullable<ResizeIo['logGroups']> => ({
  list: async (prefix) => {
    const names: string[] = [];
    let nextToken: string | undefined;
    do {
      const page = await logsReads.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: prefix, nextToken }));
      for (const { logGroupName } of page.logGroups ?? []) if (logGroupName) names.push(logGroupName);
      nextToken = page.nextToken;
    } while (nextToken);
    return names;
  },
  delete: async (logGroupName) => {
    const description = `delete the log group ${logGroupName} of an instance the resize removed`;
    const result = await writer.mutate(description, (signal) =>
      logsChanges.send(new DeleteLogGroupCommand({ logGroupName }), { abortSignal: signal })
    );
    if (result.outcome === 'succeeded') return;
    if (result.outcome === 'refused') {
      if (result.error instanceof ResourceNotFoundException) return;
      throw result.error;
    }
    throw new ResizeOutcomeUnknownError(description);
  }
});
