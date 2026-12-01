import { describe, expect, test } from 'bun:test';
import { createMemoryRecordStore } from './memory-record-store.fixture';
import {
  type StageStateRecord,
  emptyStageState,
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
  });
});
