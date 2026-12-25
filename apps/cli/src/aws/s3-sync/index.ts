// ORIGINALLY this repo https://github.com/auth0/node-s3-client
// Refactored to TypeScript and modernized for Bun compatibility
import type { Stats } from 'node:fs';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import url from 'node:url';
import type {
  _Object,
  CommonPrefix,
  CompleteMultipartUploadCommandOutput,
  CopyObjectCommandInput,
  CopyObjectCommandOutput,
  DeleteObjectsCommandInput,
  DeleteObjectsCommandOutput,
  GetObjectCommandInput,
  ListObjectsCommandInput,
  ListObjectsCommandOutput,
  ObjectIdentifier,
  PutObjectCommandInput,
  S3ClientConfig
} from '@aws-sdk/client-s3';
import { S3 } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { Pend, stringMatchesGlob, valueText } from '@utils/misc';
import fsExtra from 'fs-extra';
import StreamSink from 'streamsink';
import { MultipartETag } from './multipart-etag';

const { mkdirp, remove } = fsExtra;
const MAX_PUTOBJECT_SIZE = 5 * 1024 * 1024 * 1024;
const MAX_DELETE_COUNT = 1000;
/**
 * How many batch deletes to send to a bucket at a time. S3 counts every key of a batch against the bucket's request rate
 * and answers `SlowDown` when many batches arrive at once.
 */
export const MAX_PARALLEL_DELETE_BATCHES = 4;
const MIN_MULTIPART_SIZE = 5 * 1024 * 1024;
const TO_UNIX_RE = new RegExp(quotemeta(path.sep), 'g');

/** Undefined for an unknown extension: the SDK leaves out a header without a value. */
const contentTypeOf = (filePath: string): string | undefined => {
  // Loaded with the first upload: the package builds its whole type table when it loads.
  const { default: mime }: typeof import('mime') = require('mime');
  return mime.getType(filePath) ?? undefined;
};

interface S3SyncOptions {
  clientArgs: S3ClientConfig;
  s3Plugins: Parameters<S3['middlewareStack']['use']>[0][];
  s3RetryCount?: number;
  s3RetryDelay?: number;
  multipartUploadThreshold?: number;
  multipartUploadSize?: number;
  multipartDownloadThreshold?: number;
  multipartDownloadSize?: number;
}

type ObjectParams = Omit<PutObjectCommandInput, 'Body'>;

interface UploadFileParams {
  localFile: string;
  s3Params: ObjectParams & { Bucket: string; Key: string };
  defaultContentType?: string;
}

interface DownloadFileParams {
  localFile: string;
  s3Params: GetObjectCommandInput;
}

interface ListObjectsParams {
  recursive?: boolean;
  s3Params: ListObjectsCommandInput;
}

/** A page of `listObjects`, with `Contents` and `CommonPrefixes` always present. */
type ListedObjects = ListObjectsCommandOutput & { Contents: _Object[]; CommonPrefixes: CommonPrefix[] };

/** An S3 object found by `syncDir`; `key` is its `Key` without the synced prefix. */
type SyncedS3Object = _Object & { Key: string; key: string };

interface DeleteObjectsParams extends Omit<DeleteObjectsCommandInput, 'Bucket' | 'Delete'> {
  Bucket: string;
  Delete: Omit<NonNullable<DeleteObjectsCommandInput['Delete']>, 'Objects'> & { Objects: ObjectIdentifier[] };
}
interface CopyObjectParams extends Omit<CopyObjectCommandInput, 'Bucket' | 'CopySource' | 'Key'> {
  Bucket: string;
  CopySource: string;
  Key: string;
  MFA?: string;
}

interface SyncS3Params extends Omit<PutObjectCommandInput, 'Body' | 'Key'> {
  Bucket: string;
  Prefix?: string;
}

interface SyncDirParams {
  localDir: string;
  deleteRemoved?: boolean;
  followSymlinks?: boolean;
  s3Params: SyncS3Params;
  /** Gives the parameters of one file, or none to skip it. `stat` is the local file, or the S3 object when downloading. */
  getS3Params?: (
    filePath: string,
    stat: LocalFileStat | SyncedS3Object,
    callback: (err: unknown, s3Params?: Record<string, unknown>) => void
  ) => void;
  defaultContentType?: string;
  skipFiles?: string[];
}

interface LocalFileStat extends Stats {
  path: string;
  s3Path: string;
  multipartETag?: MultipartETag;
}

interface ReadyLocalFileStat extends LocalFileStat {
  multipartETag: MultipartETag;
}

/** The parameters `syncDir` passes to each file upload or download, before it adds the file and its key. */
interface FileTransferParams {
  s3Params: SyncS3Params;
  defaultContentType?: string;
}

type ProgressEvents = { progress: []; error: [unknown]; end: [] };

/** What a download reports while it runs: `progressTotal` is known once S3 answers. */
interface DownloadProgress {
  progressAmount: number;
  progressTotal?: number;
}

type FileDownloadEmitter = EventEmitter<ProgressEvents> & DownloadProgress;

type PendCallback = (error?: unknown) => void;
type RetryCallback<Result> = (error: unknown, result?: Result) => void;
type RetryOperation<Result> = (callback: RetryCallback<Result>) => void;

export class S3Sync {
  public s3: S3;
  public s3Pend: Pend;
  private s3DeletePend: Pend;
  /** Runs before every delete request, retries included. It can stop the request by throwing or by never returning. */
  public beforeDelete?: () => Promise<void>;
  /** Set when a part of the sync failed. Deletes that still wait for their turn or for a retry are then not sent. */
  public deletesStopped = false;
  public s3RetryCount: number;
  public s3RetryDelay: number;
  public multipartUploadThreshold: number;
  public multipartUploadSize: number;
  public multipartDownloadThreshold: number;
  public multipartDownloadSize: number;

