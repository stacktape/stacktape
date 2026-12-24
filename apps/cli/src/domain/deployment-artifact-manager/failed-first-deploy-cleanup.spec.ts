import { Readable } from 'node:stream';
import { CreateRepositoryCommand, DeleteRepositoryCommand, ECRClient } from '@aws-sdk/client-ecr';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException
} from '@aws-sdk/client-s3';
import { afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import type { StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import { acquireStackLock, STACK_LOCK_S3_KEY, type HeldStackLock } from '@domain-services/stack-operation-lock/lock';
import { awsSdkManager } from '@utils/aws-sdk-manager';

/**
 * Two first deploys of one stage share the deployment bucket and image repository, because their names come from the
 * stage. When one fails, its cleanup may delete them only while the other cannot start using them.
 */

// The lock reads AWS's clock over HTTPS; these tests use the local one.
mock.module('@utils/time', () => ({ getAwsSynchronizedTime: async () => new Date() }));

let manager: typeof import('./index').deploymentArtifactManager;
let lockModule: typeof import('@domain-services/stack-operation-lock');
beforeAll(async () => {
  ({ deploymentArtifactManager: manager } = await import('./index'));
  lockModule = await import('@domain-services/stack-operation-lock');
});

/** The bucket's objects, or `undefined` once the bucket is deleted. */
let objects: Map<string, { body: string; etag: string; writtenAtMs: number }> | undefined;
let repositoryExists: boolean;
let stack: StackDetails | null;
let revision = 0;
let requests: number;
let beforeRequest: (request: number) => Promise<void>;
const spies: { mockRestore: () => void }[] = [];

const s3Error = (name: string, httpStatusCode: number) =>
  new S3ServiceException({ name, message: name, $fault: 'client', $metadata: { httpStatusCode } });

const put = (key: string, body: string, condition: { ifNoneMatch?: string; ifMatch?: string } = {}) => {
  if (!objects) throw s3Error('NoSuchBucket', 404);
  const current = objects.get(key);
  if (condition.ifNoneMatch && current) throw s3Error('PreconditionFailed', 412);
  if (condition.ifMatch && !current) throw s3Error('NoSuchKey', 404);
  if (condition.ifMatch && condition.ifMatch !== current?.etag) throw s3Error('PreconditionFailed', 412);
  revision += 1;
  const etag = `"${revision}"`;
  objects.set(key, { body, etag, writtenAtMs: Date.now() });
  return etag;
};

const answerS3 = async (command: unknown): Promise<unknown> => {
  await beforeRequest(++requests);
  if (command instanceof HeadBucketCommand) {
    if (!objects) throw s3Error('NotFound', 404);
    return {};
  }
  if (command instanceof PutObjectCommand) {
    const { Key, Body, IfNoneMatch, IfMatch } = command.input;
    if (typeof Body !== 'string') throw new Error('Unexpected body.');
    return { ETag: put(Key!, Body, { ifNoneMatch: IfNoneMatch, ifMatch: IfMatch }) };
  }
  if (command instanceof GetObjectCommand) {
    const object = objects?.get(command.input.Key!);
    if (!object) throw s3Error(objects ? 'NoSuchKey' : 'NoSuchBucket', 404);
    return {
      Body: Readable.from([object.body]),
      ETag: object.etag,
      LastModified: new Date(object.writtenAtMs)
    };
  }
  if (command instanceof ListObjectVersionsCommand) {
    if (!objects) throw s3Error('NoSuchBucket', 404);
    return { Versions: [...objects.keys()].map((Key) => ({ Key, VersionId: 'null' })) };
  }
  if (command instanceof DeleteObjectsCommand) {
    for (const { Key } of command.input.Delete?.Objects ?? []) objects?.delete(Key!);
    return {};
  }
  if (command instanceof DeleteBucketCommand) {
    if (!objects) throw s3Error('NoSuchBucket', 404);
    if (objects.size) throw s3Error('BucketNotEmpty', 409);
    objects = undefined;
    return {};
  }
  throw new Error('Unexpected S3 request.');
};

const answerEcr = async (command: unknown): Promise<unknown> => {
  await beforeRequest(++requests);
  if (command instanceof DeleteRepositoryCommand) repositoryExists = false;
  if (command instanceof CreateRepositoryCommand) repositoryExists = true;
  return {};
};

/** The other first deploy takes the lock, if it is free, as its upload would. */
const otherDeploy = async (): Promise<HeldStackLock | undefined> => {
  const write = (body: string, condition: Parameters<typeof put>[2]) => {
    try {
      return { etag: put(STACK_LOCK_S3_KEY, body, condition) };
    } catch (error) {
      if ((error as Error).name === 'NoSuchBucket') throw error;
      return 'conflict';
    }
  };
  return acquireStackLock({
    invocationId: 'other-deploy',
    operation: 'deploy',
    setRenewTimer: () => () => {},
    store: {
      create: async (body) => write(body, { ifNoneMatch: '*' }),
      read: async () => {
        const object = objects?.get(STACK_LOCK_S3_KEY);
        return object && { ...object, lastModifiedMs: object.writtenAtMs, serverNowMs: Date.now() };
      },
      replace: async (body, ifMatch) => write(body, { ifMatch })
    }
  }).catch(() => undefined);
};
const lockHolder = () => JSON.parse(objects?.get(STACK_LOCK_S3_KEY)?.body ?? '{}').invocationId;

/** What a failed first deploy does when it ends. */
const cleanUp = async () => {
  await manager.deleteArtifactStoreOfFailedFirstDeploy('shop-dev', { endCreation: true });
  for (const hook of applicationManager.finalCleanUpHooks) await hook();
};

beforeEach(() => {
  objects = new Map();
  put('api/v000001-aaaa.zip', 'code');
  repositoryExists = true;
  stack = null;
  requests = 0;
  beforeRequest = async () => {};
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.targetStack = { ...globalStateManager.targetStack, stackName: 'shop-dev' };
  manager.deploymentBucketName = 'bucket';
  manager.repositoryName = 'repository';
  spies.push(
    // The clients' own overloads leave no single signature to mock.
    spyOn(S3Client.prototype as { send: (command: unknown) => Promise<unknown> }, 'send').mockImplementation(answerS3),
    spyOn(ECRClient.prototype as { send: (command: unknown) => Promise<unknown> }, 'send').mockImplementation(
      answerEcr
    ),
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => stack)
  );
});
afterEach(() => {
  lockModule.abandonHeldStackLock();
  spies.splice(0).forEach((spy) => spy.mockRestore());
  delete process.env.STP_STACK_LOCK_HOLDERS;
});

test('nothing stays when no other operation uses the stage', async () => {
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  await cleanUp();
  expect(objects).toBeUndefined();
  expect(repositoryExists).toBe(false);
});

test('a deploy that failed before it took the lock cleans up as well', async () => {
  await cleanUp();
  expect(objects).toBeUndefined();
  expect(repositoryExists).toBe(false);
});

test('a deploy that failed before it took the lock leaves everything to the deploy that holds it', async () => {
  const other = await otherDeploy();
  await cleanUp();
  await other!.confirm();
  expect([...objects!.keys()]).toEqual(['api/v000001-aaaa.zip', STACK_LOCK_S3_KEY]);
  expect(repositoryExists).toBe(true);
});

test('a deploy that lost the lock leaves everything to the deploy that took it over', async () => {
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  objects!.delete(STACK_LOCK_S3_KEY);
  const other = await otherDeploy();
  await cleanUp();
  await other!.confirm();
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  expect(repositoryExists).toBe(true);
});

test('a stack that another deploy created keeps its bucket, and the lock is free again', async () => {
  stack = { StackId: 'other', StackStatus: 'CREATE_COMPLETE' } as StackDetails;
  await cleanUp();
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  expect(repositoryExists).toBe(true);
  expect(await otherDeploy()).toBeDefined();
});

test('a stack delete leaves everything to the first deploy that already creates the stage again', async () => {
  const other = await otherDeploy();
  await manager.deleteArtifactStore();
  await other!.confirm();
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  expect(repositoryExists).toBe(true);
});

test('a stack delete also deletes the repository when the bucket is already gone', async () => {
  objects = undefined;
  await manager.deleteArtifactStore();
  expect(repositoryExists).toBe(false);
});

test('another deploy that gets the lock at any moment of the cleanup keeps it, the bucket and the repository', async () => {
  const seed = async () => {
    objects = new Map();
    put('api/v000001-aaaa.zip', 'code');
    repositoryExists = true;
    lockModule.abandonHeldStackLock();
    applicationManager.finalCleanUpHooks.length = 0;
    beforeRequest = async () => {};
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    requests = 0;
  };
  await seed();
  await cleanUp();
  const cleanUpRequests = requests;
  expect(cleanUpRequests).toBeGreaterThan(4);
  const took: number[] = [];
  for (let moment = 1; moment <= cleanUpRequests; moment++) {
    await seed();
    let other: HeldStackLock | undefined;
    beforeRequest = async (request) => {
      if (request === moment) other = await otherDeploy();
    };
    await cleanUp();
    if (!other) continue;
    took.push(moment);
    expect(lockHolder(), `the lock taken before request ${moment}`).toBe('other-deploy');
    expect(repositoryExists, `the repository after a lock taken before request ${moment}`).toBe(true);
  }
  // S3 deletes a bucket only when it is empty, so the lock object has to go just before it.
  expect(took).toHaveLength(1);
});
