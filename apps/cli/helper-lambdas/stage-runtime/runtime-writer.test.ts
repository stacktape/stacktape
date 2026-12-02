import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LambdaClient, TagResourceCommand } from '@aws-sdk/client-lambda';
import { describe, expect, test } from 'bun:test';
import {
  acquireStackLock,
  STACK_LOCK_LEASE_MS,
  STACK_LOCK_RUNTIME_GUARD_MS
} from '@domain-services/stack-operation-lock/lock';
import { createMemoryRecordStore } from './memory-record-store.fixture';
import {
  ChangeOutcomeUnknownError,
  isBackOffError,
  LeaseEndingError,
  openRuntimeWriter,
  RUNTIME_CALL_TIMEOUT_MS,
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

const REVISION = 'revision-1';
const LEASE = STACK_LOCK_LEASE_MS;
const GUARD = STACK_LOCK_RUNTIME_GUARD_MS;

/**
 * A stack as a deploy leaves it: a released lock and a state record. The stores behave like the ones in Lambda, and
 * share one clock, which stands for the time S3 reports.
 */
const stack = ({ generation = 1, status = 'UPDATE_COMPLETE' }: { generation?: number; status?: string } = {}) => {
  const clock = { now: 0 };
  const lease = createMemoryRecordStore({
    body: JSON.stringify({ released: true, releasedAtMs: 0 }),
    runtime: true,
    clock
  });
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation, settingsRevision: REVISION }),
    runtime: true,
    clock
  });
  const backup = createMemoryRecordStore({ body: '{}', runtime: true, clock });
  const cloudFormation = { status: status as string | undefined };
  return {
    clock,
    lease,
    state,
    backup,
    cloudFormation,
    stores: {
      clock,
      leaseStore: lease.store,
      stateStore: state.store,
      backupStore: backup.store,
      settingsRevision: REVISION,
      stackStatus: async () => cloudFormation.status
    }
  };
};

type Stores = ReturnType<typeof stack>['stores'];

/** Opens a writer at a moment of the bucket's clock. Without `at`, time stands still. */
const open = (
  { clock, ...stores }: Stores,
  holderId: string,
  {
    at,
    ...extra
  }: {
    at?: number;
    expectedGeneration?: number;
    resume?: string;
    settingsRevision?: string;
    stateStore?: Stores['stateStore'];
    monotonicNow?: () => number;
    setTimer?: (callback: () => void, ms: number) => () => void;
  } = {}
) => {
  if (at !== undefined) clock.now = at;
  return openRuntimeWriter({
    feature: 'example',
    ...stores,
    holderId,
    operation: 'example touch',
    now: () => clock.now,
    ...extra
  });
};

const operation = (id: string) => ({
  id,
  kind: 'touch',
  startedAt: '2026-12-01T00:00:00.000Z',
  dueBy: '2026-12-01T00:02:00.000Z'
});

