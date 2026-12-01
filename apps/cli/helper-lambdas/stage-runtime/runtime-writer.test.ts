import { describe, expect, test } from 'bun:test';
import { STACK_LOCK_LEASE_MS } from '@domain-services/stack-operation-lock/lock';
import { createMemoryRecordStore } from './memory-record-store.fixture';
import {
  isBackOffError,
  openRuntimeWriter,
  StackLockedError,
  StackLockLostError,
  StackNotSettledError,
  StageWriterReplacedError,
  StaleSettingsError
} from './runtime-writer';
import {
  type StageStateRecord,
  emptyStageState,
  OperationInFlightError,
  StageStateMissingError,
  StaleGenerationError,
  updateStageState,
  withOperationFinished,
  withOperationStarted
} from './stage-state';

const released = JSON.stringify({ released: true, releasedAtMs: 0 });
const REVISION = 'revision-1';

/** A stack as a deploy leaves it: a released lock and a state record. The stores behave like the ones in Lambda. */
const stack = ({ generation = 1, status = 'UPDATE_COMPLETE' }: { generation?: number; status?: string } = {}) => {
  const lease = createMemoryRecordStore({ body: released, runtime: true });
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation, settingsRevision: REVISION }),
    runtime: true
  });
  const backup = createMemoryRecordStore({ body: '{}', runtime: true });
  const cloudFormation = { status: status as string | undefined };
  return {
    lease,
    state,
    backup,
    cloudFormation,
    stores: {
      leaseStore: lease.store,
      stateStore: state.store,
      backupStore: backup.store,
      settingsRevision: REVISION,
      stackStatus: async () => cloudFormation.status
    }
  };
};

type Stores = ReturnType<typeof stack>['stores'];

const open = (
  stores: Stores,
  holderId: string,
  extra: { now?: () => number; expectedGeneration?: number; resume?: string; settingsRevision?: string } = {}
) => openRuntimeWriter({ feature: 'example', ...stores, holderId, operation: 'example touch', ...extra });

const operation = (id: string) => ({
  id,
  kind: 'touch',
  startedAt: '2026-12-01T00:00:00.000Z',
  dueBy: '2026-12-01T00:02:00.000Z'
});

/** What a deploy does before it changes the stack: it adds one to the generation, under the lease. */
const cliOperation = (state: ReturnType<typeof stack>['state']) =>
  updateStageState({ store: state.store, update: (record) => ({ ...record, generation: record.generation + 1 }) });

