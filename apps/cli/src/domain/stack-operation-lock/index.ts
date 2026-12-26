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
  StackLockedError,
  StackLockLostError,
  takeoverAfterMs,
  waitForStackLock,
  type HeldStackLock,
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

/** The lock of a command. `remove` deletes it with the rest of the bucket, and throws when it is another operation's. */
export type CommandStackLock = HeldStackLock & { remove: () => Promise<void> };

let heldLock: CommandStackLock | undefined;
/** The request with which `holdStackLock` takes the lock, while it runs and after it. */
let acquisition: Promise<HeldStackLock> | undefined;
/** Set when a later step, such as a code swap, settles the operation at exit and releases the lock only then. */
let releasedOnlyAtExit = false;

/**
 * Renews the lock this command holds and throws when another operation took it over: a machine that was paused can
 * come back after its lease ended. For code that changes resources under the command's lock. Nothing when no lock is
 * held.
 */
export const confirmHeldStackLock = async () => {
  await heldLock?.confirm();
};

/** `confirmHeldStackLock`, but without a request while the last renewal is recent. For every write to a shared name. */
export const confirmHeldStackLockIfStale = async () => {
  await heldLock?.confirmIfStale();
};

/** Releases the lock this command holds, if any, before the command ends. */
export const releaseHeldStackLock = async () => {
  await heldLock?.release();
};

/**
 * Stops using the lock without touching it. For a command that took the lock of a stack that turns out to be going away:
 * it continues as on a new stack, which takes the lock again when it needs it.
 */
export const abandonHeldStackLock = () => {
  heldLock?.detach();
  heldLock = undefined;
  acquisition = undefined;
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

const acquireForThisCommand = ({
  bucketName,
  operation,
  bucketIsNew,
  now,
  beforeRetry
}: {
  bucketName: string;
  operation: StackLockOperation;
  bucketIsNew: boolean;
  now: () => number;
  beforeRetry?: () => Promise<void>;
}) =>
  acquireStackLock({
    store: s3Store(bucketName, bucketIsNew),
    invocationId: globalStateManager.invocationId,
    operation,
    heldBy: lockHolderName(),
    installId: globalStateManager.systemId,
    now,
    beforeRetry,
    onLost: () =>
      tuiManager.warn(
        'This operation could not renew its lock on the stack in time, so another operation may have taken it over. Check the result of both.'
      )
  });

const awsClockSkewMs = async () => (await getAwsSynchronizedTime()).getTime() - Date.now();

/** What code needs that deletes by name under the stack's lock. */
export type StackLockGuard = Pick<HeldStackLock, 'confirmIfStale' | 'isHeld'>;

/** Deletes the lock object while it is still this holder's, for deleting the bucket. Throws when it is not. */
const removeStackLock = async (lock: HeldStackLock, bucketName: string) => {
  const etag = await lock.stopRenewing();
  const removed = await awsSdkManager.s3.deleteObjectIfUnchanged({ bucketName, s3Key: STACK_LOCK_S3_KEY, etag });
  lock.detach();
  if (!removed) throw new StackLockLostError('removal-refused');
};

/**
 * Runs `cleanUp` under the stack's lock, for deleting what the lock protects: the lock this command holds, or one it
 * takes now. Returns `locked` without running it when another operation has the lock, because that operation uses what
 * would be deleted, and `lost` when another operation took the lock over and `cleanUp` stopped.
 */
export const cleanUpUnderStackLock = async ({
  bucketName,
  operation,
  cleanUp
}: {
  bucketName: string;
  operation: StackLockOperation;
  /** `remove` deletes the lock itself. */
  cleanUp: (lock: Pick<HeldStackLock, 'confirm' | 'confirmIfStale'> & { remove: () => Promise<void> }) => Promise<void>;
}): Promise<'finished' | 'locked' | 'lost'> => {
  // Ctrl+C can come while the command takes the lock. Without waiting for that request, the cleanup would take the
  // command's own lock for another operation's, or both would use it.
  const commandLock = heldLock ?? (await acquisition?.catch(() => undefined));
  let lock: HeldStackLock | undefined = commandLock?.isHeld() ? commandLock : undefined;
  if (!lock) {
    const clockSkewMs = await awsClockSkewMs();
    try {
      lock = await acquireForThisCommand({
        bucketName,
        operation,
        bucketIsNew: operation === 'deploy',
        now: () => Date.now() + clockSkewMs
      });
    } catch (error) {
      if (error instanceof StackLockedError) return 'locked';
      throw error;
    }
  }
  const held: HeldStackLock = lock;
  let removed = false;
  try {
    await cleanUp({
      confirm: held.confirm,
      confirmIfStale: held.confirmIfStale,
      remove: async () => {
        await removeStackLock(held, bucketName);
        removed = true;
      }
    });
    return 'finished';
  } catch (error) {
    if (removed || held.isHeld()) throw error;
    return 'lost';
  } finally {
    // The lock the command held before stays until the command ends.
    if (held !== commandLock) await held.release();
  }
};

class StackGoingAwayError extends Error {}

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
  onWaiting,
  isStackGoingAway
}: {
  bucketName: string;
  operation: StackLockOperation;
  /** This command has just created the bucket, so S3 may not know it yet. */
  bucketIsNew?: boolean;
  releaseOnExit?: boolean;
  /** Also shows why the command waits, such as in a spinner. Each reason is printed once either way. */
  onWaiting?: (message: string) => void;
  /** When it says yes, no lock is written and this throws `StackGoingAwayError`, and no lock object stays at exit. */
  isStackGoingAway?: () => Promise<boolean>;
}): Promise<CommandStackLock> => {
  const current = heldLock;
  if (current?.isHeld()) {
    if (!releaseOnExit) releasedOnlyAtExit = true;
    return {
      ...current,
      release: async () => {
        if (!releasedOnlyAtExit) await current.release();
      }
    };
  }
  const clockSkewMs = await awsClockSkewMs();
  const now = () => Date.now() + clockSkewMs;
  const announced = new Set<string>();
  const ancestorHolders = (process.env[STACK_LOCK_HOLDERS_ENV] ?? '').split(',').filter(Boolean);
  let taken: Promise<HeldStackLock> | undefined;
  const stopWhenGoingAway = async () => {
    if (await isStackGoingAway?.()) throw new StackGoingAwayError();
  };
  if (releaseOnExit) {
    applicationManager.registerCleanUpHook((result) => {
      commandSucceeded = result?.success ?? false;
    });
    // Last at exit: a code swap settles before it, and may leave the lock to expire instead. A command that took the lock
    // over from a stopped operation and then failed leaves it to expire too: the next command takes it over as well and
    // repairs what the stopped one left, such as an interrupted code swap.
    applicationManager.finalCleanUpHooks.push(async () => {
      // The command can end, such as on Ctrl+C, before the request that takes the lock is answered.
      const lock = await taken?.catch(() => undefined);
      if (!lock) return;
      if (lock.tookOverFrom && lock.tookOverFrom.kind !== 'runtime' && !commandSucceeded) lock.detach();
      // A released lock stays as an object, with which CloudFormation cannot delete an older stack's bucket.
      else if (lock.isHeld() && (await isStackGoingAway?.().catch(() => false))) {
        await removeStackLock(lock, bucketName).catch(() => {});
      } else await lock.release();
    });
  }
  const lock = await waitForStackLock({
    acquire: async () => {
      await stopWhenGoingAway();
      // Last: a lock written after the cleanup at exit would stay.
      await applicationManager.stopIfInterrupted();
      taken = acquireForThisCommand({ bucketName, operation, bucketIsNew, now, beforeRetry: stopWhenGoingAway });
      acquisition = taken;
      return taken;
    },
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
  }).catch(async (error) => {
    if (!bucketIsNew || (await awsSdkManager.s3.bucketExists({ bucketName }).catch(() => true))) throw error;
    throw new ExpectedError(
      'STACK',
      `Another first deploy or dev start of stack ${globalStateManager.targetStack.stackName} failed and deleted the deployment bucket while this one was preparing, so this one stopped.`,
      'Run the command again.'
    );
  });
  process.env[STACK_LOCK_HOLDERS_ENV] = [...ancestorHolders, globalStateManager.invocationId].join(',');
  releasedOnlyAtExit = !releaseOnExit;
  const explained = (check: () => Promise<void>) => async () => {
    try {
      await check();
    } catch (error) {
      if (!(error instanceof StackLockLostError)) throw error;
      throw new ExpectedError('STACK', error.message, [
        'This operation stopped here, so it does not overwrite what the other one did. Check the result of the other operation.'
      ]);
    }
  };
  heldLock = {
    ...lock,
    confirm: explained(lock.confirm),
    confirmIfStale: explained(lock.confirmIfStale),
    release: async () => {
      const wasHeld = lock.isHeld();
      await lock.release();
      // A dev session goes on for hours after it released the lock, and its later writes need none.
      if (wasHeld) heldLock = undefined;
    },
    remove: explained(() => removeStackLock(lock, bucketName))
  };
  // Without the cleanup hook above, the caller releases the lock, and an interrupted one never gets it.
  if (applicationManager.isInterrupted && !releaseOnExit) await lock.release();
  await applicationManager.stopIfInterrupted();
  return heldLock;
};

