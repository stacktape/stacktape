import { Readable } from 'node:stream';
import {
  BatchDeleteImageCommand,
  CreateRepositoryCommand,
  DeleteRepositoryCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  RepositoryNotFoundException
} from '@aws-sdk/client-ecr';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException
} from '@aws-sdk/client-s3';
import { afterEach, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import type { EnrichedStackResourceInfo, StackDetails } from '@domain-services/cloudformation-stack-manager/types';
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
mock.module('@utils/time', () => ({ getAwsSynchronizedTime: async () => new Date(), startAwsClockSync: () => {} }));

let manager: typeof import('./index').deploymentArtifactManager;
let lockModule: typeof import('@domain-services/stack-operation-lock');
let configManager: typeof import('@domain-services/config-manager').configManager;
let stackManager: typeof import('@domain-services/cloudformation-stack-manager').stackManager;
let applicationManager: typeof import('@application-services/application-manager').applicationManager;
let globalStateManager: typeof import('@application-services/global-state-manager').globalStateManager;
let operationProgress: typeof import('@application-services/operation-manager').operationProgress;
let tuiManager: typeof import('@application-services/tui-manager').tuiManager;
let awsSdkManager: typeof import('@utils/aws-sdk-manager').awsSdkManager;
let performFullDeploy: typeof import('../../commands/deploy').performFullDeploy;
let ExpectedError: typeof import('@utils/errors').ExpectedError;
beforeAll(async () => {
  ({ deploymentArtifactManager: manager } = await import('./index'));
  lockModule = await import('@domain-services/stack-operation-lock');
  ({ configManager } = await import('@domain-services/config-manager'));
  ({ stackManager } = await import('@domain-services/cloudformation-stack-manager'));
  ({ applicationManager } = await import('@application-services/application-manager'));
  ({ globalStateManager } = await import('@application-services/global-state-manager'));
  ({ operationProgress } = await import('@application-services/operation-manager'));
  ({ tuiManager } = await import('@application-services/tui-manager'));
  ({ awsSdkManager } = await import('@utils/aws-sdk-manager'));
  ({ performFullDeploy } = await import('../../commands/deploy'));
  ({ ExpectedError } = await import('@utils/errors'));
});

/** The bucket's objects, or `undefined` once the bucket is deleted. */
let objects: Map<string, { body: string; etag: string; writtenAtMs: number }> | undefined;
/** The objects of a bucket that the stack has for the user. */
let userObjects: Map<string, string>;
let repositoryExists: boolean;
let stack: StackDetails | null;
let revision = 0;
let requests: number;
let beforeRequest: ((request: number) => Promise<void>) | undefined;
let afterRequest: (request: number) => Promise<void>;
let beforeCreateBucket: (() => Promise<void>) | undefined;
let bucketRefused: boolean;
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

const answerUserBucket = (command: unknown) => {
  if (command instanceof DeleteObjectsCommand) {
    for (const { Key } of command.input.Delete?.Objects ?? []) userObjects.delete(Key!);
    return {};
  }
  const stored = [...userObjects.keys()].map((Key) => ({ Key, VersionId: 'null' }));
  return command instanceof ListObjectsV2Command ? { Contents: stored } : { Versions: stored };
};

const answerObjects = (command: unknown) => {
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
  throw new Error('Unexpected S3 request.');
};

const answerS3 = async (command: unknown): Promise<unknown> => {
  if (command instanceof HeadBucketCommand) {
    if (bucketRefused) throw s3Error('403', 403);
    if (!objects) throw s3Error('NotFound', 404);
    return {};
  }
  if (command instanceof CreateBucketCommand) {
    await beforeCreateBucket?.();
    if (bucketRefused) throw s3Error('AccessDenied', 403);
    if (objects) throw s3Error('BucketAlreadyOwnedByYou', 409);
    objects = new Map();
    return {};
  }
  if (command instanceof PutBucketPolicyCommand) {
    policyWrittenUnder.push(lockHolder());
    return {};
  }
  if (command instanceof PutBucketCorsCommand) return {};
  if (command instanceof DeleteBucketCommand) {
    if (!objects) throw s3Error('NoSuchBucket', 404);
    if (objects.size) throw s3Error('BucketNotEmpty', 409);
    objects = undefined;
    return {};
  }
  return answerObjects(command);
};

/** The lock holder at each write of the bucket policy. */
let policyWrittenUnder: (string | undefined)[];
let repositoryRefused: boolean;
let warned: string[];
let repositoryDeletedUnder: string | undefined;
let deletedImageTags: (string | undefined)[];
const answerEcr = async (command: unknown): Promise<unknown> => {
  if (command instanceof CreateRepositoryCommand) {
    if (repositoryRefused) throw new Error('AccessDeniedException');
    repositoryExists = true;
  }
  if (command instanceof DeleteRepositoryCommand) {
    repositoryExists = false;
    repositoryDeletedUnder = lockHolder();
  }
  if (command instanceof DescribeRepositoriesCommand) {
    if (repositoryRefused) throw new Error('AccessDeniedException');
    if (!repositoryExists) throw new RepositoryNotFoundException({ message: 'gone', $metadata: {} });
  }
  if (command instanceof BatchDeleteImageCommand) {
    deletedImageTags.push(...(command.input.imageIds ?? []).map(({ imageTag }) => imageTag));
  }
  return {};
};

const numbered =
  <Command>(answer: (command: Command) => Promise<unknown>) =>
  async (command: Command) => {
    const request = ++requests;
    // Without a hook, a request takes effect when it is sent, also when others are on their way.
    if (beforeRequest) await beforeRequest(request);
    try {
      return await answer(command);
    } finally {
      await afterRequest(request);
    }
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
  beforeRequest = undefined;
  afterRequest = async () => {};
  beforeCreateBucket = undefined;
  policyWrittenUnder = [];
  bucketRefused = false;
  repositoryRefused = false;
  warned = [];
  deletedImageTags = [];
  userObjects = new Map();
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.targetStack = { ...globalStateManager.targetStack, stackName: 'shop-dev' };
  manager.deploymentBucketName = 'bucket';
  manager.repositoryName = 'repository';
  spies.push(
    // The clients' own overloads leave no single signature to mock.
    spyOn(
      S3Client.prototype as { send: (command: { input: { Bucket?: string } }) => Promise<unknown> },
      'send'
    ).mockImplementation(
      numbered(async (command: { input: { Bucket?: string } }) =>
        command.input.Bucket === 'user-bucket' ? answerUserBucket(command) : answerS3(command)
      )
    ),
    spyOn(ECRClient.prototype as { send: (command: unknown) => Promise<unknown> }, 'send').mockImplementation(
      numbered(answerEcr)
    ),
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => stack),
    spyOn(tuiManager, 'warn').mockImplementation((message) => {
      warned.push(message);
    })
  );
});
afterEach(() => {
  setSystemTime();
  lockModule.abandonHeldStackLock();
  spies.splice(0).forEach((spy) => spy.mockRestore());
  applicationManager.isInterrupted = false;
  stackManager.stackCreationRequested = false;
  stackManager.existingStackDetails = undefined;
  stackManager.existingStackResources = [];
  manager.previousImages = [];
  delete process.env.STP_STACK_LOCK_HOLDERS;
});