  constructor(options: S3SyncOptions) {
    this.s3 = new S3(options.clientArgs);
    options.s3Plugins.forEach((plugin) => {
      this.s3.middlewareStack.use(plugin);
    });
    this.s3.middlewareStack.add(
      (next, { commandName }) =>
        async (args) => {
          if (commandName === 'DeleteObjectsCommand') {
            if (this.deletesStopped) {
              throw Object.assign(new Error('Not sent, because the sync has failed.'), { retryable: false });
            }
            await this.beforeDelete?.();
          }
          return next(args);
        },
      { step: 'deserialize', name: 'stpBeforeDelete', priority: 'low' }
    );
    this.s3Pend = new Pend({ max: 20 });
    this.s3DeletePend = new Pend({ max: MAX_PARALLEL_DELETE_BATCHES });
    this.s3RetryCount = options.s3RetryCount || 3;
    this.s3RetryDelay = options.s3RetryDelay || 1000;
    this.multipartUploadThreshold = options.multipartUploadThreshold || 20 * 1024 * 1024;
    this.multipartUploadSize = options.multipartUploadSize || 15 * 1024 * 1024;
    this.multipartDownloadThreshold = options.multipartDownloadThreshold || 20 * 1024 * 1024;
    this.multipartDownloadSize = options.multipartDownloadSize || 15 * 1024 * 1024;

    if (this.multipartUploadThreshold < MIN_MULTIPART_SIZE) throw new Error('Minimum multipartUploadThreshold is 5MB.');

    if (this.multipartUploadThreshold > MAX_PUTOBJECT_SIZE) throw new Error('Maximum multipartUploadThreshold is 5GB.');

    if (this.multipartUploadSize < MIN_MULTIPART_SIZE) throw new Error('Minimum multipartUploadSize is 5MB.');

    if (this.multipartUploadSize > MAX_PUTOBJECT_SIZE) throw new Error('Maximum multipartUploadSize is 5GB.');
  }

  deleteObjects(s3Params: DeleteObjectsParams) {
    const slices = chunkArray(s3Params.Delete.Objects, MAX_DELETE_COUNT);
    const pend = new Pend();

    const ee = Object.assign(new EventEmitter<ProgressEvents & { data: [DeleteObjectsCommandOutput | undefined] }>(), {
      progressAmount: 0,
      progressTotal: s3Params.Delete.Objects.length
    });

    slices.forEach((slice) => {
      pend.go((cb: PendCallback) => {
        doWithRetry<DeleteObjectsCommandOutput>(
          (innerCb) => {
            this.s3DeletePend.go(async (pendCb: PendCallback) => {
              try {
                const data = await this.s3.deleteObjects({
                  Bucket: s3Params.Bucket,
                  Delete: { ...s3Params.Delete, Objects: slice },
                  MFA: s3Params.MFA
                });
                pendCb();
                innerCb(null, data);
              } catch (err) {
                // First: when this was the last try, it stops the delete that `pendCb` starts next.
                innerCb(err);
                pendCb();
              }
            });
          },
          this.s3RetryCount,
          this.s3RetryDelay,
          (err, data) => {
            if (err) {
              this.deletesStopped = true;
              cb(err);
            } else {
              ee.progressAmount += slice.length;
              ee.emit('progress');
              ee.emit('data', data);
              cb();
            }
          }
        );
      });
    });

    pend.wait((err: unknown) => {
      if (err) {
        ee.emit('error', err);
        return;
      }
      ee.emit('end');
    });

    return ee;
  }

  uploadFile(params: UploadFileParams) {
    const localFile = params.localFile;
    const s3Params = extend({}, params.s3Params);

    if (s3Params.ContentType === undefined) {
      s3Params.ContentType = contentTypeOf(localFile);
    }

    let fatalError = false;

    const uploader = Object.assign(
      new EventEmitter<{
        progress: [];
        error: [unknown];
        fileOpened: [fs.ReadStream];
        fileClosed: [];
        end: [CompleteMultipartUploadCommandOutput];
      }>(),
      {
        progressMd5Amount: 0,
        progressAmount: 0,
        progressTotal: 0,
        abort: () => {
          fatalError = true;
        },
        getPublicUrl: () => {
          return getPublicUrl(s3Params.Bucket, s3Params.Key, this.s3.config.region, this.s3.config.endpoint);
        },
        getPublicUrlHttp: () => {
          return getPublicUrlHttp(s3Params.Bucket, s3Params.Key, this.s3.config.endpoint);
        }
      }
    );

    const handleError = (err: unknown) => {
      if (fatalError) {
        return;
      }
      fatalError = true;
      uploader.emit('error', err);
    };

    // Start the upload process
    fs.stat(localFile, async (err, stat) => {
      if (err) {
        return handleError(err);
      }

      uploader.progressTotal = stat.size;

      try {
        // Use @aws-sdk/lib-storage for better Bun compatibility
        const fileStream = fs.createReadStream(localFile);

        uploader.emit('fileOpened', fileStream);

        const upload = new Upload({
          client: this.s3,
          params: {
            ...s3Params,
            Body: fileStream,
            ContentLength: stat.size
          },
          partSize: this.multipartUploadSize,
          queueSize: 4
        });

        // Only use Upload's progress tracking to avoid conflicts
        upload.on('httpUploadProgress', (progress) => {
          if (fatalError) {
            return;
          }
          if (progress.loaded !== undefined && progress.total !== undefined) {
            uploader.progressAmount = progress.loaded;
            uploader.progressTotal = progress.total;
            uploader.emit('progress');
          }
        });

        const result = await upload.done();

        if (fatalError) {
          return;
        }

        uploader.emit('fileClosed');
        uploader.emit('end', result);
      } catch (error) {
        handleError(error);
      }
    });

    return uploader;
  }

