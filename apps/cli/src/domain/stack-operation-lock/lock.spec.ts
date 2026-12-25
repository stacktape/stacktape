import { describe, expect, test } from 'bun:test';
import {
  acquireStackLock,
  STACK_LOCK_LEASE_MS,
  STACK_LOCK_RUNTIME_GUARD_MS,
  STACK_LOCK_RUNTIME_MAX_TENURE_MS,
  STACK_LOCK_STALE_MS,
  STACK_LOCK_WAIT_POLL_MS,
  StackLockedError,
  StackLockLostError,
  waitForStackLock,
  type StackLockStore
} from './lock';

/**
 * The time S3 would report. The lock decides whether a lease has ended from the store's times only, so the memory
 * store keeps them: each `options(...)` makes its clock the store's clock, as if S3 and that caller agreed on the time.
 */
let storeNow: () => number = () => 0;

const memoryStore = () => {
  let object: { etag: string; body: string; lastModifiedMs: number } | undefined;
  let revision = 0;
  const write = (body: string) => {
    revision += 1;
    object = { etag: `etag-${revision}`, body, lastModifiedMs: storeNow() };
    return { etag: object.etag };
  };
  const store: StackLockStore = {
    create: async (body) => (object ? 'conflict' : write(body)),
    read: async () => object && { ...object, serverNowMs: storeNow() },
    replace: async (body, etag) => (object?.etag === etag ? write(body) : 'conflict')
  };
  return { store, current: () => object };
};

const options = (store: StackLockStore, invocationId: string, now: () => number) => {
  storeNow = now;
  return { store, invocationId, operation: 'deploy', now, setRenewTimer: () => () => {} };
};

/** The same for a run of an internal workflow, which holds the lock as `runtime`. */
const runOptions = (store: StackLockStore, invocationId: string, now: () => number) => ({
  ...options(store, invocationId, now),
  kind: 'runtime' as const
});