test('nothing stays when no other operation uses the stage', async () => {
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  await cleanUp();
  expect(objects).toBeUndefined();
  expect(repositoryExists).toBe(false);
});

test('the repository is deleted while this command still has the lock, however slow the bucket deletion is', async () => {
  repositoryDeletedUnder = undefined;
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  afterRequest = async () => {
    setSystemTime(Date.now() + 11_000);
  };
  await cleanUp();
  expect(repositoryDeletedUnder === globalStateManager.invocationId).toBe(true);
  expect(repositoryExists).toBe(false);
  expect(tuiManager.warn).not.toHaveBeenCalled();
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
  expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('left the deployment bucket bucket and the'));
});

describe('a delete of a stack that another delete is deleting', () => {
  const deleting = { StackId: 'deleted', StackStatus: 'DELETE_IN_PROGRESS' } as StackDetails;
  const deployed = { ...deleting, StackStatus: 'UPDATE_COMPLETE' } as StackDetails;

  /**
   * Runs `stacktape delete` from the moment it reads the stack. `onWait` runs each time it waits; `waits` counts from 1.
   * By default the stack is gone after the first one.
   */
  const secondDelete = async (onWait: (waits: number) => Promise<void> = async () => {}) => {
    const [initialization, { commandDelete }, misc, { awsResourceNames }, { resetDomainServiceInitialization }] =
      await Promise.all([
        import('../../commands/_utils/initialization'),
        import('../../commands/delete'),
        import('@utils/misc'),
        import('@stacktape/naming/aws-resource-names'),
        import('@utils/decorators')
      ]);
    operationProgress.setSilentMode(true);
    resetDomainServiceInitialization();
    let waits = 0;
    spies.push(
      spyOn(globalStateManager, 'command', 'get').mockReturnValue('delete'),
      spyOn(awsResourceNames, 'deploymentBucket').mockReturnValue('bucket'),
      spyOn(misc, 'wait').mockImplementation((async () => {
        waits += 1;
        stack = null;
        await onWait(waits);
      }) as never),
      spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([]),
      spyOn(initialization, 'initializeDeleteOperation').mockImplementation((async () => {
        await stackManager.init({
          stackName: 'shop-dev',
          commandModifiesStack: true,
          commandRequiresDeployedStack: false,
          loadsResourceDetails: false,
          takeStackLock: lockModule.takeStackLockAtStart('delete')
        });
        return {
          deletedByEarlierDelete: stackManager.stackDeletedWhileWaiting,
          deploymentArtifacts: manager,
          stackContext: { stackName: 'shop-dev' },
          tui: tuiManager
        };
      }) as never)
    );
    await commandDelete();
    return { waits };
  };
  const warnings = () => warned.join('\n');

  test('leaves the running delete its lock, bucket and repository, and says nothing when that one deleted them', async () => {
    stack = deleting;
    await secondDelete(async (waits) => {
      expect([...objects!.keys()]).toEqual(['api/v000001-aaaa.zip']);
      if (waits === 1) return;
      expect(repositoryExists).toBe(true);
      await manager.deleteArtifactStore();
      expect(objects).toBeUndefined();
      expect(repositoryExists).toBe(false);
    });
    expect(warnings()).toBe('');
  });

  test('names the bucket and repository that an interrupted delete left, and deletes neither', async () => {
    stack = deleting;
    const { waits } = await secondDelete();
    // One wait for the stack, five for the cleanup of a delete that may still run.
    expect(waits).toBe(6);
    expect([...objects!.keys()]).toEqual(['api/v000001-aaaa.zip']);
    expect(repositoryExists).toBe(true);
    expect(warnings()).toContain('the deployment bucket bucket and the image repository repository.');
  });

  test('names a repository whose bucket was removed by hand', async () => {
    stack = deleting;
    objects = undefined;
    await secondDelete();
    expect(repositoryExists).toBe(true);
    expect(warnings()).toContain('account: the image repository repository.');
  });

  test('names a bucket whose repository is gone', async () => {
    stack = deleting;
    repositoryExists = false;
    await secondDelete();
    expect(objects).toBeDefined();
    expect(warnings()).toContain('account: the deployment bucket bucket.');
  });

  test('says when it may not look, and does not wait for that', async () => {
    stack = deleting;
    objects = undefined;
    repositoryRefused = true;
    const { waits } = await secondDelete();
    expect(waits).toBe(1);
    expect(warnings()).toContain('the image repository repository (could not be checked)');
  });

  test('leaves the bucket and repository to a stack that was created again, and does not call them left over', async () => {
    stack = deleting;
    await secondDelete(async (waits) => {
      if (waits === 2) stack = { StackId: 'new', StackStatus: 'CREATE_IN_PROGRESS' } as StackDetails;
    });
    expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
    expect(repositoryExists).toBe(true);
    expect(warnings()).toBe('');
  });

  test('writes no lock when the stack starts to go away while it waits for the lock', async () => {
    stack = deployed;
    await otherDeploy();
    const written = spyOn(awsSdkManager.s3, 'putObjectConditionally');
    spies.push(
      written,
      spyOn(tuiManager, 'info').mockImplementation((message) => {
        if (!message.startsWith('Waiting for another')) return;
        // The running delete: CloudFormation has the request, and then the lock goes.
        stack = deleting;
        objects!.delete(STACK_LOCK_S3_KEY);
      })
    );
    await secondDelete();
    expect([...objects!.keys()]).toEqual(['api/v000001-aaaa.zip']);
    // Only the attempt that found the lock taken.
    expect(written).toHaveBeenCalledTimes(1);
  }, 10_000);

  test('removes its lock again when the stack starts to go away just before it has the lock', async () => {
    stack = deployed;
    objects = new Map();
    let locked = false;
    afterRequest = async () => {
      if (!lockHolder() || locked) return;
      locked = true;
      stack = deleting;
    };
    await secondDelete(async () => {
      // CloudFormation can delete an older stack's bucket only when it is empty.
      expect(objects?.size).toBe(0);
    });
    expect(locked).toBe(true);
  });
});

