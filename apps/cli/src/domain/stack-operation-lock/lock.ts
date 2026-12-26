import { randomUUID } from 'node:crypto';

/**
 * One operation at a time on a stack. CloudFormation allows one update, but a fast deployment does not go through it, so
 * two CI jobs, or a rollback during a fast deployment, could otherwise replace each other's rollout.
 *
 * The lock is an object in the deployment bucket. Conditional writes make taking it atomic. The holder renews it while
 * it runs, so the lock of a killed CI job expires and the next operation takes it over. Releasing it is also a conditional
 * write: read-then-delete could remove the lock of an operation that took over in between. An operation that finds the lock
 * held waits for it.
 *
 * Code that Stacktape runs inside the stack (`helper-lambdas/stage-runtime/runtime-writer.ts`) takes the same lock before
 * it changes a resource. These rules exist for it:
 *
 * 1. The store's clock. Whether a lease has ended is decided from the times S3 reports with the lock, never from the
 *    clock of a laptop or a function. Without those times nothing is taken over and nothing is continued.
 * 2. The guard time. A lease held from inside the stack is taken over only after it has ended and
 *    `STACK_LOCK_RUNTIME_GUARD_MS` more have passed, by a CLI operation and by another run alike. The holder starts no
 *    call in the last guard time of its lease. So a call sent under the old lease has landed before the next holder
 *    looks at the resource.
 * 3. A tenure. Every acquisition gets a new tenure ID. A holder that stops and continues later (`keep`, then
 *    `resumeTenureId`) continues only if the lock still carries that tenure, is still live, and was not continued
 *    before: each continuation gets a new tenure. A lease that has ended is dead, also when nobody took it.
 * 4. A limit. One run holds the lease for at most `STACK_LOCK_RUNTIME_MAX_TENURE_MS` in one go.
 * 5. A number. Every holder gets a higher `fence` than the one before it. The state record refuses the claim of a
 *    holder with a lower number than the last one it saw, so a holder that stalled cannot push its successor out.
 * 6. `mayTakeOver`. Code in the stack never takes over the lock a CLI operation left behind: the next CLI operation
 *    must find it, because it repairs what the stopped one left.
 * 7. No lease back to oneself. Code in the stack that finds its own live lease (a step the runtime runs again after it
 *    died or after a call without a clear answer) waits for it to end and the guard time to pass, like anybody else.
 */

export const STACK_LOCK_S3_KEY = 'stack-operation-lock.json';
/** A killed operation blocks the next one for at most this long. */
export const STACK_LOCK_LEASE_MS = 120_000;
export const STACK_LOCK_RENEW_INTERVAL_MS = 30_000;
/**
 * `confirmIfStale` renews the lock again when the last renewal is longer ago. More than the renewal interval, so an
 * operation that runs normally makes no extra request, and far less than the lease, so nobody can have taken over.
 */
export const STACK_LOCK_STALE_MS = 60_000;
/**
 * How much of its lease code in the stack leaves unused, and how long everybody waits after such a lease ended before
 * taking it over. A call that changes a resource is started only while more than this is left of the lease, and its
 * client gives up after less than this. So whatever was sent under a lease has landed, or never will, by the time the
 * next holder looks at the resource.
 */
export const STACK_LOCK_RUNTIME_GUARD_MS = 30_000;
/** How long one run of an internal workflow may hold the lease in one go, however often it renews or continues it. */
export const STACK_LOCK_RUNTIME_MAX_TENURE_MS = 15 * 60_000;

/** How often a waiting operation tries to take the lock again. */
export const STACK_LOCK_WAIT_POLL_MS = 5000;

export type StackLockHolder = {
  invocationId: string;
  operation: string;
  /** When the holder last renewed the lock. */
  renewedAtMs: number;
  /** When the holder took the lock. Missing in locks written by older CLI versions. */
  startedAtMs?: number;
  /** Who runs the holder, as `user@host`. Missing in locks written by older CLI versions. */
  heldBy?: string;
  /** The random install ID of the machine that runs the holder. Missing in locks written by older CLI versions. */
  installId?: string;
  /** Unique per acquisition. Missing in locks written by older CLI versions. */
  tenureId?: string;
  /** `runtime` for code that Stacktape runs inside the stack. Missing for a CLI operation. */
  kind?: 'runtime';
  /** The holder stopped renewing on purpose and continues in a later invocation. */
  kept?: boolean;
  /** Higher for every holder than for the one before. Missing in locks written by older CLI versions. */
  fence?: number;
};