  downloadFile(params: DownloadFileParams) {
    const localFile = params.localFile;
    const s3Params = extend({}, params.s3Params);

    const dirPath = path.dirname(localFile);
    const progress: DownloadProgress = { progressAmount: 0 };
    const downloader: FileDownloadEmitter = Object.assign(new EventEmitter<ProgressEvents>(), progress);

    mkdirp(dirPath, (err) => {
      if (err) {
        downloader.emit('error', err);
        return;
      }

      doWithRetry(
        (cb) => {
          this.s3Pend.go(async (pendCb: PendCallback) => {
            try {
              await this.doDownload(localFile, s3Params, downloader);
              pendCb();
              cb(null);
            } catch (error) {
              pendCb();
              cb(error);
            }
          });
        },
        this.s3RetryCount,
        this.s3RetryDelay,
        (downloadErr) => {
          if (downloadErr) {
            downloader.emit('error', downloadErr);
            return;
          }
          downloader.emit('end');
        }
      );
    });

    return downloader;
  }

  private async doDownload(
    localFile: string,
    s3Params: GetObjectCommandInput,
    downloader: FileDownloadEmitter
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let errorOccurred = false;

      const handleError = (err: unknown) => {
        if (!err || errorOccurred) {
          return;
        }
        errorOccurred = true;
        reject(err instanceof Error ? err : new Error(valueText(err)));
      };

      this.s3
        .getObject(s3Params)
        .then((response) => {
          const contentLength = response.ContentLength || 0;
          const eTag = cleanETag(response.ETag);
          const eTagCount = getETagCount(eTag);

          downloader.progressTotal = contentLength;
          downloader.progressAmount = 0;
          downloader.emit('progress');

          const outStream = fs.createWriteStream(localFile);
          const multipartETag = new MultipartETag({ size: contentLength, count: eTagCount });

          outStream.on('error', handleError);

          multipartETag.on('progress', () => {
            downloader.progressAmount = multipartETag.bytes;
            downloader.emit('progress');
          });

          multipartETag.on('end', () => {
            if (multipartETag.bytes !== contentLength) {
              handleError(new Error('Downloaded size does not match Content-Length'));
              return;
            }
            if (eTagCount === 1 && !multipartETag.anyMatch(eTag)) {
              handleError(new Error('ETag does not match MD5 checksum'));
            }
          });

          outStream.on('close', () => {
            if (!errorOccurred) {
              resolve();
            }
          });

          if (response.Body instanceof Readable) {
            response.Body.pipe(multipartETag);
            multipartETag.pipe(outStream);
          } else {
            handleError(new Error('Response body is not a readable stream'));
          }
        })
        .catch(handleError);
    });
  }

  /**
   * Lists objects in S3 bucket
   * @param params.recursive - whether to list recursively
   * @param params.s3Params - S3 parameters (Bucket, Delimiter, Marker, MaxKeys, Prefix)
   */
  listObjects(params: ListObjectsParams) {
    const s3Details = extend({}, params.s3Params);
    const recursive = !!params.recursive;
    let abort = false;

    const ee = Object.assign(new EventEmitter<ProgressEvents & { data: [ListedObjects] }>(), {
      progressAmount: 0,
      objectsFound: 0,
      dirsFound: 0,
      abort: () => {
        abort = true;
      }
    });

    const findAllS3Objects = (marker: string | undefined, prefix: string | undefined, cb: PendCallback) => {
      if (abort) {
        return;
      }

      const listObjectsInternal = (innerCb: RetryCallback<ListObjectsCommandOutput>) => {
        if (abort) {
          return;
        }
        this.s3Pend.go(async (pendCb: PendCallback) => {
          if (abort) {
            pendCb();
            return;
          }
          s3Details.Marker = marker;
          s3Details.Prefix = prefix;

          try {
            const data = await this.s3.listObjects(s3Details);
            pendCb();
            if (abort) {
              return;
            }
            innerCb(null, data);
          } catch (err) {
            pendCb();
            if (abort) {
              return;
            }
            innerCb(err);
          }
        });
      };

      doWithRetry(listObjectsInternal, this.s3RetryCount, this.s3RetryDelay, (err, response) => {
        if (abort) {
          return;
        }
        if (err || !response) {
          return cb(err);
        }

        const data: ListedObjects = Object.assign(response, {
          Contents: response.Contents || [],
          CommonPrefixes: response.CommonPrefixes || []
        });
        ee.progressAmount += 1;
        ee.objectsFound += data.Contents.length;
        ee.dirsFound += data.CommonPrefixes.length;
        ee.emit('progress');
        ee.emit('data', data);

        const pend = new Pend();

        if (recursive) {
          data.CommonPrefixes.forEach((dirObj) => {
            const commonPrefix = dirObj.Prefix;
            pend.go((prefixCb: PendCallback) => {
              findAllS3Objects(undefined, commonPrefix, prefixCb);
            });
          });
          data.CommonPrefixes = [];
        }

        if (data.IsTruncated) {
          pend.go((pageCb: PendCallback) => {
            const nextMarker = data.NextMarker || data.Contents[data.Contents.length - 1].Key;
            findAllS3Objects(nextMarker, prefix, pageCb);
          });
        }

        pend.wait((childErr: unknown) => {
          cb(childErr);
        });
      });
    };

    findAllS3Objects(s3Details.Marker, s3Details.Prefix, (err) => {
      if (err) {
        ee.emit('error', err);
        return;
      }
      ee.emit('end');
    });

    return ee;
  }

  /**
   * Uploads a directory to S3 bucket
   * @param params.deleteRemoved - delete s3 objects with no corresponding local file (default: false)
   * @param params.localDir - path on local file system to sync
   * @param params.s3Params - S3 parameters (Bucket, Key required)
   */
  uploadDir(params: SyncDirParams) {
    return syncDir(this, params, true);
  }

  downloadDir(params: SyncDirParams) {
    return syncDir(this, params, false);
  }

  deleteDir(s3Params: ListObjectsCommandInput & { Bucket: string; MFA?: string }) {
    const bucket = s3Params.Bucket;
    const mfa = s3Params.MFA;
    const listObjectsParams = {
      recursive: true,
      s3Params: {
        Bucket: bucket,
        Prefix: s3Params.Prefix
      }
    };
    const finder = this.listObjects(listObjectsParams);
    const pend = new Pend();
    const ee = Object.assign(new EventEmitter<ProgressEvents>(), { progressAmount: 0, progressTotal: 0 });

    finder.on('error', (err) => {
      ee.emit('error', err);
    });

    finder.on('data', (objects) => {
      ee.progressTotal += objects.Contents.length;
      ee.emit('progress');
      if (objects.Contents.length > 0) {
        pend.go((cb: PendCallback) => {
          const params = {
            Bucket: bucket,
            Delete: {
              Objects: objects.Contents.map(keyOnly),
              Quiet: true
            },
            MFA: mfa
          };
          const deleter = this.deleteObjects(params);
          deleter.on('error', (err) => {
            finder.abort();
            ee.emit('error', err);
          });
          deleter.on('end', () => {
            ee.progressAmount += objects.Contents.length;
            ee.emit('progress');
            cb();
          });
        });
      }
    });

    finder.on('end', () => {
      pend.wait(() => {
        ee.emit('end');
      });
    });

    return ee;
  }

  copyObject(s3Params: CopyObjectParams) {
    const ee = new EventEmitter<{ progress: []; error: [unknown]; end: [CopyObjectCommandOutput | undefined] }>();
    const params = extend({}, s3Params);
    delete params.MFA;

    doWithRetry<CopyObjectCommandOutput>(
      (cb) => {
        this.s3Pend.go(async (pendCb: PendCallback) => {
          try {
            const data = await this.s3.copyObject(params);
            pendCb();
            cb(null, data);
          } catch (err) {
            pendCb();
            cb(err);
          }
        });
      },
      this.s3RetryCount,
      this.s3RetryDelay,
      (err, data) => {
        if (err) {
          ee.emit('error', err);
        } else {
          ee.emit('end', data);
        }
      }
    );

    return ee;
  }

  moveObject(s3Params: CopyObjectParams) {
    const ee = new EventEmitter<{
      copySuccess: [CopyObjectCommandOutput | undefined];
      error: [unknown];
      end: [DeleteObjectsCommandOutput | undefined];
    }>();
    const copier = this.copyObject(s3Params);
    const copySource = s3Params.CopySource;
    const mfa = s3Params.MFA;

    copier.on('error', (err) => {
      ee.emit('error', err);
    });

    copier.on('end', (data) => {
      ee.emit('copySuccess', data);
      const slashIndex = copySource.indexOf('/');
      const sourceBucket = copySource.substring(0, slashIndex);
      const sourceKey = copySource.substring(slashIndex + 1);
      const deleteS3Params = {
        Bucket: sourceBucket,
        Delete: {
          Objects: [
            {
              Key: sourceKey
            }
          ],
          Quiet: true
        },
        MFA: mfa
      };
      const deleter = this.deleteObjects(deleteS3Params);
      deleter.on('error', (err) => {
        ee.emit('error', err);
      });
      let deleteData: DeleteObjectsCommandOutput | undefined;
      deleter.on('data', (deleteResult) => {
        deleteData = deleteResult;
      });
      deleter.on('end', () => {
        ee.emit('end', deleteData);
      });
    });

    return ee;
  }

  downloadBuffer(s3Params: GetObjectCommandInput) {
    const params = extend({}, s3Params);

    const progress: DownloadProgress = { progressAmount: 0 };
    const downloader = Object.assign(
      new EventEmitter<{ progress: []; error: [unknown]; end: [Buffer | undefined] }>(),
      progress
    );

    doWithRetry<Buffer>(
      (cb) => {
        this.s3Pend.go(async (pendCb: PendCallback) => {
          try {
            const response = await this.s3.getObject(params);
            const contentLength = response.ContentLength || 0;
            const eTag = cleanETag(response.ETag);
            const eTagCount = getETagCount(eTag);

            downloader.progressTotal = contentLength;
            downloader.progressAmount = 0;
            downloader.emit('progress');

            const outStream = new StreamSink();
            const multipartETag = new MultipartETag({ size: contentLength, count: eTagCount });

            multipartETag.on('progress', () => {
              downloader.progressAmount = multipartETag.bytes;
              downloader.emit('progress');
            });

            if (response.Body instanceof Readable) {
              response.Body.pipe(multipartETag);
              multipartETag.pipe(outStream);

              outStream.on('finish', () => {
                if (multipartETag.bytes !== contentLength) {
                  pendCb();
                  cb(new Error('Downloaded size does not match Content-Length'));
                  return;
                }
                if (eTagCount === 1 && !multipartETag.anyMatch(eTag)) {
                  pendCb();
                  cb(new Error('ETag does not match MD5 checksum'));
                  return;
                }
                pendCb();
                cb(null, outStream.toBuffer());
              });

              outStream.on('error', (err) => {
                pendCb();
                cb(err);
              });
            } else {
              pendCb();
              cb(new Error('Response body is not a readable stream'));
            }
          } catch (err) {
            pendCb();
            cb(err);
          }
        });
      },
      this.s3RetryCount,
      this.s3RetryDelay,
      (err, buffer) => {
        if (err) {
          downloader.emit('error', err);
          return;
        }
        downloader.emit('end', buffer);
      }
    );

    return downloader;
  }

  downloadStream(s3Params: GetObjectCommandInput): PassThrough {
    const downloadStream = new PassThrough();
    const params = extend({}, s3Params);

    this.s3Pend.go(async (pendCb: PendCallback) => {
      try {
        const response = await this.s3.getObject(params);

        if (response.Body instanceof Readable) {
          response.Body.pipe(downloadStream);
          response.Body.on('error', (err) => {
            downloadStream.emit('error', err);
          });
        } else {
          downloadStream.emit('error', new Error('Response body is not a readable stream'));
        }
        pendCb();
      } catch (err) {
        downloadStream.emit('error', err);
        pendCb();
      }
    });

    return downloadStream;
  }
}