describe('stack operation lock', () => {
  test('lets only one operation hold it, and frees it on release', async () => {
    const { store } = memoryStore();
    const first = await acquireStackLock(options(store, 'a', () => 1000));
    await expect(acquireStackLock(options(store, 'b', () => 2000))).rejects.toBeInstanceOf(StackLockedError);
    await first.release();
    await expect(acquireStackLock(options(store, 'b', () => 3000))).resolves.toBeDefined();
  });

  test('names the holder and when its lock expires', async () => {
    const { store } = memoryStore();
    await acquireStackLock(options(store, 'a', () => 1000));
    const error = await acquireStackLock(options(store, 'b', () => 21_000)).catch((caught) => caught);
    expect(error).toBeInstanceOf(StackLockedError);
    expect(error.message).toContain('a');
    expect(error.retryAfterMs).toBe(STACK_LOCK_LEASE_MS - 20_000);
  });

  test('takes over the lock of a killed operation after the lease', async () => {
    const { store, current } = memoryStore();
    await acquireStackLock(options(store, 'killed', () => 0));
    await acquireStackLock(options(store, 'next', () => STACK_LOCK_LEASE_MS + 1));
    expect(JSON.parse(current()!.body).invocationId).toBe('next');
  });

  test('confirms again only when the last renewal is long ago', async () => {
    const { store, current } = memoryStore();
    let nowMs = 0;
    const lock = await acquireStackLock(options(store, 'a', () => nowMs));
    const taken = current()!.etag;
    nowMs = STACK_LOCK_STALE_MS;
    await lock.confirmIfStale();
    expect(current()!.etag).toBe(taken);
    nowMs += 1;
    await Promise.all([lock.confirmIfStale(), lock.confirmIfStale()]);
    const renewed = current()!.etag;
    // Requests that go out together share one renewal.
    expect(renewed).toBe('etag-2');
    nowMs += STACK_LOCK_LEASE_MS + 1;
    await acquireStackLock(options(store, 'b', () => nowMs));
    await expect(lock.confirmIfStale()).rejects.toBeInstanceOf(StackLockLostError);
    // Also once the takeover is known and no time has passed since.
    await expect(lock.confirmIfStale()).rejects.toBeInstanceOf(StackLockLostError);
  });

  test('stops when one confirmation took too long to prove that the lock is still its own', async () => {
    const { store } = memoryStore();
    let nowMs = 0;
    let slowWrites = 0;
    const slowStore: StackLockStore = {
      ...store,
      replace: async (body, etag) => {
        slowWrites += 1;
        nowMs += STACK_LOCK_STALE_MS + 1;
        return store.replace(body, etag);
      }
    };
    const lock = await acquireStackLock(options(slowStore, 'a', () => nowMs));
    nowMs = STACK_LOCK_STALE_MS + 1;
    await expect(lock.confirmIfStale()).rejects.toBeInstanceOf(StackLockLostError);
    expect(slowWrites).toBe(1);
    expect(lock.isHeld()).toBe(false);
  });

  test('confirms again after the clock was set back', async () => {
    const { store, current } = memoryStore();
    let nowMs = 0;
    const lock = await acquireStackLock(options(store, 'a', () => nowMs));
    nowMs += STACK_LOCK_LEASE_MS + 1;
    await acquireStackLock(options(store, 'b', () => nowMs));
    nowMs = -15_000;
    await expect(lock.confirmIfStale()).rejects.toBeInstanceOf(StackLockLostError);
    expect(JSON.parse(current()!.body).invocationId).toBe('b');
  });

  test('names the stopped operation it took over from', async () => {
    const { store } = memoryStore();
    await acquireStackLock(options(store, 'killed', () => 0));
    const next = await acquireStackLock(options(store, 'next', () => STACK_LOCK_LEASE_MS + 1));
    expect(next.tookOverFrom?.invocationId).toBe('killed');
  });

  test('a released lock, an unreadable lock and its own lock are not a takeover', async () => {
    const released = memoryStore();
    await (await acquireStackLock(options(released.store, 'a', () => 0))).release();
    expect((await acquireStackLock(options(released.store, 'b', () => 1))).tookOverFrom).toBeUndefined();
    const unreadable = memoryStore();
    await unreadable.store.create('not json');
    expect((await acquireStackLock(options(unreadable.store, 'b', () => 1))).tookOverFrom).toBeUndefined();
    const own = memoryStore();
    await acquireStackLock(options(own.store, 'a', () => 0));
    expect((await acquireStackLock(options(own.store, 'a', () => 1))).tookOverFrom).toBeUndefined();
  });

  test('takes over a lock it cannot read', async () => {
    const { store, current } = memoryStore();
    await store.create('not json');
    await acquireStackLock(options(store, 'next', () => 0));
    expect(JSON.parse(current()!.body).invocationId).toBe('next');
  });

  test('lets the same invocation take its lock again', async () => {
    const { store } = memoryStore();
    await acquireStackLock(options(store, 'a', () => 0));
    await expect(acquireStackLock(options(store, 'a', () => 1))).resolves.toBeDefined();
  });

  test('renewing keeps the lock, so the next operation still sees it held', async () => {
    const { store } = memoryStore();
    let time = 0;
    let renew = () => {};
    const held = await acquireStackLock({
      ...options(store, 'a', () => time),
      setRenewTimer: (callback) => {
        renew = callback;
        return () => {};
      }
    });
    time = STACK_LOCK_LEASE_MS - 1;
    renew();
    await Bun.sleep(0);
    time = STACK_LOCK_LEASE_MS + 10;
    await expect(acquireStackLock(options(store, 'b', () => time))).rejects.toBeInstanceOf(StackLockedError);
    expect(held.isHeld()).toBe(true);
  });

  test('reports a takeover, and does not remove the new holder on release', async () => {
    const { store, current } = memoryStore();
    let time = 0;
    let renew = () => {};
    let lost = false;
    const held = await acquireStackLock({
      ...options(store, 'slow', () => time),
      setRenewTimer: (callback) => {
        renew = callback;
        return () => {};
      },
      onLost: () => {
        lost = true;
      }
    });
    time = STACK_LOCK_LEASE_MS + 1;
    await acquireStackLock(options(store, 'next', () => time));
    renew();
    await Bun.sleep(0);
    expect(lost).toBe(true);
    expect(held.isHeld()).toBe(false);
    await held.release();
    expect(JSON.parse(current()!.body).invocationId).toBe('next');
  });

  test('an operation that paused past its lease cannot continue, and cannot free the new holder', async () => {
    const { store, current } = memoryStore();
    let time = 0;
    const paused = await acquireStackLock(options(store, 'paused', () => time));
    time = STACK_LOCK_LEASE_MS + 1;
    await acquireStackLock(options(store, 'next', () => time));

    await expect(paused.confirm()).rejects.toBeInstanceOf(StackLockLostError);
    await paused.release();
    expect(JSON.parse(current()!.body).invocationId).toBe('next');
    await expect(acquireStackLock(options(store, 'third', () => time))).rejects.toBeInstanceOf(StackLockedError);
  });

  test('a release that races a takeover does not free the new holder', async () => {
    const { store, current } = memoryStore();
    let time = 0;
    const slow = await acquireStackLock(options(store, 'slow', () => time));
    time = STACK_LOCK_LEASE_MS + 1;
    await acquireStackLock(options(store, 'next', () => time));
    await slow.release();
    expect(JSON.parse(current()!.body).invocationId).toBe('next');
  });

  test('confirm renews the lock', async () => {
    const { store } = memoryStore();
    let time = 0;
    const held = await acquireStackLock(options(store, 'a', () => time));
    time = STACK_LOCK_LEASE_MS - 1;
    await held.confirm();
    time = STACK_LOCK_LEASE_MS + 10;
    await expect(acquireStackLock(options(store, 'b', () => time))).rejects.toBeInstanceOf(StackLockedError);
  });

  test('every caller of release waits until the lock is written as released', async () => {
    const { store, current } = memoryStore();
    let finishWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      const replace = store.replace;
      store.replace = async (body, etag) => {
        resolve();
        await new Promise<void>((done) => {
          finishWrite = done;
        });
        return replace(body, etag);
      };
    });
    const held = await acquireStackLock(options(store, 'a', () => 0));
    const first = held.release();
    await writeStarted;
    let secondDone = false;
    const second = held.release().then(() => {
      secondDone = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(secondDone).toBe(false);
    finishWrite();
    await Promise.all([first, second]);
    expect(JSON.parse(current()!.body)).toEqual({ released: true, releasedAtMs: 0, fence: 1 });
  });

  test('confirmations at the same time do not read as a takeover', async () => {
    const { store } = memoryStore();
    const held = await acquireStackLock(options(store, 'a', () => 0));
    await Promise.all([held.confirm(), held.confirm(), held.confirm()]);
    expect(held.isHeld()).toBe(true);
  });

  test('detach leaves the lock in place and stops renewing it', async () => {
    const { store, current } = memoryStore();
    const held = await acquireStackLock(options(store, 'deleting', () => 0));
    const before = current();
    held.detach();
    await held.release();
    expect(current()).toEqual(before);
    expect(held.isHeld()).toBe(false);
  });

  test('a renewal that ends after detach is not reported as a takeover', async () => {
    const { store } = memoryStore();
    let renew = () => {};
    let lost = false;
    const held = await acquireStackLock({
      ...options(
        {
          ...store,
          replace: async () => {
            held.detach();
            return 'conflict' as const;
          }
        },
        'a',
        () => 0
      ),
      setRenewTimer: (callback) => {
        renew = callback;
        return () => {};
      },
      onLost: () => {
        lost = true;
      }
    });
    renew();
    await Bun.sleep(0);
    expect(lost).toBe(false);
  });

  test('a lock that was released or deleted can be taken again', async () => {
    const { store, current } = memoryStore();
    const held = await acquireStackLock(options(store, 'a', () => 0));
    await held.release();
    await acquireStackLock(options(store, 'b', () => 1));
    expect(JSON.parse(current()!.body).invocationId).toBe('b');
  });

  test('keeps going through a failed renewal', async () => {
    const { store } = memoryStore();
    let renew = () => {};
    let lost = false;
    const held = await acquireStackLock({
      ...options(
        {
          ...store,
          replace: async () => {
            throw new Error('network');
          }
        },
        'a',
        () => 0
      ),
      setRenewTimer: (callback) => {
        renew = callback;
        return () => {};
      },
      onLost: () => {
        lost = true;
      }
    });
    renew();
    await Bun.sleep(0);
    expect(lost).toBe(false);
    expect(held.isHeld()).toBe(true);
  });
});

