import { describe, expect, test } from 'bun:test';
import { createMemoryRecordStore } from './memory-record-store.fixture';
import {
  type StageStateRecord,
  emptyStageState,
  OperationInFlightError,
  parseStageState,
  StageStateBusyError,
  StageStateFormatError,
  StageStateMissingError,
  StaleGenerationError,
  updateFeatureState,
  updateStageState,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from './stage-state';

const record = (overrides: Partial<StageStateRecord> = {}) => JSON.stringify({ ...emptyStageState(), ...overrides });

describe('the stage state record', () => {
  test('a write that loses to another writer reads again and applies its change to the newer record', async () => {
    const memory = createMemoryRecordStore({ body: record() });
    let interfered = false;
    await updateFeatureState({
      store: memory.store,
      feature: 'example',
      update: (state) => {
        if (!interfered) {
          // Another writer changes another feature between this writer's read and write.
          interfered = true;
          memory.set(record({ features: { 'stage-power': { phase: 'asleep' } } }));
        }
        return { ...state, phase: 'idle' };
      }
    });
    expect(memory.json<StageStateRecord>().features).toEqual({
      'stage-power': { phase: 'asleep' },
      example: { phase: 'idle' }
    });
  });

  test('a writer of an older generation stops before it writes', async () => {
    const memory = createMemoryRecordStore({ body: record({ generation: 4 }) });
    const write = updateFeatureState({
      store: memory.store,
      feature: 'example',
      expectedGeneration: 3,
      update: () => ({ phase: 'touching' })
    });
    await expect(write).rejects.toBeInstanceOf(StaleGenerationError);
    expect(memory.json<StageStateRecord>().features).toEqual({});
  });

  test('without a record nothing is written, and code in the stack cannot create one', async () => {
    const memory = createMemoryRecordStore({ runtime: true });
    await expect(
      updateFeatureState({ store: memory.store, feature: 'example', update: () => ({ phase: 'idle' }) })
    ).rejects.toBeInstanceOf(StageStateMissingError);
    expect(await memory.store.create(record())).toBe('conflict');
    expect(memory.get()).toBeUndefined();
  });

  test('gives up when the record keeps changing', async () => {
    const memory = createMemoryRecordStore({ body: record() });
    const write = updateStageState({
      store: memory.store,
      update: (current) => {
        memory.set(record({ generation: current.generation }));
        return { ...current, features: { example: { phase: 'idle' } } };
      }
    });
    await expect(write).rejects.toBeInstanceOf(StageStateBusyError);
  });

  test('an update that returns nothing leaves the record untouched', async () => {
    const memory = createMemoryRecordStore({ body: record({ generation: 2 }) });
    const before = memory.get();
    await updateStageState({ store: memory.store, update: () => undefined });
    expect(memory.get()).toBe(before);
  });

  test('a record of a newer format, or one that is not a record, is refused', () => {
    expect(() => parseStageState(JSON.stringify({ formatVersion: 2, generation: 1, features: {} }))).toThrow(
      StageStateFormatError
    );
    expect(() => parseStageState('not json')).toThrow(StageStateFormatError);
    expect(() => parseStageState(JSON.stringify({ formatVersion: 1 }))).toThrow(StageStateFormatError);
  });

  test('an operation is recorded before the change, and its end clears it', () => {
    const operation = { id: 'op-1', kind: 'sleep', startedAt: '2026-12-01T19:00:00Z', dueBy: '2026-12-01T19:10:00Z' };
    const started = withOperationStarted(
      { phase: 'awake', data: { wakeRequestedAt: null } },
      { phase: 'going-to-sleep', operation, before: { desiredCount: 2 } }
    );
    expect(started).toEqual({
      phase: 'going-to-sleep',
      operation,
      before: { desiredCount: 2 },
      data: { wakeRequestedAt: null }
    });

    const failed = withOperationFailed(started, {
      phase: 'awake',
      message: 'x'.repeat(900),
      at: '2026-12-01T19:02:00Z'
    });
    expect(failed.operation).toBeUndefined();
    expect(failed.failure).toMatchObject({ operationId: 'op-1', kind: 'sleep', at: '2026-12-01T19:02:00Z' });
    expect(failed.failure?.message).toHaveLength(500);
    // What was there before stays, so the next attempt can still restore it.
    expect(failed.before).toEqual({ desiredCount: 2 });

    const finished = withOperationFinished(failed, { phase: 'asleep' });
    expect(finished.operation).toBeUndefined();
    expect(finished.failure).toBeUndefined();
    expect(finished.phase).toBe('asleep');

    // The mark of a call without a clear answer stays while the operation is in flight, and goes with its end.
    const unknownOutcome = { description: 'set the size of the service to 0', at: '2026-12-01T19:01:00Z' };
    const unsettled = { ...started, unknownOutcome };
    expect(withOperationStarted(unsettled, { phase: 'going-to-sleep', operation }).unknownOutcome).toEqual(
      unknownOutcome
    );
    expect(withOperationFinished(unsettled, { phase: 'asleep' }).unknownOutcome).toBeUndefined();
    expect(
      withOperationFailed(unsettled, { phase: 'awake', message: 'x', at: '2026-12-01T19:02:00Z' }).unknownOutcome
    ).toBeUndefined();
  });

  test('a write whose answer was lost is applied once, not twice', async () => {
    const { store, json } = createMemoryRecordStore({
      body: JSON.stringify({ ...emptyStageState(), features: { example: { phase: 'idle', data: { count: 0 } } } })
    });
    let loseAnswers = 1;
    const flaky = {
      ...store,
      // The write is applied. The SDK did not get the answer, sent it again with the old ETag and got "precondition failed".
      replace: async (body: string, etag: string) => {
        const written = await store.replace(body, etag);
        return loseAnswers-- > 0 ? ('conflict' as const) : written;
      }
    };
    const increment = () =>
      updateFeatureState({
        store: flaky,
        feature: 'example',
        update: (state) => ({ phase: 'idle', data: { count: ((state?.data?.count as number) ?? 0) + 1 } })
      });
    expect((await increment())?.data?.count).toBe(1);
    expect(json<StageStateRecord>().features.example?.data?.count).toBe(1);
    // The same when the request throws after it was applied (a timeout).
    let throwOnce = true;
    const timingOut = {
      ...store,
      replace: async (body: string, etag: string) => {
        const written = await store.replace(body, etag);
        if (throwOnce) {
          throwOnce = false;
          throw new Error('socket hang up');
        }
        return written;
      }
    };
    await updateFeatureState({
      store: timingOut,
      feature: 'example',
      update: (state) => ({ phase: 'idle', data: { count: ((state?.data?.count as number) ?? 0) + 1 } })
    });
    expect(json<StageStateRecord>().features.example?.data?.count).toBe(2);
  });

  test('a request that failed and was not applied reports its error', async () => {
    const { store } = createMemoryRecordStore({ body: JSON.stringify(emptyStageState()) });
    const failing = {
      ...store,
      replace: async () => {
        throw new Error('socket hang up');
      }
    };
    await expect(
      updateFeatureState({ store: failing, feature: 'example', update: () => ({ phase: 'idle' }) })
    ).rejects.toThrow('socket hang up');
  });

  test('an operation is not recorded over another one, and recording it again keeps the first "before"', () => {
    const first = { id: 'op-1', kind: 'sleep', startedAt: 'a', dueBy: 'b' };
    const started = withOperationStarted(undefined, {
      phase: 'going-to-sleep',
      operation: first,
      before: { count: 3 }
    });
    // The step runs again after the service was already scaled down: what it reads now is not what was there before.
    expect(withOperationStarted(started, { phase: 'going-to-sleep', operation: first, before: { count: 0 } })).toEqual(
      started
    );
    expect(() =>
      withOperationStarted(started, { phase: 'waking', operation: { ...first, id: 'op-2', kind: 'wake' } })
    ).toThrow(OperationInFlightError);
  });

  test('a generation is never used twice: each record starts at a random place and only counts up', async () => {
    // Two records made in the same instant, as after a reset on a machine whose clock stands still.
    const first = emptyStageState();
    const second = emptyStageState();
    expect(second.generation).not.toBe(first.generation);
    // The places are far apart: a record that counts up for years does not reach another record's start.
    expect(Math.abs(second.generation - first.generation)).toBeGreaterThan(1_000_000);
    expect(Number.isSafeInteger(first.generation + 1_000_000)).toBe(true);
    expect(emptyStageState({ random: () => 7 }).generation).toBe(emptyStageState({ random: () => 7 }).generation);
  });

  test('a write whose answer was lost is applied once, also when another writer wrote before it was read back', async () => {
    const { store, json } = createMemoryRecordStore({
      body: JSON.stringify({ ...emptyStageState(), features: { example: { phase: 'idle', data: { count: 0 } } } })
    });
    const increment = (through: typeof store) =>
      updateFeatureState({
        store: through,
        feature: 'example',
        update: (state) => ({ phase: 'idle', data: { count: ((state?.data?.count as number) ?? 0) + 1 } })
      });
    let lost = true;
    const flaky = {
      ...store,
      replace: async (body: string, etag: string) => {
        const written = await store.replace(body, etag);
        if (!lost) return written;
        lost = false;
        // The write is in. Before this writer reads it back, another one writes over it.
        await increment(store);
        return 'conflict' as const;
      }
    };
    await increment(flaky);
    // One from each writer. Not three.
    expect(json<StageStateRecord>().features.example?.data?.count).toBe(2);
  });

  test('a write of the copy that was delayed never replaces a newer copy', async () => {
    const start = JSON.stringify({
      ...emptyStageState(),
      features: { example: { phase: 'idle', data: { count: 0 } } }
    });
    const state = createMemoryRecordStore({ body: start });
    const backup = createMemoryRecordStore({ body: start });
    let letTheSlowOneGo = () => {};
    const waiting = new Promise<void>((resolve) => {
      letTheSlowOneGo = resolve;
    });
    const slowBackup = {
      ...backup.store,
      read: async () => {
        await waiting;
        return backup.store.read();
      }
    };
    const write = (backupStore: typeof backup.store, wakeSettings: string) =>
      updateFeatureState({
        store: state.store,
        backupStore,
        feature: 'example',
        update: (current) => ({ ...current!, before: { wakeSettings } })
      });
    // The first writer has written the record and is slow to write the copy.
    const slow = write(slowBackup, 'from the first write');
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The second writer writes the record and the copy: the only place the newest wake settings are kept.
    await write(backup.store, 'from the second write');
    letTheSlowOneGo();
    await slow;
    expect(backup.json<StageStateRecord>().features.example?.before).toEqual({ wakeSettings: 'from the second write' });
    expect(backup.get()).toBe(state.get());
  });

  test('a caller whose time is up sends no write, also when its read was already on the way', async () => {
    const { store, get } = createMemoryRecordStore({ body: JSON.stringify(emptyStageState()) });
    const before = get();
    const stop = new AbortController();
    const slowRead = {
      ...store,
      read: async () => {
        const stored = await store.read();
        // The time runs out while the read is in flight.
        stop.abort(new Error('out of time'));
        return stored;
      }
    };
    await expect(
      updateFeatureState({
        store: slowRead,
        feature: 'example',
        signal: stop.signal,
        update: () => ({ phase: 'late' })
      })
    ).rejects.toThrow('out of time');
    expect(get()).toBe(before);
  });

  test('finishing an operation says when, so a later check can tell that something worked since', () => {
    const finished = withOperationFinished(
      { phase: 'going-to-sleep', operation: { id: 'op-1', kind: 'sleep', startedAt: 'a', dueBy: 'b' } },
      { phase: 'asleep', at: '2026-12-01T10:00:00.000Z' }
    );
    expect(finished).toEqual({ phase: 'asleep', finishedAt: '2026-12-01T10:00:00.000Z' });
  });
});
