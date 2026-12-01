import { describe, expect, test } from 'bun:test';
import type { FeatureState, StageOperation } from '../stage-runtime/stage-state';
import { StaleGenerationError } from '../stage-runtime/stage-state';
import type { PowerBefore } from './contract';
import { powerDataOf, withRequest } from './decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from './fake-aws.fixture';
import {
  type PowerStateAccess,
  type TransitionOutcome,
  advanceSleep,
  advanceWake,
  beforeOf,
  mutateDirectly,
  OutcomeUnknownError
} from './transition';

const at = (iso: string) => Date.parse(iso);

/** A stage with its state record, and a clock the test moves. */
const setUp = () => {
  const stage = createFakeStage();
  let state: FeatureState | undefined;
  let nowMs = at('2026-12-01T18:00:00Z');
  let takenOver = false;
  const direct = mutateDirectly(new AbortController().signal);
  // What the run-time writer does when a deploy moved the generation: it refuses every change and every write.
  const assertNotTakenOver = () => {
    if (takenOver) throw new StaleGenerationError(1, 2);
  };
  const access: PowerStateAccess = {
    state: () => state,
    mutate: (description, call) => {
      assertNotTakenOver();
      return direct(description, call);
    },
    update: async (update: (current: FeatureState | undefined) => FeatureState) => {
      assertNotTakenOver();
      state = update(structuredClone(state));
      return state;
    }
  };
  const operation = (kind: 'sleep' | 'wake', id: string): StageOperation => ({
    id,
    kind,
    startedAt: new Date(nowMs).toISOString(),
    dueBy: new Date(nowMs + 40 * 60_000).toISOString()
  });
  const context = (op: StageOperation, requestId?: string) => ({
    aws: stage.aws,
    settings: FAKE_STAGE_SETTINGS,
    positivelyNonProduction: true,
    access,
    operation: op,
    ...(requestId && { requestId }),
    now: () => nowMs
  });
  /** Repeats a transition, letting AWS catch up between rounds, until it is no longer waiting. */
  const run = async (kind: 'sleep' | 'wake', id: string, extra: { clustersOnly?: boolean } = {}) => {
    const op = operation(kind, id);
    let outcome: TransitionOutcome = { status: 'waiting', waitSeconds: 0, waitingFor: '' };
    for (let round = 0; round < 20 && outcome.status === 'waiting'; round++) {
      outcome = kind === 'sleep' ? await advanceSleep(context(op)) : await advanceWake({ ...context(op), ...extra });
      stage.settle();
      nowMs += 20_000;
    }
    return outcome;
  };
  return {
    stage,
    access,
    operation,
    context,
    run,
    state: () => state,
    setState: (next: FeatureState | undefined) => {
      state = next;
    },
    advanceClock: (ms: number) => {
      nowMs += ms;
    },
    takeOver: () => {
      takenOver = true;
    },
    now: () => nowMs
  };
};