describe('waiting for the stack lock', () => {
  test('takes the lock as soon as the operation holding it releases it', async () => {
    const { store } = memoryStore();
    let time = 0;
    const running = await acquireStackLock(options(store, 'running', () => time));
    const waits: string[] = [];
    const sleeps: number[] = [];
    const taken = await waitForStackLock({
      acquire: () => acquireStackLock(options(store, 'next', () => time)),
      onWaiting: (busy) => waits.push(busy.holder.invocationId),
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
        // The running operation finishes during the second wait.
        if (sleeps.length === 2) await running.release();
      }
    });
    expect(taken.isHeld()).toBe(true);
    expect(waits).toEqual(['running', 'running']);
    expect(sleeps).toEqual([STACK_LOCK_WAIT_POLL_MS, STACK_LOCK_WAIT_POLL_MS]);
  });

  test('takes over a killed operation once its lease ends, without waiting longer than needed', async () => {
    const { store, current } = memoryStore();
    let time = 0;
    await acquireStackLock(options(store, 'killed', () => time));
    time = STACK_LOCK_LEASE_MS - 1200;
    const sleeps: number[] = [];
    const taken = await waitForStackLock({
      acquire: () => acquireStackLock(options(store, 'next', () => time)),
      onWaiting: () => {},
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      }
    });
    expect(sleeps).toEqual([1200]);
    expect(taken.tookOverFrom?.invocationId).toBe('killed');
    expect(JSON.parse(current()!.body)).toMatchObject({ invocationId: 'next', startedAtMs: STACK_LOCK_LEASE_MS });
  });

  test('does not wait when the lock is free, and passes other errors on', async () => {
    const { store } = memoryStore();
    const taken = await waitForStackLock({
      acquire: () => acquireStackLock(options(store, 'only', () => 0)),
      onWaiting: () => {
        throw new Error('should not wait');
      }
    });
    expect(taken.isHeld()).toBe(true);
    const failure = new Error('Access Denied');
    await expect(
      waitForStackLock({
        acquire: async () => {
          throw failure;
        },
        onWaiting: () => {}
      })
    ).rejects.toBe(failure);
  });
});

