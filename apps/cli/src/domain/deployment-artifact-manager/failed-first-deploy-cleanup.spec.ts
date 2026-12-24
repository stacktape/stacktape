import { Readable } from 'node:stream';
import { DeleteRepositoryCommand, ECRClient } from '@aws-sdk/client-ecr';
import {
  DeleteBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException
} from '@aws-sdk/client-s3';
import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import {
  acquireStackLock,
  STACK_LOCK_LEASE_MS,
  STACK_LOCK_S3_KEY,
  type HeldStackLock
} from '@domain-services/stack-operation-lock/lock';

/**
 * Two first deploys of one stage share the deployment bucket and image repository, because their names come from the
 * stage. When one fails, its cleanup may delete them only while the other cannot start using them.
 */

// The lock reads AWS's clock over HTTPS; these tests use the local one.
// Every module with state is imported after this, so that this file and the tested code share one instance.
mock.module('@utils/time', () => ({ getAwsSynchronizedTime: async () => new Date() }));

let manager: typeof import('./index').deploymentArtifactManager;
let lockModule: typeof import('@domain-services/stack-operation-lock');
let stackManager: typeof import('@domain-services/cloudformation-stack-manager').stackManager;
let applicationManager: typeof import('@application-services/application-manager').applicationManager;
let globalStateManager: typeof import('@application-services/global-state-manager').globalStateManager;
let operationProgress: typeof import('@application-services/operation-manager').operationProgress;
let tuiManager: typeof import('@application-services/tui-manager').tuiManager;
let awsSdkManager: typeof import('@utils/aws-sdk-manager').awsSdkManager;
beforeAll(async () => {
  ({ deploymentArtifactManager: manager } = await import('./index'));
  lockModule = await import('@domain-services/stack-operation-lock');
  ({ stackManager } = await import('@domain-services/cloudformation-stack-manager'));
  ({ applicationManager } = await import('@application-services/application-manager'));
  ({ globalStateManager } = await import('@application-services/global-state-manager'));
  ({ operationProgress } = await import('@application-services/operation-manager'));
  ({ tuiManager } = await import('@application-services/tui-manager'));
  ({ awsSdkManager } = await import('@utils/aws-sdk-manager'));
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

const deleteIfUnchanged = (key: string, ifMatch: string | undefined) => {
  const current = objects?.get(key);
  if (!current) throw s3Error('NoSuchKey', 404);
  if (ifMatch !== current.etag) throw s3Error('PreconditionFailed', 412);
  objects?.delete(key);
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
  if (command instanceof DeleteObjectCommand) {
    deleteIfUnchanged(command.input.Key!, command.input.IfMatch);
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
const cleanUp = async ({ interrupted = false } = {}) => {
  await manager.deleteArtifactStoreOfFailedFirstDeploy('shop-dev', { endCreation: !interrupted, interrupted });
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
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => stack),
    spyOn(tuiManager, 'warn').mockImplementation(() => {})
  );
});
afterEach(() => {
  lockModule.abandonHeldStackLock();
  spies.splice(0).forEach((spy) => spy.mockRestore());
  applicationManager.isInterrupted = false;
  stackManager.stackCreationRequested = false;
  stackManager.existingStackDetails = undefined;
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

test('a stack delete succeeds when the bucket is already gone, and names the repository it left', async () => {
  objects = undefined;
  await manager.deleteArtifactStore();
  // A deploy that creates the stage again could have made the repository a moment ago.
  expect(repositoryExists).toBe(true);
  expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('repository may remain'));
});

test('a bucket that somebody else deletes during the cleanup counts as deleted', async () => {
  beforeRequest = async (request) => {
    if (request === 2) objects = undefined;
  };
  await manager.deleteArtifactStore();
  expect(repositoryExists).toBe(true);
});

test('a stack delete fails when AWS failed to delete the rest of the stack in the background', async () => {
  stack = { StackId: 'deleted', StackStatus: 'DELETE_FAILED' } as StackDetails;
  stackManager.existingStackDetails = stack;
  spies.push(
    spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([
      {
        LogicalResourceId: 'ApiRole',
        ResourceStatus: 'DELETE_FAILED',
        ResourceStatusReason: 'the role is in use',
        ResourceType: 'AWS::IAM::Role',
        LastUpdatedTimestamp: new Date()
      }
    ])
  );
  await expect(manager.deleteArtifactStore()).rejects.toThrow('- ApiRole: the role is in use');
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  objects = undefined;
  await expect(manager.deleteArtifactStore()).rejects.toThrow('- ApiRole: the role is in use');
});

test('after Ctrl+C no stack is created or updated any more, so the cleanup can delete everything', async () => {
  operationProgress.setSilentMode(true);
  const submissions = [
    spyOn(awsSdkManager.cloudFormation, 'createFromUrl').mockResolvedValue({} as never),
    spyOn(awsSdkManager.cloudFormation, 'update').mockResolvedValue({ skipped: true } as never)
  ];
  spies.push(...submissions, spyOn(stackManager, 'getStackParams').mockReturnValue({ StackName: 'shop-dev' } as never));
  applicationManager.isInterrupted = true;
  // The steps of the interrupted command never continue; the exit ends the process.
  void stackManager.createStack('https://template');
  void stackManager.deployStack('https://template');
  await Bun.sleep(10);
  for (const submission of submissions) expect(submission).not.toHaveBeenCalled();
  await cleanUp({ interrupted: true });
  expect(objects).toBeUndefined();
  expect(repositoryExists).toBe(false);
});

test('Ctrl+C after the stack creation was requested keeps everything, also when no stack shows yet', async () => {
  stackManager.stackCreationRequested = true;
  await cleanUp({ interrupted: true });
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  expect(repositoryExists).toBe(true);
});

describe('another deploy that gets the lock at any moment of the cleanup keeps it, the bucket and the repository', () => {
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
  /** Runs the cleanup once per request it makes, with the other deploy trying before that request. */
  const tryEveryMoment = async ({ paused }: { paused: boolean }) => {
    await seed();
    await cleanUp();
    const cleanUpRequests = requests;
    expect(cleanUpRequests).toBeGreaterThan(4);
    const took: number[] = [];
    for (let moment = 1; moment <= cleanUpRequests; moment++) {
      await seed();
      let other: HeldStackLock | undefined;
      beforeRequest = async (request) => {
        if (request !== moment) return;
        // This machine slept until its lease ended.
        const lock = objects?.get(STACK_LOCK_S3_KEY);
        if (paused && lock) lock.writtenAtMs -= STACK_LOCK_LEASE_MS + 1000;
        other = await otherDeploy();
        if (other) put('api/v000001-bbbb.zip', 'code of the other deploy');
      };
      await cleanUp();
      if (!other) continue;
      took.push(moment);
      expect(lockHolder(), `the lock taken before request ${moment}`).toBe('other-deploy');
      expect(objects!.has('api/v000001-bbbb.zip'), `the upload after a lock taken before request ${moment}`).toBe(true);
      expect(repositoryExists, `the repository after a lock taken before request ${moment}`).toBe(true);
    }
    return { took, cleanUpRequests };
  };

  test('while this one runs', async () => {
    // S3 deletes a bucket only when it is empty, so the lock object has to go just before it.
    expect((await tryEveryMoment({ paused: false })).took).toHaveLength(1);
  });

  test('when this one was paused past its lease', async () => {
    const { took, cleanUpRequests } = await tryEveryMoment({ paused: true });
    // Every moment but the last, when bucket and lock are gone.
    expect(took).toHaveLength(cleanUpRequests - 1);
  });
});