describe('going to sleep', () => {
  test('stops tasks first, then databases and instances, and records what was there before it changes anything', async () => {
    const { stage, context, operation, state } = setUp();
    const op = operation('sleep', 'sleep-1');

    expect(await advanceSleep(context(op))).toMatchObject({
      status: 'waiting',
      waitingFor: 'the tasks of api, worker to stop'
    });
    // The first round touched services only. Everything it will touch is already on record.
    expect(stage.changes).toEqual([
      'suspend service/shop-staging-api/api-svc true,true,true',
      'desiredCount api-svc 0',
      'desiredCount worker-svc 0'
    ]);
    expect(state()).toMatchObject({ phase: 'going-to-sleep', operation: { id: 'sleep-1' } });
    expect(beforeOf(state())).toEqual({
      services: [
        {
          resourceName: 'api',
          cluster: 'shop-staging-api',
          service: SERVICE_ARN('api'),
          desiredCount: 2,
          scaling: {
            resourceId: 'service/shop-staging-api/api-svc',
            suspended: { dynamicScalingIn: true, dynamicScalingOut: false, scheduledScaling: false }
          }
        },
        { resourceName: 'worker', cluster: 'shop-staging-worker', service: SERVICE_ARN('worker'), desiredCount: 1 }
      ],
      clusters: [{ resourceName: 'auroraDb', clusterId: 'shop-staging-auroradb' }],
      instances: [{ resourceName: 'mainDb', instanceId: 'shop-staging-maindb' }],
      // The second NAT zone is named in the settings but not in this stack.
      groups: [
        { resourceName: 'NAT instance 1', groupName: 'shop-staging-nat-0', use: 'nat', minSize: 1, desiredCapacity: 1 },
        { resourceName: 'bastion', groupName: 'shop-staging-bastion', use: 'bastion', minSize: 1, desiredCapacity: 1 }
      ]
    });

    stage.settle();
    expect(await advanceSleep(context(op))).toMatchObject({ status: 'waiting' });
    expect(stage.changes.slice(3)).toEqual([
      'stopCluster shop-staging-auroradb',
      'stopInstance shop-staging-maindb',
      'groupSize shop-staging-nat-0 0/0',
      'groupSize shop-staging-bastion 0/0'
    ]);
    stage.settle();
    expect(await advanceSleep(context(op))).toEqual({ status: 'done', phase: 'asleep' });
    expect(state()).toMatchObject({ phase: 'asleep' });
    expect(state()!.operation).toBeUndefined();
    const data = powerDataOf(state());
    expect(data.sleeps).toEqual([{ from: '2026-12-01T18:00:00.000Z' }]);
    // Never empty: a sleeping stage is not free.
    expect(data.stillBilling!.map(({ resourceName }) => resourceName)).toEqual([
      'auroraDb',
      'mainDb',
      'NAT instance 1',
      'api.loadBalancer',
      'Everything else'
    ]);
    expect(data.nextChangeAt).toBe('2026-12-02T07:00:00.000Z');
  });

  test('leaves a service that is not on Fargate with rolling updates running, and says so', async () => {
    const { stage, run, state } = setUp();
    stage.services.get(SERVICE_ARN('worker'))!.stoppable = false;
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(1);
    expect(beforeOf(state()).services.map(({ resourceName }) => resourceName)).toEqual(['api']);
    expect(powerDataOf(state()).stillBilling![0]).toMatchObject({ resourceName: 'worker' });
  });

  test('leaves a database that AWS cannot stop running, and one that is already stopped alone', async () => {
    const { stage, run, state } = setUp();
    stage.instances.get('shop-staging-maindb')!.cannotStop = 'it has read replicas';
    stage.clusters.get('shop-staging-auroradb')!.status = 'stopped';
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.changes.filter((call) => call.startsWith('stop'))).toEqual([]);
    expect(beforeOf(state())).toMatchObject({ clusters: [], instances: [] });
    expect(powerDataOf(state()).stillBilling![0]).toEqual({
      resourceName: 'mainDb',
      reason: 'AWS cannot stop this database: it has read replicas. It keeps running.',
      monthlyUsd: null
    });
    // The cluster someone else stopped is not started by the wake either.
    await run('wake', 'wake-1');
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('stopped');
  });

  test('a database busy with a backup does not keep the stage from sleeping; it stays on record to be stopped later', async () => {
    const { stage, context, operation, state, advanceClock } = setUp();
    stage.instances.get('shop-staging-maindb')!.status = 'backing-up';
    const op = operation('sleep', 'sleep-1');
    await advanceSleep(context(op));
    stage.settle();
    await advanceSleep(context(op));
    stage.settle();
    expect(await advanceSleep(context(op))).toMatchObject({ status: 'waiting', waitingFor: 'mainDb to stop' });
    advanceClock(41 * 60_000);
    expect(await advanceSleep(context(op))).toEqual({ status: 'done', phase: 'asleep' });
    expect(beforeOf(state()).instances).toHaveLength(1);
    expect(powerDataOf(state()).stillBilling![0]).toMatchObject({ resourceName: 'mainDb' });
    expect(powerDataOf(state()).stillBilling![0]!.reason).toContain('still running');
  });

  test('a change AWS refuses does not keep the other resources awake, and is reported in plain words', async () => {
    const { stage, run, state } = setUp();
    stage.refuse.set('stopInstance shop-staging-maindb', 'AccessDeniedException');
    expect(await run('sleep', 'sleep-1')).toEqual({
      status: 'failed',
      message: 'AWS refused to stop the database mainDb (AccessDeniedException).'
    });
    expect(stage.clusters.get('shop-staging-auroradb')!.status).not.toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')!.desiredCapacity).toBe(0);
    expect(state()).toMatchObject({
      phase: 'going-to-sleep',
      failure: { kind: 'sleep', message: 'AWS refused to stop the database mainDb (AccessDeniedException).' }
    });
    expect(state()!.operation).toBeUndefined();
  });

  test('a service AWS refuses to stop keeps the databases running: its tasks still need them', async () => {
    const { stage, run, state } = setUp();
    stage.refuse.set('desiredCount api-svc 0', 'AccessDeniedException');
    expect(await run('sleep', 'sleep-1')).toEqual({
      status: 'failed',
      message: 'AWS refused to stop the tasks of api (AccessDeniedException).'
    });
    // The other service stopped. The databases and the way out to the internet were not touched.
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(0);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')!.desiredCapacity).toBe(1);
    expect(state()).toMatchObject({ phase: 'going-to-sleep', failure: { kind: 'sleep' } });
  });

  test('a scaling target the role cannot reach is skipped: the service still stops', async () => {
    const { stage, run, state } = setUp();
    stage.refuse.set('suspend service/shop-staging-api/api-svc true,true,true', 'AccessDeniedException');
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
    expect(beforeOf(state()).services[0]!.scaling).toBeUndefined();
  });

  test('a run that was stopped half-way is finished by the next one, with the counts from before the first', async () => {
    const { stage, context, operation, run, state } = setUp();
    // The first run stops the tasks and dies.
    await advanceSleep(context(operation('sleep', 'sleep-1')));
    stage.settle();
    expect(state()).toMatchObject({ phase: 'going-to-sleep', operation: { id: 'sleep-1' } });
    // The second run takes the operation over. It must not record the 0 it finds as the count to restore.
    expect(await run('sleep', 'sleep-2')).toEqual({ status: 'done', phase: 'asleep' });
    expect(beforeOf(state()).services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('stopped');
    expect(stage.changes.filter((call) => call.startsWith('desiredCount'))).toHaveLength(2);
  });

  test('stops without changing anything more when a newer request replaced its own', async () => {
    const { stage, context, operation, setState } = setUp();
    setState(
      withRequest(undefined, {
        target: 'awake',
        source: 'manual',
        awakeHours: FAKE_STAGE_SETTINGS.awakeHours,
        positivelyNonProduction: true,
        nowMs: at('2026-12-01T18:00:00Z')
      })
    );
    expect(await advanceSleep(context(operation('sleep', 'sleep-1'), 'asleep-schedule-20261201T180000Z'))).toEqual({
      status: 'superseded'
    });
    expect(stage.changes).toEqual([]);
  });

  test('stops at once when a deploy took over', async () => {
    const { stage, context, operation, takeOver } = setUp();
    const op = operation('sleep', 'sleep-1');
    await advanceSleep(context(op));
    stage.settle();
    takeOver();
    await expect(advanceSleep(context(op))).rejects.toBeInstanceOf(StaleGenerationError);
    expect(stage.changes.filter((call) => call.startsWith('stop'))).toEqual([]);
  });

  test('a call without a clear answer ends the round: nothing more is changed, read or recorded', async () => {
    const { stage, context, operation, state } = setUp();
    // The request to stop the first service is lost on its way back. AWS applied it.
    stage.noAnswer.set('desiredCount api-svc 0', 'applied');
    const op = operation('sleep', 'sleep-1');
    await expect(advanceSleep(context(op))).rejects.toBeInstanceOf(OutcomeUnknownError);
    // The worker was next. It was not touched, and no failure was written.
    expect(stage.changes).toEqual([
      'suspend service/shop-staging-api/api-svc true,true,true',
      'desiredCount api-svc 0'
    ]);
    expect(state()).toMatchObject({ phase: 'going-to-sleep', operation: { id: 'sleep-1' } });
    expect(state()!.failure).toBeUndefined();
  });

  test('the run after a call without a clear answer reads what is there and finishes, whether AWS applied the call or not', async () => {
    for (const fate of ['applied', 'dropped'] as const) {
      const { stage, context, operation, run, state } = setUp();
      stage.noAnswer.set('desiredCount api-svc 0', fate);
      await advanceSleep(context(operation('sleep', 'sleep-1'))).catch(() => {});
      stage.noAnswer.clear();
      stage.settle();
      expect(await run('sleep', 'sleep-2')).toEqual({ status: 'done', phase: 'asleep' });
      expect([...stage.services.values()].map(({ running }) => running)).toEqual([0, 0]);
      // The counts to restore are still the ones from before the first run.
      expect(beforeOf(state()).services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
      // The stop was sent a second time only where the first never arrived.
      expect(stage.changes.filter((call) => call === 'desiredCount api-svc 0')).toHaveLength(1);
    }
  });

  test('a throttled change is asked again in the next round, and the order of the steps holds', async () => {
    const { stage, context, operation, run, state } = setUp();
    stage.refuse.set('suspend service/shop-staging-api/api-svc true,true,true', 'ThrottlingException');
    const op = operation('sleep', 'sleep-1');
    expect(await advanceSleep(context(op))).toMatchObject({ status: 'waiting' });
    // The API keeps its tasks until its scaling is suspended. The worker has no scaling and stops.
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(0);
    expect(state()!.failure).toBeUndefined();
    stage.refuse.clear();
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
  });
});

describe('waking', () => {
  const asleep = async () => {
    const world = setUp();
    await world.run('sleep', 'sleep-1');
    world.stage.changes.length = 0;
    world.advanceClock(13 * 3_600_000);
    return world;
  };

  test('starts instances and databases first, tasks once the databases run, and scaling once the tasks are healthy', async () => {
    const { stage, context, operation, state, now } = await asleep();
    const op = operation('wake', 'wake-1');
    expect(await advanceWake(context(op))).toMatchObject({ status: 'waiting' });
    expect(stage.changes).toEqual([
      'groupSize shop-staging-nat-0 1/1',
      'groupSize shop-staging-bastion 1/1',
      'startCluster shop-staging-auroradb',
      'startInstance shop-staging-maindb'
    ]);
    expect(state()).toMatchObject({ phase: 'waking', operation: { id: 'wake-1' } });

    stage.settle();
    expect(await advanceWake(context(op))).toMatchObject({
      status: 'waiting',
      waitingFor: 'api, worker to be healthy'
    });
    expect(stage.changes.slice(4)).toEqual(['desiredCount api-svc 2', 'desiredCount worker-svc 1']);

    // The tasks run, but the load balancer does not see the API as healthy yet.
    stage.settle();
    stage.services.get(SERVICE_ARN('api'))!.unhealthy = 1;
    expect(await advanceWake(context(op))).toMatchObject({ status: 'waiting', waitingFor: 'api to be healthy' });
    expect(stage.scaling.get('service/shop-staging-api/api-svc')).toEqual({
      dynamicScalingIn: true,
      dynamicScalingOut: true,
      scheduledScaling: true
    });

    stage.services.get(SERVICE_ARN('api'))!.unhealthy = 0;
    expect(await advanceWake(context(op))).toEqual({ status: 'done', phase: 'awake' });
    // The flags as they were before the sleep, not all off.
    expect(stage.scaling.get('service/shop-staging-api/api-svc')).toEqual({
      dynamicScalingIn: true,
      dynamicScalingOut: false,
      scheduledScaling: false
    });
    expect(state()).toMatchObject({ phase: 'awake' });
    expect(state()!.before).toBeUndefined();
    const data = powerDataOf(state());
    expect(data.sleeps).toEqual([{ from: '2026-12-01T18:00:00.000Z', to: new Date(now()).toISOString() }]);
    expect(data.lastWakeSeconds).toBe(0);
    expect(stage.metrics).toEqual([{ name: 'WakeSeconds', value: 0 }]);
  });

  test('puts a value back only where it is still the one the sleep set', async () => {
    const { stage, run, state } = await asleep();
    // While the stage slept, someone scaled the worker by hand, resumed the API's scaling, and resized the bastion.
    stage.services.get(SERVICE_ARN('worker'))!.desired = 3;
    stage.scaling.set('service/shop-staging-api/api-svc', {
      dynamicScalingIn: false,
      dynamicScalingOut: false,
      scheduledScaling: false
    });
    Object.assign(stage.groups.get('shop-staging-bastion')!, { minSize: 0, desiredCapacity: 2 });
    stage.settle();
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(3);
    expect(stage.scaling.get('service/shop-staging-api/api-svc')!.dynamicScalingIn).toBe(false);
    expect(stage.groups.get('shop-staging-bastion')).toMatchObject({ minSize: 0, desiredCapacity: 2 });
    expect(stage.changes).not.toContain('desiredCount worker-svc 1');
    expect(state()!.before).toBeUndefined();
  });

  test('waits for a database that is still stopping, then starts it', async () => {
    const world = setUp();
    const { stage, context, operation, run } = world;
    const sleep = operation('sleep', 'sleep-1');
    await advanceSleep(context(sleep));
    stage.settle();
    await advanceSleep(context(sleep));
    // Both databases are `stopping` when the wake begins.
    const wake = operation('wake', 'wake-1');
    expect(await advanceWake(context(wake))).toMatchObject({ status: 'waiting' });
    expect(stage.changes.filter((call) => call.startsWith('start'))).toEqual([]);
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
  });

  test('for a delete it starts only the Aurora cluster, and leaves the rest as it is', async () => {
    const { stage, run, state } = await asleep();
    expect(await run('wake', 'wake-1', { clustersOnly: true })).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.changes).toEqual(['startCluster shop-staging-auroradb']);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
    expect(state()!.before).toBeUndefined();
  });

  test('a wake that takes too long is reported, and the next one continues', async () => {
    const { stage, context, operation, run, state, advanceClock } = await asleep();
    const op = operation('wake', 'wake-1');
    await advanceWake(context(op));
    advanceClock(41 * 60_000);
    expect(await advanceWake(context(op))).toEqual({
      status: 'failed',
      message: 'NAT instance 1, bastion, auroraDb, mainDb did not start in time.'
    });
    expect(state()).toMatchObject({ phase: 'waking', failure: { kind: 'wake' } });
    stage.settle();
    expect(await run('wake', 'wake-2')).toEqual({ status: 'done', phase: 'awake' });
    expect(state()!.failure).toBeUndefined();
  });

  test('asking an awake stage to wake changes nothing, not even since when it is awake', async () => {
    const { stage, context, operation, state, setState } = setUp();
    setState({ phase: 'awake', data: { since: '2026-12-01T07:00:00.000Z' } });
    expect(await advanceWake(context(operation('wake', 'wake-1')))).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.changes).toEqual([]);
    expect(state()).toEqual({ phase: 'awake', data: { since: '2026-12-01T07:00:00.000Z' } });
  });

  test('a wake in the middle of going to sleep puts back what was already stopped', async () => {
    const { stage, context, operation, run, state } = setUp();
    await advanceSleep(context(operation('sleep', 'sleep-1')));
    stage.settle();
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect([...stage.services.values()].map(({ desired }) => desired)).toEqual([2, 1]);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    // The stage never slept, so there is no sleep to count and no wake time to report.
    expect(powerDataOf(state()).sleeps).toEqual([]);
    expect(powerDataOf(state()).lastWakeSeconds).toBeUndefined();
    expect(stage.metrics).toEqual([]);
  });

  test('a second sleep after a wake records fresh values', async () => {
    const { stage, run, state } = await asleep();
    await run('wake', 'wake-1');
    stage.services.get(SERVICE_ARN('api'))!.desired = 4;
    stage.settle();
    expect(await run('sleep', 'sleep-2')).toEqual({ status: 'done', phase: 'asleep' });
    expect((state()!.before as unknown as PowerBefore).services[0]!.desiredCount).toBe(4);
    expect(powerDataOf(state()).sleeps).toHaveLength(2);
  });
});
