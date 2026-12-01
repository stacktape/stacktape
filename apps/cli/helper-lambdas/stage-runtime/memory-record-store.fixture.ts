import type { RecordStore } from './record-store';

/**
 * A record store in memory for tests, with the conditional writes of the real one. `runtime: true` behaves like the
 * store of code that runs in the stack: it never creates the object.
 */
export const createMemoryRecordStore = ({ body, runtime = false }: { body?: string; runtime?: boolean } = {}) => {
  let current = body === undefined ? undefined : { body, etag: 'etag-1' };
  let writes = 0;
  const store: RecordStore = {
    create: async (next) => {
      if (runtime || current) return 'conflict';
      current = { body: next, etag: `etag-${++writes + 1}` };
      return { etag: current.etag };
    },
    read: async () => current && { ...current },
    replace: async (next, etag) => {
      if (!current || current.etag !== etag) return 'conflict';
      current = { body: next, etag: `etag-${++writes + 1}` };
      return { etag: current.etag };
    }
  };
  return {
    store,
    /** The stored text, as another writer would leave it. */
    set: (next: string | undefined) => {
      current = next === undefined ? undefined : { body: next, etag: `etag-${++writes + 1}` };
    },
    get: () => current?.body,
    json: <T>() => JSON.parse(current!.body) as T
  };
};