type SyncDirEvents = {
  progress: [];
  error: [unknown];
  end: [];
  fileDownloadStart: [string, string | undefined];
  fileDownloadEnd: [string, string | undefined];
  fileUploadStart: [string, string];
  fileUploadEnd: [string, string];
  copyStart: [string];
  copySuccess: [string];
};

function syncDir(self: S3Sync, params: SyncDirParams, directionIsToS3: boolean) {
  const followSymlinks = params.followSymlinks == null ? true : !!params.followSymlinks;
  const localDir = params.localDir;
  const deleteRemoved = params.deleteRemoved === true;
  let fatalError = false;
  const prefix = params.s3Params.Prefix ? ensureSlash(params.s3Params.Prefix) : '';
  const bucket = params.s3Params.Bucket;
  const listObjectsParams = {
    recursive: true,
    s3Params: {
      Bucket: bucket,
      Prefix: prefix
    }
  };
  const getS3Params = params.getS3Params;
  const baseUpDownS3Params = extend({}, params.s3Params);
  const upDownFileParams: FileTransferParams = {
    s3Params: baseUpDownS3Params,
    defaultContentType: params.defaultContentType
  };
  delete upDownFileParams.s3Params.Prefix;

  // skipped files are considered non-existent
  // this only works when direction is to S3
  const skipFiles: string[] = params.skipFiles || [];

  const ee = Object.assign(new EventEmitter<SyncDirEvents>(), {
    activeTransfers: 0,
    progressAmount: 0,
    progressTotal: 0,
    progressMd5Amount: 0,
    progressMd5Total: 0,
    objectsFound: 0,
    filesFound: 0,
    deleteAmount: 0,
    deleteTotal: 0,
    doneFindingFiles: false,
    doneFindingObjects: false,
    doneMd5: false
  });

  const allLocalFiles: LocalFileStat[] = [];
  const allS3Objects: SyncedS3Object[] = [];
  let localFileCursor = 0;
  let s3ObjectCursor = 0;
  let objectsToDelete: ObjectIdentifier[] = [];

  findAllS3Objects();
  startFindAllFiles();

  return ee;

  function flushDeletes() {
    if (objectsToDelete.length === 0) {
      return;
    }
    const thisObjectsToDelete = objectsToDelete;
    objectsToDelete = [];
    const deleteParams = {
      Bucket: bucket,
      Delete: {
        Objects: thisObjectsToDelete,
        Quiet: true
      }
    };
    const deleter = self.deleteObjects(deleteParams);
    let kept = 0;
    deleter.on('error', handleError);
    deleter.on('data', (result) => {
      kept += result?.Errors?.length ?? 0;
    });
    deleter.on('end', () => {
      if (fatalError) {
        return;
      }
      // S3 can refuse single files in a successful answer. They stay in the bucket, and the sync goes on without them.
      ee.deleteTotal -= kept;
      ee.deleteAmount += thisObjectsToDelete.length - kept;
      ee.emit('progress');
      checkDoMoreWork();
    });
  }

  function checkDoMoreWork() {
    if (fatalError) {
      return;
    }

    const localFileStat = allLocalFiles[localFileCursor];
    const s3Object = allS3Objects[s3ObjectCursor];

    // need to wait for a file or object. checkDoMoreWork will get called
    // again when that happens.
    if (!localFileStat && !ee.doneMd5) {
      return;
    }
    if (!s3Object && !ee.doneFindingObjects) {
      return;
    }

    // need to wait until the md5 is done computing for the local file
    if (localFileStat && !hasMultipartETag(localFileStat)) {
      return;
    }

    // localFileStat or s3Object could still be null - in that case we have
    // reached the real end of the list.

    // if they're both null, we've reached the true end
    if (!localFileStat && !s3Object) {
      // if we don't have any pending deletes or uploads, we're actually done
      flushDeletes();
      if (ee.deleteAmount >= ee.deleteTotal && ee.progressAmount >= ee.progressTotal && ee.activeTransfers === 0) {
        ee.emit('end');
        // prevent checkDoMoreWork from doing any more work
        fatalError = true;
      }
      // either way, there's nothing else to do in this method
      return;
    }

    // special case for directories when deleteRemoved is true and we're
    // downloading a dir from S3. We don't add directories to the list
    // unless this case is true, so we assert that fact here.
    if (localFileStat && localFileStat.isDirectory()) {
      assert.ok(!directionIsToS3);
      assert.ok(deleteRemoved);

      localFileCursor += 1;
      setImmediate(checkDoMoreWork);

      if (!s3Object || s3Object.key.indexOf(localFileStat.s3Path) !== 0) {
        deleteLocalDir();
      }
      return;
    }

    if (directionIsToS3) {
      if (!localFileStat) {
        deleteS3Object();
      } else if (!s3Object) {
        uploadLocalFile();
      } else if (localFileStat.s3Path < s3Object.key) {
        uploadLocalFile();
      } else if (localFileStat.s3Path > s3Object.key) {
        deleteS3Object();
      } else if (!compareMultipartETag(s3Object.ETag, localFileStat.multipartETag)) {
        // both file cursor and s3 cursor should increment
        s3ObjectCursor += 1;
        uploadLocalFile();
      } else {
        // we always update the metadata
        // i.e even if file has not changed, metadata or tags could have and therefore we need to do this
        // @todo in future - we might detect when metadata has changed and update only in those cases
        // both file cursor and s3 cursor should increment
        localFileCursor += 1;
        s3ObjectCursor += 1;
        updateMetadataOfObject();
      }
    } else if (!localFileStat) {
      downloadS3Object();
    } else if (!s3Object) {
      deleteLocalFile();
    } else if (localFileStat.s3Path < s3Object.key) {
      deleteLocalFile();
    } else if (localFileStat.s3Path > s3Object.key) {
      downloadS3Object();
    } else if (!compareMultipartETag(s3Object.ETag, localFileStat.multipartETag)) {
      // both file cursor and s3 cursor should increment
      localFileCursor += 1;
      downloadS3Object();
    } else {
      skipThisOne();
    }

    function deleteLocalDir() {
      const fullPath = path.join(localDir, localFileStat!.path);
      ee.deleteTotal += 1;
      remove(fullPath, (err) => {
        if (fatalError) {
          return;
        }
        if (err && err.code !== 'ENOENT') {
          return handleError(err);
        }
        ee.deleteAmount += 1;
        ee.emit('progress');
        checkDoMoreWork();
      });
    }

    function deleteLocalFile() {
      localFileCursor += 1;
      setImmediate(checkDoMoreWork);
      if (!deleteRemoved) {
        return;
      }
      ee.deleteTotal += 1;
      const fullPath = path.join(localDir, localFileStat!.path);
      fs.unlink(fullPath, (err) => {
        if (fatalError) {
          return;
        }
        if (err && err.code !== 'ENOENT') {
          return handleError(err);
        }
        ee.deleteAmount += 1;
        ee.emit('progress');
        checkDoMoreWork();
      });
    }

    function downloadS3Object() {
      s3ObjectCursor += 1;
      setImmediate(checkDoMoreWork);
      const fullPath = path.join(localDir, toNativeSep(s3Object.key));

      if (getS3Params) {
        getS3Params(fullPath, s3Object, haveS3Params);
      } else {
        startDownload();
      }

      function haveS3Params(error: unknown, s3Params?: Record<string, unknown>) {
        if (fatalError) {
          return;
        }
        if (error) {
          return handleError(error);
        }

        if (!s3Params) {
          // user has decided to skip this file
          return;
        }

        upDownFileParams.s3Params = extend(extend({}, baseUpDownS3Params), s3Params);
        startDownload();
      }

      function startDownload() {
        // S3 lists every object with its size.
        ee.progressTotal += s3Object.Size ?? 0;
        const fullKey = s3Object.Key;
        const downloader = self.downloadFile({
          localFile: fullPath,
          s3Params: { ...upDownFileParams.s3Params, Key: fullKey }
        });
        let prevAmountDone = 0;
        ee.activeTransfers++;
        ee.emit('fileDownloadStart', fullPath, fullKey);
        downloader.on('error', handleError);
        downloader.on('progress', () => {
          if (fatalError) {
            return;
          }
          const delta = downloader.progressAmount - prevAmountDone;
          prevAmountDone = downloader.progressAmount;
          ee.progressAmount += delta;
          ee.emit('progress');
        });
        downloader.on('end', () => {
          ee.activeTransfers--;
          ee.emit('fileDownloadEnd', fullPath, fullKey);
          ee.emit('progress');
          checkDoMoreWork();
        });
      }
    }

    function skipThisOne() {
      s3ObjectCursor += 1;
      localFileCursor += 1;
      setImmediate(checkDoMoreWork);
    }

    function updateMetadataOfObject() {
      setImmediate(checkDoMoreWork);
      const fullPath = path.join(localDir, localFileStat.path);

      if (getS3Params) {
        getS3Params(fullPath, localFileStat, haveS3Params);
      } else {
        upDownFileParams.s3Params = baseUpDownS3Params;
        startCopy();
      }

      function haveS3Params(error: unknown, s3Params?: Record<string, unknown>) {
        if (fatalError) {
          return;
        }
        if (error) {
          return handleError(error);
        }

        if (!s3Params) {
          // user has decided to skip this file
          return;
        }

        upDownFileParams.s3Params = extend(extend({}, baseUpDownS3Params), s3Params);
        startCopy();
      }

      function startCopy() {
        const fullKey = prefix + localFileStat!.s3Path;
        const copier = self.copyObject({
          CopySource: `${upDownFileParams.s3Params.Bucket}/${fullKey}`,
          TaggingDirective: 'REPLACE',
          MetadataDirective: 'REPLACE',
          ContentType: contentTypeOf(fullPath),
          ...upDownFileParams.s3Params,
          Key: fullKey
        });
        ee.activeTransfers++;
        ee.emit('copyStart', fullKey);
        copier.on('error', (err) => {
          handleError(err);
        });
        copier.on('progress', () => {
          if (fatalError) {
            return;
          }
          ee.emit('progress');
        });
        copier.on('end', () => {
          ee.activeTransfers--;
          ee.emit('copySuccess', fullKey);
          ee.emit('progress');
          checkDoMoreWork();
        });
      }
    }

    function uploadLocalFile() {
      localFileCursor += 1;
      setImmediate(checkDoMoreWork);
      const fullPath = path.join(localDir, localFileStat.path);

      if (getS3Params) {
        getS3Params(fullPath, localFileStat, haveS3Params);
      } else {
        upDownFileParams.s3Params = baseUpDownS3Params;
        startUpload();
      }

      function haveS3Params(error: unknown, s3Params?: Record<string, unknown>) {
        if (fatalError) {
          return;
        }
        if (error) {
          return handleError(error);
        }

        if (!s3Params) {
          // user has decided to skip this file
          return;
        }

        upDownFileParams.s3Params = extend(extend({}, baseUpDownS3Params), s3Params);
        startUpload();
      }

      function startUpload() {
        ee.progressTotal += localFileStat!.size;
        const fullKey = prefix + localFileStat!.s3Path;
        const uploader = self.uploadFile({
          ...upDownFileParams,
          localFile: fullPath,
          s3Params: { ...upDownFileParams.s3Params, Key: fullKey }
        });
        let prevAmountDone = 0;
        let prevAmountTotal = localFileStat!.size;
        ee.activeTransfers++;
        ee.emit('fileUploadStart', fullPath, fullKey);
        uploader.on('error', handleError);
        uploader.on('progress', () => {
          if (fatalError) {
            return;
          }
          const amountDelta = uploader.progressAmount - prevAmountDone;
          prevAmountDone = uploader.progressAmount;
          ee.progressAmount += amountDelta;

          const totalDelta = uploader.progressTotal - prevAmountTotal;
          prevAmountTotal = uploader.progressTotal;
          ee.progressTotal += totalDelta;

          ee.emit('progress');
        });
        uploader.on('end', () => {
          ee.activeTransfers--;
          ee.emit('fileUploadEnd', fullPath, fullKey);
          ee.emit('progress');
          checkDoMoreWork();
        });
      }
    }

    function deleteS3Object() {
      s3ObjectCursor += 1;
      setImmediate(checkDoMoreWork);
      if (!deleteRemoved) {
        return;
      }
      objectsToDelete.push({ Key: s3Object.Key });
      ee.deleteTotal += 1;
      ee.emit('progress');
      assert.ok(objectsToDelete.length <= 1000);
      if (objectsToDelete.length === 1000) {
        flushDeletes();
      }
    }
  }

  function handleError(error: unknown) {
    if (fatalError) {
      return;
    }
    fatalError = true;
    self.deletesStopped = true;
    ee.emit('error', error);
  }

  function findAllS3Objects() {
    const finder = self.listObjects(listObjectsParams);
    finder.on('error', handleError);
    finder.on('data', (data) => {
      if (fatalError) {
        return;
      }
      ee.objectsFound += data.Contents.length;
      ee.emit('progress');

      data.Contents.forEach((object) => {
        // S3 lists every object with its key.
        const objectKey = object.Key ?? '';
        allS3Objects.push(Object.assign(object, { Key: objectKey, key: objectKey.substring(prefix.length) }));
      });
      checkDoMoreWork();
    });
    finder.on('end', () => {
      if (fatalError) {
        return;
      }
      ee.doneFindingObjects = true;
      ee.emit('progress');
      checkDoMoreWork();
    });
  }

  function startFindAllFiles() {
    findAllFiles((err) => {
      if (fatalError) {
        return;
      }
      if (err) {
        return handleError(err);
      }

      ee.doneFindingFiles = true;
      ee.emit('progress');

      allLocalFiles.sort((a, b) => {
        if (a.s3Path < b.s3Path) {
          return -1;
        }
        if (a.s3Path > b.s3Path) {
          return 1;
        }
        return 0;
      });
      startComputingMd5Sums();
    });
  }

  function startComputingMd5Sums() {
    let index = 0;
    computeOne();

    function computeOne() {
      if (fatalError) {
        return;
      }
      const localFileStat = allLocalFiles[index];
      if (!localFileStat) {
        ee.doneMd5 = true;
        ee.emit('progress');
        checkDoMoreWork();
        return;
      }
      if (localFileStat.multipartETag) {
        index += 1;
        setImmediate(computeOne);
        return;
      }
      const fullPath = path.join(localDir, localFileStat.path);
      const inStream = fs.createReadStream(fullPath);
      // Below S3's minimum part size all supported part sizes produce the same checksum.
      const multipartETag = new MultipartETag(
        localFileStat.size <= MIN_MULTIPART_SIZE ? { size: localFileStat.size, count: 1 } : {}
      );
      inStream.on('error', handleError);
      let prevBytes = 0;
      multipartETag.on('progress', () => {
        const delta = multipartETag.bytes - prevBytes;
        prevBytes = multipartETag.bytes;
        ee.progressMd5Amount += delta;
      });
      multipartETag.on('end', () => {
        if (fatalError) {
          return;
        }
        localFileStat.multipartETag = multipartETag;
        checkDoMoreWork();
        ee.emit('progress');
        index += 1;
        computeOne();
      });
      inStream.pipe(multipartETag);
      multipartETag.resume();
    }
  }

  function findAllFiles(cb: (err?: unknown) => void) {
    const dirWithSlash = ensureSep(localDir);

    // Check if directory exists
    if (!fsExtra.existsSync(dirWithSlash)) {
      // when uploading, we don't want to delete based on a nonexistent source directory
      // but when downloading, the destination directory does not have to exist.
      if (!directionIsToS3) {
        return cb();
      }
      return cb(new Error(`ENOENT: Directory not found: ${dirWithSlash}`));
    }

    const walkDirectory = async (dir: string) => {
      if (fatalError) {
        return;
      }

      const entries = await fsExtra.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        if (fatalError) {
          return;
        }

        const fullPath = path.join(dir, entry.name);
        let stat: Stats;

        if (entry.isSymbolicLink()) {
          if (!followSymlinks) {
            continue;
          }
          // `stat` follows the link and fails for a broken one, which is skipped. The link keeps its own path as
          // the object key; its target only supplies the size and bytes.
          try {
            stat = await fsExtra.stat(fullPath);
          } catch {
            continue;
          }
        } else {
          stat = await fsExtra.stat(fullPath);
        }

        if (stat.isDirectory()) {
          // we only need to save directories when deleteRemoved is true
          // and we're syncing to disk from s3
          if (deleteRemoved && !directionIsToS3) {
            const relPath = path.relative(localDir, fullPath);
            if (relPath !== '') {
              const fileStat = stat as LocalFileStat;
              fileStat.path = relPath;
              fileStat.s3Path = `${toUnixSep(relPath)}/`;
              fileStat.multipartETag = new MultipartETag();
              allLocalFiles.push(fileStat);
            }
          }
          // Recurse into directory
          await walkDirectory(fullPath);
        } else if (stat.isFile()) {
          const relPath = path.relative(localDir, fullPath);

          // ignoring local files (considering them non-existent)
          // works only for directionToS3=true
          if (directionIsToS3 && skipFiles?.some((globPattern) => stringMatchesGlob(relPath, globPattern))) {
            continue;
          }

          const fileStat = stat as LocalFileStat;
          fileStat.path = relPath;
          fileStat.s3Path = toUnixSep(relPath);
          ee.filesFound += 1;
          ee.progressMd5Total += stat.size;
          ee.emit('progress');
          allLocalFiles.push(fileStat);
        }
      }
    };

    walkDirectory(dirWithSlash)
      .then(() => cb())
      .catch((err) => cb(err));
  }
}