/** The S3 calls the lock needs. A condition that does not hold returns `conflict` and doesn't throw. */
export type StackLockStore = {
  create: (body: string) => Promise<{ etag: string } | 'conflict'>;
  /**
   * `lastModifiedMs` and `serverNowMs` are the object's last write and the time of this read, both by the store's own
   * clock. With them, the age of a lease does not depend on the clock of whoever asks.
   */
  read: () => Promise<{ etag: string; body: string; lastModifiedMs?: number; serverNowMs?: number } | undefined>;
  replace: (body: string, etag: string) => Promise<{ etag: string } | 'conflict'>;
};

export class StackLockedError extends Error {
  holder: StackLockHolder;
  retryAfterMs: number;

  /** `leaseMs`: how long after its last renewal this holder's lock can be taken over. */
  constructor(holder: StackLockHolder, nowMs: number, leaseMs: number = STACK_LOCK_LEASE_MS) {
    super(`Another operation (${holder.operation}, invocation ${holder.invocationId}) is changing this stack.`);
    this.holder = holder;
    this.retryAfterMs = Math.max(0, holder.renewedAtMs + leaseMs - nowMs);
  }
}

export class StackLockLostError extends Error {
  /** Why, in a word, for a log. The message stays the same for people. */
  detail: string;

  constructor(detail = 'taken-over') {
    super('This operation did not renew its lock on the stack in time, so another operation may have taken it over.');
    this.detail = detail;
  }
}

export const parseStackLockHolder = (body: string): StackLockHolder | undefined => {
  try {
    const parsed = JSON.parse(body) as Partial<StackLockHolder>;
    if (typeof parsed.invocationId === 'string' && typeof parsed.renewedAtMs === 'number') {
      return {
        invocationId: parsed.invocationId,
        operation: String(parsed.operation),
        renewedAtMs: parsed.renewedAtMs,
        ...(typeof parsed.startedAtMs === 'number' ? { startedAtMs: parsed.startedAtMs } : {}),
        ...(typeof parsed.heldBy === 'string' ? { heldBy: parsed.heldBy } : {}),
        ...(typeof parsed.installId === 'string' ? { installId: parsed.installId } : {}),
        ...(typeof parsed.tenureId === 'string' ? { tenureId: parsed.tenureId } : {}),
        ...(parsed.kind === 'runtime' ? { kind: parsed.kind } : {}),
        ...(parsed.kept === true ? { kept: true } : {}),
        ...(typeof parsed.fence === 'number' ? { fence: parsed.fence } : {})
      };
    }
  } catch {
    // An unreadable lock counts as free.
  }
  return undefined;
};

/** What a released lock says: the number of the holder that released it. */
const parseReleased = (body: string): { fence?: number } => {
  try {
    const { fence } = JSON.parse(body) as { fence?: unknown };
    return typeof fence === 'number' ? { fence } : {};
  } catch {
    return {};
  }
};

/** How long after its last renewal a holder's lock can be taken over. */
export const takeoverAfterMs = (holder: Pick<StackLockHolder, 'kind'>) =>
  STACK_LOCK_LEASE_MS + (holder.kind === 'runtime' ? STACK_LOCK_RUNTIME_GUARD_MS : 0);

/**
 * What a stored lock says, for someone who only looks: who holds it, and whether its lease has ended by the store's
 * clock. `undefined` for a lock that is free (released, missing or unreadable). `ended` is false when the store gave
 * no times: a lease is never taken for ended on a guess.
 */
export const viewStackLock = (
  stored: { body: string; lastModifiedMs?: number; serverNowMs?: number } | undefined
): { holder: StackLockHolder; ageMs: number | undefined; ended: boolean } | undefined => {
  const holder = stored && parseStackLockHolder(stored.body);
  if (!stored || !holder) return undefined;
  const ageMs =
    stored.lastModifiedMs !== undefined && stored.serverNowMs !== undefined
      ? stored.serverNowMs - stored.lastModifiedMs
      : undefined;
  return { holder, ageMs, ended: ageMs !== undefined && ageMs >= takeoverAfterMs(holder) };
};

