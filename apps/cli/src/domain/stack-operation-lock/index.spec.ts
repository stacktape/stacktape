import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { S3Client } from '@aws-sdk/client-s3';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { ExpectedError } from '@utils/errors';
import { STACK_LOCK_LEASE_MS } from './lock';

// The lock reads AWS's clock over HTTPS; these tests use the local one.
mock.module('@utils/time', () => ({ getAwsSynchronizedTime: async () => new Date() }));

let lockModule: typeof import('./index');
beforeAll(async () => {
  lockModule = await import('./index');
});

/** The lock object in an in-memory deployment bucket. */
let object: { etag: string; body: string } | undefined;
let revision = 0;
const write = (body: string) => {
  revision += 1;
  object = { etag: `etag-${revision}`, body };
  return object.etag;
};
const spies: { mockRestore: () => void }[] = [];

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  object = undefined;
  applicationManager.cleanUpHooks.length = 0;
  applicationManager.finalCleanUpHooks.length = 0;
  delete process.env.STP_STACK_LOCK_HOLDERS;
  spies.push(
    spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementation(async ({ body, condition }) => {
      if ('ifNoneMatch' in condition) return object ? undefined : write(body);
      return object?.etag === condition.ifMatch ? write(body) : undefined;
    }),
    // With the times S3 reports: the lock decides from them whether a lease has ended. A lock that a test wrote with a
    // `renewedAtMs` in the past counts as last written then.
    spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementation(async () => {
      if (!object) return undefined;
      const { renewedAtMs } = JSON.parse(object.body) as { renewedAtMs?: number };
      return { ...object, lastModifiedMs: renewedAtMs ?? Date.now(), serverNowMs: Date.now() };
    })
  );
});
afterEach(() => {
  lockModule.abandonHeldStackLock();
  applicationManager.isInterrupted = false;
  spies.splice(0).forEach((spy) => spy.mockRestore());
  delete process.env.STP_STACK_LOCK_HOLDERS;
});

const holder = (invocationId: string, renewedAtMs: number) =>
  JSON.stringify({ invocationId, operation: 'deploy', renewedAtMs, startedAtMs: renewedAtMs });

/** What the command does when it ends: ordinary cleanup hooks first, then the final ones in order. */
const exitCommand = async (success: boolean) => {
  await Promise.all(applicationManager.cleanUpHooks.map((hook) => hook({ success, interrupted: false })));
  for (const hook of applicationManager.finalCleanUpHooks) await hook();
};