function ensureChar(str: string, char: string): string {
  return str[str.length - 1] === char ? str : str + char;
}

function ensureSep(dir: string): string {
  return ensureChar(dir, path.sep);
}

function ensureSlash(dir: string): string {
  return ensureChar(dir, '/');
}

function doWithRetry<Result>(
  fn: RetryOperation<Result>,
  tryCount: number,
  delay: number,
  cb: RetryCallback<Result>
): void {
  let tryIndex = 0;

  tryOnce();

  function tryOnce() {
    fn((err, result) => {
      if (err) {
        if (isNonRetryableError(err)) {
          cb(err);
        } else {
          tryIndex += 1;
          if (tryIndex >= tryCount) {
            cb(err);
          } else {
            setTimeout(tryOnce, delay);
          }
        }
      } else {
        cb(null, result);
      }
    });
  }
}

function extend<Target extends object, Source extends object>(target: Target, source: Source): Target & Source;
function extend(target: object, source: object): object {
  for (const propName in source) {
    target[propName] = source[propName];
  }
  return target;
}

function chunkArray<Item>(array: Item[], maxLength: number): Item[][] {
  const slices = [array];
  while (slices[slices.length - 1].length > maxLength) {
    slices.push(slices[slices.length - 1].splice(maxLength));
  }
  return slices;
}

