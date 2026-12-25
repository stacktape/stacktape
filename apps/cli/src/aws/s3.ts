import type { DirectoryUpload } from '@stacktape/config/buckets';
import type { Readable } from 'node:stream';
import type {
  _Object,
  BucketLocationConstraint,
  CORSRule,
  DeleteObjectsCommandOutput,
  ObjectIdentifier,
  ObjectVersion,
  S3Client,
  Tag
} from '@aws-sdk/client-s3';
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteBucketPolicyCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetBucketPolicyCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutBucketAccelerateConfigurationCommand,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  PutBucketTaggingCommand,
  PutObjectCommand,
  S3ServiceException
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createWaiter, WaiterState } from '@smithy/util-waiter';
import { getRelativePath } from '@utils/fs-utils';
import { chunkArray, processConcurrently, streamToString, stringMatchesGlob } from '@utils/misc';
import { CliError } from '@utils/errors';
import { pascalCase } from 'change-case';
import fsExtra from 'fs-extra';
import path from 'node:path';
import { MAX_PARALLEL_DELETE_BATCHES, type S3Sync } from './s3-sync';
import { automaticUploadFilterPresets, isS3NativeUploadHeader } from './s3-upload-options';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

/** What S3 says about a key of a batch delete that it could not delete right now. */
const TEMPORARY_KEY_ERRORS = new Set(['SlowDown', 'InternalError', 'ServiceUnavailable']);

/**
 * S3 refuses to create or delete a bucket name while an earlier operation on it settles ("OperationAborted"), for
 * example when a deploy creates the deployment bucket again right after a failed first deploy deleted it.
 */
const isRecentBucketOperationConflict = (error: { name?: string }) => error?.name === 'OperationAborted';

const retryWhile = async <T>(
  isRetryable: (error: { name?: string }) => boolean,
  operation: () => Promise<T>,
  { attempts = 15, delayMs = 2000 } = {}
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error as { name?: string })) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
};

export type S3SyncInfo = {
  progressPercent: number | string;
  activeTransfers: number;
  progressAmount: number;
  progressTotal: number;
  progressMd5Amount: number;
  progressMd5Total: number;
  objectsFound: number;
  filesFound: number;
  deleteAmount: number;
  deleteTotal: number;
};

export class AwsS3 {
  readonly #createClient: () => S3Client;
  readonly #createAcceleratedClient: () => S3Client;
  readonly #createSyncClient: () => S3Sync;
  readonly #createAcceleratedSyncClient: () => S3Sync;
  readonly #getErrorHandler: ErrorHandlerFactory;

  constructor({
    createClient,
    createAcceleratedClient,
    createSyncClient,
    createAcceleratedSyncClient,
    getErrorHandler
  }: {
    createClient: () => S3Client;
    createAcceleratedClient: () => S3Client;
    createSyncClient: () => S3Sync;
    createAcceleratedSyncClient: () => S3Sync;
    getErrorHandler: ErrorHandlerFactory;
  }) {
    this.#createClient = createClient;
    this.#createAcceleratedClient = createAcceleratedClient;
    this.#createSyncClient = createSyncClient;
    this.#createAcceleratedSyncClient = createAcceleratedSyncClient;
    this.#getErrorHandler = getErrorHandler;
  }