test('a deploy that waited for a delete keeps its lock', async () => {
  const { awsResourceNames } = await import('@stacktape/naming/aws-resource-names');
  spies.push(spyOn(awsResourceNames, 'deploymentBucket').mockReturnValue('bucket'));
  await (await lockModule.takeStackLockAtStart('deploy')(() => {})).abandon();
  expect(await otherDeploy()).toBeUndefined();
});

test('a stack delete names a bucket that something was written to while it deleted it', async () => {
  afterRequest = async () => {
    if (repositoryExists || objects?.has('late.txt')) return;
    put('late.txt', 'written by something else');
  };
  await manager.deleteArtifactStore();
  expect(objects!.has('late.txt')).toBe(true);
  expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('The deployment bucket bucket stays'));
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
  await expect(manager.deleteArtifactStore({ bucketExisted: false })).rejects.toThrow('- ApiRole: the role is in use');
});

describe('a first deploy that overlaps with the cleanup of the stage has a repository for its images', () => {
  let pushedWithoutRepository: boolean | undefined;
  /** What a first deploy does under its lock, with one image to push. */
  const upload = () => manager.uploadAllArtifacts({ includeTemplates: false });
  const override = (target: object, key: string, value: unknown) => {
    Object.defineProperty(target, key, { configurable: true, value });
    spies.push({ mockRestore: () => Reflect.deleteProperty(target, key) });
  };
  beforeEach(() => {
    pushedWithoutRepository = undefined;
    operationProgress.setSilentMode(true);
    override(configManager, 'isS3TransferAccelerationAvailableInDeploymentRegion', true);
    override(configManager, 'helperLambdas', []);
    override(configManager, 'allLambdasToUpload', []);
    override(configManager, 'uptimeProberUploadArtifacts', []);
    override(configManager, 'allContainerWorkloads', []);
    override(configManager, 'agentCoreRuntimesRequiringPackaging', []);
    override(configManager, 'allContainersRequiringPackaging', [{ jobName: 'web', workloadName: 'web' }]);
    override(stackManager, 'stackActionType', 'create');
    override(stackManager, 'nextVersion', 'v000001');
    manager.setPackagingSource({
      getPackagingOutputForJob: () => ({ digest: 'aaaa', skipped: false }),
      getPendingSharedLayer: () => undefined
    } as never);
    spies.push(
      spyOn(awsSdkManager.s3, 'enableTransferAcceleration').mockResolvedValue(undefined as never),
      spyOn(awsSdkManager.s3, 'configureNewBucket').mockResolvedValue(undefined as never),
      spyOn(manager, 'loginToEcr').mockResolvedValue(undefined),
      spyOn(manager, 'uploadImage').mockImplementation((async () => {
        pushedWithoutRepository = !repositoryExists;
      }) as never)
    );
  });

  test('when it takes the lock just before the cleanup deletes the bucket', async () => {
    let other: HeldStackLock | undefined;
    // The deploy is prepared while the cleanup runs, which then deletes the repository it found.
    await manager.createArtifactStore().complete();
    beforeRequest = async () => {
      if (repositoryExists || other) return;
      other = await otherDeploy();
      if (other) await upload();
    };
    await manager.deleteArtifactStore();
    expect(pushedWithoutRepository).toBe(false);
    expect(lockHolder()).toBe('other-deploy');
    expect(repositoryExists).toBe(true);
  });

  test.each(['create', 'dev'])(
    'when S3 refuses its bucket until the cleanup deleted the old one (%s)',
    async (action) => {
      override(stackManager, 'stackActionType', action);
      beforeCreateBucket = async () => {
        beforeCreateBucket = undefined;
        // The repository was found meanwhile.
        await new Promise((resolve) => setImmediate(resolve));
        await manager.deleteArtifactStore();
        expect(objects).toBeUndefined();
        expect(repositoryExists).toBe(false);
        throw s3Error('OperationAborted', 409);
      };
      await manager.createArtifactStore().complete();
      expect(await otherDeploy()).toBeDefined();
      await upload();
      expect(pushedWithoutRepository).toBe(false);
      expect(repositoryExists).toBe(true);
    }
  );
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

describe('the bucket of a first deploy', () => {
  const createStore = ({ accelerated = false } = {}) => {
    operationProgress.setSilentMode(true);
    spies.push(
      spyOn(stackManager, 'getTags').mockReturnValue([]),
      spyOn(configManager, 'isS3TransferAccelerationAvailableInDeploymentRegion', 'get').mockReturnValue(accelerated)
    );
    return manager.createArtifactStore();
  };

  // Another first deploy can take the lock first and put its own policy on the bucket.
  test.each(['new', 'existing'])('gets its policy only under the lock (%s bucket)', async (state) => {
    if (state === 'new') objects = undefined;
    const artifactStore = createStore();
    await artifactStore.usable;
    await Bun.sleep(5);
    expect(policyWrittenUnder).toEqual([]);
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    await artifactStore.complete();
    expect(policyWrittenUnder).toEqual([globalStateManager.invocationId]);
  });

  test('is accelerated before the lock, and the policy and the cleanup wait for that request', async () => {
    objects = undefined;
    const answer = Promise.withResolvers<void>();
    const enabled = spyOn(awsSdkManager.s3, 'enableTransferAcceleration').mockImplementation(
      (async () => answer.promise) as never
    );
    spies.push(enabled);
    const artifactStore = createStore({ accelerated: true });
    await artifactStore.usable;
    expect(lockHolder()).toBeUndefined();
    expect(enabled).toHaveBeenCalledTimes(1);
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    const completed = artifactStore.complete();
    const cleanedUp = cleanUp();
    await Bun.sleep(10);
    expect(policyWrittenUnder).toEqual([]);
    expect(objects).toBeDefined();
    answer.resolve();
    await completed;
    expect(policyWrittenUnder).toEqual([globalStateManager.invocationId]);
    await cleanedUp;
    expect(objects).toBeUndefined();
  });

  test('is deleted also when AWS refused the repository before it was created', async () => {
    objects = undefined;
    repositoryExists = false;
    repositoryRefused = true;
    beforeCreateBucket = () => Bun.sleep(20);
    const failure = await createStore().usable.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    await cleanUp();
    expect(objects).toBeUndefined();
  });

  test('leaves a repository that is named when AWS refused the bucket', async () => {
    objects = undefined;
    bucketRefused = true;
    await createStore().usable.catch(() => {});
    await cleanUp();
    expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('image repository repository may remain'));
  });
});

describe('an upload that S3 answered with NoSuchBucket is not sent again', () => {
  const template = 'cf-template/v000001.yml';
  /** The first attempt fails. `meanwhile` runs before the second one. */
  const upload = async (meanwhile: () => Promise<void>) => {
    let attempt = 0;
    spies.push(
      spyOn(configManager, 'deploymentConfig', 'get').mockReturnValue({} as never),
      spyOn(awsSdkManager.s3, 'waitForBucketExists').mockImplementation((async () => meanwhile()) as never),
      spyOn(awsSdkManager.s3, 'uploadFile').mockImplementation(async ({ s3Key, beforeRequest: check }) => {
        await check?.();
        attempt += 1;
        if (attempt === 1) throw s3Error('NoSuchBucket', 404);
        put(s3Key, 'code of this deploy');
        return { $metadata: {} };
      })
    );
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    return manager
      .uploadToDeploymentBucket({
        artifactPath: 'template.yml',
        s3Key: template,
        artifactName: 'cf-template',
        contentType: 'text/yaml'
      })
      .then(
        () => 'uploaded',
        (error: Error) => error.message
      );
  };

  test('over the template of the deploy that took over', async () => {
    const outcome = await upload(async () => {
      setSystemTime(Date.now() + 125_000);
      expect(await otherDeploy()).toBeDefined();
      put(template, 'code of the other deploy');
    });
    expect(outcome).toContain('lock');
    expect(objects!.get(template)?.body).toBe('code of the other deploy');
  });

  test('after Ctrl+C', async () => {
    const outcome = await upload(async () => {
      applicationManager.isInterrupted = true;
    });
    expect(outcome).toContain('interrupted');
    expect(objects!.has(template)).toBe(false);
  });

  test('but is sent again otherwise', async () => {
    expect(await upload(async () => {})).toBe('uploaded');
    expect(objects!.get(template)?.body).toBe('code of this deploy');
  });
});

test('a session that released its lock goes on writing', async () => {
  const lock = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  await lock.release();
  setSystemTime(Date.now() + 125_000);
  const write = mock(async () => {});
  await manager.startWrite(write);
  expect(write).toHaveBeenCalledTimes(1);
});

test('a deploy that was frozen for longer than its lock lasts writes nothing over the uploads of the next one', async () => {
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  const write = mock(async () => {});
  await manager.startWrite(write);
  expect(write).toHaveBeenCalledTimes(1);
  setSystemTime(Date.now() + 125_000);
  expect(await otherDeploy()).toBeDefined();
  const failure = await manager.startWrite(write).catch((error: Error) => error.message);
  expect(failure).toContain('lock');
  expect(write).toHaveBeenCalledTimes(1);
});

test('a new dev stack has its bucket as a resource only when CloudFormation creates it with a role of its own', () => {
  const command = spyOn(globalStateManager, 'command', 'get').mockReturnValue('dev');
  const deploymentConfig = spyOn(configManager, 'deploymentConfig', 'get').mockReturnValue({} as never);
  spies.push(command, deploymentConfig);
  expect(manager.artifactStoreIsStackResource).toBe(false);
  deploymentConfig.mockReturnValue({ cloudformationRoleArn: 'arn:aws:iam::1:role/cfn' } as never);
  expect(manager.artifactStoreIsStackResource).toBe(true);
  command.mockReturnValue('deploy');
  expect(manager.artifactStoreIsStackResource).toBe(false);
});

test('after Ctrl+C an upload that was sent lands before the cleanup deletes the bucket, and no other starts', async () => {
  await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
  const answer = Promise.withResolvers<void>();
  void manager.startWrite(async () => {
    await answer.promise;
    put('api/v000002-bbbb.zip', 'code');
  });
  await Bun.sleep(0);
  applicationManager.isInterrupted = true;
  const laterWrite = mock(async () => {});
  void manager.startWrite(laterWrite);
  void manager.uploadAllArtifacts({ includeTemplates: true, uploads: new Map() });
  repositoryExists = false;
  const cleanedUp = cleanUp({ interrupted: true });
  await Bun.sleep(10);
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  answer.resolve();
  await cleanedUp;
  expect(objects).toBeUndefined();
  expect(laterWrite).not.toHaveBeenCalled();
  expect(repositoryExists).toBe(false);
});

test('leaves neither the bucket nor its lock when Ctrl+C comes while a first deploy takes the lock', async () => {
  const written = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  spies.push(
    spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementationOnce(async ({ body }) => {
      const etag = put(STACK_LOCK_S3_KEY, body as string);
      written.resolve();
      await answer.promise;
      return etag;
    })
  );
  void lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy', bucketIsNew: true });
  await written.promise;
  applicationManager.isInterrupted = true;
  const cleanedUp = cleanUp({ interrupted: true });
  await Bun.sleep(10);
  expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
  answer.resolve();
  await cleanedUp;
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
    beforeRequest = undefined;
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    requests = 0;
  };
  test('while this one runs', async () => {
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
        other = await otherDeploy();
        if (!other) return;
        // What it does under its lock, before it uploads anything.
        repositoryExists = true;
        put('api/v000001-bbbb.zip', 'code of the other deploy');
      };
      await cleanUp();
      if (!other) continue;
      took.push(moment);
      expect(lockHolder(), `the lock taken before request ${moment}`).toBe('other-deploy');
      expect(objects!.has('api/v000001-bbbb.zip'), `the upload after a lock taken before request ${moment}`).toBe(true);
      expect(repositoryExists, `the repository after a lock taken before request ${moment}`).toBe(true);
    }
    // S3 deletes a bucket only when it is empty, so the lock object has to go just before it.
    expect(took).toHaveLength(1);
  });
});