describe('a run-time writer', () => {
  test('takes the lease, writes fenced state, and gives the lease back', async () => {
    const { lease, state, backup, stores } = stack({ generation: 7 });
    const writer = await open(stores, 'run-1');
    expect(writer.generation).toBe(7);
    expect(lease.json<{ invocationId: string; operation: string; kind: string }>()).toMatchObject({
      invocationId: 'run-1',
      operation: 'example touch',
      kind: 'runtime'
    });
    await writer.update(() => ({ phase: 'touching' }));
    expect(await writer.confirm()).toEqual({ phase: 'touching' });
    expect(writer.deadline()).toBeGreaterThan(Date.now());
    expect(writer.deadline()).toBeLessThan(Date.now() + STACK_LOCK_LEASE_MS);
    await writer.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'touching' });
    // The copy the CLI restores from follows every write.
    expect(backup.get()).toBe(state.get());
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

  test('never takes over the lease a killed deploy left behind', async () => {
    const { lease, state, stores } = stack();
    lease.set(JSON.stringify({ invocationId: 'cli-killed', operation: 'deploy', renewedAtMs: 1000 }));
    const before = state.get();
    const refused = await open(stores, 'run-1', { now: () => 1000 + 10 * STACK_LOCK_LEASE_MS }).catch(
      (error: unknown) => error
    );
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(state.get()).toBe(before);
    // The lock is untouched, so the next deploy still finds the operation it has to repair.
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-killed');
  });

  test('takes over from a writer that died, and is told which operation that writer left in flight', async () => {
    const { state, stores } = stack();
    const dead = await open(stores, 'run-dead', { now: () => 1000 });
    await dead.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-dead'), before: { touches: 4 } })
    );
    // It never closes. The next run comes after the lease time.
    const next = await open(stores, 'run-next', { now: () => 1000 + STACK_LOCK_LEASE_MS + 1 });
    expect(next.interrupted).toEqual({ operation: operation('op-dead'), before: { touches: 4 } });
    // It cannot record its own operation over the one that needs a restore.
    await expect(
      next.update((current) => withOperationStarted(current, { phase: 'touching', operation: operation('op-next') }))
    ).rejects.toBeInstanceOf(OperationInFlightError);
    await next.update((current) => withOperationFinished(current, { phase: 'idle' }));
    await next.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-next') })
    );
    expect(state.json<StageStateRecord>().features.example?.operation?.id).toBe('op-next');
  });

  test('a run that was started before a deploy stops, although it only gets the lease after the deploy', async () => {
    const { state, stores } = stack({ generation: 3 });
    // The stage check decided at generation 3. A deploy ran before the run got the lease.
    await cliOperation(state);
    const stale = await open(stores, 'run-1', { expectedGeneration: 3 }).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(StaleGenerationError);
    expect(isBackOffError(stale)).toBe(true);
  });

  test('a run of an earlier release stops when the stack uses other settings', async () => {
    const { state, stores } = stack();
    // The deploy made the stage a production stage: revision-2 is in effect, and this run still has revision-1.
    await updateStageState({ store: state.store, update: (record) => ({ ...record, settingsRevision: 'revision-2' }) });
    const stale = await open(stores, 'run-1').catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(StaleSettingsError);
    expect(isBackOffError(stale)).toBe(true);
    // Also when the release changes while the writer is open.
    await updateStageState({ store: state.store, update: (record) => ({ ...record, settingsRevision: REVISION }) });
    const writer = await open(stores, 'run-2');
    await updateStageState({ store: state.store, update: (record) => ({ ...record, settingsRevision: 'revision-2' }) });
    await expect(writer.confirm()).rejects.toBeInstanceOf(StaleSettingsError);
  });

  test('changes nothing while CloudFormation changes the stack or left it half-done', async () => {
    const { lease, cloudFormation, stores } = stack({ status: 'UPDATE_ROLLBACK_IN_PROGRESS' });
    // A deploy that was interrupted gave the lease back, and CloudFormation goes on rolling back.
    const refused = await open(stores, 'run-1').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StackNotSettledError);
    expect(isBackOffError(refused)).toBe(true);
    expect(lease.json<{ released: boolean }>().released).toBe(true);
    for (const status of ['UPDATE_ROLLBACK_FAILED', 'UPDATE_FAILED', 'DELETE_IN_PROGRESS', undefined]) {
      cloudFormation.status = status;
      await expect(open(stores, 'run-1')).rejects.toBeInstanceOf(StackNotSettledError);
    }
    cloudFormation.status = 'UPDATE_ROLLBACK_COMPLETE';
    const writer = await open(stores, 'run-1');
    // An update that someone started outside the CLI, after the writer opened.
    cloudFormation.status = 'UPDATE_IN_PROGRESS';
    await expect(writer.confirm()).rejects.toBeInstanceOf(StackNotSettledError);
  });

  test('stops at confirm once a CLI operation moved the generation', async () => {
    const { state, stores } = stack({ generation: 3 });
    const writer = await open(stores, 'run-1');
    await cliOperation(state);
    const stale = await writer.confirm().catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(StaleGenerationError);
    await expect(writer.update(() => ({ phase: 'late' }))).rejects.toBeInstanceOf(StaleGenerationError);
    expect(state.json<StageStateRecord>().features.example).toBeUndefined();
  });

  test('a later invocation of the same run continues under the lease it kept', async () => {
    const { lease, stores } = stack({ generation: 5 });
    const first = await open(stores, 'run-1', { now: () => 1000 });
    await first.update(() => ({ phase: 'touching' }));
    await first.close({ keepLease: true });
    expect(lease.json<{ invocationId: string; kept: boolean }>()).toMatchObject({ invocationId: 'run-1', kept: true });
    // Another run finds the lease held.
    await expect(open(stores, 'run-2', { now: () => 31_000 })).rejects.toBeInstanceOf(StackLockedError);
    const second = await open(stores, 'run-1', { now: () => 61_000, resume: first.tenure });
    expect(second.tenure).toBe(first.tenure);
    expect(second.interrupted).toBeUndefined();
    expect(await second.confirm()).toEqual({ phase: 'touching' });
    await second.close();
  });

  test('a run that slept past its lease does not continue after another run held the lease', async () => {
    const { state, stores } = stack();
    // Run A records its operation and keeps the lease for its next step.
    const a = await open(stores, 'run-a', { now: () => 1000 });
    await a.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-a'), before: { touches: 1 } })
    );
    await a.close({ keepLease: true });

    // A sleeps past the lease. Run B takes over, finishes what A left, records its own operation and gives the lease back.
    const b = await open(stores, 'run-b', { now: () => 1000 + STACK_LOCK_LEASE_MS + 1 });
    expect(b.interrupted?.operation.id).toBe('op-a');
    await b.update((current) => withOperationFinished(current, { phase: 'idle' }));
    await b.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-b'), before: { touches: 2 } })
    );
    await b.close();
    const afterB = state.get();

    // A wakes up. The generation is the same: no deploy ran. It still may not continue.
    const lost = await open(stores, 'run-a', {
      now: () => 1000 + STACK_LOCK_LEASE_MS + 5000,
      resume: a.tenure,
      expectedGeneration: a.generation
    }).catch((error: unknown) => error);
    expect(lost).toBeInstanceOf(StackLockLostError);
    expect(isBackOffError(lost)).toBe(true);
    // The writer A still has from before is closed, and its writes are refused.
    await expect(a.update(() => ({ phase: 'overwritten' }))).rejects.toBeInstanceOf(StackLockLostError);
    expect(state.get()).toBe(afterB);
  });

  test('the record refuses the writes of a writer whose lease another writer took over', async () => {
    const { state, stores } = stack();
    // A does not close: its invocation is still running when its lease ends, for example in a slow AWS call.
    const a = await open(stores, 'run-a', { now: () => 1000 });
    const b = await open(stores, 'run-b', { now: () => 1000 + STACK_LOCK_LEASE_MS + 1 });
    await b.update(() => ({ phase: 'b-was-here' }));
    await expect(a.update(() => ({ phase: 'overwritten' }))).rejects.toBeInstanceOf(StageWriterReplacedError);
    await expect(a.confirm()).rejects.toBeInstanceOf(StackLockLostError);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'b-was-here' });
  });

  test('a kept lease cannot be opened again without its tenure', async () => {
    const { stores } = stack();
    const first = await open(stores, 'run-1', { now: () => 1000 });
    await first.close({ keepLease: true });
    await expect(open(stores, 'run-1', { now: () => 2000 })).rejects.toThrow(/resumeTenureId/u);
  });

  test('without a lock or a state record (a stack being deleted) nothing is created', async () => {
    const { lease, state, stores } = stack();
    state.set(undefined);
    const missing = await open(stores, 'run-1').catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(StageStateMissingError);
    expect(state.get()).toBeUndefined();
    // The lease it took for the attempt is given back.
    expect(lease.json<{ released: boolean }>().released).toBe(true);

    lease.set(undefined);
    await expect(open(stores, 'run-1')).rejects.toBeInstanceOf(StackLockedError);
    expect(lease.get()).toBeUndefined();
  });
});
