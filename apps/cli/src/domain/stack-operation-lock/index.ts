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

let heldLock: HeldStackLock | undefined;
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

/**
 * How long before the command started reading the stack a release still counts as one that happened meanwhile. It covers
 * differences between the clocks of the two machines.
 */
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

const acquireForThisCommand = ({
  bucketName,
  operation,
  bucketIsNew,
  now
}: {
  bucketName: string;
  operation: StackLockOperation;
  bucketIsNew: boolean;
  now: () => number;
}) =>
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
  });

const awsClockSkewMs = async () => (await getAwsSynchronizedTime()).getTime() - Date.now();

/**
 * Runs `cleanUp` under the stack's lock, for deleting what the lock protects: the lock this command holds, or one it
 * takes now. Does nothing when another operation has it, because that operation uses what would be deleted.
 */
export const cleanUpUnderStackLock = async ({
  bucketName,
  operation,
  cleanUp
}: {
  bucketName: string;
  operation: StackLockOperation;
  cleanUp: (lock: HeldStackLock) => Promise<void>;
}) => {
  const current = heldLock?.isHeld() ? heldLock : undefined;
  if (current) {
    try {
      await current.confirm();
    } catch (error) {
      if (!current.isHeld()) return;
      throw error;
    }
    return cleanUp(current);
  }
  const clockSkewMs = await awsClockSkewMs();
  let lock: HeldStackLock;
  try {
    lock = await acquireForThisCommand({
      bucketName,
      operation,
      bucketIsNew: true,
      now: () => Date.now() + clockSkewMs
    });
  } catch (error) {
    if (error instanceof StackLockedError) return;
    throw error;
  }
  try {
    await cleanUp(lock);
  } finally {
    await lock.release();
  }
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
  stackReadSinceMs,
  onWaiting
}: {
  bucketName: string;
  operation: StackLockOperation;
  /** This command has just created the bucket, so S3 may not know it yet. */
  bucketIsNew?: boolean;
  releaseOnExit?: boolean;
  /** When this command started reading the stack, by this machine's clock. Without it, it counts as just now. */
  stackReadSinceMs?: number;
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
  const clockSkewMs = await awsClockSkewMs();
  const now = () => Date.now() + clockSkewMs;
  const announced = new Set<string>();
  const ancestorHolders = (process.env[STACK_LOCK_HOLDERS_ENV] ?? '').split(',').filter(Boolean);
  const { lock, waited } = await waitForStackLock({
    acquire: () => acquireForThisCommand({ bucketName, operation, bucketIsNew, now }),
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
  const readSinceMs = (stackReadSinceMs ?? Date.now()) + clockSkewMs;
  const releasedMeanwhile =
    lock.previousReleaseAtMs !== undefined && lock.previousReleaseAtMs > readSinceMs - RECENT_RELEASE_MS;
  // A lock that was taken over does not say when its holder last changed the stack.
  return { ...heldLock, stackMayHaveChanged: waited || releasedMeanwhile || Boolean(lock.tookOverFrom) };
};

/**
 * The first step of a command that holds the lock from its start: deploy, rollback and delete. A stack whose deployment
 * bucket does not exist has nowhere to keep the lock; a deploy that creates the bucket takes the lock before its upload.
 *
 * Call it before the command reads the stack; the function it returns takes the lock.
 */
export const takeStackLockAtStart = (operation: StackLockOperation) => {
  const stackReadSinceMs = Date.now();
  return (onWaiting: (message: string) => void) => takeStackLock({ operation, stackReadSinceMs, onWaiting });
};

const takeStackLock = async ({
  operation,
  stackReadSinceMs,
  onWaiting
}: {
  operation: StackLockOperation;
  stackReadSinceMs: number;
  onWaiting: (message: string) => void;
}) => {
  const bucketName = awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash);
  if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return undefined;
  try {
    const { stackMayHaveChanged } = await holdStackLock({ bucketName, operation, stackReadSinceMs, onWaiting });
    return { stackMayHaveChanged, abandon: abandonHeldStackLock };
  } catch (error) {
    // A delete that held the lock removed the bucket while this command waited for it. The stack is gone or going:
    // the caller reads CloudFormation again instead of failing on the missing bucket.
    if (await awsSdkManager.s3.bucketExists({ bucketName }).catch(() => true)) throw error;
    return { stackMayHaveChanged: true, abandon: abandonHeldStackLock };
  }
};