  /**
   * Creates a bucket in `region`, or takes the one this account already owns under the name, which others may use. S3
   * gives every new bucket SSE-S3 encryption and blocks public access by default. The bucket can be used right away;
   * `configureNewBucket` applies the other settings.
   */
  createBucket = async ({ bucketName, region }: { bucketName: string; region: string }) => {
    await retryWhile(isRecentBucketOperationConflict, () =>
      this.#createClient().send(
        new CreateBucketCommand({
          Bucket: bucketName,
          ObjectOwnership: 'BucketOwnerEnforced',
          ...(region !== 'us-east-1' && {
            CreateBucketConfiguration: { LocationConstraint: region as BucketLocationConstraint }
          })
        })
      )
    ).catch((error) => {
      if (error?.name === 'BucketAlreadyOwnedByYou') return;
      return this.#getErrorHandler(`Failed to create bucket ${bucketName}.`)(error);
    });
  };

  /**
   * Applies the given settings to a bucket `createBucket` made. Every call applies all of them, so it can run again.
   * `beforeRequest` runs before each request, retries included, and can refuse it by throwing.
   */
  configureNewBucket = async ({
    bucketName,
    policy,
    beforeRequest,
    corsRules,
    tags
  }: {
    bucketName: string;
    policy: Record<string, unknown>;
    beforeRequest: () => Promise<void>;
    corsRules?: CORSRule[];
    tags?: Tag[];
  }) => {
    const client = this.#createClient();
    this.#runBeforeRequests(client, beforeRequest);
    await this.#applySetting(bucketName, () =>
      client.send(new PutBucketPolicyCommand({ Bucket: bucketName, Policy: JSON.stringify(policy) }))
    );
    if (corsRules) {
      await this.#applySetting(bucketName, () =>
        client.send(new PutBucketCorsCommand({ Bucket: bucketName, CORSConfiguration: { CORSRules: corsRules } }))
      );
    }
    if (tags?.length) {
      await this.#applySetting(bucketName, () =>
        client.send(new PutBucketTaggingCommand({ Bucket: bucketName, Tagging: { TagSet: tags } }))
      );
    }
  };

  enableTransferAcceleration = ({ bucketName }: { bucketName: string }) =>
    this.#applySetting(bucketName, () =>
      this.#createClient().send(
        new PutBucketAccelerateConfigurationCommand({
          Bucket: bucketName,
          AccelerateConfiguration: { Status: 'Enabled' }
        })
      )
    );

  /**
   * S3 refuses concurrent configuration of a new bucket ("OperationAborted"), and its SDK retries that only after
   * seconds, so the settings are applied one after another. A bucket created moments ago can answer "NoSuchBucket".
   */
  #applySetting = (bucketName: string, send: () => Promise<unknown>) =>
    retryWhile((error) => error?.name === 'NoSuchBucket', send, { delayMs: 500 }).catch(
      this.#getErrorHandler(`Failed to configure bucket ${bucketName}.`)
    );

  /** Runs `check` before every request the client sends, retries and redirects included. */
  #runBeforeRequests = (client: S3Client, check: () => Promise<void>) =>
    client.middlewareStack.add(
      (next, { commandName }) =>
        async (args) => {
          // Without it, S3 would keep the parts of an upload that was refused halfway.
          if (commandName !== 'AbortMultipartUploadCommand') await check();
          return next(args);
        },
      { step: 'deserialize', name: 'stpBeforeRequest', priority: 'low' }
    );

  /** Deletes an object with all its versions, unless it changed since it had this ETag. Says whether it deleted it. */
  deleteObjectIfUnchanged = async ({
    bucketName,
    s3Key,
    etag
  }: {
    bucketName: string;
    s3Key: string;
    etag: string;
  }) => {
    const versions = (await this.listObjectVersions(bucketName))
      .filter(({ Key }) => Key === s3Key)
      .map(({ VersionId }) => ({ Key: s3Key, VersionId }));
    return this.#createClient()
      .send(new DeleteObjectCommand({ Bucket: bucketName, Key: s3Key, IfMatch: etag }))
      .then(
        async ({ VersionId }) => {
          // A bucket with versioning only puts a delete marker on the object.
          if (VersionId) await this.deleteObjects(bucketName, [...versions, { Key: s3Key, VersionId }]);
          return true;
        },
        (error) => {
          if ([404, 409, 412].includes(error?.$metadata?.httpStatusCode)) return false;
          return this.#getErrorHandler(`Failed to delete object from bucket ${bucketName}. S3 key: ${s3Key}.`)(error);
        }
      );
  };

  /** False when the bucket holds an object again. A missing bucket counts as deleted. */
  deleteEmptyBucket = async ({ bucketName }: { bucketName: string }) =>
    retryWhile(isRecentBucketOperationConflict, () =>
      this.#createClient().send(new DeleteBucketCommand({ Bucket: bucketName }))
    ).then(
      () => true,
      (error) => {
        if (error?.name === 'NoSuchBucket') return true;
        if (error?.name === 'BucketNotEmpty') return false;
        return this.#getErrorHandler(`Failed to delete bucket ${bucketName}.`)(error);
      }
    );

  bucketExists = async ({ bucketName }: { bucketName: string }) => {
    const errorHandler = this.#getErrorHandler(`Error when checking for bucket with name ${bucketName}.`);
    try {
      await this.#createClient().send(new HeadBucketCommand({ Bucket: bucketName }));
    } catch (error) {
      if (error instanceof S3ServiceException && error.name === 'NotFound') {
        return false;
      }
      errorHandler(error as Error);
    }
    return true;
  };

  waitForBucketExists = async ({ bucketName, maxTime }: { bucketName: string; maxTime: number }) => {
    const errorHandler = this.#getErrorHandler(`Waiting for bucket creation timed-out (bucket ${bucketName}).`);
    const waiterResult = await createWaiter(
      { client: this.#createClient(), maxWaitTime: maxTime, minDelay: 1, maxDelay: 1 },
      { bucketName },
      async (_client, input) => {
        const bucketExists = await this.bucketExists(input);

        if (bucketExists) {
          return {
            state: WaiterState.SUCCESS,
            reason: `Bucket ${bucketName} created successfully (available).`
          };
        }
        return {
          state: WaiterState.RETRY,
          reason: `Bucket ${bucketName} not available.`
        };
      }
    );
    if (waiterResult.state !== WaiterState.SUCCESS) {
      return errorHandler(new Error(waiterResult.reason));
    }
  };

  uploadFile = async ({
    filePath,
    s3Key,
    contentType,
    contentEncoding,
    bucketName,
    useS3Acceleration,
    metadata,
    beforeRequest
  }: {
    bucketName: string;
    filePath: string;
    s3Key: string;
    contentType?: string;
    /** `gzip` for a file stored compressed; readers decompress it. */
    contentEncoding?: 'gzip';
    useS3Acceleration?: boolean;
    metadata?: Record<string, string>;
    /** Runs before each request, retries and redirects included, and can refuse it by throwing. */
    beforeRequest?: () => Promise<void>;
  }) => {
    const errorHandler = this.#getErrorHandler(
      `Failed to upload file ${filePath} to bucket ${bucketName}. S3 key: ${s3Key}.`
    );
    const client = useS3Acceleration ? this.#createAcceleratedClient() : this.#createClient();
    if (beforeRequest) this.#runBeforeRequests(client, beforeRequest);
    const uploadCommand = new Upload({
      params: {
        Bucket: bucketName,
        Key: s3Key,
        Body: fsExtra.createReadStream(filePath),
        ...(contentType ? { ContentType: contentType } : {}),
        ...(contentEncoding ? { ContentEncoding: contentEncoding } : {}),
        ...(metadata ? { Metadata: metadata } : {})
      },
      client
    });
    return uploadCommand.done().catch(errorHandler);
  };

  getObjectBytes = async ({ bucketName, s3Key }: { bucketName: string; s3Key: string }): Promise<Uint8Array> => {
    const response = await this.#createClient()
      .send(new GetObjectCommand({ Bucket: bucketName, Key: s3Key }))
      .catch(this.#getErrorHandler('Failed to read a deployment artifact.'));
    if (!response.Body) throw new Error('The deployment artifact has no body.');
    return response.Body.transformToByteArray();
  };

  getObjectText = async ({
    bucketName,
    s3Key,
    injectedS3Client
  }: {
    bucketName: string;
    s3Key: string;
    injectedS3Client?: S3Client;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to get object from bucket ${bucketName}. S3 key: ${s3Key}.`);
    const response = await (injectedS3Client || this.#createClient())
      .send(new GetObjectCommand({ Bucket: bucketName, Key: s3Key }))
      .catch(errorHandler);

    return streamToString(response.Body as Readable);
  };

  /** The bucket's policy, or undefined when it has none. */
  getBucketPolicy = async ({
    bucketName
  }: {
    bucketName: string;
  }): Promise<{ Version?: string; Statement?: Record<string, unknown>[] } | undefined> => {
    try {
      const { Policy } = await this.#createClient().send(new GetBucketPolicyCommand({ Bucket: bucketName }));
      return Policy ? JSON.parse(Policy) : undefined;
    } catch (error) {
      if ((error as { name?: string }).name === 'NoSuchBucketPolicy') return undefined;
      return this.#getErrorHandler(`Failed to read the policy of bucket ${bucketName}.`)(error as Error);
    }
  };

  /** Replaces the bucket's policy. A policy without statements removes it. */
  putBucketPolicy = async ({
    bucketName,
    policy
  }: {
    bucketName: string;
    policy: { Version?: string; Statement?: Record<string, unknown>[] };
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to change the policy of bucket ${bucketName}.`);
    if (!policy.Statement?.length) {
      await this.#createClient()
        .send(new DeleteBucketPolicyCommand({ Bucket: bucketName }))
        .catch(errorHandler);
      return;
    }
    await this.#createClient()
      .send(new PutBucketPolicyCommand({ Bucket: bucketName, Policy: JSON.stringify(policy) }))
      .catch(errorHandler);
  };

  /**
   * The object and its ETag, or undefined when the key does not exist. `lastModifiedMs` and `serverNowMs` are the
   * object's last write and the time of this read by S3's own clock, for the stack lock: the age of a lease then does
   * not depend on this machine's clock.
   */
  getObjectIfExists = async ({
    bucketName,
    s3Key,
    abortSignal
  }: {
    bucketName: string;
    s3Key: string;
    /** Stops the request, retries included. */
    abortSignal?: AbortSignal;
  }): Promise<{ etag: string; body: string; lastModifiedMs?: number; serverNowMs?: number } | undefined> => {
    try {
      const command = new GetObjectCommand({ Bucket: bucketName, Key: s3Key });
      let responseDate: string | undefined;
      command.middlewareStack.add(
        (next) => async (args) => {
          const result = await next(args);
          responseDate = (result.response as { headers?: Record<string, string> } | undefined)?.headers?.date;
          return result;
        },
        { step: 'deserialize', name: 'stpCaptureResponseDate', override: true }
      );
      const response = await this.#createClient().send(command, { abortSignal });
      const serverNowMs = responseDate ? Date.parse(responseDate) : Number.NaN;
      return {
        etag: response.ETag as string,
        body: await streamToString(response.Body as Readable),
        ...(response.LastModified && !Number.isNaN(serverNowMs)
          ? { lastModifiedMs: response.LastModified.getTime(), serverNowMs }
          : {})
      };
    } catch (error) {
      if ((error as { name?: string }).name === 'NoSuchKey') return undefined;
      return this.#getErrorHandler(`Failed to get object from bucket ${bucketName}. S3 key: ${s3Key}.`)(error as Error);
    }
  };

  /** Returns the new ETag, or undefined when the condition doesn't hold or another conditional write is in progress. */
  putObjectConditionally = async ({
    bucketName,
    s3Key,
    body,
    condition,
    bucketIsNew = false
  }: {
    bucketName: string;
    s3Key: string;
    body: string;
    condition: { ifNoneMatch: '*' } | { ifMatch: string };
    /** The bucket was created moments ago and can still answer "NoSuchBucket". */
    bucketIsNew?: boolean;
  }): Promise<string | undefined> => {
    const client = this.#createClient();
    try {
      const response = await retryWhile(
        (error) => bucketIsNew && error?.name === 'NoSuchBucket',
        () =>
          client.send(
            new PutObjectCommand({
              Bucket: bucketName,
              Key: s3Key,
              Body: body,
              ContentType: 'application/json',
              ...('ifNoneMatch' in condition ? { IfNoneMatch: condition.ifNoneMatch } : { IfMatch: condition.ifMatch })
            })
          ),
        { delayMs: 500 }
      );
      return response.ETag;
    } catch (error) {
      const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      // 412: the condition doesn't hold. 409: a concurrent conditional write. 404: `IfMatch` on a deleted object, while a
      // write of a new object gets it only when the bucket does not exist.
      const conflicts = 'ifMatch' in condition ? [404, 409, 412] : [409, 412];
      if (name === 'PreconditionFailed' || conflicts.includes($metadata?.httpStatusCode ?? 0)) return undefined;
      return this.#getErrorHandler(`Failed to put object to bucket ${bucketName}. S3 key: ${s3Key}.`)(error as Error);
    }
  };

  /** With `onlyIfMissing`, the write fails with `PreconditionFailed` when the key already exists. */
  putObject = async ({
    bucketName,
    s3Key,
    body,
    contentType,
    onlyIfMissing
  }: {
    bucketName: string;
    s3Key: string;
    body: string | Uint8Array;
    contentType?: string;
    onlyIfMissing?: boolean;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to put object to bucket ${bucketName}. S3 key: ${s3Key}.`);
    return this.#createClient()
      .send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: s3Key,
          Body: body,
          ContentType: contentType,
          ...(onlyIfMissing ? { IfNoneMatch: '*' } : {})
        })
      )
      .catch(errorHandler);
  };

  copyObject = async ({
    bucketName,
    sourceKey,
    targetKey,
    abortSignal
  }: {
    bucketName: string;
    sourceKey: string;
    targetKey: string;
    /** Stops the request, retries included. */
    abortSignal?: AbortSignal;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to copy ${sourceKey} to ${targetKey} in bucket ${bucketName}.`);
    return this.#createClient()
      .send(new CopyObjectCommand({ Bucket: bucketName, CopySource: `${bucketName}/${sourceKey}`, Key: targetKey }), {
        abortSignal
      })
      .catch(errorHandler);
  };

  /** Deletes one key; succeeds when it does not exist. */
  deleteObject = async ({
    bucketName,
    s3Key,
    abortSignal
  }: {
    bucketName: string;
    s3Key: string;
    abortSignal?: AbortSignal;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to delete ${s3Key} from bucket ${bucketName}.`);
    return this.#createClient()
      .send(new DeleteObjectCommand({ Bucket: bucketName, Key: s3Key }), { abortSignal })
      .catch(errorHandler);
  };

  restoreObjectVersion = async ({
    bucketName,
    key,
    versionId
  }: {
    bucketName: string;
    key: string;
    versionId: string;
  }) => {
    const errorHandler = this.#getErrorHandler(
      `Failed to copy object version ${versionId} of ${key} in bucket ${bucketName}.`
    );
    return this.#createClient()
      .send(
        new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: `${bucketName}/${key}?versionId=${versionId}`,
          Key: key
        })
      )
      .catch(errorHandler);
  };

  syncDirectory = async ({
    uploadConfiguration: {
      directoryPath,
      fileOptions,
      excludeFilesPatterns,
      disableS3TransferAcceleration,
      headersPreset
    },
    bucketName,
    deleteRemoved,
    beforeDelete,
    onProgress
  }: {
    bucketName: string;
    deleteRemoved?: boolean;
    /** Runs before every delete request, retries included, and stops it by never returning. */
    beforeDelete?: () => Promise<void>;
    onProgress: (params: S3SyncInfo) => unknown;
    uploadConfiguration: DirectoryUpload;
  }): Promise<S3SyncInfo> => {
    if (!fsExtra.existsSync(directoryPath)) {
      throw new CliError({
        category: 'SYNC_BUCKET',
        code: 'SYNC_BUCKET_DIRECTORY_INACCESSIBLE',
        message: `Directory \`${directoryPath}\` does not exist or is not accessible.`
      });
    }

    const finalFilters = (headersPreset ? automaticUploadFilterPresets[headersPreset] : []).concat(fileOptions || []);
    const syncClient =
      disableS3TransferAcceleration === true ? this.#createSyncClient() : this.#createAcceleratedSyncClient();
    syncClient.beforeDelete = beforeDelete;
    const uploader = syncClient.uploadDir({
      localDir: directoryPath,
      deleteRemoved,
      skipFiles: excludeFilesPatterns,
      s3Params: {
        Bucket: bucketName
      },
      getS3Params: (localFilePath, _localFileStats, callback) => {
        const localFileRelativePath = path.relative(directoryPath, localFilePath);
        const cumulatedMetadataHeaders: Record<string, string> = {};
        const cumulatedTags: string[] = [];
        const nativelySupportedHeaders: Record<string, string> = {};
        (finalFilters || []).forEach((filter) => {
          if (
            stringMatchesGlob(localFileRelativePath, filter.includePattern) &&
            !(filter.excludePattern && stringMatchesGlob(localFileRelativePath, filter.excludePattern))
          ) {
            filter.headers?.forEach(({ key, value }) => {
              if (isS3NativeUploadHeader(key)) {
                nativelySupportedHeaders[pascalCase(key)] = value;
              } else {
                cumulatedMetadataHeaders[key] = value;
              }
            });
            filter.tags?.forEach(({ key, value }) => {
              cumulatedTags.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
            });
          }
        });
        callback(null, {
          Metadata: cumulatedMetadataHeaders,
          Tagging: cumulatedTags.join('&'),
          ...nativelySupportedHeaders
        });
      }
    });
    let maxProgressPercent = 0;
    const getStats = (): S3SyncInfo => {
      const {
        activeTransfers,
        progressAmount,
        progressTotal,
        progressMd5Amount,
        progressMd5Total,
        objectsFound,
        filesFound,
        deleteAmount,
        deleteTotal
      } = uploader;
      const total = Number(progressTotal);
      const amount = Number(progressAmount);
      if (total > 0 && Number.isFinite(amount)) {
        const rawPercent = (amount / total) * 100;
        if (rawPercent > maxProgressPercent) {
          maxProgressPercent = Math.min(rawPercent, 100);
        }
      }
      return {
        activeTransfers,
        progressAmount,
        progressTotal,
        progressMd5Amount,
        progressMd5Total,
        objectsFound,
        filesFound,
        deleteAmount,
        deleteTotal,
        progressPercent: maxProgressPercent > 0 ? maxProgressPercent.toFixed(2) : '0'
      };
    };
    let lastStats = getStats();
    // A progress report that fails is skipped, not an unhandled rejection that ends the command; the next tick reports.
    const interval = setInterval(() => {
      Promise.resolve()
        .then(() => onProgress(lastStats))
        .catch(() => {});
    }, 50);
    return new Promise((resolve, reject) => {
      uploader.on('error', (error) => {
        reject(
          new CliError({
            category: 'SYNC_BUCKET',
            code: 'SYNC_BUCKET_UPLOAD_FAILED',
            message: `Syncing files from directory '${getRelativePath(
              directoryPath
            )}' into ${bucketName} failed. Error:\n${error}.`,
            cause: error
          })
        );
      });
      uploader.on('progress', () => {
        lastStats = getStats();
      });
      uploader.on('end', () => {
        clearInterval(interval);
        resolve(getStats());
      });
    });
  };

  /**
   * Deletes the objects in batches of 1000. After the first failure, no other batch is sent.
   *
   * `checkEachKey`: fail when S3 could not delete one of the keys. A batch delete answers with success also when some
   * keys failed, and lists those in its answer. Emptying a bucket before it is deleted needs every key gone; removing
   * old artifacts after a deploy does not, and keeps ignoring a key that could not be removed.
   *
   * `beforeBatch` runs right before each request, retries included. It stops the request by throwing, or by never
   * returning once the command is interrupted.
   */
  deleteObjects = async (
    bucketName: string,
    objectKeys: ObjectIdentifier[],
    { checkEachKey = false, beforeBatch }: { checkEachKey?: boolean; beforeBatch?: () => Promise<void> } = {}
  ) => {
    const errorHandler = this.#getErrorHandler(`Failed to batch delete objects from bucket ${bucketName}.`);
    const validObjectKeys: ObjectIdentifier[] = objectKeys
      .filter((object) => object?.Key)
      .map(({ Key, VersionId }) => (VersionId ? { Key, VersionId } : { Key }));
    if (validObjectKeys.length) {
      const results: DeleteObjectsCommandOutput[] = [];
      let stopped = false;
      let refused: { reason: unknown } | undefined;
      const beforeRequest = async () => {
        if (stopped) throw new Error('Not sent, because another batch has failed.');
        await beforeBatch?.().catch((reason) => {
          refused ??= { reason };
          throw reason;
        });
      };
      const client = this.#createClient();
      // The client repeats a failed request by itself.
      this.#runBeforeRequests(client, beforeRequest);
      const deleteBatch = async (Objects: ObjectIdentifier[]) => {
        await beforeRequest();
        const result = await client.send(new DeleteObjectsCommand({ Bucket: bucketName, Delete: { Objects } }));
        const errors = result.Errors ?? [];
        // S3 may accept a key it was too busy for later. A key it refuses for another reason explains the failure better.
        const reported = errors.find(({ Code }) => !TEMPORARY_KEY_ERRORS.has(Code ?? '')) ?? errors[0];
        if (checkEachKey && reported) {
          throw new Error(
            `${errors.length} object${errors.length === 1 ? '' : 's'} could not be deleted. The first: ${reported.Key} (${reported.Code}: ${reported.Message}).`
          );
        }
        results.push(result);
      };
      await processConcurrently(
        chunkArray(validObjectKeys, 1000).map((batch) => async () => {
          try {
            await deleteBatch(batch);
          } catch (error) {
            stopped = true;
            if (refused) throw refused.reason;
            errorHandler(error as Error);
          }
        }),
        MAX_PARALLEL_DELETE_BATCHES
      );
      return results;
    }
    return Promise.resolve();
  };

  listObjects = async (bucketName: string, injectedS3Client?: S3Client, { prefix }: { prefix?: string } = {}) => {
    let result: _Object[] = [];
    const errorHandler = this.#getErrorHandler(`Failed to list all objects in bucket ${bucketName}.`);
    let { Contents, NextContinuationToken } = await (injectedS3Client || this.#createClient())
      .send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix }))
      .catch(errorHandler);

    if (Contents) result = result.concat(Contents);
    while (NextContinuationToken) {
      ({ Contents, NextContinuationToken } = await (injectedS3Client || this.#createClient())
        .send(
          new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ContinuationToken: NextContinuationToken })
        )
        .catch(errorHandler));
      if (Contents) result = result.concat(Contents);
    }
    return result;
  };

  /**
   * Whether the bucket holds no object, version, delete marker or unfinished multipart upload (its parts are billed).
   * A deleted bucket counts as empty.
   */
  isBucketEmpty = async (bucketName: string) => {
    try {
      const client = this.#createClient();
      const [{ Versions, DeleteMarkers }, { Uploads }] = await Promise.all([
        client.send(new ListObjectVersionsCommand({ Bucket: bucketName, MaxKeys: 1 })),
        client.send(new ListMultipartUploadsCommand({ Bucket: bucketName, MaxUploads: 1 }))
      ]);
      return !Versions?.length && !DeleteMarkers?.length && !Uploads?.length;
    } catch (error) {
      if (error instanceof Error && error.name === 'NoSuchBucket') return true;
      throw error;
    }
  };

  listObjectVersions = async (bucketName: string, injectedS3Client?: S3Client) => {
    let result: ObjectVersion[] = [];
    const errorHandler = this.#getErrorHandler(`Failed to list all versioned objects in bucket ${bucketName}.`);
    let { Versions, DeleteMarkers, NextKeyMarker, NextVersionIdMarker } = await (
      injectedS3Client || this.#createClient()
    )
      .send(new ListObjectVersionsCommand({ Bucket: bucketName }))
      .catch(errorHandler);

    if (Versions) result = result.concat(Versions);
    if (DeleteMarkers) result = result.concat(DeleteMarkers);
    while (NextKeyMarker || NextVersionIdMarker) {
      ({ Versions, DeleteMarkers, NextKeyMarker, NextVersionIdMarker } = await (
        injectedS3Client || this.#createClient()
      )
        .send(
          new ListObjectVersionsCommand({
            Bucket: bucketName,
            KeyMarker: NextKeyMarker,
            VersionIdMarker: NextVersionIdMarker
          })
        )
        .catch(errorHandler));
      if (Versions) result = result.concat(Versions);
      if (DeleteMarkers) result = result.concat(DeleteMarkers);
    }
    return result;
  };
}
