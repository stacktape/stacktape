import type { DeleteObjectsCommandInput, DeleteObjectsCommandOutput, S3Client } from '@aws-sdk/client-s3';
import { DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { isThrottlingError, isTransientError } from '@smithy/core/retry';
import { getRandomNumberFromInterval, wait } from '@utils/misc';

/** The most keys one request can delete. */
export const DELETE_BATCH_SIZE = 1000;

/**
 * How many batches to delete from a bucket at a time. S3 counts every key of a batch against the bucket's request rate
 * and answers `SlowDown` when many batches arrive at once.
 */
export const MAX_PARALLEL_DELETE_BATCHES = 4;

/** With the pauses below, about a minute without any progress on a batch. */
const MAX_ATTEMPTS = 8;

/** The codes S3 gives a key inside a successful answer when trying again can help. */
const TEMPORARY_KEY_ERRORS = new Set(['SlowDown', 'InternalError', 'ServiceUnavailable']);

const pauseAfter = (attempt: number) =>
  wait(Math.min(500 * 2 ** attempt, 20_000) * getRandomNumberFromInterval(0.5, 1));

/**
 * Deletes up to `DELETE_BATCH_SIZE` objects, and tries again with growing pauses while S3 is too busy: the whole batch
 * when it refuses the request, or only the keys it lists as failed in a successful answer. `Errors` of the result holds
 * the keys that could not be deleted. `beforeRequest` runs before each request, and stops the deletion by throwing.
 */
export const deleteObjectBatch = async ({
  client,
  input,
  beforeRequest
}: {
  client: S3Client;
  input: DeleteObjectsCommandInput;
  beforeRequest?: () => Promise<void>;
}): Promise<DeleteObjectsCommandOutput> => {
  const deleted: NonNullable<DeleteObjectsCommandOutput['Deleted']> = [];
  const failed: NonNullable<DeleteObjectsCommandOutput['Errors']> = [];
  let objects = input.Delete?.Objects ?? [];
  for (let attempt = 1; ; attempt++) {
    await beforeRequest?.();
    let result: DeleteObjectsCommandOutput;
    try {
      result = await client.send(new DeleteObjectsCommand({ ...input, Delete: { ...input.Delete, Objects: objects } }));
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !(isThrottlingError(error) || isTransientError(error))) throw error;
      await pauseAfter(attempt);
      continue;
    }
    deleted.push(...(result.Deleted ?? []));
    const errors = result.Errors ?? [];
    const temporary = attempt < MAX_ATTEMPTS ? errors.filter(({ Code }) => TEMPORARY_KEY_ERRORS.has(Code ?? '')) : [];
    failed.push(...errors.filter((error) => !temporary.includes(error)));
    if (!temporary.length) return { ...result, Deleted: deleted, Errors: failed };
    objects = temporary.map(({ Key, VersionId }) => (VersionId ? { Key, VersionId } : { Key }));
    await pauseAfter(attempt);
  }
};