/** The writer's timer for the limit of a call, held by the test: `fire()` lets the time run out. */
const heldTimer = () => {
  const timers: { ms: number; fire: () => void; cancelled: boolean }[] = [];
  return {
    timers,
    setTimer: (callback: () => void, ms: number) => {
      const timer = { ms, fire: callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    }
  };
};

const until = async (condition: () => boolean) => {
  for (let round = 0; round < 400 && !condition(); round++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
};

/** An error as the AWS SDK throws it when AWS answered with an error. */
const awsError = (name: string, httpStatusCode: number, attempts = 1) =>
  Object.assign(new Error(`${name}: the request was not accepted`), {
    name,
    $fault: httpStatusCode < 500 ? 'client' : 'server',
    $metadata: { httpStatusCode, attempts }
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
    // A change may be started for the lease time less the guard time, and its client gives up within the guard time.
    expect(writer.deadline()).toBeGreaterThan(Date.now() + LEASE - GUARD - 1000);
    expect(writer.deadline()).toBeLessThanOrEqual(Date.now() + LEASE - GUARD);
    expect(RUNTIME_CALL_TIMEOUT_MS).toBeLessThan(GUARD);
    await writer.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'touching' });
    // The copy the CLI restores from follows every write.
    expect(backup.get()).toBe(state.get());
  });

  test('is refused while a deploy holds the lease, and changes nothing', async () => {
    const { lease, state, stores } = stack();
    lease.set(JSON.stringify({ invocationId: 'cli-1', operation: 'deploy', renewedAtMs: 1000 }), { writtenAtMs: 1000 });
    const before = state.get();
    const refused = await open(stores, 'run-1', { at: 2000 }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(isBackOffError(refused)).toBe(true);
    expect(state.get()).toBe(before);
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-1');
  });

  test('never takes over the lease a killed deploy left behind', async () => {
    const { lease, state, stores } = stack();
    lease.set(JSON.stringify({ invocationId: 'cli-killed', operation: 'deploy', renewedAtMs: 1000 }), {
      writtenAtMs: 1000
    });
    const before = state.get();
    const refused = await open(stores, 'run-1', { at: 1000 + 10 * LEASE }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StackLockedError);
    expect(state.get()).toBe(before);
    // The lock is untouched, so the next deploy still finds the operation it has to repair.
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-killed');
  });

  test('takes over from a writer that died, after the guard time, and is told which operation that writer left', async () => {
    const { state, stores } = stack();
    const dead = await open(stores, 'run-dead', { at: 1000 });
    await dead.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-dead'), before: { touches: 4 } })
    );
    // It never closes. Its last call may still land, so nobody takes the lease over before the guard time has passed.
    await expect(open(stores, 'run-next', { at: 1000 + LEASE + 1 })).rejects.toBeInstanceOf(StackLockedError);
    const next = await open(stores, 'run-next', { at: 1000 + LEASE + GUARD });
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

  // PR "cross-feature interactions" P1 1: spend protection's undo puts a task count into sleep's record.
  test("writes another feature's state under the same fences, and leaves it alone when asked to", async () => {
    const { state, backup, stores } = stack({ generation: 3 });
    const writer = await open(stores, 'run-1');
    await writer.updateOther('stage-power', () => ({ phase: 'asleep', before: { services: [] } }));
    await writer.updateOther('stage-power', () => undefined);
    expect(state.json<StageStateRecord>().features['stage-power']).toEqual({
      phase: 'asleep',
      before: { services: [] }
    });
    expect(writer.record().features['stage-power']).toEqual({ phase: 'asleep', before: { services: [] } });
    expect(backup.get()).toBe(state.get());
    await cliOperation(state);
    await expect(writer.updateOther('stage-power', () => ({ phase: 'late' }))).rejects.toBeInstanceOf(
      StaleGenerationError
    );
  });

  test('starts no change when too little of the lease is left', async () => {
    const { stores } = stack();
    let monotonic = 0;
    const writer = await open(stores, 'run-1', { monotonicNow: () => monotonic });
    monotonic = 10_000;
    await writer.confirm();
    // Renewing and checking took so long that the guard time has begun: the confirm does not let the change start.
    const slow = { ...stores, stackStatus: async () => 'UPDATE_COMPLETE' };
    const stalled = await open(stack().stores, 'run-2', {
      monotonicNow: (() => {
        let calls = 0;
        // The first reading is taken before the lease is asked for. Everything after it is 91 seconds later.
        return () => (calls++ === 0 ? 0 : LEASE - GUARD + 1000);
      })()
    }).catch((error: unknown) => error);
    expect(stalled).toBeInstanceOf(LeaseEndingError);
    expect(isBackOffError(stalled)).toBe(true);
    expect(slow.settingsRevision).toBe(REVISION);

    monotonic = 10_000 + LEASE - GUARD - 1;
    expect(writer.deadline()).toBeLessThanOrEqual(Date.now() + 1);
    monotonic = 20_000;
    const confirming = writer.confirm();
    // The checks of this confirm take 95 seconds.
    monotonic = 20_000 + 95_000;
    await expect(confirming).rejects.toBeInstanceOf(LeaseEndingError);
  });

  test('the signal for a change is made with a whole number of milliseconds', async () => {
    // The functions run on Node, which throws for a fraction. These tests run on Bun, which does not, so the delay
    // itself is looked at. The clock that only goes forward counts in fractions.
    const { stores } = stack();
    let monotonic = 1000.25;
    const writer = await open(stores, 'run-1', { monotonicNow: () => monotonic });
    monotonic = 2345.678;
    await writer.confirm();
    monotonic = 4000.9;
    const delays: number[] = [];
    const original = AbortSignal.timeout;
    AbortSignal.timeout = (delay: number) => {
      delays.push(delay);
      return original.call(AbortSignal, delay);
    };
    try {
      writer.signal();
    } finally {
      AbortSignal.timeout = original;
    }
    expect(delays).toHaveLength(1);
    expect(Number.isInteger(delays[0])).toBe(true);
    expect(delays[0]).toBe(Math.floor(LEASE - GUARD - (4000.9 - 2345.678)));
    expect(Number.isInteger(writer.deadline())).toBe(true);
  });

  test('a later invocation of the same run continues under the lease it kept, once', async () => {
    const { lease, state, stores } = stack({ generation: 5 });
    const first = await open(stores, 'run-1', { at: 1000 });
    await first.update(() => ({ phase: 'touching' }));
    await first.close({ keepLease: true });
    expect(lease.json<{ invocationId: string; kept: boolean }>()).toMatchObject({ invocationId: 'run-1', kept: true });
    // Another run finds the lease held.
    await expect(open(stores, 'run-2', { at: 31_000 })).rejects.toBeInstanceOf(StackLockedError);
    const second = await open(stores, 'run-1', { at: 61_000, resume: first.tenure });
    expect(second.interrupted).toBeUndefined();
    expect(await second.confirm()).toEqual({ phase: 'touching' });
    // The tenure that was continued is used up. A second invocation of the same step gets nowhere with it.
    expect(second.tenure).not.toBe(first.tenure);
    expect(state.json<StageStateRecord>().writer?.tenureId).toBe(second.tenure);
    const again = await open(stores, 'run-1', { at: 62_000, resume: first.tenure }).catch((error: unknown) => error);
    expect(again).toBeInstanceOf(StackLockLostError);
    // The writer that continued is not disturbed by that attempt.
    await second.update(() => ({ phase: 'touched' }));
    await second.close({ keepLease: true });
    await expect(open(stores, 'run-1', { at: 63_000, resume: first.tenure })).rejects.toBeInstanceOf(
      StackLockLostError
    );
    const third = await open(stores, 'run-1', { at: 64_000, resume: second.tenure });
    await third.close();
  });

  test('a kept lease that has ended is dead: the run does not continue it, and starts over after the guard time', async () => {
    const { stores } = stack();
    const first = await open(stores, 'run-1', { at: 1000 });
    await first.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-1'), before: { touches: 1 } })
    );
    await first.close({ keepLease: true });
    // Nobody took the lease. It has ended all the same, and a deploy may be about to take it.
    const ended = await open(stores, 'run-1', { at: 1000 + LEASE, resume: first.tenure }).catch(
      (error: unknown) => error
    );
    expect(ended).toBeInstanceOf(StackLockLostError);
    expect(isBackOffError(ended)).toBe(true);
    // Starting over: the lease again, the state again. What the run left is handed to it like anybody else's.
    await expect(open(stores, 'run-1', { at: 1000 + LEASE + 1 })).rejects.toBeInstanceOf(StackLockedError);
    const fresh = await open(stores, 'run-1', { at: 1000 + LEASE + GUARD, expectedGeneration: first.generation });
    expect(fresh.interrupted?.operation.id).toBe('op-1');
    expect(fresh.tenure).not.toBe(first.tenure);
  });

  test('a run that slept past its lease does not continue after another run held the lease', async () => {
    const { state, stores } = stack();
    // Run A records its operation and keeps the lease for its next step.
    const a = await open(stores, 'run-a', { at: 1000 });
    await a.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-a'), before: { touches: 1 } })
    );
    await a.close({ keepLease: true });

    // A sleeps past the lease. Run B takes over, finishes what A left, records its own operation and gives the lease back.
    const b = await open(stores, 'run-b', { at: 1000 + LEASE + GUARD });
    expect(b.interrupted?.operation.id).toBe('op-a');
    await b.update((current) => withOperationFinished(current, { phase: 'idle' }));
    await b.update((current) =>
      withOperationStarted(current, { phase: 'touching', operation: operation('op-b'), before: { touches: 2 } })
    );
    await b.close();
    const afterB = state.get();

    // A wakes up. The generation is the same: no deploy ran. It still may not continue.
    const lost = await open(stores, 'run-a', {
      at: 1000 + LEASE + GUARD + 5000,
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
    const a = await open(stores, 'run-a', { at: 1000 });
    const b = await open(stores, 'run-b', { at: 1000 + LEASE + GUARD });
    await b.update(() => ({ phase: 'b-was-here' }));
    await expect(a.update(() => ({ phase: 'overwritten' }))).rejects.toBeInstanceOf(StageWriterReplacedError);
    await expect(a.confirm()).rejects.toBeInstanceOf(StackLockLostError);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'b-was-here' });
  });

  test('a writer that stalled after it took the lease cannot push its successor out of the record', async () => {
    const { state, stores } = stack();
    let wake = () => {};
    const asleep = new Promise<void>((resolve) => {
      wake = resolve;
    });
    let stalledOnce = false;
    // Run A takes the lease and then stalls before it has read the state: a frozen invocation.
    const stalling = {
      ...stores.stateStore,
      read: async () => {
        if (!stalledOnce) {
          stalledOnce = true;
          await asleep;
        }
        return stores.stateStore.read();
      }
    };
    const a = open(stores, 'run-a', { at: 1000, stateStore: stalling }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // A's lease ends. Run B takes it, claims the record and is at work.
    const b = await open(stores, 'run-b', { at: 1000 + LEASE + GUARD });
    await b.update(() => ({ phase: 'b-is-working' }));
    // A wakes up. The generation is the one it expects, and the record is readable. Its claim is still refused.
    wake();
    expect(await a).toBeInstanceOf(StageWriterReplacedError);
    expect(state.json<StageStateRecord>().writer?.holderId).toBe('run-b');
    // B is not disturbed.
    await b.update(() => ({ phase: 'b-is-done' }));
    expect(await b.confirm()).toEqual({ phase: 'b-is-done' });
  });

  test('a kept lease cannot be opened again without its tenure', async () => {
    const { stores } = stack();
    const first = await open(stores, 'run-1', { at: 1000 });
    await first.close({ keepLease: true });
    await expect(open(stores, 'run-1', { at: 2000 })).rejects.toThrow(/resumeTenureId/u);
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

describe('a change made with mutate', () => {
  test('a call that timed out and that AWS applies later: nobody acts on the stack before it has landed', async () => {
    const { clock, lease, state, stores } = stack();
    const timer = heldTimer();
    const a = await open(stores, 'run-a', { at: 1000, setTimer: timer.setTimer });
    await a.update((current) =>
      withOperationStarted(current, { phase: 'going-to-sleep', operation: operation('op-a'), before: { size: 2 } })
    );

    // AWS has the request and does not answer.
    let sent: AbortSignal | undefined;
    const changing = a.mutate('set the size of the service to 0', (signal) => {
      sent = signal;
      return new Promise<never>(() => {});
    });
    await until(() => timer.timers.length === 1);
    // The call has 15 seconds, a whole number of milliseconds, whatever its client is set to.
    expect(timer.timers[0]!.ms).toBe(RUNTIME_CALL_TIMEOUT_MS);
    expect(RUNTIME_CALL_TIMEOUT_MS).toBe(15_000);
    expect(sent?.aborted).toBe(false);
    const gaveUpAt = 1000 + RUNTIME_CALL_TIMEOUT_MS;
    clock.now = gaveUpAt;
    timer.timers[0]!.fire();
    const result = await changing;
    expect(result.outcome).toBe('unknown');
    // The request is aborted, so its client sends nothing more.
    expect(sent?.aborted).toBe(true);

    // The record says so, and the operation stays in flight for whoever comes next.
    expect(state.json<StageStateRecord>().features.example).toMatchObject({
      phase: 'going-to-sleep',
      operation: { id: 'op-a' },
      before: { size: 2 },
      unknownOutcome: { description: 'set the size of the service to 0' }
    });
    // The run looks at the service, sees the old size and would conclude that nothing happened. The writer does not
    // let it act on that: no further change, no "finished" in the record, and the lease is not given back.
    const refused = await a.mutate('set the size back', async () => 'done').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ChangeOutcomeUnknownError);
    expect(isBackOffError(refused)).toBe(true);
    await expect(a.update((current) => withOperationFinished(current, { phase: 'awake' }))).rejects.toBeInstanceOf(
      ChangeOutcomeUnknownError
    );
    await expect(a.confirm()).rejects.toBeInstanceOf(ChangeOutcomeUnknownError);
    await a.close();
    expect(lease.json<{ invocationId: string; released?: boolean }>()).toMatchObject({ invocationId: 'run-a' });
    expect(lease.json<{ released?: boolean }>().released).toBeUndefined();

    // AWS gets round to the request a minute after the client gave up.
    const service = { size: 2 };
    const appliedAt = gaveUpAt + 60_000;
    const sizeAt = (time: number) => {
      if (time >= appliedAt) service.size = 0;
      return service.size;
    };

    // A deploy tries every ten seconds from the moment the run ended. It gets the lease only after the request landed.
    let deployGotLeaseAt: number | undefined;
    for (let time = gaveUpAt + 1000; deployGotLeaseAt === undefined; time += 10_000) {
      clock.now = time;
      const deploy = await acquireStackLock({
        store: stores.leaseStore,
        invocationId: 'deploy-1',
        operation: 'deploy',
        now: () => clock.now,
        setRenewTimer: () => () => {}
      }).catch((error: unknown) => error);
      if (deploy instanceof StackLockedError) continue;
      deployGotLeaseAt = time;
      await (deploy as Awaited<ReturnType<typeof acquireStackLock>>).release();
    }
    expect(deployGotLeaseAt).toBeGreaterThanOrEqual(appliedAt);
    // Not before the lease has ended and the guard time has passed, counted from the confirm before the call.
    expect(deployGotLeaseAt).toBeGreaterThanOrEqual(1000 + LEASE + GUARD);
    expect(sizeAt(deployGotLeaseAt!)).toBe(0);

    // The next run is told that the outcome of a call is unknown, with the operation it belongs to.
    const next = await open(stores, 'run-next', { at: deployGotLeaseAt! + 1000 });
    expect(next.interrupted).toMatchObject({
      operation: { id: 'op-a' },
      before: { size: 2 },
      unknownOutcome: { description: 'set the size of the service to 0' }
    });
    // It reads the service, which now has the size the first run asked for, and closes the operation. The mark goes
    // with it.
    await next.update((current) => withOperationFinished(current, { phase: 'asleep' }));
    expect(state.json<StageStateRecord>().features.example?.unknownOutcome).toBeUndefined();
    await next.close();
    expect(lease.json<{ released?: boolean }>().released).toBe(true);
  });

  test('the next run cannot take the lease early either', async () => {
    const { clock, stores } = stack();
    const timer = heldTimer();
    const a = await open(stores, 'run-a', { at: 1000, setTimer: timer.setTimer });
    const changing = a.mutate('set the size of the service to 0', () => new Promise<never>(() => {}));
    await until(() => timer.timers.length === 1);
    clock.now = 1000 + RUNTIME_CALL_TIMEOUT_MS;
    timer.timers[0]!.fire();
    expect((await changing).outcome).toBe('unknown');
    // Keeping the lease for a later step of the same run is no way round it.
    await a.close({ keepLease: true });
    await expect(open(stores, 'run-a', { at: 20_000, resume: a.tenure })).rejects.toBeInstanceOf(StackLockLostError);
    await expect(open(stores, 'run-b', { at: 1000 + LEASE + GUARD - 1 })).rejects.toBeInstanceOf(StackLockedError);
    const b = await open(stores, 'run-b', { at: 1000 + LEASE + GUARD });
    // The feature had recorded no operation. The mark is in its state all the same.
    expect(b.interrupted).toBeUndefined();
    expect(b.state()?.unknownOutcome?.description).toBe('set the size of the service to 0');
  });

  test('nor can the same run, when the runtime runs its step again', async () => {
    const { clock, lease, stores } = stack();
    const timer = heldTimer();
    const a = await open(stores, 'run-a', { at: 1000, setTimer: timer.setTimer });
    await a.update((current) =>
      withOperationStarted(current, { phase: 'going-to-sleep', operation: operation('op-a'), before: { size: 2 } })
    );
    const changing = a.mutate('set the size of the service to 0', () => new Promise<never>(() => {}));
    await until(() => timer.timers.length === 1);
    clock.now = 1000 + RUNTIME_CALL_TIMEOUT_MS;
    timer.timers[0]!.fire();
    expect((await changing).outcome).toBe('unknown');
    await a.close();

    // The step fails and the runtime runs it again with the same holder ID, a few seconds later and until the end.
    for (const at of [20_000, 60_000, 1000 + LEASE + GUARD - 1]) {
      await expect(open(stores, 'run-a', { at })).rejects.toBeInstanceOf(StackLockedError);
    }
    // Waiting did not renew the lease: it ends 150 seconds after the confirm before the call.
    expect(lease.json<{ renewedAtMs: number }>().renewedAtMs).toBe(1000);
    const again = await open(stores, 'run-a', { at: 1000 + LEASE + GUARD });
    expect(again.interrupted).toMatchObject({
      operation: { id: 'op-a' },
      unknownOutcome: { description: 'set the size of the service to 0' }
    });
    await again.close();
  });

  test('a step that died while it held the lease is not handed it back before the lease has ended', async () => {
    const { stores } = stack();
    // The function ran out of time in the middle of a call: no close, no record of the outcome.
    await open(stores, 'run-a', { at: 1000 });
    await expect(open(stores, 'run-a', { at: 5000 })).rejects.toBeInstanceOf(StackLockedError);
    const again = await open(stores, 'run-a', { at: 1000 + LEASE + GUARD });
    await again.close();
  });

  test('a call AWS refuses is settled at once: the writer goes on and gives the lease back', async () => {
    const { lease, state, stores } = stack();
    const timer = heldTimer();
    const writer = await open(stores, 'run-1', { at: 1000, setTimer: timer.setTimer });
    const refused = await writer.mutate('tag the function', async () => {
      throw awsError('AccessDeniedException', 403);
    });
    expect(refused).toMatchObject({ outcome: 'refused', code: 'AccessDeniedException' });
    // The timer of a call that was answered is cancelled.
    expect(timer.timers.map(({ cancelled }) => cancelled)).toEqual([true]);
    for (const [name, status] of [
      ['ValidationException', 400],
      ['ResourceNotFoundException', 404],
      ['ResourceConflictException', 409],
      ['TooManyRequestsException', 429]
    ] as const) {
      const result = await writer.mutate('tag the function', async () => {
        throw awsError(name, status);
      });
      expect(result).toMatchObject({ outcome: 'refused', code: name });
    }
    // The writer is as good as before: it changes something else, records it and gives the lease back.
    expect(await writer.mutate('tag the function', async () => 'tagged')).toEqual({
      outcome: 'succeeded',
      value: 'tagged'
    });
    await writer.update(() => ({ phase: 'idle' }));
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'idle' });
    await writer.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
    // The next holder gets the lease right away.
    const next = await open(stores, 'run-2', { at: 1001 });
    await next.close();
  });

  test('an error that does not say whether AWS applied the call leaves the outcome unknown', async () => {
    for (const error of [
      awsError('ServiceException', 500),
      awsError('ServiceUnavailableException', 503),
      awsError('RequestTimeoutException', 408),
      awsError('RequestTimeout', 400),
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      Object.assign(new Error('Request aborted'), { name: 'AbortError' }),
      Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
      new TypeError('fetch failed'),
      'not even an error'
    ]) {
      const { lease, stores } = stack();
      const writer = await open(stores, 'run-1', { at: 1000 });
      const result = await writer.mutate('set the size of the service to 0', async () => {
        throw error;
      });
      expect(result).toEqual({ outcome: 'unknown', error });
      await writer.close();
      expect(lease.json<{ released?: boolean }>().released).toBeUndefined();
    }
  });

  test('an answer after a retry says nothing about the attempts before it: the lease is left to end', async () => {
    // The first attempt got no answer, the second one was refused: the first may still be applied.
    const first = stack();
    const refusedLate = await open(first.stores, 'run-1', { at: 1000 });
    const result = await refusedLate.mutate('set the size of the service to 0', async () => {
      throw awsError('ResourceConflictException', 409, 2);
    });
    expect(result.outcome).toBe('unknown');
    await refusedLate.close();
    expect(first.lease.json<{ released?: boolean }>().released).toBeUndefined();

    // The second attempt was applied. The writer goes on, and still does not give the lease back early.
    const second = stack();
    const appliedLate = await open(second.stores, 'run-2', { at: 1000 });
    const applied = await appliedLate.mutate('set the size of the service to 0', async () => ({
      $metadata: { httpStatusCode: 200, attempts: 2 }
    }));
    expect(applied.outcome).toBe('succeeded');
    await appliedLate.update(() => ({ phase: 'asleep' }));
    await appliedLate.close();
    expect(second.lease.json<{ invocationId: string; released?: boolean }>()).toMatchObject({ invocationId: 'run-2' });
    expect(second.lease.json<{ released?: boolean }>().released).toBeUndefined();
    await expect(open(second.stores, 'run-3', { at: 1000 + LEASE + GUARD - 1 })).rejects.toBeInstanceOf(
      StackLockedError
    );
  });

  test('the retries of an AWS client do not get the call past its 15 seconds', async () => {
    // Lambda's API, played by a server that takes 300 ms and then reports an internal error, which the client retries.
    const requestsAt: number[] = [];
    const server = createServer((_request, response) => {
      requestsAt.push(performance.now());
      setTimeout(() => {
        response.writeHead(500, { 'content-type': 'application/json', 'x-amzn-errortype': 'ServiceException' });
        response.end(JSON.stringify({ Message: 'internal error' }));
      }, 300);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = new LambdaClient({
      region: 'eu-west-1',
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      // Five attempts take 1.5 seconds and more. The client's own timeout is far away.
      maxAttempts: 5,
      requestHandler: { requestTimeout: 60_000 }
    });
    try {
      const { lease, stores } = stack();
      // The writer's 15 seconds, played thirty times faster: half a second.
      const delays: number[] = [];
      const writer = await open(stores, 'run-1', {
        at: 1000,
        setTimer: (callback, ms) => {
          delays.push(ms);
          const timer = setTimeout(callback, ms / 30);
          return () => clearTimeout(timer);
        }
      });
      const startedAt = performance.now();
      const result = await writer.mutate('tag the function', (abortSignal) =>
        client.send(
          new TagResourceCommand({
            Resource: 'arn:aws:lambda:eu-west-1:123456789012:function:example',
            Tags: { touched: 'now' }
          }),
          { abortSignal }
        )
      );
      const tookMs = performance.now() - startedAt;
      expect(delays).toEqual([RUNTIME_CALL_TIMEOUT_MS]);
      expect(result.outcome).toBe('unknown');
      // It ended when the time was up, in the middle of the retries, and not when the client ran out of attempts.
      expect(tookMs).toBeGreaterThanOrEqual(450);
      expect(tookMs).toBeLessThan(1000);
      expect(requestsAt.length).toBeGreaterThanOrEqual(1);
      expect(requestsAt.length).toBeLessThan(5);
      // Nothing is sent after it: the client's remaining attempts are cancelled with the same signal.
      const sentByThen = requestsAt.length;
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(requestsAt.length).toBe(sentByThen);
      expect(Math.max(...requestsAt) - startedAt).toBeLessThan(550);
      await writer.close();
      expect(lease.json<{ released?: boolean }>().released).toBeUndefined();
    } finally {
      client.destroy();
      server.closeAllConnections();
      server.close();
    }
  });

  test('checks the lease, the generation and the release before the call, and sends nothing when one fails', async () => {
    const { state, stores } = stack({ generation: 3 });
    const writer = await open(stores, 'run-1', { at: 1000 });
    await cliOperation(state);
    let called = false;
    const stale = await writer
      .mutate('tag the function', async () => {
        called = true;
      })
      .catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(StaleGenerationError);
    expect(called).toBe(false);
    await writer.close();
    await expect(writer.mutate('tag the function', async () => {})).rejects.toBeInstanceOf(StackLockLostError);
  });

  test('a call that throws before it sent anything is not trusted either', async () => {
    const { lease, stores } = stack();
    const writer = await open(stores, 'run-1', { at: 1000 });
    const result = await writer.mutate('tag the function', () => {
      throw new Error('a mistake in the feature');
    });
    expect(result.outcome).toBe('unknown');
    await writer.close();
    expect(lease.json<{ released?: boolean }>().released).toBeUndefined();
  });
});

describe('a writer that still uses confirm() and signal()', () => {
  test('does not give the lease back early once a signal it handed out has fired', async () => {
    const { lease, stores } = stack();
    let monotonic = 0;
    const writer = await open(stores, 'run-1', { at: 1000, monotonicNow: () => monotonic });
    await writer.confirm();
    // 20 ms are left of what the confirm covers. The call is still running when they are over.
    monotonic = LEASE - GUARD - 20;
    const signal = writer.signal();
    await until(() => signal.aborted);
    await writer.close();
    expect(lease.json<{ invocationId: string; released?: boolean }>()).toMatchObject({ invocationId: 'run-1' });
    expect(lease.json<{ released?: boolean }>().released).toBeUndefined();
  });

  test('gives the lease back when no signal fired', async () => {
    const { lease, stores } = stack();
    const writer = await open(stores, 'run-1', { at: 1000 });
    await writer.confirm();
    expect(writer.signal().aborted).toBe(false);
    await writer.close();
    expect(lease.json<{ released: boolean }>().released).toBe(true);
  });
});
