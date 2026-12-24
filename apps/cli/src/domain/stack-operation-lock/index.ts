import { hostname, userInfo } from 'node:os';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { getAwsSynchronizedTime } from '@utils/time';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { ExpectedError } from '@utils/errors';
import {
  acquireStackLock,
  STACK_LOCK_RENEW_INTERVAL_MS,
  STACK_LOCK_S3_KEY,
  StackLockLostError,
  takeoverAfterMs,
  viewStackLock,
  waitForStackLock,
  type HeldStackLock,
  type StackLockedError,
  type StackLockStore
} from './lock';

const s3Store = (bucketName: string, bucketIsNew: boolean): StackLockStore => ({
  create: async (body) => {
    const etag = await awsSdkManager.s3.putObjectConditionally({
      bucketName,
      s3Key: STACK_LOCK_S3_KEY,
      body,
      condition: { ifNoneMatch: '*' },
      bucketIsNew
    });
    return etag === undefined ? 'conflict' : { etag };
  },
  read: () => awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: STACK_LOCK_S3_KEY }),
  replace: async (body, currentEtag) => {
    const etag = await awsSdkManager.s3.putObjectConditionally({
      bucketName,
      s3Key: STACK_LOCK_S3_KEY,
      body,
      condition: { ifMatch: currentEtag }
    });
    return etag === undefined ? 'conflict' : { etag };
  }
});

export type StackLockOperation = 'deploy' | 'rollback' | 'delete' | 'database resize';

let heldLock: HeldStackLock | undefined;
/** Set when a later step, such as a code swap, settles the operation at exit and releases the lock only then. */
let releasedOnlyAtExit = false;

/** Releases the lock this command holds, if any. For a step that needs the bucket empty before the command ends. */
/**
 * Renews the lock this command holds and throws when another operation took it over: a machine that was paused can
 * come back after its lease ended. For code that changes resources under the command's lock. Nothing when no lock is
 * held.
 */
export const confirmHeldStackLock = async () => {
  await heldLock?.confirm();
};

export const releaseHeldStackLock = async () => {
  await heldLock?.release();
};

/** Whether another command holds the stack's lock now. The lock of a killed command stops counting when its lease ends. */
export const isStackLockHeldByAnother = async ({ bucketName }: { bucketName: string }) => {
  if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return false;
  const view = viewStackLock(await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: STACK_LOCK_S3_KEY }));
  return !!view && !view.ended && view.holder.invocationId !== globalStateManager.invocationId;
};

/**
 * Stops using the lock without touching it. For a command that took the lock of a stack that turns out to be going away:
 * it continues as on a new stack, which takes the lock again when it needs it.
 */
export const abandonHeldStackLock = () => {
  heldLock?.detach();
  heldLock = undefined;
  releasedOnlyAtExit = false;
};

/**
 * The invocations that hold a stack's lock among a command's ancestors, comma-separated, for the commands they start. A
 * command that a hook runs on a stack one of its ancestors holds would otherwise wait for that ancestor forever, also
 * through a hook of another stack's deploy in between.
 */
export const STACK_LOCK_HOLDERS_ENV = 'STP_STACK_LOCK_HOLDERS';

let commandSucceeded = false;
let waitedForAnotherMachine = false;

/** This command waited for the lock of an operation that another machine runs. */
export const waitedForStackLockOfAnotherMachine = () => waitedForAnotherMachine;

/** `user@host`, so whoever waits for this operation knows whom to ask. Never sent anywhere but the stack's own bucket. */
const lockHolderName = () => {
  try {
    return `${userInfo().username}@${hostname()}`;
  } catch {
    return hostname();
  }
};

/** A previous holder that released the lock this recently may have changed the stack after the command read it. */
const RECENT_RELEASE_MS = 30_000;

/** Times stay the same while the command waits, so a CI log shows each message once. */
const utcTime = (ms: number) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;

const describeWait = ({ holder }: StackLockedError, nowMs: number) => {
  const operation = holder.operation === 'unknown' ? 'operation' : holder.operation;
  const by = holder.heldBy ? `by ${holder.heldBy}, ` : '';
  // A running holder renews every 30 seconds, so twice that without a renewal means it stopped.
  if (nowMs - holder.renewedAtMs > 2 * STACK_LOCK_RENEW_INTERVAL_MS) {
    return `The ${operation} that holds this stack's lock (${by}invocation ${holder.invocationId}) stopped without releasing it, probably because it was killed. Its lock expires at ${utcTime(holder.renewedAtMs + takeoverAfterMs(holder))}.`;
  }
  const since = holder.startedAtMs === undefined ? '' : `, started at ${utcTime(holder.startedAtMs)}`;
  return `Waiting for another ${operation} of this stack to finish (${by}invocation ${holder.invocationId}${since}).`;
};

/**
 * Takes the stack's lock until the command ends, waiting while another operation holds it. Deploy, rollback and delete
 * take it when they start, before they read the stack, so each plans against what the previous operation left.
 *
 * A code-swap stack's operation settles the swap at exit and releases the lock only then, so it passes
 * `releaseOnExit: false`. Every step after the first shares the lock. Its `release` frees the lock unless such a step
 * asked to keep it until exit.
 */
