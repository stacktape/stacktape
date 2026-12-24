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
import { createArtifactStoreOfNewStack, uploadAndDeployStack } from './dev-stack-deployer';

const OTHER = 'other-first-start';
const artifactStore = { usable: Promise.resolve(), completed: Promise.resolve() };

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

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.targetStack = { ...globalStateManager.targetStack, stackName: 'app-dev' };
  globalStateManager.invocationId = 'this-first-start';
  deploymentArtifactManager.deploymentBucketName = 'deployment-bucket';
  stackManager.existingStackDetails = undefined;
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  delete process.env.STP_STACK_LOCK_HOLDERS;
  lock = undefined;
  stack = undefined;
  calls = [];
  spies.push(
    // The lock reads AWS's clock over HTTPS; these tests use the local one.
    spyOn(time, 'getAwsSynchronizedTime').mockImplementation(async () => new Date()),
    spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementation(async ({ body, condition }) => {
      if ('ifNoneMatch' in condition) return lock ? undefined : writeLock(body as string);
      return lock?.etag === condition.ifMatch ? writeLock(body as string) : undefined;
    }),
    spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementation(async () => {
      if (!lock) return undefined;
      const { renewedAtMs } = JSON.parse(lock.body) as { renewedAtMs?: number };
      return { ...lock, lastModifiedMs: renewedAtMs ?? Date.now(), serverNowMs: Date.now() };
    }),
    spyOn(awsSdkManager.s3, 'bucketExists').mockImplementation(async () => true),
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => stack as StackDetails),
    spyOn(deploymentArtifactManager, 'createArtifactStore').mockImplementation(() => artifactStore),
    spyOn(deploymentArtifactManager, 'deleteArtifactStore').mockImplementation(async () => {
      record('delete bucket and repository');
    }),
    spyOn(deploymentArtifactManager, 'deleteArtifactsRollbackedDeploy').mockImplementation(async () => {
      record('delete uploads');
    }),
    spyOn(deploymentArtifactManager, 'uploadAllArtifacts').mockImplementation(async () => {
      record('upload');
    }),
    spyOn(stackManager, 'createStack').mockImplementation(async () => {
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
  globalStateManager.invocationId = invocationId;
  delete process.env.STP_STACK_LOCK_HOLDERS;
});

/** What the command does when it fails: its cleanup hooks. */
const failCommand = () =>
  Promise.all(
    applicationManager.cleanUpHooks.map((hook) =>
      hook({ success: false, interrupted: false, err: new Error('Build failed') })
    )
  );

describe('the first start of a dev stack', () => {
  test('uploads and creates the stack under the stack lock, and frees it for the rest of the session', async () => {
    await uploadAndDeployStack(artifactStore);
    expect(calls).toEqual(['upload (lock: this-first-start)', 'create stack (lock: this-first-start)']);
    expect(lockHolder()).toBeUndefined();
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
    const error = await uploadAndDeployStack(artifactStore).catch((err: unknown) => err);
    expect((error as Error).message).toContain('Another operation created stack app-dev while this dev start');
    await failCommand();
    expect(calls).toEqual([]);
  });

  test('keeps the bucket and repository when its build fails while another first start holds the lock', async () => {
    holdByOther();
    createArtifactStoreOfNewStack();
    await failCommand();
    expect(calls).toEqual([]);
    expect(lockHolder()).toBe(OTHER);
  });

  test('deletes them when its build fails and nobody holds the lock, or only a killed command did', async () => {
    createArtifactStoreOfNewStack();
    await failCommand();
    expect(calls).toEqual(['delete bucket and repository (lock: free)']);
    holdByOther(Date.now() - STACK_LOCK_LEASE_MS - 1000);
    await failCommand();
    expect(calls).toHaveLength(2);
  });

  test('frees its own lock before it deletes the bucket of a stack that could not be created', async () => {
    spies.push(
      spyOn(stackManager, 'createStack').mockImplementation(async () => {
        throw new Error('Resource creation failed');
      })
    );
    createArtifactStoreOfNewStack();
    expect(await uploadAndDeployStack(artifactStore).catch((err: Error) => err.message)).toBe(
      'Resource creation failed'
    );
    await failCommand();
    expect(calls.at(-1)).toBe('delete bucket and repository (lock: free)');
  });
});
