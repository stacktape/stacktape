import { describe, expect, test } from 'bun:test';
import type { DurableContext } from '@aws/durable-execution-sdk-js';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { type StageStateRecord, emptyStageState } from '../stage-runtime/stage-state';
import type { StagePowerSettings } from './contract';
import { powerDataOf, withRequest } from './decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from './fake-aws.fixture';
import { runStagePower } from './index';
import { beforeOf } from './transition';

const released = JSON.stringify({ released: true, releasedAtMs: 0 });

/**
 * A durable context that runs every step once and lets AWS catch up during a wait, like time passing between the
 * invocations of a real run.
 */
const durableContext = (onWait: (name: string) => void, runName = 'run-1') => {
  const steps: string[] = [];
  const context = {
    executionContext: {
      durableExecutionArn: `arn:aws:lambda:eu-west-1:111111111111:function:f:1/durable-execution/${runName}/abc`
    },
    step: async (name: string, run: () => Promise<unknown>) => {
      steps.push(name);
      return run();
    },
    wait: async (name: string) => {
      steps.push(name);
      onWait(name);
    }
  } as unknown as DurableContext;
  return { context, steps };
};

const REVISION = 'revision-1';

const setUp = ({
  settings = FAKE_STAGE_SETTINGS,
  production = false
}: { settings?: StagePowerSettings; production?: boolean } = {}) => {
  let nowMs = Date.parse('2026-12-01T18:00:00Z');
  const stage = createFakeStage({ clock: () => nowMs });
  // The time S3 reports. The lock decides from it whether a lease has ended.
  const clock = { now: nowMs };
  const lease = createMemoryRecordStore({ body: released, runtime: true, clock });
  const state = createMemoryRecordStore({
    body: JSON.stringify({ ...emptyStageState(), generation: 3, settingsRevision: REVISION }),
    runtime: true,
    clock
  });
  const backup = createMemoryRecordStore({ body: '{}', runtime: true, clock });
  const cloudFormation = { status: 'UPDATE_COMPLETE' };
  const run = (event: unknown, runName?: string, onWait: (name: string) => void = () => {}) => {
    const { context, steps } = durableContext((name) => {
      stage.settle();
      nowMs += 20_000;
      clock.now = nowMs;
      onWait(name);
    }, runName);
    return runStagePower(event, context, {
      aws: stage.aws,
      stores: {
        leaseStore: lease.store,
        stateStore: state.store,
        backupStore: backup.store,
        settingsRevision: REVISION,
        stackStatus: async () => cloudFormation.status
      },
      readSettings: async () => ({ power: settings, positivelyNonProduction: !production }),
      now: () => nowMs,
      log: () => {}
    }).then((result) => ({ result, steps }));
  };
  const power = () => state.json<StageStateRecord>().features['stage-power'];
  const passTime = (ms: number) => {
    nowMs += ms;
    clock.now = nowMs;
  };
  return { stage, lease, state, cloudFormation, run, power, passTime, now: () => nowMs };
};