describe('a process that freezes for longer than the lock lasts deletes nothing of the deploy that took over', () => {
  const otherCode = 'code of the other deploy';

  /**
   * Runs `operation` once per request it makes. After the answer to that request the process freezes, and the other
   * operation takes over the stage: it creates what is missing and stores its files under the same names.
   */
  const freezeAtEveryMoment = async (seed: () => Promise<void>, operation: () => Promise<unknown>) => {
    const start = async () => {
      setSystemTime();
      lockModule.abandonHeldStackLock();
      applicationManager.finalCleanUpHooks.length = 0;
      beforeRequest = undefined;
      afterRequest = async () => {};
      objects = new Map();
      repositoryExists = true;
      await seed();
      requests = 0;
    };
    await start();
    await operation();
    const total = requests;
    expect(total).toBeGreaterThan(4);
    for (let moment = 1; moment <= total; moment++) {
      await start();
      let tookOver = false;
      afterRequest = async (request) => {
        if (request !== moment) return;
        // Requests that were checked just now go out first: nothing guards the moment between a check and its request.
        await new Promise((resolve) => setImmediate(resolve));
        setSystemTime(Date.now() + STACK_LOCK_LEASE_MS + 1000);
        objects ??= new Map();
        repositoryExists = true;
        tookOver = !!(await otherDeploy());
        put('api/v000001-aaaa.zip', otherCode);
        userObjects.set('report.pdf', otherCode);
      };
      await operation().catch(() => {});
      expect(tookOver, `the takeover after request ${moment}`).toBe(true);
      expect(lockHolder(), `the lock after a freeze after request ${moment}`).toBe('other-deploy');
      expect(objects?.get('api/v000001-aaaa.zip')?.body, `the code after a freeze after request ${moment}`).toBe(
        otherCode
      );
      expect(userObjects.get('report.pdf'), `the user's file after a freeze after request ${moment}`).toBe(otherCode);
      expect(repositoryExists, `the repository after a freeze after request ${moment}`).toBe(true);
    }
  };

  test('in the cleanup after a failed first deploy', async () => {
    await freezeAtEveryMoment(async () => {
      put('api/v000001-aaaa.zip', 'code');
      await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    }, cleanUp);
  });

  describe('in a stack delete', () => {
    const messages: string[] = [];
    const stackDelete = async ({ withLock = true } = {}) => {
      const { executeDeleteOperation } = await import('../../commands/delete');
      const deletedStack = { StackId: 'deleted', StackStatus: 'UPDATE_COMPLETE' } as StackDetails;
      let warning = '';
      await executeDeleteOperation({
        awsAccountId: '123456789012',
        config: { config: null, hooks: [] } as never,
        deployedTemplate: undefined,
        deploymentArtifacts: manager,
        edgeFunctions: { functionExists: async () => false },
        finishInBackground: true,
        holdLock: async () =>
          withLock ? lockModule.holdStackLock({ bucketName: 'bucket', operation: 'delete' }) : undefined,
        lifecycle: { registerHooks: async () => {}, processHooks: async () => {} } as never,
        notification: { sendDeploymentNotification: async () => {} } as never,
        progress: { setPhase: () => {} } as never,
        region: 'eu-west-1',
        stack: {
          deleteStack: async ({ beforeDelete, beforeDeleteRequest, onDeleteRequested }) => {
            await beforeDelete();
            await beforeDeleteRequest();
            await onDeleteRequested();
            return undefined;
          },
          ensureStackNotReplaced: async () => {},
          existingStackDetails: deletedStack,
          existingStackResources: stackManager.existingStackResources
        },
        stackName: 'shop-dev',
        tui: {
          warn: (message: string) => {
            warning = message;
          },
          info: () => {},
          setPendingCompletion: () => {}
        } as never
      }).catch((error: Error) => messages.push(error.message));
      if (warning) messages.push(warning);
    };
    const seedStack = async () => {
      messages.length = 0;
      operationProgress.setSilentMode(true);
      put('api/v000001-aaaa.zip', 'code');
      userObjects = new Map([['report.pdf', 'old']]);
      manager.previousImages = [{ name: 'api', version: 'v000001', digest: '', tag: 'api', dockerDigest: 'sha256:a' }];
      stackManager.existingStackResources = [
        { ResourceType: 'AWS::S3::Bucket', LogicalResourceId: 'Files', PhysicalResourceId: 'user-bucket' }
      ] as EnrichedStackResourceInfo[];
    };

    test('and says what it left', async () => {
      const all: string[] = [];
      await freezeAtEveryMoment(seedStack, async () => {
        await stackDelete();
        all.push(...messages);
      });
      expect(all.join('\n')).toContain('the rest stay: user-bucket');
      expect(all.join('\n')).toContain('what is still in the deployment bucket bucket');
    });

    test('and stops instead of confirming forever when every answer takes a minute', async () => {
      await seedStack();
      afterRequest = async () => {
        setSystemTime(Date.now() + 61_000);
      };
      await stackDelete();
      expect(messages.join('\n')).toContain('the rest stay: user-bucket');
      expect(userObjects.has('report.pdf')).toBe(true);
    });

    test('and deletes no object after Ctrl+C, also while it still holds the lock', async () => {
      await seedStack();
      const lock = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'delete' });
      applicationManager.isInterrupted = true;
      void manager.deleteAllArtifacts({ lock });
      void manager.deleteAllObjects({ lock });
      await Bun.sleep(20);
      expect(lock.isHeld()).toBe(true);
      expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
      expect(userObjects.has('report.pdf')).toBe(true);
    });

    test('and leaves a deployment bucket that did not exist when the delete started', async () => {
      await seedStack();
      // The stack's images are its own; the repository and the bucket belong to a deploy that has no lock yet.
      await stackDelete({ withLock: false });
      expect(messages).toEqual([]);
      expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('repository may remain'));
      expect(objects!.has('api/v000001-aaaa.zip')).toBe(true);
      expect(repositoryExists).toBe(true);
    });
  });
});