export const holdStackLock = async ({
  bucketName,
  operation,
  bucketIsNew = false,
  releaseOnExit = true,
  onWaiting
}: {
  bucketName: string;
  operation: StackLockOperation;
  /** This command has just created the bucket, so S3 may not know it yet. */
  bucketIsNew?: boolean;
  releaseOnExit?: boolean;
  /** Also shows why the command waits, such as in a spinner. Each reason is printed once either way. */
  onWaiting?: (message: string) => void;
}): Promise<HeldStackLock & { stackMayHaveChanged: boolean }> => {
  const current = heldLock;
  if (current?.isHeld()) {
    if (!releaseOnExit) releasedOnlyAtExit = true;
    return {
      ...current,
      stackMayHaveChanged: false,
      release: async () => {
        if (!releasedOnlyAtExit) await current.release();
      }
    };
  }
  const clockSkewMs = (await getAwsSynchronizedTime()).getTime() - Date.now();
  const now = () => Date.now() + clockSkewMs;
  const announced = new Set<string>();
  const ancestorHolders = (process.env[STACK_LOCK_HOLDERS_ENV] ?? '').split(',').filter(Boolean);
  const { lock, waited } = await waitForStackLock({
    acquire: () =>
      acquireStackLock({
        store: s3Store(bucketName, bucketIsNew),
        invocationId: globalStateManager.invocationId,
        operation,
        heldBy: lockHolderName(),
        installId: globalStateManager.systemId,
        now,
        onLost: () =>
          tuiManager.warn(
            'Another operation took over this stack, because this one could not renew its lock. Check the result of both.'
          )
      }),
    onWaiting: (busy) => {
      if (ancestorHolders.includes(busy.holder.invocationId)) {
        throw new ExpectedError(
          'STACK',
          `This ${operation} runs from a hook of the ${busy.holder.operation} that holds this stack's lock, so it cannot wait for that ${busy.holder.operation} to finish.`,
          `Run it after the ${busy.holder.operation} finishes, for example as a separate CI step.`
        );
      }
      if (busy.holder.installId && busy.holder.installId !== globalStateManager.systemId) {
        waitedForAnotherMachine = true;
      }
      const message = describeWait(busy, now());
      onWaiting?.(message);
      // Printed as well: only an interactive terminal shows what `onWaiting` puts in a spinner, and a CI log that
      // shows nothing while it waits looks like a hung deploy.
      if (announced.has(message)) return;
      announced.add(message);
      tuiManager.info(message);
    }
  });
  process.env[STACK_LOCK_HOLDERS_ENV] = [...ancestorHolders, globalStateManager.invocationId].join(',');
  if (releaseOnExit) {
    applicationManager.registerCleanUpHook((result) => {
      commandSucceeded = result?.success ?? false;
    });
    // Last at exit: a code swap settles before it, and may leave the lock to expire instead. A command that took the lock
    // over from a stopped operation and then failed leaves it to expire too: the next command takes it over as well and
    // repairs what the stopped one left, such as an interrupted code swap.
    applicationManager.finalCleanUpHooks.push(async () => {
      if (lock.tookOverFrom && lock.tookOverFrom.kind !== 'runtime' && !commandSucceeded) lock.detach();
      else await lock.release();
    });
  }
  releasedOnlyAtExit = !releaseOnExit;
  heldLock = {
    ...lock,
    confirm: async () => {
      try {
        await lock.confirm();
      } catch (error) {
        if (!(error instanceof StackLockLostError)) throw error;
        throw new ExpectedError('STACK', error.message, [
          'This operation stopped here, so it does not overwrite what the other one did. Check the result of the other operation.'
        ]);
      }
    }
  };
  const releasedRecently =
    lock.previousReleaseAtMs !== undefined && now() - lock.previousReleaseAtMs < RECENT_RELEASE_MS;
  return { ...heldLock, stackMayHaveChanged: waited || releasedRecently };
};

/**
 * The first step of a command that holds the lock from its start: deploy, rollback and delete. A stack whose deployment
 * bucket does not exist has nowhere to keep the lock; a deploy that creates the bucket takes the lock before its upload.
 */
export const takeStackLockAtStart = (operation: StackLockOperation) => async (onWaiting: (message: string) => void) => {
  const bucketName = awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash);
  if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return undefined;
  try {
    const { stackMayHaveChanged } = await holdStackLock({ bucketName, operation, onWaiting });
    return { stackMayHaveChanged, abandon: abandonHeldStackLock };
  } catch (error) {
    // A delete that held the lock removed the bucket while this command waited for it. The stack is gone or going:
    // the caller reads CloudFormation again instead of failing on the missing bucket.
    if (await awsSdkManager.s3.bucketExists({ bucketName }).catch(() => true)) throw error;
    return { stackMayHaveChanged: true, abandon: abandonHeldStackLock };
  }
};
