import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import {
  STAGE_PROTOCOL_USER_AGENT,
  STAGE_RUNTIME_ENV,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY
} from './contracts';

/**
 * One JSON object in the stack's deployment bucket, written only when it is still the version that was read. The
 * stack's lock and its state record both use it. A condition that does not hold returns `conflict` and does not throw.
 */
export type RecordStore = {
  create: (body: string) => Promise<{ etag: string } | 'conflict'>;
  /** `lastModifiedMs` and `serverNowMs`: the last write and the time of this read, by S3's own clock. */
  read: () => Promise<{ etag: string; body: string; lastModifiedMs?: number; serverNowMs?: number } | undefined>;
  replace: (body: string, etag: string) => Promise<{ etag: string } | 'conflict'>;
};

type S3Failure = { name?: string; $metadata?: { httpStatusCode?: number } };

/**
 * No object to read. The roles of code in the stack may not list the bucket, and S3 then answers a read of a missing
 * key with 403 instead of 404. Both mean the same here: nothing may be changed. A role that lost its access gets the
 * same answer, which is also right.
 */
const isMissing = (error: unknown) => {
  const { name, $metadata } = error as S3Failure;
  return name === 'NoSuchKey' || name === 'AccessDenied' || [403, 404].includes($metadata?.httpStatusCode ?? 0);
};

/** 412: the condition does not hold. 409: a concurrent conditional write. 404 and 403: `IfMatch` on a deleted object. */
const isConflict = (error: unknown) => {
  const { name, $metadata } = error as S3Failure;
  return (
    name === 'PreconditionFailed' ||
    name === 'AccessDenied' ||
    [403, 404, 409, 412].includes($metadata?.httpStatusCode ?? 0)
  );
};

type MiddlewareTarget = {
  middlewareStack: { add: (middleware: never, options: never) => void };
};

/** Marks the request as coming from code that knows the stage's records (`STAGE_PROTOCOL_USER_AGENT`). */
export const withStageProtocolMarker = <Command extends MiddlewareTarget>(command: Command): Command => {
  command.middlewareStack.add(
    ((next: (args: unknown) => Promise<unknown>) => (args: { request?: { headers?: Record<string, string> } }) => {
      const headers = args.request?.headers;
      if (headers && !headers['user-agent']?.includes(STAGE_PROTOCOL_USER_AGENT)) {
        headers['user-agent'] = `${headers['user-agent'] ?? ''} ${STAGE_PROTOCOL_USER_AGENT}`.trim();
      }
      return next(args);
    }) as never,
    // After the SDK set its own user agent, which happens in the build step. The header is not part of the signature.
    { step: 'finalizeRequest', name: 'stpStageProtocolMarker', override: true } as never
  );
  return command;
};

/**
 * The store for code that runs in the stack (the stage check and internal workflows).
 *
 * It never creates the object, and its role cannot: the role may write only with `If-Match`. The CLI creates the lock
 * and the state record when it deploys. A stack delete empties the bucket and CloudFormation then deletes it, which
 * fails if anything appears in it meanwhile. With no object there is nothing to replace, so a function that is still
 * running during a delete cannot leave one behind.
 */
export const createRuntimeRecordStore = ({
  s3,
  bucketName,
  s3Key
}: {
  s3: S3Client;
  bucketName: string;
  s3Key: string;
}): RecordStore => ({
  create: async () => 'conflict',
  read: async () => {
    try {
      const command = withStageProtocolMarker(new GetObjectCommand({ Bucket: bucketName, Key: s3Key }));
      let responseDate: string | undefined;
      command.middlewareStack.add(
        (next) => async (args) => {
          const result = await next(args);
          responseDate = (result.response as { headers?: Record<string, string> } | undefined)?.headers?.date;
          return result;
        },
        { step: 'deserialize', name: 'stpCaptureResponseDate', override: true }
      );
      const response = await s3.send(command);
      const serverNowMs = responseDate ? Date.parse(responseDate) : Number.NaN;
      return {
        etag: response.ETag as string,
        body: (await response.Body?.transformToString()) ?? '',
        ...(response.LastModified && !Number.isNaN(serverNowMs)
          ? { lastModifiedMs: response.LastModified.getTime(), serverNowMs }
          : {})
      };
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  },
  replace: async (body, etag) => {
    try {
      const response = await s3.send(
        withStageProtocolMarker(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: s3Key,
            Body: body,
            ContentType: 'application/json',
            IfMatch: etag
          })
        )
      );
      return { etag: response.ETag as string };
    } catch (error) {
      if (isConflict(error)) return 'conflict';
      throw error;
    }
  }
});

/** The CloudFormation statuses in which nothing is changing the stack and nothing is left half-done. */
const SETTLED_STACK_STATUSES = new Set([
  'CREATE_COMPLETE',
  'UPDATE_COMPLETE',
  'UPDATE_ROLLBACK_COMPLETE',
  'IMPORT_COMPLETE',
  'IMPORT_ROLLBACK_COMPLETE'
]);

export const isSettledStackStatus = (status: string | undefined) => SETTLED_STACK_STATUSES.has(status ?? '');

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`This function is missing its ${name} setting.`);
  return value;
};

let cloudFormation: CloudFormationClient | undefined;

/**
 * Everything `openRuntimeWriter` needs from the stack, for a function Stacktape deployed into it: the lease, the state
 * record and its copy, the settings revision this function was deployed with, and the stack's CloudFormation status.
 * Spread the result into `openRuntimeWriter`.
 */
export const createRuntimeStores = ({ s3, bucketName }: { s3: S3Client; bucketName: string }) => ({
  leaseStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STACK_LOCK_S3_KEY }),
  stateStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_S3_KEY }),
  backupStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_BACKUP_S3_KEY }),
  settingsRevision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision),
  /** The stack's CloudFormation status now, or `undefined` when the stack is gone. */
  stackStatus: async (): Promise<string | undefined> => {
    cloudFormation ??= new CloudFormationClient({
      maxAttempts: 2,
      requestHandler: { requestTimeout: 8000, connectionTimeout: 2000 }
    });
    try {
      const { Stacks } = await cloudFormation.send(
        new DescribeStacksCommand({ StackName: requiredEnv(STAGE_RUNTIME_ENV.stackId) })
      );
      return Stacks?.[0]?.StackStatus;
    } catch (error) {
      if ((error as S3Failure).name === 'ValidationError') return undefined;
      throw error;
    }
  }
});