describe('the cleanup after a full deploy that CloudFormation rolled back', () => {
  /** The deploy of version 2 fails. `duringUpdate` runs while CloudFormation works. */
  const deployAndRollBack = async (duringUpdate: () => Promise<void>) => {
    Object.defineProperty(stackManager, 'nextVersion', { configurable: true, value: 'v000002' });
    const failure = new ExpectedError('STACK', 'The update failed.');
    const s3Key = 'api/v000002-aaaa.zip';
    put(s3Key, 'code');
    manager.previousObjects = [{ name: 'api', version: 'v000002', digest: 'aaaa', type: 'user-lambda', s3Key }];
    manager.successfullyUploadedImages = [{ name: 'web', tag: 'web--aaaa--v000002' }];
    try {
      const lock = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
      const deploy = performFullDeploy({
        deploymentArtifacts: manager,
        lock,
        stack: {
          rollsBackOnFailure: true,
          getTemplateBeforeReplacing: () => undefined,
          getTemplateBeforeBoundary: () => undefined,
          stackActionType: 'update',
          createStack: async () => ({}),
          deployStack: async () => {
            await duringUpdate();
            throw failure;
          }
        },
        tui: tuiManager
      });
      await expect(deploy).rejects.toBe(failure);
    } finally {
      Reflect.deleteProperty(stackManager, 'nextVersion');
      manager.previousObjects = [];
      manager.successfullyUploadedImages = [];
    }
  };

  test('deletes the files and images of the failed version', async () => {
    await deployAndRollBack(async () => {});
    expect([...objects!.keys()]).toEqual(['api/v000001-aaaa.zip', STACK_LOCK_S3_KEY]);
    expect(deletedImageTags).toEqual(['web--aaaa--v000002']);
    expect(tuiManager.warn).not.toHaveBeenCalled();
  });

  test('keeps them when another deploy took the stack over, which can use the same ones', async () => {
    await deployAndRollBack(async () => {
      setSystemTime(Date.now() + STACK_LOCK_LEASE_MS + 1000);
      expect(await otherDeploy()).toBeDefined();
    });
    expect(objects!.has('api/v000002-aaaa.zip')).toBe(true);
    expect(deletedImageTags).toEqual([]);
    expect(lockHolder()).toBe('other-deploy');
    expect(tuiManager.warn).toHaveBeenCalledWith(expect.stringContaining('were not cleaned up'));
  });
});
