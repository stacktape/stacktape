import type { RecordStore } from './record-store';

/**
 * A record store in memory for tests, with the conditional writes of the real one. `runtime: true` behaves like the
 * store of code that runs in the stack: it never creates the object.
 *
 * `clock` is the time S3 would report. The stack's lock decides from the store's times alone whether a lease has
 * ended, so a test that lets time pass moves this clock. Stores that share a clock agree on the time, as the objects of
 * one bucket do.
 */
export const createMemoryRecordStore = ({
  body,
  runtime = false,
  clock = { now: 0 }
}: { body?: string; runtime?: boolean; clock?: { now: number } } = {}) => {
  let current = body === undefined ? undefined : { body, etag: 'etag-1', lastModifiedMs: clock.now };
  let writes = 0;
  const write = (next: string, lastModifiedMs = clock.now) => {
    current = { body: next, etag: `etag-${++writes + 1}`, lastModifiedMs };
    return { etag: current.etag };
  };
  const store: RecordStore = {
    create: async (next) => (runtime || current ? 'conflict' : write(next)),
    read: async () => current && { ...current, serverNowMs: clock.now },
    replace: async (next, etag) => (!current || current.etag !== etag ? 'conflict' : write(next))
  };
  return {
    store,
    /** The stored text, as another writer would leave it. `writtenAtMs`: when, by the store's clock. */
    set: (next: string | undefined, { writtenAtMs }: { writtenAtMs?: number } = {}) => {
      if (next === undefined) current = undefined;
      else write(next, writtenAtMs);
    },
    get: () => current?.body,
    json: <T>() => JSON.parse(current!.body) as T
  };
};
