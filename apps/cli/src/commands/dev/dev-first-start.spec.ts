import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import type { StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { abandonHeldStackLock } from '@domain-services/stack-operation-lock';
import { STACK_LOCK_LEASE_MS } from '@domain-services/stack-operation-lock/lock';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import * as time from '@utils/time';
import { createArtifactStoreOfNewStack, deployDevStack, uploadAndDeployStack } from './dev-stack-deployer';

const OTHER = 'other-first-start';
const artifactStore = {
  usable: Promise.resolve(),
  complete: async () => {
    completedUnder = lockHolder();
  }
};

let completedUnder: string | undefined;
let bucketExists: boolean;
/** The lock object in the deployment bucket that both first starts use. */
let lock: { etag: string; body: string } | undefined;
let revision = 0;
const writeLock = (body: object | string) => {
  revision += 1;
  lock = { etag: `etag-${revision}`, body: typeof body === 'string' ? body : JSON.stringify(body) };
  return lock.etag;
};
const lockHolder = () => lock && (JSON.parse(lock.body) as { invocationId?: string }).invocationId;
const holdByOther = (renewedAtMs = Date.now()) =>
  writeLock({ invocationId: OTHER, operation: 'deploy', renewedAtMs, startedAtMs: renewedAtMs });

let stack: StackDetails | undefined;
/** What this first start did in AWS, each with the holder of the lock at that moment. */
let calls: string[];
const record = (name: string) => calls.push(`${name} (lock: ${lockHolder() ?? 'free'})`);
const spies: { mockRestore: () => void }[] = [];
const { invocationId } = globalStateManager;
const deleted = (holder = 'this-first-start') => [
  `delete uploads of the stage (lock: ${holder})`,
  `delete repository (lock: ${holder})`,
  'delete bucket (lock: free)'
];

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.targetStack = { ...globalStateManager.targetStack, stackName: 'app-dev' };
  globalStateManager.invocationId = 'this-first-start';
  deploymentArtifactManager.deploymentBucketName = 'deployment-bucket';
  deploymentArtifactManager.repositoryName = 'repository';
  stackManager.existingStackDetails = undefined;
  stackManager.stackCreationRequested = false;
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  applicationManager.isInterrupted = false;
  delete process.env.STP_STACK_LOCK_HOLDERS;
  bucketExists = true;
  lock = undefined;
  stack = undefined;
  calls = [];
  spies.push(
    // The lock reads AWS's clock over HTTPS; these tests use the local one.
    spyOn(time, 'getAwsSynchronizedTime').mockImplementation(async () => new Date()),
    spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementation(async ({ body, condition }) => {
      if (!bucketExists) throw new Error('NoSuchBucket');
      if ('ifNoneMatch' in condition) return lock ? undefined : writeLock(body as string);
      return lock?.etag === condition.ifMatch ? writeLock(body as string) : undefined;
    }),
    spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementation(async () => {
      if (!lock) return undefined;
      const { renewedAtMs } = JSON.parse(lock.body) as { renewedAtMs?: number };
      return { ...lock, lastModifiedMs: renewedAtMs ?? Date.now(), serverNowMs: Date.now() };
    }),
    spyOn(awsSdkManager.s3, 'bucketExists').mockImplementation(async () => bucketExists),
    spyOn(awsSdkManager.s3, 'listObjectVersions').mockImplementation(async () =>
      calls.some((call) => call.startsWith('delete uploads of the stage')) ? [] : [{ Key: 'api/v000001-aaaa.zip' }]
    ),
    spyOn(awsSdkManager.s3, 'deleteObjects').mockImplementation(async () => {
      record('delete uploads of the stage');
    }),
    spyOn(awsSdkManager.s3, 'deleteObjectIfUnchanged').mockImplementation(async ({ etag }) => {
      if (lock?.etag !== etag) return false;
      lock = undefined;
      return true;
    }),
    spyOn(awsSdkManager.s3, 'deleteEmptyBucket').mockImplementation(async () => {
      record('delete bucket');
      bucketExists = false;
      return true;
    }),
    spyOn(awsSdkManager.ecr, 'deleteRepository').mockImplementation(async () => {
      record('delete repository');
    }),
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => stack as StackDetails),
    spyOn(deploymentArtifactManager, 'createArtifactStore').mockImplementation(() => artifactStore),
    spyOn(deploymentArtifactManager, 'deleteArtifactsRollbackedDeploy').mockImplementation(async () => {}),
    spyOn(deploymentArtifactManager, 'uploadAllArtifacts').mockImplementation(async () => {
      record('upload');
    }),
    spyOn(stackManager, 'createStack').mockImplementation(async () => {
      // As the real one, which never submits anything after Ctrl+C.
      if (applicationManager.isInterrupted) await new Promise<never>(() => {});
      record('create stack');
      return { warningMessages: [] } as Awaited<ReturnType<typeof stackManager.createStack>>;
    })
  );
});
afterEach(() => {
  abandonHeldStackLock();
  spies.splice(0).forEach((spy) => spy.mockRestore());
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  applicationManager.isInterrupted = false;
  globalStateManager.invocationId = invocationId;
  delete process.env.STP_STACK_LOCK_HOLDERS;
});