describe('a run of the stage-power workflow', () => {
  test('refuses an input that is not sleep or wake, and reads nothing else from it', async () => {
    const { stage, run } = setUp();
    for (const event of [null, {}, { action: 'delete' }, { action: 'sleep', subjectId: 7 }]) {
      expect((await run(event)).result).toMatchObject({ outcome: 'refused' });
    }
    // A resource named in the input is ignored: the run stops what the settings name, nothing else.
    const { result } = await run({
      action: 'sleep',
      service: 'arn:aws:ecs:eu-west-1:1:service/other/other',
      cluster: 'other'
    });
    expect(result).toMatchObject({ outcome: 'asleep' });
    expect(stage.changes.some((call) => call.includes('other'))).toBe(false);
  });

  test('started without a request (the Console button), it records the request itself and puts the stage to sleep', async () => {
    const { stage, run, power, lease } = setUp();
    const { result } = await run({ action: 'sleep' });
    expect(result).toMatchObject({ outcome: 'asleep' });
    expect([...stage.services.values()].map(({ running }) => running)).toEqual([0, 0]);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('stopped');
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
    expect(power()).toMatchObject({ phase: 'asleep' });
    const data = powerDataOf(power());
    expect(data).toMatchObject({
      request: { target: 'asleep', source: 'manual' },
      why: 'manual',
      // A sleep by hand lasts until the schedule's next wake-up, which starts 12 minutes before 08:00 because the
      // sleep stops databases.
      heldAsleepUntil: '2026-12-02T06:48:00.000Z',
      nextChangeAt: '2026-12-02T06:48:00.000Z'
    });
    // The lease is given back: a deploy can start at once.
    expect(lease.json<{ released?: boolean }>().released).toBe(true);
  });

  test('wakes the stage, gives the lease back, and records how long it took', async () => {
    const { stage, run, power, lease } = setUp();
    await run({ action: 'sleep' }, 'sleep-run');
    const { result } = await run({ action: 'wake' }, 'wake-run');
    expect(result).toMatchObject({ outcome: 'awake' });
    expect([...stage.services.values()].map(({ running }) => running)).toEqual([2, 1]);
    expect(power()).toMatchObject({ phase: 'awake' });
    expect(power()!.before).toBeUndefined();
    expect(powerDataOf(power()).lastWakeSeconds).toBeGreaterThan(0);
    expect(powerDataOf(power()).heldAwakeUntil).toBeTruthy();
    expect(lease.json<{ released?: boolean }>()).toMatchObject({ released: true });
  });

  test('a run for a request that was replaced ends without touching anything', async () => {
    const { stage, state, run } = setUp();
    const record = state.json<StageStateRecord>();
    record.features['stage-power'] = withRequest(undefined, {
      target: 'awake',
      source: 'manual',
      awakeHours: FAKE_STAGE_SETTINGS.awakeHours,
      stopsDatabase: false,
      positivelyNonProduction: true,
      nowMs: Date.parse('2026-12-01T18:00:30Z')
    });
    state.set(JSON.stringify(record));
    const { result, steps } = await run({ action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' });
    expect(result).toEqual({ outcome: 'superseded', reason: 'newer-request' });
    expect(steps).toEqual(['read-settings', 'request']);
    expect(stage.changes).toEqual([]);
  });

  test('a wake that arrives while the stage goes to sleep stops the sleep run at its next round', async () => {
    const { stage, state, run, power } = setUp();
    let asked = false;
    const { result } = await run({ action: 'sleep' }, 'sleep-run', () => {
      if (asked) return;
      asked = true;
      // Someone runs `stacktape stage wake`: the request goes to the state record without the lease.
      const record = state.json<StageStateRecord>();
      record.features['stage-power'] = withRequest(record.features['stage-power'], {
        target: 'awake',
        source: 'manual',
        awakeHours: FAKE_STAGE_SETTINGS.awakeHours,
        stopsDatabase: false,
        positivelyNonProduction: true,
        nowMs: Date.parse('2026-12-01T18:00:20Z')
      });
      state.set(JSON.stringify(record));
    });
    expect(result).toEqual({ outcome: 'superseded', reason: 'newer-request' });
    // The tasks were stopped, the databases were not: the wake run puts back what is on record.
    expect(stage.changes.filter((call) => call.startsWith('stop'))).toEqual([]);
    expect(power()).toMatchObject({ phase: 'going-to-sleep' });
    expect(power()!.operation).toBeUndefined();
    expect(beforeOf(power()).services).toHaveLength(2);

    const wake = await run({ action: 'wake', subjectId: powerDataOf(power()).request!.id }, 'wake-run');
    expect(wake.result).toMatchObject({ outcome: 'awake' });
    expect(stage.services.get(SERVICE_ARN('api'))!.running).toBe(2);
  });

  test('backs off while a deploy holds the lock, and leaves the request for the next check', async () => {
    const { stage, lease, run, power, now } = setUp();
    // A deploy renews its lock all the time.
    const hold = () => lease.set(JSON.stringify({ invocationId: 'cli-1', operation: 'deploy', renewedAtMs: now() }));
    hold();
    const { result, steps } = await run({ action: 'sleep' }, 'sleep-run', hold);
    expect(result).toEqual({ outcome: 'backed-off', reason: 'StackLockedError' });
    expect(steps.filter((step) => step.startsWith('round-'))).toHaveLength(12);
    expect(stage.changes).toEqual([]);
    expect(power()).toMatchObject({ phase: 'awake', data: { request: { target: 'asleep' } } });
    expect(lease.json<{ invocationId: string }>().invocationId).toBe('cli-1');
  });

  test('stops when a deploy moved the generation between two rounds', async () => {
    const { stage, state, run } = setUp();
    let moved = false;
    const { result } = await run({ action: 'sleep' }, 'sleep-run', () => {
      if (moved) return;
      moved = true;
      const record = state.json<StageStateRecord>();
      state.set(JSON.stringify({ ...record, generation: record.generation + 1 }));
    });
    expect(result).toEqual({ outcome: 'superseded', reason: 'StaleGenerationError' });
    expect(stage.changes.filter((call) => call.startsWith('stop'))).toEqual([]);
  });

  test('gives the lease back after every round, so a deploy gets in while a database stops', async () => {
    const { lease, run } = setUp();
    const duringWaits: boolean[] = [];
    const { result, steps } = await run({ action: 'sleep' }, 'sleep-run', () => {
      duringWaits.push(lease.json<{ released?: boolean }>().released === true);
    });
    expect(result).toMatchObject({ outcome: 'asleep' });
    expect(steps.filter((step) => step.startsWith('wait-')).length).toBeGreaterThan(1);
    expect(duringWaits.every(Boolean)).toBe(true);
  });

  test('a round that finds the lease held by another run tries again, and the transition goes on', async () => {
    const { stage, lease, run, now } = setUp();
    let held = 0;
    const { result, steps } = await run({ action: 'sleep' }, 'sleep-run', (name) => {
      // Between the first two rounds another run holds the lease for one round's time, then gives it back.
      if (name === 'wait-1') {
        lease.set(
          JSON.stringify({
            invocationId: 'another-run',
            operation: 'stage wake',
            renewedAtMs: now(),
            kind: 'runtime',
            tenureId: 'another-tenure',
            fence: 7
          })
        );
        held++;
      } else if (name.startsWith('lease-busy-')) {
        lease.set(JSON.stringify({ released: true, releasedAtMs: now(), fence: 7 }));
      }
    });
    expect(held).toBe(1);
    expect(steps.filter((step) => step.startsWith('lease-busy-'))).toHaveLength(1);
    expect(result).toMatchObject({ outcome: 'asleep' });
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
  });

  test('never puts a production stage to sleep, but wakes one that sleeps', async () => {
    const { stage, run } = setUp({ production: true });
    expect((await run({ action: 'sleep' })).result).toEqual({ outcome: 'refused', reason: 'production' });
    expect(stage.changes).toEqual([]);
    expect((await run({ action: 'wake' })).result).toMatchObject({ outcome: 'awake' });
  });

  test('reports a failure in the state record and gives the lease back', async () => {
    const { stage, run, power, lease } = setUp();
    stage.refuse.set('stopCluster shop-staging-auroradb', 'InvalidDBClusterStateFault');
    const { result } = await run({ action: 'sleep' });
    expect(result).toEqual({
      outcome: 'failed',
      message: 'AWS refused to stop the database auroraDb (InvalidDBClusterStateFault).'
    });
    expect(power()).toMatchObject({ phase: 'going-to-sleep', failure: { kind: 'sleep' } });
    expect(lease.json<{ released?: boolean }>().released).toBe(true);
  });

  test('a run that the check started for an earlier state of the stack does nothing', async () => {
    const { stage, state, run, power } = setUp();
    const record = state.json<StageStateRecord>();
    record.features['stage-power'] = {
      phase: 'awake',
      data: {
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        }
      }
    };
    // A deploy ran after the check decided: the record is one generation on.
    state.set(JSON.stringify({ ...record, generation: 4 }));
    const { result } = await run({
      action: 'sleep',
      subjectId: 'asleep-schedule-20261201T180000Z',
      authorizedBy: { generation: 3 }
    });
    expect(result).toEqual({ outcome: 'backed-off', reason: 'StaleGenerationError' });
    expect(stage.changes).toEqual([]);
    expect(power()).toMatchObject({ phase: 'awake' });
  });

  test('waits while CloudFormation is changing the stack, and gives up without touching anything', async () => {
    const { stage, cloudFormation, run } = setUp();
    cloudFormation.status = 'UPDATE_IN_PROGRESS';
    const { result, steps } = await run({ action: 'sleep' });
    expect(result).toEqual({ outcome: 'backed-off', reason: 'StackNotSettledError' });
    expect(steps.filter((step) => step.startsWith('round-'))).toHaveLength(12);
    expect(stage.changes).toEqual([]);
  });

  test('a change without a clear answer ends the run: nothing more is changed or recorded, and the lease is left to end', async () => {
    const { stage, lease, run, power } = setUp();
    // The answer to the first stop is lost. AWS may have applied it.
    stage.noAnswer.set('desiredCount api-svc 0', 'applied');
    const { result, steps } = await run({ action: 'sleep' }, 'sleep-run-1');
    expect(result).toEqual({ outcome: 'backed-off', reason: 'outcome-unknown' });
    expect(steps.filter((step) => step.startsWith('round-'))).toEqual(['round-1']);
    // The worker's tasks and the databases were next. Nothing touched them.
    expect(stage.changes.at(-1)).toBe('desiredCount api-svc 0');
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(1);
    expect(power()).toMatchObject({
      phase: 'going-to-sleep',
      operation: { kind: 'sleep' },
      unknownOutcome: { description: 'stop the tasks of api' }
    });
    expect(power()!.failure).toBeUndefined();
    // Not given back: nobody gets the lease before it has ended and the guard time has passed.
    expect(lease.json<{ released?: boolean; invocationId?: string }>()).toMatchObject({
      invocationId: expect.stringContaining('sleep-run-1')
    });
    expect(lease.json<{ released?: boolean }>().released).toBeUndefined();
  });

  test('the run after it gets the lease only once it has ended, reads the resources and finishes the sleep', async () => {
    const { stage, state, run, power, passTime, now } = setUp();
    stage.noAnswer.set('desiredCount api-svc 0', 'dropped');
    await run({ action: 'sleep' }, 'sleep-run-1');
    stage.noAnswer.clear();
    const leftAt = now();
    const changesLeft = stage.changes.length;
    const subjectId = powerDataOf(state.json<StageStateRecord>().features['stage-power']).request!.id;

    // The next run starts a minute later. Until 150 seconds have passed since the first run last renewed its lease,
    // it finds the lease held and changes nothing.
    passTime(60_000);
    const changedTooEarly: boolean[] = [];
    const { result, steps } = await run({ action: 'sleep', subjectId }, 'sleep-run-2', () => {
      if (now() - leftAt < 150_000) changedTooEarly.push(stage.changes.length > changesLeft);
    });
    expect(changedTooEarly.length).toBeGreaterThan(3);
    expect(changedTooEarly.some(Boolean)).toBe(false);
    expect(steps.filter((step) => step.startsWith('lease-busy-')).length).toBeGreaterThan(3);
    expect(result).toMatchObject({ outcome: 'asleep' });
    // AWS never got the first request, so this run sent it again, and kept the counts from before the first run.
    expect(stage.services.get(SERVICE_ARN('api'))!.running).toBe(0);
    expect(beforeOf(power()).services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
    expect(power()!.unknownOutcome).toBeUndefined();
    expect(power()!.operation).toBeUndefined();
  });

  test('a step that runs again after its own call got no clear answer opens no writer', async () => {
    const { stage, lease, run, power } = setUp();
    stage.noAnswer.set('desiredCount api-svc 0', 'applied');
    await run({ action: 'sleep' }, 'sleep-run-1');
    stage.noAnswer.clear();
    const lockBefore = lease.get();
    const changesBefore = stage.changes.length;
    // The runtime runs the same run's step again. The lock still carries this run's name.
    const subjectId = powerDataOf(power()).request!.id;
    const { result } = await run({ action: 'sleep', subjectId }, 'sleep-run-1');
    expect(result).toEqual({ outcome: 'backed-off', reason: 'outcome-unknown' });
    expect(lease.get()).toBe(lockBefore);
    expect(stage.changes).toHaveLength(changesBefore);
  });

  test('a step that died holding the lease does not get it back before the lease has ended (PR #587 review, finding 9)', async () => {
    const { stage, lease, run, now } = setUp();
    const runArn = 'arn:aws:lambda:eu-west-1:111111111111:function:f:1/durable-execution/sleep-run-1/abc';
    // The function ran out of time in the middle of a call of round 1: no close, no mark of the outcome. The runtime
    // runs the step again, as the same run.
    lease.set(
      JSON.stringify({
        invocationId: `${runArn}#1#died`,
        operation: 'stage sleep',
        renewedAtMs: now(),
        kind: 'runtime',
        tenureId: 'died',
        fence: 4
      }),
      { writtenAtMs: now() }
    );
    const diedAt = now();
    const changedEarly: boolean[] = [];
    const { result, steps } = await run({ action: 'sleep' }, 'sleep-run-1', () => {
      if (now() - diedAt < 150_000) changedEarly.push(stage.changes.length > 0);
    });
    expect(changedEarly.length).toBeGreaterThan(5);
    expect(changedEarly.some(Boolean)).toBe(false);
    expect(steps.filter((step) => step.startsWith('lease-busy-')).length).toBeGreaterThan(5);
    expect(result).toMatchObject({ outcome: 'asleep' });
  });

  test('a sleep by hand from the Console is refused on a stage a rollback left marked as production', async () => {
    const { stage, state, run } = setUp();
    const record = state.json<StageStateRecord>();
    record.features['stage-power'] = { phase: 'awake' };
    record.production = { since: '2026-12-01T12:00:00.000Z', why: 'rolled back' };
    state.set(JSON.stringify(record));
    expect((await run({ action: 'sleep' })).result).toEqual({ outcome: 'refused', reason: 'production' });
    expect(stage.changes).toEqual([]);
  });

  test('a sleep run for a request of the evening that starts in the morning changes nothing (PR #587 review, finding 5)', async () => {
    const { stage, state, run, passTime } = setUp();
    const record = state.json<StageStateRecord>();
    record.features['stage-power'] = {
      phase: 'awake',
      data: {
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        }
      }
    };
    state.set(JSON.stringify(record));
    // 08:30 in Prague the next morning.
    passTime(13.5 * 3_600_000);
    const { result } = await run({ action: 'sleep', subjectId: 'asleep-schedule-20261201T180000Z' });
    expect(result).toEqual({ outcome: 'superseded', reason: 'newer-request' });
    expect(stage.changes).toEqual([]);
  });

  test('continues the operation a run before it left in flight, with what that run saved', async () => {
    const { stage, state, lease, run, power, now } = setUp();
    // The first run stops the tasks and is killed before its second round.
    let killed = false;
    await run({ action: 'sleep' }, 'sleep-run-1', () => {
      if (killed) return;
      killed = true;
      throw new Error('killed');
    }).catch(() => {});
    expect(power()).toMatchObject({ phase: 'going-to-sleep', operation: { kind: 'sleep' } });
    // It died in the middle of a round, 100 seconds ago, so its lease is still there. Nobody takes a run's lease over
    // before 150 seconds have passed since it was last renewed.
    lease.set(
      JSON.stringify({
        invocationId: 'arn:aws:lambda:eu-west-1:111111111111:function:f:1/durable-execution/sleep-run-1/abc',
        operation: 'stage sleep',
        renewedAtMs: now() - 100_000,
        kind: 'runtime',
        tenureId: 'dead-tenure',
        fence: 2
      }),
      { writtenAtMs: now() - 100_000 }
    );
    // The check starts another run for the same request.
    const record = state.json<StageStateRecord>();
    const { result, steps } = await run(
      { action: 'sleep', subjectId: powerDataOf(record.features['stage-power']).request!.id },
      'sleep-run-2',
      () => {}
    );
    // 100, 120 and 140 seconds after the renewal the lease is still the dead run's. At 160 it is taken over.
    expect(steps.filter((step) => step.startsWith('lease-busy-'))).toHaveLength(3);
    expect(result).toMatchObject({ outcome: 'asleep' });
    expect(beforeOf(power()).services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
  });
});
