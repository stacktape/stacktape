import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import { STAGE_STATE_S3_KEY } from './contracts';

/**
 * One JSON object in the stack's deployment bucket, written only when it is still the version that was read. The
 * stack's lock and its state record both use it. A condition that does not hold returns `conflict` and does not throw.
 */
export type RecordStore = {
  create: (body: string) => Promise<{ etag: string } | 'conflict'>;
  read: () => Promise<{ etag: string; body: string } | undefined>;
  replace: (body: string, etag: string) => Promise<{ etag: string } | 'conflict'>;
};

const isMissing = (error: unknown) => {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return name === 'NoSuchKey' || $metadata?.httpStatusCode === 404;
};

/** 412: the condition does not hold. 409: a concurrent conditional write. 404: `IfMatch` on a deleted object. */
const isConflict = (error: unknown) => {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return name === 'PreconditionFailed' || [404, 409, 412].includes($metadata?.httpStatusCode ?? 0);
};

/**
 * The store for code that runs in the stack (the stage check and internal workflows).
 *
 * It never creates the object. The CLI creates the lock and the state record when it deploys. A stack delete empties
 * the bucket and CloudFormation then deletes it, which fails if anything appears in it meanwhile. With no object there
 * is nothing to replace, so a function that is still running during a delete cannot leave one behind.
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
      const response = await s3.send(new GetObjectCommand({ Bucket: bucketName, Key: s3Key }));
      return { etag: response.ETag as string, body: (await response.Body?.transformToString()) ?? '' };
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  },
  replace: async (body, etag) => {
    try {
      const response = await s3.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: s3Key,
          Body: body,
          ContentType: 'application/json',
          IfMatch: etag
        })
      );
      return { etag: response.ETag as string };
    } catch (error) {
      if (isConflict(error)) return 'conflict';
      throw error;
    }
  }
});

/** The stack's lease and its state record, for `openRuntimeWriter`. */
export const createRuntimeStores = ({ s3, bucketName }: { s3: S3Client; bucketName: string }) => ({
  leaseStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STACK_LOCK_S3_KEY }),
  stateStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_S3_KEY })
});