/** What the command does when it ends without success: its cleanup hooks. */
const endCommand = async ({ interrupted = false } = {}) => {
  const err = interrupted ? undefined : new Error('Build failed');
  await Promise.all(applicationManager.cleanUpHooks.map((hook) => hook({ success: false, interrupted, err })));
  for (const hook of applicationManager.finalCleanUpHooks) await hook();
};
/** The error that ends the upload and the creation. */
const failedStart = () =>
  uploadAndDeployStack(artifactStore).then(
    () => undefined,
    (error: Error) => error.message
  );
const failCreation = (duringCreation: () => void) =>
  spies.push(
    spyOn(stackManager, 'createStack').mockImplementation(async () => {
      duringCreation();
      calls = [];
      throw new Error('Resource creation failed');
    })
  );

describe('the first start of a dev stack', () => {
  test('uploads and creates the stack under the stack lock, and frees it for the rest of the session', async () => {
    await uploadAndDeployStack(artifactStore);
    expect(calls).toEqual(['upload (lock: this-first-start)', 'create stack (lock: this-first-start)']);
    expect(completedUnder).toBe('this-first-start');
    expect(lockHolder()).toBeUndefined();
  });

  test('lets CloudFormation create the bucket when it uses a role of its own', async () => {
    const created = spyOn(stackManager, 'createResourcesForArtifacts').mockImplementation(async () => {
      record('create resources for artifacts');
    });
    const updated = spyOn(stackManager, 'deployStack').mockImplementation(async () => {
      record('update stack');
      return { warningMessages: [] } as Awaited<ReturnType<typeof stackManager.deployStack>>;
    });
    spies.push(created, updated);
    await uploadAndDeployStack(undefined);
    expect(calls).toEqual([
      'create resources for artifacts (lock: free)',
      'upload (lock: free)',
      'update stack (lock: free)'
    ]);
  });

  test('waits for another first start, then stops without touching what that one uploaded', async () => {
    // The lease ends soon only so that the wait polls again soon; the other start releases the lock before that.
    holdByOther(Date.now() - STACK_LOCK_LEASE_MS + 700);
    spies.push(
      spyOn(tuiManager, 'info').mockImplementation(() => {
        expect(calls).toEqual([]);
        stack = { StackStatus: 'CREATE_COMPLETE', stackOutput: {} } as StackDetails;
        writeLock({ releasedAtMs: Date.now() });
      })
    );
    createArtifactStoreOfNewStack();
    expect(await failedStart()).toContain('Another operation created stack app-dev while this dev start');
    await endCommand();
    expect(calls).toEqual([]);
    expect(bucketExists).toBe(true);
  });

  test('says to run again when another first start failed and deleted the bucket they share', async () => {
    bucketExists = false;
    createArtifactStoreOfNewStack();
    expect(await failedStart()).toContain('failed and deleted the deployment bucket');
    await endCommand();
    expect(calls).toEqual([]);
  });

  test('keeps the bucket and repository when its build fails while another first start holds the lock', async () => {
    holdByOther();
    createArtifactStoreOfNewStack();
    await endCommand();
    expect(calls).toEqual([]);
    expect(lockHolder()).toBe(OTHER);
  });

  test('deletes them when its build fails and nobody holds the lock', async () => {
    createArtifactStoreOfNewStack();
    await endCommand();
    expect(calls).toEqual(deleted());
  });

  test('deletes them when its build fails and only a killed command held the lock', async () => {
    holdByOther(Date.now() - STACK_LOCK_LEASE_MS - 1000);
    createArtifactStoreOfNewStack();
    await endCommand();
    expect(calls).toEqual(deleted());
  });

  test('keeps its lock from a failed creation until it has deleted the bucket and repository', async () => {
    failCreation(() => {});
    createArtifactStoreOfNewStack();
    expect(await failedStart()).toBe('Resource creation failed');
    expect(lockHolder()).toBe('this-first-start');
    await endCommand();
    expect(calls).toEqual(deleted());
  });

  test('deletes nothing when it froze during the creation and another command took the stage over', async () => {
    failCreation(() => holdByOther());
    createArtifactStoreOfNewStack();
    await failedStart();
    // The next renewal, or the cleanup itself, finds the lock taken.
    await endCommand();
    expect(calls).toEqual([]);
    expect(lockHolder()).toBe(OTHER);
  });

  test('deletes them after Ctrl+C, but not once it asked AWS to create the stack', async () => {
    createArtifactStoreOfNewStack();
    stackManager.stackCreationRequested = true;
    await endCommand({ interrupted: true });
    expect(calls).toEqual([]);
    stackManager.stackCreationRequested = false;
    await endCommand({ interrupted: true });
    expect(calls).toEqual(deleted());
  });

  test('creates nothing after Ctrl+C', async () => {
    spies.push(spyOn(deploymentArtifactManager, 'artifactStoreIsStackResource', 'get').mockReturnValue(false));
    applicationManager.isInterrupted = true;
    void deployDevStack({ configFingerprint: 'fingerprint' });
    await Bun.sleep(10);
    expect(deploymentArtifactManager.createArtifactStore).not.toHaveBeenCalled();
    expect(applicationManager.cleanUpHooks).toEqual([]);
  });

  test('leaves neither the bucket nor its lock when Ctrl+C comes before it takes the lock', async () => {
    createArtifactStoreOfNewStack();
    applicationManager.isInterrupted = true;
    // The interrupted command goes on next to its cleanup.
    void uploadAndDeployStack(artifactStore);
    await endCommand({ interrupted: true });
    await Bun.sleep(10);
    expect(calls).toEqual(deleted());
    expect(lock).toBeUndefined();
  });

  test('leaves neither the bucket nor its lock when Ctrl+C comes while it takes the lock', async () => {
    const written = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    spies.push(
      spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementationOnce(async ({ body }) => {
        const etag = writeLock(body as string);
        written.resolve();
        await answer.promise;
        return etag;
      })
    );
    createArtifactStoreOfNewStack();
    void uploadAndDeployStack(artifactStore).catch(() => {});
    await written.promise;
    applicationManager.isInterrupted = true;
    const ended = endCommand({ interrupted: true });
    await Bun.sleep(10);
    expect(calls).toEqual([]);
    answer.resolve();
    await ended;
    expect(calls).toEqual(deleted());
    expect(lock).toBeUndefined();
  });

  test('keeps them when the session ends after the stack was created', async () => {
    createArtifactStoreOfNewStack();
    await uploadAndDeployStack(artifactStore);
    calls = [];
    stackManager.existingStackDetails = { StackStatus: 'CREATE_COMPLETE', stackOutput: {} } as StackDetails;
    await endCommand();
    expect(calls).toEqual([]);
  });
});