export type HeldStackLock = {
  /** This acquisition. Pass it as `resumeTenureId` to continue after `keep`. A continued lock has a new one. */
  tenureId: string;
  /** This holder's number: higher than that of every holder before it. */
  fence: number;
  /** The operation that stopped without releasing the lock, when this one took it over after its lease ended. */
  tookOverFrom?: StackLockHolder;
  /** False once another operation took the lock over, because this one could not renew it in time. */
  isHeld: () => boolean;
  /**
   * Renews the lock now and throws `StackLockLostError` if another operation took it over. Call it before a step that
   * changes the stack, after anything that can take long: a paused process doesn't notice by itself.
   */
  confirm: () => Promise<void>;
  /**
   * `confirm`, but without a request while the last renewal is recent. Call it right before every request that deletes
   * something by its name: a process that was frozen (a suspended laptop, a stopped container) sends it only when the
   * lock is still its own.
   */
  confirmIfStale: () => Promise<void>;
  release: () => Promise<void>;
  /**
   * Stops renewing without touching the lock. An operation that stopped halfway uses it to make the next operation take
   * the lock over after its lease, and a stack delete uses it just before it removes the lock.
   */
  detach: () => void;
  /** Stops renewing, still holding the lock until its lease ends. Returns the lock's ETag, for deleting the lock. */
  stopRenewing: () => Promise<string>;
  /**
   * Renews the lock once more, marks it as kept and stops renewing. For a holder that continues in a later invocation
   * with `resumeTenureId`, within the lease time. Throws `StackLockLostError` when the lock is no longer this holder's.
   */
  keep: () => Promise<void>;
};

