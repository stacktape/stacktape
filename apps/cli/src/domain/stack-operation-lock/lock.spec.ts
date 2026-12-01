import { describe, expect, test } from 'bun:test';
import {
  acquireStackLock,
  STACK_LOCK_LEASE_MS,
  STACK_LOCK_WAIT_POLL_MS,
  StackLockedError,
  StackLockLostError,
  waitForStackLock,
  type StackLockStore
} from './lock';

const memoryStore = () => {
  let object: { etag: string; body: string } | undefined;
  let revision = 0;
  const write = (body: string) => {
    revision += 1;
    object = { etag: `etag-${revision}`, body };
    return { etag: object.etag };
  };
  const store: StackLockStore = {
    create: async (body) => (object ? 'conflict' : write(body)),
    read: async () => object,
    replace: async (body, etag) => (object?.etag === etag ? write(body) : 'conflict')
  };
  return { store, current: () => object };
};

const options = (store: StackLockStore, invocationId: string, now: () => number) => ({
  store,
  invocationId,
  operation: 'deploy',
  now,
  setRenewTimer: () => () => {}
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
    expect(JSON.parse(current()!.body)).toEqual({ released: true, releasedAtMs: 0 });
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
  test('takes the lock as soon as the operation holding it releases it, and says it waited', async () => {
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
    expect(taken.waited).toBe(true);
    expect(waits).toEqual(['running', 'running']);
    expect(sleeps).toEqual([STACK_LOCK_WAIT_POLL_MS, STACK_LOCK_WAIT_POLL_MS]);
    expect(taken.lock.previousReleaseAtMs).toBe(2 * STACK_LOCK_WAIT_POLL_MS);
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
    expect(taken.lock.tookOverFrom?.invocationId).toBe('killed');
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
    expect(taken.waited).toBe(false);
    expect(taken.lock.previousReleaseAtMs).toBeUndefined();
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
    expect(continued.tenureId).toBe(first.tenureId);
    await continued.keep();

    // Run A sleeps past its lease. Run B takes over, does its work and gives the lease back.
    const other = await acquireStackLock(options(store, 'run-b', () => STACK_LOCK_LEASE_MS + 2000));
    await other.release();
    await expect(
      acquireStackLock({ ...options(store, 'run-a', () => STACK_LOCK_LEASE_MS + 3000), resumeTenureId: first.tenureId })
    ).rejects.toBeInstanceOf(StackLockLostError);
    // Also while B still holds it.
    await acquireStackLock(options(store, 'run-b', () => STACK_LOCK_LEASE_MS + 4000));
    await expect(
      acquireStackLock({ ...options(store, 'run-a', () => STACK_LOCK_LEASE_MS + 5000), resumeTenureId: first.tenureId })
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
