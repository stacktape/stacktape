import { describe, expect, test } from 'bun:test';
import { STACK_LOCK_LEASE_MS } from '@domain-services/stack-operation-lock/lock';
import { createMemoryRecordStore } from './memory-record-store.fixture';
import { isBackOffError, openRuntimeWriter, StackLockedError, StackLockLostError } from './runtime-writer';
import {
  type StageStateRecord,
  emptyStageState,
  StageStateMissingError,
  StaleGenerationError,
  updateStageState
} from './stage-state';

const released = JSON.stringify({ released: true, releasedAtMs: 0 });

/** A stack as a deploy leaves it: a released lock and a state record. Both stores behave like the ones in Lambda. */
const stack = ({ generation = 1 }: { generation?: number } = {}) => {
  const lease = createMemoryRecordStore({ body: released, runtime: true });
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation }),
    runtime: true
  });
  return { lease, state, stores: { leaseStore: lease.store, stateStore: state.store } };
};

const open = (
  stores: ReturnType<typeof stack>['stores'],
  holderId: string,
  extra: { now?: () => number; expectedGeneration?: number } = {}
) => openRuntimeWriter({ feature: 'example', ...stores, holderId, operation: 'example touch', ...extra });

describe('a run-time writer', () => {
  test('takes the lease, writes fenced state, and gives the lease back', async () => {
    const { lease, state, stores } = stack({ generation: 7 });
    const writer = await open(stores, 'run-1');
    expect(writer.generation).toBe(7);
    expect(lease.json<{ invocationId: string; operation: string }>()).toMatchObject({
      invocationId: 'run-1',
      operation: 'example touch'
    });
    await writer.update(() => ({ phase: 'touching' }));
    expect(await writer.confirm()).toEqual({ phase: 'touching' });
    await writer.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'touching' });
  });

  test('is refused while a deploy holds the lease, and changes nothing', async () => {
    const { lease, state, stores } = stack();
    lease.set(JSON.stringify({ invocationId: 'cli-1', operation: 'deploy', renewedAtMs: 1000 }));
    const before = state.get();
    const refused = await open(stores, 'run-1', { now: () => 2000 }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(isBackOffError(refused)).toBe(true);
    expect(state.get()).toBe(before);
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-1');
  });

  test('takes over the lease of a writer that stopped renewing it', async () => {
    const { lease, stores } = stack();
    lease.set(JSON.stringify({ invocationId: 'run-dead', operation: 'example touch', renewedAtMs: 1000 }));
    const writer = await open(stores, 'run-2', { now: () => 1000 + STACK_LOCK_LEASE_MS + 1 });
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('run-2');
    await writer.close();
  });

  test('stops at confirm once a CLI operation moved the generation', async () => {
    const { state, stores } = stack({ generation: 3 });
    const writer = await open(stores, 'run-1');
    await writer.confirm();
    // What the CLI's reconcile does first.
    await updateStageState({
      store: state.store,
      update: (record) => ({ ...record, generation: record.generation + 1 })
    });
    const stopped = await writer.confirm().catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(StaleGenerationError);
    expect(isBackOffError(stopped)).toBe(true);
    await expect(writer.update(() => ({ phase: 'touching' }))).rejects.toBeInstanceOf(StaleGenerationError);
    expect(state.json<StageStateRecord>().features.example).toBeUndefined();
    await writer.close();
  });

  test('stops at confirm once another operation took the lease over', async () => {
    const { lease, stores } = stack();
    const writer = await open(stores, 'run-1');
    lease.set(JSON.stringify({ invocationId: 'cli-9', operation: 'deploy', renewedAtMs: Date.now() }));
    await expect(writer.confirm()).rejects.toBeInstanceOf(StackLockLostError);
    await writer.close();
    // The other operation's lease is untouched by the close.
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-9');
  });

  test('a later invocation of the same run continues under the lease it kept', async () => {
    const { lease, stores } = stack({ generation: 5 });
    const first = await open(stores, 'run-1');
    await first.update(() => ({ phase: 'touching' }));
    await first.close({ keepLease: true });
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('run-1');
    // Another run finds it taken; the same run takes it again.
    await expect(open(stores, 'run-2')).rejects.toBeInstanceOf(StackLockedError);
    const second = await open(stores, 'run-1', { expectedGeneration: first.generation });
    expect(second.state()).toEqual({ phase: 'touching' });
    await second.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
  });

  test('a later invocation stops when a deploy ran in between', async () => {
    const { lease, state, stores } = stack({ generation: 5 });
    const first = await open(stores, 'run-1');
    await first.close({ keepLease: true });
    lease.set(released);
    await updateStageState({ store: state.store, update: (record) => ({ ...record, generation: 6 }) });
    await expect(open(stores, 'run-1', { expectedGeneration: 5 })).rejects.toBeInstanceOf(StaleGenerationError);
    // The refused writer gave the lease back.
    expect(lease.json<{ released: boolean }>().released).toBe(true);
  });

  test('without a lock or a state record (a stack being deleted) nothing is created', async () => {
    const lease = createMemoryRecordStore({ runtime: true });
    const state = createMemoryRecordStore({ runtime: true });
    const stores = { leaseStore: lease.store, stateStore: state.store };
    await expect(open(stores, 'run-1')).rejects.toBeInstanceOf(StackLockedError);
    expect(lease.get()).toBeUndefined();

    lease.set(released);
    const missing = await open(stores, 'run-1').catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(StageStateMissingError);
    expect(isBackOffError(missing)).toBe(true);
    expect(state.get()).toBeUndefined();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
  });
});