function cleanETag(eTag: string | undefined): string {
  if (!eTag) return '';
  // Remove quotes, apostrophes, and whitespace
  return eTag.replace(/^['"\s]+|['"\s]+$/g, '');
}

function compareMultipartETag(eTag: string | undefined, multipartETag: MultipartETag): boolean {
  return multipartETag.anyMatch(cleanETag(eTag));
}

function hasMultipartETag(stat: LocalFileStat): stat is ReadyLocalFileStat {
  return stat.multipartETag !== undefined;
}

function isNonRetryableError(error: unknown): boolean {
  return (
    (typeof error === 'object' || typeof error === 'function') &&
    error !== null &&
    'retryable' in error &&
    error.retryable === false
  );
}

function getETagCount(eTag: string | undefined): number {
  const match = (eTag || '').match(/[a-f0-9]{32}-(\d+)$/i);
  return match ? Number.parseInt(match[1], 10) : 1;
}

function keyOnly(item: ObjectIdentifier): ObjectIdentifier {
  return {
    Key: item.Key,
    VersionId: item.VersionId
  };
}

function encodeSpecialCharacters(filename: string): string {
  // Note: these characters are valid in URIs, but S3 does not like them for
  // some reason.
  return encodeURI(filename).replace(/[!'()* ]/g, (char) => {
    return `%${char.charCodeAt(0).toString(16)}`;
  });
}

function getPublicUrl(bucket: string, key: string, bucketLocation, endpoint): string {
  const nonStandardBucketLocation = bucketLocation && bucketLocation !== 'us-east-1';
  const hostnamePrefix = nonStandardBucketLocation ? `s3-${bucketLocation}` : 's3';
  const parts = {
    protocol: 'https:',
    hostname: `${hostnamePrefix}.${endpoint || 'amazonaws.com'}`,
    pathname: `/${bucket}/${encodeSpecialCharacters(key)}`
  };
  return url.format(parts);
}

function getPublicUrlHttp(bucket: string, key: string, endpoint): string {
  const parts = {
    protocol: 'http:',
    hostname: `${bucket}.${endpoint || 's3.amazonaws.com'}`,
    pathname: `/${encodeSpecialCharacters(key)}`
  };
  return url.format(parts);
}

function toUnixSep(str: string): string {
  return str.replace(TO_UNIX_RE, '/');
}

function toNativeSep(str: string): string {
  return str.replace(/\//g, path.sep);
}

function quotemeta(str: string): string {
  return String(str).replace(/(\W)/g, '\\$1');
}