describe('the stack lock of a command', () => {
  test('a command started from a hook of the operation holding the lock fails instead of waiting for its parent', async () => {
    write(holder('parent-deploy', Date.now()));
    // A deploy of this stack ran a hook that deployed another stack, whose hook runs this command.
    process.env.STP_STACK_LOCK_HOLDERS = 'parent-deploy,other-stack-deploy';
    const failure = await lockModule
      .holdStackLock({ bucketName: 'bucket', operation: 'rollback', onWaiting: () => {} })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ExpectedError);
    expect((failure as Error).message).toContain('runs from a hook of the deploy that holds this stack');
    expect(JSON.parse(object!.body).invocationId).toBe('parent-deploy');
  });

  test('says who holds the lock of another machine, and records who holds its own', async () => {
    globalStateManager.systemId = 'this-machine';
    write(
      JSON.stringify({
        invocationId: 'colleague-deploy',
        operation: 'deploy',
        renewedAtMs: Date.now(),
        heldBy: 'jane@laptop',
        installId: 'other-machine'
      })
    );
    // The colleague's deploy finishes while this one waits.
    const released = setTimeout(() => write(JSON.stringify({ released: true, releasedAtMs: Date.now() })), 100);
    const messages: string[] = [];
    await lockModule.holdStackLock({
      bucketName: 'bucket',
      operation: 'deploy',
      onWaiting: (message) => messages.push(message)
    });
    clearTimeout(released);
    expect(messages[0]).toContain(
      'Waiting for another deploy of this stack to finish (by jane@laptop, invocation colleague-deploy'
    );
    expect(lockModule.waitedForStackLockOfAnotherMachine()).toBe(true);
    expect(JSON.parse(object!.body)).toMatchObject({ installId: 'this-machine', heldBy: expect.stringContaining('@') });
  }, 15_000);

  test.each([true, false])(
    'Ctrl+C while the command takes the lock starts no further step and leaves no lock (released at exit: %p)',
    async (releaseOnExit) => {
      const written = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      spies.push(
        spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementationOnce(async ({ body }) => {
          const etag = write(body as string);
          written.resolve();
          await answer.promise;
          return etag;
        })
      );
      const nextStep = mock(() => {});
      void lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy', releaseOnExit }).then(nextStep);
      await written.promise;
      applicationManager.isInterrupted = true;
      const ended = exitCommand(false);
      answer.resolve();
      await ended;
      await Bun.sleep(10);
      expect(JSON.parse(object!.body)).toHaveProperty('releasedAtMs');
      expect(nextStep).not.toHaveBeenCalled();
    }
  );

  describe('of a stack that another delete is deleting', () => {
    let status: string;
    let readStatus: () => Promise<void>;
    /** Every write to the lock object that S3 accepted. */
    const writes = () => revision;
    beforeEach(() => {
      status = 'UPDATE_COMPLETE';
      readStatus = async () => {};
      revision = 0;
      globalStateManager.targetStack = {
        ...globalStateManager.targetStack,
        stackName: 'shop-dev',
        globallyUniqueStackHash: 'hash'
      };
      spies.push(
        spyOn(awsSdkManager.s3, 'bucketExists').mockResolvedValue(true),
        spyOn(awsSdkManager.s3, 'deleteObjectIfUnchanged').mockImplementation(async ({ etag }) => {
          if (object?.etag !== etag) return false;
          object = undefined;
          return true;
        }),
        spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation((async () => {
          await readStatus();
          return { StackId: 'stack', StackStatus: status };
        }) as never)
      );
    });

    test('is not written again when the lock disappeared while a delete tried to take it', async () => {
      write(holder('running-delete', Date.now()));
      revision = 0;
      spies.push(
        spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementationOnce(async () => {
          // The running delete: CloudFormation has the request, and the lock goes before this delete reads it.
          status = 'DELETE_IN_PROGRESS';
          object = undefined;
          return undefined;
        })
      );
      await lockModule.takeStackLockAtStart('delete')(() => {});
      expect(writes()).toBe(0);
      expect(object).toBeUndefined();
    });

    test('is not written after Ctrl+C came while a delete read the status of the stack', async () => {
      const reading = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      readStatus = async () => {
        reading.resolve();
        await answer.promise;
      };
      void lockModule.takeStackLockAtStart('delete')(() => {});
      await reading.promise;
      applicationManager.isInterrupted = true;
      await exitCommand(false);
      answer.resolve();
      await Bun.sleep(10);
      expect(writes()).toBe(0);
      expect(object).toBeUndefined();
    });

    test('leaves no object when a delete ends before it saw that the stack is going away', async () => {
      await lockModule.takeStackLockAtStart('delete')(() => {});
      expect(object).toBeDefined();
      status = 'DELETE_IN_PROGRESS';
      await exitCommand(false);
      expect(object).toBeUndefined();
    });

    // The record keeps the holder's number, which the next holder must exceed.
    test('leaves the release record when the stack stays, and always for a deploy', async () => {
      await lockModule.takeStackLockAtStart('delete')(() => {});
      await exitCommand(false);
      expect(JSON.parse(object!.body)).toMatchObject({ released: true, fence: 1 });
      lockModule.abandonHeldStackLock();
      applicationManager.finalCleanUpHooks.length = 0;
      await lockModule.takeStackLockAtStart('deploy')(() => {});
      status = 'DELETE_IN_PROGRESS';
      await exitCommand(false);
      expect(JSON.parse(object!.body)).toMatchObject({ released: true, fence: 2 });
    });
  });

  describe('while S3 does not know the bucket', () => {
    /** Answers `missing` writes with "NoSuchBucket" and accepts the ones after them. Returns how many were sent. */
    const s3WithoutBucketFor = (missing: number) => {
      mock.restore();
      const sent = { requests: 0, writes: 0 };
      spies.push(
        spyOn(S3Client.prototype, 'send').mockImplementation(async (command: { constructor: { name: string } }) => {
          sent.requests += 1;
          if (command.constructor.name === 'PutObjectCommand') sent.writes += 1;
          if (sent.writes > missing) return { ETag: 'etag-1' };
          throw Object.assign(new Error('The specified bucket does not exist'), {
            name: 'NoSuchBucket',
            $metadata: { httpStatusCode: 404 }
          });
        })
      );
      return sent;
    };

    test('a first deploy, which has just created it, tries again', async () => {
      const sent = s3WithoutBucketFor(2);
      const lock = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy', bucketIsNew: true });
      expect(lock.isHeld()).toBe(true);
      expect(sent.writes).toBe(3);
    });

    test('any other command fails at once, because the stack was deleted', async () => {
      const sent = s3WithoutBucketFor(Number.POSITIVE_INFINITY);
      const failure = lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
      await expect(failure).rejects.toThrow('The specified bucket does not exist');
      // A missing bucket is not a lost race, so nothing reads who won it.
      expect(sent).toEqual({ requests: 1, writes: 1 });
    });
  });

  test('tells the commands it starts which invocation holds the lock', async () => {
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    expect(process.env.STP_STACK_LOCK_HOLDERS).toBe(globalStateManager.invocationId);
  });

  test('passes on the lock holders among its ancestors as well', async () => {
    process.env.STP_STACK_LOCK_HOLDERS = 'grandparent';
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    expect(process.env.STP_STACK_LOCK_HOLDERS).toBe(`grandparent,${globalStateManager.invocationId}`);
  });

  test('a command that took over a stopped operation and failed leaves the lock to expire, for the next one to repair', async () => {
    write(holder('killed', Date.now() - STACK_LOCK_LEASE_MS - 1000));
    const lock = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    expect(lock.tookOverFrom?.invocationId).toBe('killed');
    await exitCommand(false);
    expect(JSON.parse(object!.body).invocationId).toBe(globalStateManager.invocationId);
  });

  test('a command that took over a stopped operation and succeeded releases the lock', async () => {
    write(holder('killed', Date.now() - STACK_LOCK_LEASE_MS - 1000));
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    await exitCommand(true);
    expect(JSON.parse(object!.body)).toMatchObject({ released: true });
  });

  test('a failed command that took a free lock releases it', async () => {
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    await exitCommand(false);
    expect(JSON.parse(object!.body)).toMatchObject({ released: true });
  });

  test('a step that settles at exit keeps the shared lock until then', async () => {
    await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    const codeSwap = await lockModule.holdStackLock({
      bucketName: 'bucket',
      operation: 'deploy',
      releaseOnExit: false
    });
    const deployStep = await lockModule.holdStackLock({ bucketName: 'bucket', operation: 'deploy' });
    await deployStep.release();
    await codeSwap.release();
    expect(JSON.parse(object!.body).invocationId).toBe(globalStateManager.invocationId);
    await exitCommand(true);
    expect(JSON.parse(object!.body)).toMatchObject({ released: true });
  });
});