/**
 * What code inside the stack needs from the lease on top of what the CLI needs: a tenure that cannot be continued once
 * anyone else held the lease, the bucket's clock instead of the holder's, and a renewal whose answer was lost.
 */
describe('stack operation lock: tenures, the store clock and lost answers', () => {
  test('a kept tenure is continued only while nobody else held the lease', async () => {
    const { store, current } = memoryStore();
    const first = await acquireStackLock(options(store, 'run-a', () => 0));
    await first.keep();
    expect(JSON.parse(current()!.body)).toMatchObject({ invocationId: 'run-a', tenureId: first.tenureId, kept: true });
    const continued = await acquireStackLock({
      ...options(store, 'run-a', () => 1000),
      resumeTenureId: first.tenureId
    });
    await continued.keep();

    // Run A sleeps past its lease. Run B takes over, does its work and gives the lease back.
    const other = await acquireStackLock(options(store, 'run-b', () => STACK_LOCK_LEASE_MS + 2000));
    await other.release();
    await expect(
      acquireStackLock({
        ...options(store, 'run-a', () => STACK_LOCK_LEASE_MS + 3000),
        resumeTenureId: continued.tenureId
      })
    ).rejects.toBeInstanceOf(StackLockLostError);
    // Also while B still holds it.
    await acquireStackLock(options(store, 'run-b', () => STACK_LOCK_LEASE_MS + 4000));
    await expect(
      acquireStackLock({
        ...options(store, 'run-a', () => STACK_LOCK_LEASE_MS + 5000),
        resumeTenureId: continued.tenureId
      })
    ).rejects.toBeInstanceOf(StackLockLostError);
  });

  test('a kept lease is not taken again by its holder without the tenure', async () => {
    const { store } = memoryStore();
    await (await acquireStackLock(options(store, 'run-a', () => 0))).keep();
    await expect(acquireStackLock(options(store, 'run-a', () => 1000))).rejects.toThrow(/resumeTenureId/u);
  });

  test('each acquisition is a new tenure, also for the same holder retrying a step', async () => {
    const { store } = memoryStore();
    const first = await acquireStackLock(options(store, 'run-a', () => 0));
    const again = await acquireStackLock(options(store, 'run-a', () => 1000));
    expect(again.tenureId).not.toBe(first.tenureId);
  });

  test('the store clock decides whether a lease has ended, not the clock of whoever asks', async () => {
    const { store } = memoryStore();
    await acquireStackLock(options(store, 'laptop', () => 0));
    const withStoreClock = (ageMs: number): StackLockStore => ({
      ...store,
      read: async () => {
        const object = await store.read();
        return object && { ...object, lastModifiedMs: 5_000_000, serverNowMs: 5_000_000 + ageMs };
      }
    });
    // The asker's clock says the lease ended long ago; the bucket says it was renewed ten seconds ago.
    const early = await acquireStackLock(
      options(withStoreClock(10_000), 'runtime', () => 10 * STACK_LOCK_LEASE_MS)
    ).catch((caught) => caught);
    expect(early).toBeInstanceOf(StackLockedError);
    expect(early.retryAfterMs).toBe(STACK_LOCK_LEASE_MS - 10_000);
    // The asker's clock says the lease is fresh; the bucket says it ended.
    const taken = await acquireStackLock(options(withStoreClock(STACK_LOCK_LEASE_MS), 'runtime', () => 1));
    expect(taken.tookOverFrom?.invocationId).toBe('laptop');
  });

  test('a holder that may not be taken over keeps its ended lease', async () => {
    const { store, current } = memoryStore();
    await acquireStackLock(options(store, 'killed-deploy', () => 0));
    const refused = await acquireStackLock({
      ...options(store, 'run-a', () => 10 * STACK_LOCK_LEASE_MS),
      kind: 'runtime',
      mayTakeOver: (holder) => holder.kind === 'runtime'
    }).catch((caught) => caught);
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(refused.holder.invocationId).toBe('killed-deploy');
    expect(JSON.parse(current()!.body).invocationId).toBe('killed-deploy');
    // The next deploy still learns that it took over from a stopped operation.
    const next = await acquireStackLock(options(store, 'next-deploy', () => 10 * STACK_LOCK_LEASE_MS));
    expect(next.tookOverFrom?.invocationId).toBe('killed-deploy');
  });

  test('a renewal that was written, but whose answer was lost, keeps the lease', async () => {
    const { store } = memoryStore();
    let loseAnswer = false;
    const flaky: StackLockStore = {
      ...store,
      replace: async (body, etag) => {
        const written = await store.replace(body, etag);
        // The SDK sent the write again with the old ETag and got "precondition failed".
        return loseAnswer ? 'conflict' : written;
      }
    };
    const lock = await acquireStackLock(options(flaky, 'run-a', () => 0));
    loseAnswer = true;
    await lock.confirm();
    expect(lock.isHeld()).toBe(true);
    loseAnswer = false;
    await lock.confirm();
    expect(lock.isHeld()).toBe(true);
  });

  test('a renewal that lost to another holder still ends the lease', async () => {
    const { store } = memoryStore();
    const lock = await acquireStackLock(options(store, 'run-a', () => 0));
    await acquireStackLock(options(store, 'run-b', () => STACK_LOCK_LEASE_MS + 1));
    await expect(lock.confirm()).rejects.toBeInstanceOf(StackLockLostError);
  });
});