export const acquireStackLock = async ({
  store,
  invocationId,
  operation,
  now = Date.now,
  setRenewTimer = (renew) => {
    const timer = setInterval(renew, STACK_LOCK_RENEW_INTERVAL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  },
  onLost = () => {},
  heldBy,
  installId,
  kind,
  resumeTenureId,
  mayTakeOver = () => true,
  beforeRetry,
  createTenureId = randomUUID
}: {
  store: StackLockStore;
  invocationId: string;
  operation: string;
  /** Shown to an operation that waits for this one: who runs it, and on which machine. */
  heldBy?: string;
  installId?: string;
  now?: () => number;
  setRenewTimer?: (renew: () => void) => () => void;
  onLost?: () => void;
  kind?: 'runtime';
  /**
   * Continue the tenure that an earlier invocation of this holder kept. Throws `StackLockLostError` unless the lock
   * still carries exactly that tenure, kept and live: nobody else held it in between, it was not released, it has not
   * ended, and it was not continued before. The lock that is returned has a new tenure.
   */
  resumeTenureId?: string;
  /** Whether this holder may take over the ended lease of `holder`. A refusal throws `StackLockedError`. */
  mayTakeOver?: (holder: StackLockHolder) => boolean;
  /** Runs before the lock is written again because it disappeared meanwhile. When it throws, nothing is written. */
  beforeRetry?: () => Promise<void>;
  createTenureId?: () => string;
}): Promise<HeldStackLock> => {
  // A continued tenure gets a new ID, so the one that was passed in cannot be continued a second time.
  const tenureId = createTenureId();
  /** When this holder first took the lock. Continuing keeps it, so the limit counts the whole time. */
  let startedAtMs = now();
  let fence = 1;
  const bodyAt = (renewedAtMs: number, { kept = false }: { kept?: boolean } = {}) =>
    JSON.stringify({
      invocationId,
      operation,
      renewedAtMs,
      startedAtMs,
      heldBy,
      installId,
      tenureId,
      kind,
      fence,
      ...(kept ? { kept } : {})
    });
  const unknownHolder = () => ({ invocationId: 'unknown', operation: 'unknown', renewedAtMs: now() });

  /**
   * Writes `body` over the version with `etag`. A write can be applied although its answer is lost: the SDK then sends
   * it again with the old ETag and gets "precondition failed", or the request throws. Reading the lock back tells
   * whether the write is there, because the body is unique to this holder and this moment. A write that threw and is
   * not there reports its error: the version it was aimed at is still current, and the caller may try again.
   */
  const replaceOwn = async (body: string, etag: string): Promise<{ etag: string } | 'conflict'> => {
    let failure: Error | undefined;
    try {
      const replaced = await store.replace(body, etag);
      if (replaced !== 'conflict') return replaced;
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    const current = await store.read().catch(() => undefined);
    if (current?.body === body) return { etag: current.etag };
    if (failure) throw failure;
    return 'conflict';
  };

  /**
   * How long ago the lock was last written, by the store's clock. `undefined` when the store did not say: the lock
   * then counts as live, whatever the clock of whoever asks says.
   */
  const ageOf = (existing: { lastModifiedMs?: number; serverNowMs?: number }) =>
    existing.lastModifiedMs !== undefined && existing.serverNowMs !== undefined
      ? existing.serverNowMs - existing.lastModifiedMs
      : undefined;

  /** One run holds the lease for at most this long in one go. A CLI operation has no limit: a deploy can take long. */
  const pastTenureLimit = () => kind === 'runtime' && now() - startedAtMs > STACK_LOCK_RUNTIME_MAX_TENURE_MS;

  const resume = async (): Promise<{ etag: string }> => {
    const existing = await store.read();
    const holder = existing && parseStackLockHolder(existing.body);
    // The lock must still carry exactly this tenure, kept and not yet continued by anyone.
    if (!existing) throw new StackLockLostError('no-lock');
    if (holder?.invocationId !== invocationId) throw new StackLockLostError(holder ? 'other-holder' : 'released');
    if (holder.tenureId !== resumeTenureId) throw new StackLockLostError('other-tenure');
    if (!holder.kept) throw new StackLockLostError('already-continued');
    // A lease that has ended is dead, also when nobody took it: someone may be about to.
    const ageMs = ageOf(existing);
    if (ageMs === undefined) throw new StackLockLostError('no-store-time');
    if (ageMs >= STACK_LOCK_LEASE_MS) throw new StackLockLostError('ended');
    startedAtMs = holder.startedAtMs ?? startedAtMs;
    fence = holder.fence ?? fence;
    if (pastTenureLimit()) throw new StackLockLostError('held-too-long');
    const replaced = await replaceOwn(bodyAt(now()), existing.etag);
    if (replaced === 'conflict') throw new StackLockLostError('write-refused');
    return replaced;
  };

  const take = async (): Promise<{ etag: string; tookOverFrom?: StackLockHolder }> => {
    if (resumeTenureId) return resume();
    const created = await store.create(bodyAt(now()));
    if (created !== 'conflict') return created;
    const existing = await store.read();
    // Deleted between the two calls, for example by a stack delete removing it.
    if (!existing) {
      await beforeRetry?.();
      const again = await store.create(bodyAt(now()));
      if (again !== 'conflict') return again;
      throw new StackLockedError(unknownHolder(), now());
    }
    const holder = parseStackLockHolder(existing.body);
    const released = holder ? {} : parseReleased(existing.body);
    fence = (holder?.fence ?? released.fence ?? 0) + 1;
    // A CLI operation retrying its own step already holds the lock. A lease it kept is different: it belongs to an
    // earlier step of the holder, which continues it by its tenure, or starts over like anybody else once it has ended.
    // Code in the stack never gets its own live lease back. It leaves one live only when a request may still be on its
    // way to AWS (an unknown outcome, an answer after a retry) or when it died, so it waits like anybody else.
    const ownActiveLock = holder?.invocationId === invocationId && !holder.kept && kind !== 'runtime';
    if (holder && !ownActiveLock) {
      const ageMs = ageOf(existing);
      const leaseMs = takeoverAfterMs(holder);
      if (holder.invocationId === invocationId && holder.kept && (ageMs === undefined || ageMs < STACK_LOCK_LEASE_MS)) {
        throw new Error(
          'This holder kept its lease for a later invocation. Continue it with resumeTenureId, the tenure of the lock that was kept.'
        );
      }
      // `retryAfterMs` counts from the holder's renewal, so the age is expressed on the holder's clock.
      if (ageMs === undefined || ageMs < leaseMs) {
        throw new StackLockedError(holder, holder.renewedAtMs + (ageMs ?? 0), leaseMs);
      }
      if (holder.invocationId !== invocationId && !mayTakeOver(holder)) {
        throw new StackLockedError(holder, holder.renewedAtMs + ageMs, leaseMs);
      }
    }
    const replaced = await replaceOwn(bodyAt(now()), existing.etag);
    if (replaced === 'conflict') throw new StackLockedError(holder ?? unknownHolder(), now());
    return { ...replaced, ...(holder && !ownActiveLock ? { tookOverFrom: holder } : {}) };
  };

  /** When the last write that proved the lock is this holder's began. */
  let confirmedAtMs = now();
  const taken = await take();
  let { etag } = taken;
  let held = true;
  let renewal: Promise<unknown> = Promise.resolve();
  let releasing: Promise<void> | undefined;
  let lostBecause = 'taken-over';
  const lose = (detail: string) => {
    if (!held) return;
    held = false;
    lostBecause = detail;
    onLost();
  };
  const renewNow = async () => {
    if (!held) return;
    if (pastTenureLimit()) return lose('held-too-long');
    const beganAtMs = now();
    const result = await replaceOwn(bodyAt(beganAtMs), etag);
    // Not held anymore means that this operation stopped using the lock while the renewal ran.
    if (result === 'conflict') return lose('renewal-refused');
    ({ etag } = result);
    confirmedAtMs = beganAtMs;
  };
  const stopRenewing = setRenewTimer(() => {
    // A network blip: the next renewal tries again, and the lease covers several attempts.
    renewal = renewal.then(() => renewNow().catch(() => {}));
  });

  const confirm = async () => {
    // Queued behind every other renewal: two writes with the same ETag would fail one of them, which reads as a takeover.
    const confirmation = renewal.then(renewNow);
    renewal = confirmation.catch(() => {});
    await confirmation;
    if (!held) throw new StackLockLostError(lostBecause);
  };
  let confirmingStale: Promise<void> | undefined;
  /** A clock that was set back makes the age negative, which says nothing about how long ago it was. */
  const isStale = () => {
    const ageMs = now() - confirmedAtMs;
    return !held || ageMs < 0 || ageMs > STACK_LOCK_STALE_MS;
  };

  return {
    tenureId,
    fence,
    ...(taken.tookOverFrom ? { tookOverFrom: taken.tookOverFrom } : {}),
    isHeld: () => held,
    confirm,
    confirmIfStale: async () => {
      if (!isStale()) return;
      // Requests sent in parallel share one.
      confirmingStale ??= confirm().finally(() => {
        confirmingStale = undefined;
      });
      await confirmingStale;
      // The process froze during the confirmation, or S3 took that long. Trying on could go on forever.
      if (isStale()) lose('confirmation-too-old');
      if (!held) throw new StackLockLostError(lostBecause);
    },
    // Shared, so a caller that empties the bucket right after releasing never races another caller's release write.
    release: () =>
      (releasing ??= (async () => {
        stopRenewing();
        await renewal;
        if (!held) return;
        held = false;
        // A failed release only means the next operation waits for the lease to end.
        await store.replace(JSON.stringify({ released: true, releasedAtMs: now(), fence }), etag).catch(() => {});
      })()),
    detach: () => {
      stopRenewing();
      held = false;
    },
    stopRenewing: async () => {
      stopRenewing();
      await renewal;
      return etag;
    },
    keep: async () => {
      stopRenewing();
      await renewal;
      if (!held) throw new StackLockLostError(lostBecause);
      held = false;
      const kept = await replaceOwn(bodyAt(now(), { kept: true }), etag);
      if (kept === 'conflict') throw new StackLockLostError('keep-refused');
    }
  };
};

/**
 * Takes the lock, waiting while another operation holds it. A running operation renews its lock, so this waits for as long
 * as that operation runs; the lock of a killed one is taken over once its lease ends.
 */
export const waitForStackLock = async ({
  acquire,
  onWaiting,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}: {
  acquire: () => Promise<HeldStackLock>;
  onWaiting: (busy: StackLockedError) => void;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<HeldStackLock> => {
  for (;;) {
    try {
      return await acquire();
    } catch (error) {
      if (!(error instanceof StackLockedError)) throw error;
      onWaiting(error);
      await sleep(Math.min(STACK_LOCK_WAIT_POLL_MS, Math.max(error.retryAfterMs, 500)));
    }
  }
};