/**
 * The first step of a command that holds the lock from its start: deploy, rollback and delete. A stack whose deployment
 * bucket does not exist has nowhere to keep the lock; a deploy that creates the bucket takes the lock before its upload.
 *
 * A delete or rollback has no use for the lock of a stack that is going away, so it writes none: the delete that is
 * running needs the lock for its last step, and CloudFormation cannot delete an older stack's bucket with an object in
 * it. The caller sees that the stack is going away when it reads it again.
 */
export const takeStackLockAtStart =
  (operation: StackLockOperation) =>
  async (onWaiting: (message: string) => void): Promise<{ abandon: () => Promise<void> }> => {
    const bucketName = awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash);
    const abandon = async () => {
      // The stack started to go away between the check below and the request that took the lock.
      if (operation !== 'deploy') await heldLock?.remove().catch(() => {});
      abandonHeldStackLock();
    };
    const isStackGoingAway = async () => {
      const stack = await awsSdkManager.cloudFormation.getDetails(globalStateManager.targetStack.stackName);
      return !stack || stack.StackStatus === 'DELETE_IN_PROGRESS';
    };
    if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return { abandon };
    try {
      await holdStackLock({
        bucketName,
        operation,
        onWaiting,
        isStackGoingAway: operation === 'deploy' ? undefined : isStackGoingAway
      });
    } catch (error) {
      if (error instanceof StackGoingAwayError) return { abandon };
      // A delete that held the lock removed the bucket while this command waited for it. The stack is gone or going:
      // the caller sees that when it reads the stack again, and does not fail on the missing bucket.
      if (await awsSdkManager.s3.bucketExists({ bucketName }).catch(() => true)) throw error;
    }
    return { abandon };
  };