/**
 * The six rules that make the lease safe for code that changes resources from inside the stack. Each test is one way
 * the reviewer broke the earlier version.
 */
describe('stack operation lock: the rules for a lease held from inside the stack', () => {
  const LEASE = STACK_LOCK_LEASE_MS;
  const GUARD = STACK_LOCK_RUNTIME_GUARD_MS;

  test("nobody takes over a run's lease before it has ended and the guard time has passed", async () => {
    const { store, current } = memoryStore();
    // The run started a call right before its lease ended. That call may still land.
    await acquireStackLock(runOptions(store, 'run-a', () => 0));
    const early = await acquireStackLock(options(store, 'deploy', () => LEASE + 1)).catch((caught) => caught);
    expect(early).toBeInstanceOf(StackLockedError);
    expect(early.retryAfterMs).toBe(GUARD - 1);
    expect(JSON.parse(current()!.body).invocationId).toBe('run-a');
    // Another run waits the same.
    await expect(acquireStackLock(runOptions(store, 'run-b', () => LEASE + GUARD - 1))).rejects.toBeInstanceOf(
      StackLockedError
    );
    const taken = await acquireStackLock(options(store, 'deploy', () => LEASE + GUARD));
    expect(taken.tookOverFrom?.invocationId).toBe('run-a');
    // A CLI operation that was killed is taken over as before, without the guard time.
    const next = await acquireStackLock(options(store, 'next-deploy', () => 2 * LEASE + GUARD));
    expect(next.tookOverFrom?.invocationId).toBe('deploy');
  });

  test('a lease that has ended is dead: it is not continued, although nobody took it', async () => {
    const { store } = memoryStore();
    const first = await acquireStackLock(runOptions(store, 'run-a', () => 0));
    await first.keep();
    await expect(
      acquireStackLock({ ...runOptions(store, 'run-a', () => LEASE), resumeTenureId: first.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);
  });

  test('a tenure is continued once', async () => {
    const { store } = memoryStore();
    const first = await acquireStackLock(runOptions(store, 'run-a', () => 0));
    await first.keep();
    const continued = await acquireStackLock({
      ...runOptions(store, 'run-a', () => 1000),
      resumeTenureId: first.tenureId
    });
    // A second invocation of the same step, with the same tenure, while the first one is at work.
    await expect(
      acquireStackLock({ ...runOptions(store, 'run-a', () => 2000), resumeTenureId: first.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);
    // And after the first one kept the lease again: the old tenure stays dead, the new one works.
    expect(continued.tenureId).not.toBe(first.tenureId);
    await continued.keep();
    await expect(
      acquireStackLock({ ...runOptions(store, 'run-a', () => 3000), resumeTenureId: first.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);
    await expect(
      acquireStackLock({ ...runOptions(store, 'run-a', () => 4000), resumeTenureId: continued.tenureId })
    ).resolves.toBeDefined();
  });

  test('a run whose kept lease ended starts over, like anybody else, after the guard time', async () => {
    const { store } = memoryStore();
    const first = await acquireStackLock(runOptions(store, 'run-a', () => 0));
    await first.keep();
    // While the kept lease is live, taking it again without the tenure is a mistake in the caller.
    await expect(acquireStackLock(runOptions(store, 'run-a', () => 1000))).rejects.toThrow(/resumeTenureId/u);
    await expect(acquireStackLock(runOptions(store, 'run-a', () => LEASE + 1))).rejects.toBeInstanceOf(
      StackLockedError
    );
    const again = await acquireStackLock(runOptions(store, 'run-a', () => LEASE + GUARD));
    expect(again.tenureId).not.toBe(first.tenureId);
    expect(again.tookOverFrom?.invocationId).toBe('run-a');
  });

  test('a run cannot hold the lease for ever', async () => {
    const { store } = memoryStore();
    let time = 0;
    const lock = await acquireStackLock(runOptions(store, 'run-a', () => time));
    time = STACK_LOCK_RUNTIME_MAX_TENURE_MS - 1000;
    await lock.confirm();
    await lock.keep();
    // Continuing does not start the count again.
    time = STACK_LOCK_RUNTIME_MAX_TENURE_MS + 1000;
    await expect(
      acquireStackLock({ ...runOptions(store, 'run-a', () => time), resumeTenureId: lock.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);

    const { store: other } = memoryStore();
    time = 0;
    const hung = await acquireStackLock(runOptions(other, 'run-b', () => time));
    time = STACK_LOCK_RUNTIME_MAX_TENURE_MS + 1;
    await expect(hung.confirm()).rejects.toBeInstanceOf(StackLockLostError);
    expect(hung.isHeld()).toBe(false);

    // A deploy may take longer than that.
    const { store: third } = memoryStore();
    time = 0;
    const deploy = await acquireStackLock(options(third, 'deploy', () => time));
    time = 10 * STACK_LOCK_RUNTIME_MAX_TENURE_MS;
    await deploy.confirm();
    expect(deploy.isHeld()).toBe(true);
  });

  test('without the times of the store nothing is taken over and nothing is continued', async () => {
    const { store, current } = memoryStore();
    const first = await acquireStackLock(runOptions(store, 'run-a', () => 0));
    await first.keep();
    // S3's answer came without its date. The clock of whoever asks says the lease ended long ago.
    const withoutTimes: StackLockStore = {
      ...store,
      read: async () => {
        const object = await store.read();
        return object && { etag: object.etag, body: object.body };
      }
    };
    const refused = await acquireStackLock(options(withoutTimes, 'deploy', () => 100 * LEASE)).catch(
      (caught) => caught
    );
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(JSON.parse(current()!.body).invocationId).toBe('run-a');
    await expect(
      acquireStackLock({ ...runOptions(withoutTimes, 'run-a', () => 1000), resumeTenureId: first.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);
  });

  test('every holder gets a higher number than the one before, also after a release', async () => {
    const { store } = memoryStore();
    const a = await acquireStackLock(runOptions(store, 'run-a', () => 0));
    expect(a.fence).toBe(1);
    await a.release();
    const b = await acquireStackLock(runOptions(store, 'run-b', () => 1000));
    expect(b.fence).toBe(2);
    await b.keep();
    // Continuing is the same holder.
    const continued = await acquireStackLock({ ...runOptions(store, 'run-b', () => 2000), resumeTenureId: b.tenureId });
    expect(continued.fence).toBe(2);
    const c = await acquireStackLock(options(store, 'deploy', () => 3000 + LEASE + GUARD));
    expect(c.fence).toBe(3);
  });

  test('a renewal that threw after it was written keeps the lease', async () => {
    const { store } = memoryStore();
    let failAfterWriting = false;
    const timingOut: StackLockStore = {
      ...store,
      replace: async (body, etag) => {
        const written = await store.replace(body, etag);
        if (failAfterWriting) throw new Error('socket hang up');
        return written;
      }
    };
    const lock = await acquireStackLock(options(timingOut, 'run-a', () => 0));
    failAfterWriting = true;
    await lock.confirm();
    failAfterWriting = false;
    // The next renewal uses the version the lost write made, not the one before it.
    await lock.confirm();
    expect(lock.isHeld()).toBe(true);
  });

  test('a renewal that threw and was not written reports the error, and the next one works', async () => {
    const { store } = memoryStore();
    let fail = false;
    const failing: StackLockStore = {
      ...store,
      replace: async (body, etag) => {
        if (fail) throw new Error('socket hang up');
        return store.replace(body, etag);
      }
    };
    let time = 0;
    const lock = await acquireStackLock(options(failing, 'run-a', () => time));
    fail = true;
    time = 1000;
    await expect(lock.confirm()).rejects.toThrow('socket hang up');
    expect(lock.isHeld()).toBe(true);
    fail = false;
    time = 2000;
    await lock.confirm();
    expect(lock.isHeld()).toBe(true);
  });
});
