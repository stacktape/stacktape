import { describe, expect, test } from 'bun:test';
import { databasesBeingMoved } from '../databaseResize/contract';
import type { FeatureState, StageOperation } from '../stage-runtime/stage-state';
import { StaleGenerationError } from '../stage-runtime/stage-state';
import type { PowerBefore } from './contract';
import { powerDataOf, withRequest } from './decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from './fake-aws.fixture';
import {
  type PowerStateAccess,
  type TransitionOutcome,
  type WakeMode,
  advanceSleep,
  advanceWake,
  beforeOf,
  mutateDirectly,
  OutcomeUnknownError
} from './transition';

const at = (iso: string) => Date.parse(iso);

/** A stage with its state record, and a clock the test moves. */
const setUp = () => {
  let nowMs = at('2026-12-01T18:00:00Z');
  const stage = createFakeStage({ clock: () => nowMs });
  let state: FeatureState | undefined;
  let takenOver = false;
  const direct = mutateDirectly();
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
  const run = async (kind: 'sleep' | 'wake', id: string, extra: { mode?: WakeMode } = {}) => {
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
      ],
      routes: [],
      rules: []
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
    expect(data.keptRunning).toEqual([]);
    // The wake starts 12 minutes before the awake hours, because a database has to start.
    expect(data.nextChangeAt).toBe('2026-12-02T06:48:00.000Z');
  });

  test('waits until the containers of stopping tasks have stopped before it stops databases and NAT (B3b live run 9)', async () => {
    const { stage, context, operation, state } = setUp();
    const op = operation('sleep', 'sleep-1');
    await advanceSleep(context(op));
    stage.settle();
    // ECS no longer counts the worker's task as running, but its container still drains and may use the database.
    stage.services.get(SERVICE_ARN('worker'))!.stopping = 1;
    expect(await advanceSleep(context(op))).toMatchObject({
      status: 'waiting',
      waitingFor: 'the containers of worker to stop'
    });
    expect(stage.changes.filter((call) => /^(stop|groupSize)/.test(call))).toEqual([]);

    stage.services.get(SERVICE_ARN('worker'))!.stopping = 0;
    expect(await advanceSleep(context(op))).toMatchObject({ status: 'waiting' });
    expect(stage.changes.filter((call) => call.startsWith('stop'))).toEqual([
      'stopCluster shop-staging-auroradb',
      'stopInstance shop-staging-maindb'
    ]);
    stage.settle();
    expect(await advanceSleep(context(op))).toEqual({ status: 'done', phase: 'asleep' });
    expect(powerDataOf(state()).tasksStillStopping).toBeUndefined();
  });

  test('a task that is still stopping after 10 minutes no longer holds the sleep back, and the record says so', async () => {
    const { stage, context, operation, state, advanceClock, now, run } = setUp();
    const op = operation('sleep', 'sleep-1');
    await advanceSleep(context(op));
    stage.settle();
    stage.services.get(SERVICE_ARN('api'))!.stopping = 1;
    advanceClock(9 * 60_000);
    expect(await advanceSleep(context(op))).toMatchObject({ waitingFor: 'the containers of api to stop' });

    advanceClock(60_000);
    const timedOutAt = new Date(now()).toISOString();
    expect(await advanceSleep(context(op))).toMatchObject({ status: 'waiting' });
    expect(stage.changes).toContain('stopCluster shop-staging-auroradb');
    stage.settle();
    expect(await advanceSleep(context(op))).toEqual({ status: 'done', phase: 'asleep' });
    expect(powerDataOf(state()).tasksStillStopping).toEqual({ resourceNames: ['api'], at: timedOutAt });

    // The next sleep starts without it.
    stage.services.get(SERVICE_ARN('api'))!.stopping = 0;
    await run('wake', 'wake-1');
    await run('sleep', 'sleep-2');
    expect(powerDataOf(state()).tasksStillStopping).toBeUndefined();
  });

  test('what still bills stays within the lengths the Console reads, so its record stays readable (review P1 5)', async () => {
    const { stage, state, context, operation, advanceClock } = setUp();
    const long = `${'`orderWebhookHandler`, '.repeat(16)}connect to it and keep running while the stage sleeps.`;
    expect(long.length).toBeGreaterThan(300);
    const settings = {
      ...FAKE_STAGE_SETTINGS,
      stillBilling: [{ resourceName: 'x'.repeat(250), reason: long, monthlyUsd: null }]
    };
    const op = operation('sleep', 'sleep-1');
    let outcome: TransitionOutcome = { status: 'waiting', waitSeconds: 0, waitingFor: '' };
    for (let round = 0; round < 20 && outcome.status === 'waiting'; round++) {
      outcome = await advanceSleep({ ...context(op), settings });
      stage.settle();
      advanceClock(20_000);
    }
    expect(outcome).toEqual({ status: 'done', phase: 'asleep' });
    const entry = powerDataOf(state()).stillBilling!.find(({ reason }) => reason.startsWith('`orderWebhookHandler`'));
    expect(entry!.reason).toHaveLength(300);
    expect(entry!.reason.endsWith('…')).toBe(true);
    expect(entry!.resourceName).toHaveLength(200);
  });

  test('with settings from before the cluster was named, it goes by the task counts and reads no tasks', async () => {
    const { stage, context, operation } = setUp();
    const op = operation('sleep', 'sleep-1');
    const settings = {
      ...FAKE_STAGE_SETTINGS,
      targets: FAKE_STAGE_SETTINGS.targets.map((target) =>
        target.kind === 'service' ? { ...target, clusterLogicalId: undefined } : target
      )
    };
    const countUnstoppedTasks = () => Promise.reject(new Error('AccessDeniedException'));
    const old = () => ({ ...context(op), settings, aws: { ...stage.aws, countUnstoppedTasks } });
    await advanceSleep(old());
    stage.settle();
    stage.services.get(SERVICE_ARN('worker'))!.stopping = 1;
    expect(await advanceSleep(old())).toMatchObject({ status: 'waiting' });
    expect(stage.changes).toContain('stopInstance shop-staging-maindb');
  });

  test('leaves a service that is not on Fargate with rolling updates running, and says so', async () => {
    const { stage, run, state } = setUp();
    stage.services.get(SERVICE_ARN('worker'))!.stoppable = false;
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(1);
    expect(beforeOf(state()).services.map(({ resourceName }) => resourceName)).toEqual(['api']);
    expect(powerDataOf(state()).stillBilling![0]).toMatchObject({ resourceName: 'worker' });
    expect(powerDataOf(state()).keptRunning).toContain('worker');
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
    // Recorded as kept running, so the stage check reports its hours and a preview's receipt counts them as awake. The
    // cluster someone else stopped does not run, so it is not on that list (review P1 7).
    expect(powerDataOf(state()).keptRunning).toEqual(['mainDb']);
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

  // Cross-feature review 2, P1 3: an automatic resize claimed a move of mainDb, then gave the stage's lease back
  // between its steps. A scheduled sleep took the lease in between.
  test("the review's case: a database whose move a resize run claimed keeps running; the check stops it after the move", async () => {
    const { stage, context, operation, state, advanceClock } = setUp();
    const proposal = { proposalId: 'mainDb-down', resourceName: 'mainDb', state: 'running', resizeRunArn: 'arn:run-1' };
    let record = {
      features: {
        'database-resize': {
          phase: 'moving',
          data: { formatVersion: 1, databases: {}, proposals: [proposal], history: [] }
        }
      }
    };
    const movingDatabases = () => databasesBeingMoved(record);
    expect(movingDatabases()).toEqual(['mainDb']);
    const advance = async (op: StageOperation, scope?: 'databases') => {
      let outcome: TransitionOutcome = { status: 'waiting', waitSeconds: 0, waitingFor: '' };
      for (let round = 0; round < 20 && outcome.status === 'waiting'; round++) {
        outcome = await advanceSleep({ ...context(op), movingDatabases, ...(scope && { scope }) });
        stage.settle();
        advanceClock(20_000);
      }
      return outcome;
    };
    const mainDb = () => stage.instances.get('shop-staging-maindb')!.status;

    // The sleep does not wait for the move: the stage is asleep, and the database runs and bills.
    expect(await advance(operation('sleep', 'sleep-1'))).toEqual({ status: 'done', phase: 'asleep' });
    expect(mainDb()).toBe('available');
    expect(stage.changes).not.toContain('stopInstance shop-staging-maindb');
    expect(beforeOf(state()).instances).toEqual([{ resourceName: 'mainDb', instanceId: 'shop-staging-maindb' }]);
    const moving = powerDataOf(state()).stillBilling?.find(({ resourceName }) => resourceName === 'mainDb');
    expect(moving?.reason).toBe(
      'Stacktape is moving it to another size, so it is still running. Stacktape stops it once the move is done.'
    );
    // The stage check asks for a stop while the move still runs: it is left alone again.
    expect(await advance(operation('sleep', 'restop-1'), 'databases')).toEqual({ status: 'done', phase: 'asleep' });
    expect(mainDb()).toBe('available');

    // The move is done: the next stop request stops it, and it no longer shows as running.
    record = {
      features: {
        'database-resize': {
          phase: 'idle',
          data: { ...record.features['database-resize'].data, proposals: [{ ...proposal, state: 'done' }] }
        }
      }
    };
    expect(await advance(operation('sleep', 'restop-2'), 'databases')).toEqual({ status: 'done', phase: 'asleep' });
    expect(mainDb()).toBe('stopped');
    expect(powerDataOf(state()).stillBilling?.some(({ resourceName }) => resourceName === 'mainDb')).toBe(false);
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

  test('a service whose scaling cannot be paused keeps running, and so does what it uses', async () => {
    const { stage, run, state } = setUp();
    // A scaling target from before 2023 has no tag, so the role cannot reach it. A scheduled action could start tasks
    // at night: the API keeps running, with the Aurora cluster and the NAT instance it uses.
    stage.refuse.set('suspend service/shop-staging-api/api-svc true,true,true', 'AccessDeniedException');
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')!.desiredCapacity).toBe(1);
    // What the API does not use still sleeps.
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(0);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
    expect(stage.groups.get('shop-staging-bastion')!.desiredCapacity).toBe(0);
    const before = beforeOf(state());
    expect(before.services.map(({ resourceName }) => resourceName)).toEqual(['worker']);
    expect(before.clusters).toEqual([]);
    expect(before.groups.map(({ resourceName }) => resourceName)).toEqual(['bastion']);
    expect(powerDataOf(state()).stillBilling).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resourceName: 'api', reason: expect.stringContaining('cannot be paused') }),
        expect.objectContaining({ resourceName: 'auroraDb', reason: expect.stringContaining('`api` keeps running') }),
        expect.objectContaining({
          resourceName: 'NAT instance 1',
          reason: expect.stringContaining('`api` keeps running')
        })
      ])
    );
  });

  test('a service that is not on Fargate with rolling updates keeps what it uses running', async () => {
    const { stage, run } = setUp();
    stage.services.get(SERVICE_ARN('worker'))!.stoppable = false;
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    // The worker uses the RDS instance, which therefore keeps running.
    expect(stage.services.get(SERVICE_ARN('worker'))!.desired).toBe(1);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('stopped');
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
        stopsDatabase: false,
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
    // Task counts and scaling come back in the same round. Only the report that the stage is awake waits for health.
    // The flags as they were before the sleep, not all off.
    expect(stage.changes.slice(4)).toEqual([
      'desiredCount api-svc 2',
      'suspend service/shop-staging-api/api-svc true,false,false',
      'desiredCount worker-svc 1'
    ]);

    // The tasks run, but the load balancer does not see the API as healthy yet.
    stage.settle();
    stage.services.get(SERVICE_ARN('api'))!.unhealthy = 1;
    expect(await advanceWake(context(op))).toMatchObject({ status: 'waiting', waitingFor: 'api to be healthy' });
    expect(beforeOf(state()).services.map(({ resourceName }) => resourceName)).toEqual(['api']);

    stage.services.get(SERVICE_ARN('api'))!.unhealthy = 0;
    expect(await advanceWake(context(op))).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.scaling.get('service/shop-staging-api/api-svc')).toEqual({
      dynamicScalingIn: true,
      dynamicScalingOut: false,
      scheduledScaling: false
    });
    expect(stage.changes).toHaveLength(7);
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

  test('scaling flags come back one by one: one someone turned on stays on, the others get their old value (PR #587 review, finding 6)', async () => {
    const { stage, run } = await asleep();
    // Before the sleep: scale-in suspended by the team, the rest on. While the stage slept, someone turned scale-out
    // back on by hand. Scheduled scaling must still come back on.
    stage.scaling.set('service/shop-staging-api/api-svc', {
      dynamicScalingIn: true,
      dynamicScalingOut: false,
      scheduledScaling: true
    });
    stage.settle();
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.scaling.get('service/shop-staging-api/api-svc')).toEqual({
      dynamicScalingIn: true,
      dynamicScalingOut: false,
      scheduledScaling: false
    });
  });

  test('a task count set by hand stays, also when registering the scaling target moves it into its bounds', async () => {
    const { stage, run } = await asleep();
    // Someone started ten API tasks by hand while the stage slept. The target allows 1 to 4: resuming its scaling
    // would move the count to 4.
    stage.services.get(SERVICE_ARN('api'))!.desired = 10;
    stage.scalingBounds.set('service/shop-staging-api/api-svc', { min: 1, max: 4 });
    stage.settle();
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(10);
    expect(stage.changes).toContain('desiredCount api-svc 10');
  });

  test('stopping a database again changes nothing else (PR #587 review, finding 7)', async () => {
    const { stage, context, operation, state } = await asleep();
    // While the stage slept, someone started the API by hand and AWS started the RDS instance after seven days. The
    // Aurora cluster is gone.
    stage.services.get(SERVICE_ARN('api'))!.desired = 3;
    stage.instances.get('shop-staging-maindb')!.status = 'available';
    stage.clusters.delete('shop-staging-auroradb');
    stage.settle();
    const restop = operation('sleep', 'restop-1');
    let outcome = await advanceSleep({ ...context(restop), scope: 'databases' });
    for (let round = 0; round < 5 && outcome.status === 'waiting'; round++) {
      stage.settle();
      outcome = await advanceSleep({ ...context(restop), scope: 'databases' });
    }
    expect(outcome).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.changes).toEqual(['stopInstance shop-staging-maindb']);
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(3);
    // The API's entry keeps the count from before the sleep; the gone cluster leaves `before`.
    expect(beforeOf(state()).services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
    expect(beforeOf(state()).clusters).toEqual([]);
    expect(state()).toMatchObject({ phase: 'asleep' });
    expect(state()!.operation).toBeUndefined();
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

  test('for a delete it starts only the Aurora cluster, and keeps the rest on record so the stage can still be woken', async () => {
    const { stage, run, state } = await asleep();
    expect(await run('wake', 'wake-1', { mode: 'delete' })).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.changes).toEqual(['startCluster shop-staging-auroradb']);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('stopped');
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
    // The cluster runs again; everything else the sleep changed is still listed with what was there.
    const before = beforeOf(state());
    expect(before.clusters).toEqual([]);
    expect(before.services.map(({ desiredCount }) => desiredCount)).toEqual([2, 1]);
    expect(before.instances.map(({ resourceName }) => resourceName)).toEqual(['mainDb']);
    expect(before.groups.map(({ resourceName }) => resourceName)).toEqual(['NAT instance 1', 'bastion']);
    expect(state()!.operation).toBeUndefined();

    // The delete stops here. A wake later puts everything back.
    stage.changes.length = 0;
    expect(await run('wake', 'wake-2')).toEqual({ status: 'done', phase: 'awake' });
    expect([...stage.services.values()].map(({ desired }) => desired)).toEqual([2, 1]);
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')!.desiredCapacity).toBe(1);
  });

  test('for a delete it also starts an Aurora cluster that was stopped before the sleep', async () => {
    const { stage, run } = setUp();
    stage.clusters.get('shop-staging-auroradb')!.status = 'stopped';
    expect(await run('wake', 'wake-1', { mode: 'delete' })).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.changes).toEqual(['startCluster shop-staging-auroradb']);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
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

describe('a change the CLI makes itself (PR #587 review, finding 10)', () => {
  const awsError = (name: string, status: number, attempts: number) =>
    Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status, attempts } });

  test('a refusal to the only attempt is a refusal; one after a retry, an error of AWS or no answer is unknown', async () => {
    const mutate = mutateDirectly();
    expect(
      await mutate('start the database', () => Promise.reject(awsError('InvalidDBClusterStateFault', 400, 1)))
    ).toMatchObject({ outcome: 'refused', code: 'InvalidDBClusterStateFault' });
    // The first attempt may have landed: its start can be what made the cluster's state invalid for the second.
    expect(
      await mutate('start the database', () => Promise.reject(awsError('InvalidDBClusterStateFault', 400, 2)))
    ).toMatchObject({ outcome: 'unknown' });
    expect(await mutate('start the database', () => Promise.reject(awsError('InternalFailure', 500, 1)))).toMatchObject(
      {
        outcome: 'unknown'
      }
    );
    expect(await mutate('start the database', async () => ({ $metadata: { attempts: 1 } }))).toMatchObject({
      outcome: 'succeeded'
    });
  });

  test('a call gets 15 seconds in all, then its signal aborts and the outcome is unknown', async () => {
    let aborted = false;
    const outcome = await mutateDirectly({ timeoutMs: 20 })(
      'start the database',
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(signal.reason);
          });
        })
    );
    expect(outcome.outcome).toBe('unknown');
    expect(aborted).toBe(true);
  });

  test('the lock is confirmed right before the call, and a lost lock stops it before anything is sent', async () => {
    const order: string[] = [];
    await mutateDirectly({ beforeCall: async () => void order.push('confirm') })('stop', async () => {
      order.push('call');
    });
    expect(order).toEqual(['confirm', 'call']);
    let called = false;
    await expect(
      mutateDirectly({
        beforeCall: async () => {
          throw new Error('lost');
        }
      })('stop', async () => {
        called = true;
      })
    ).rejects.toThrow('lost');
    expect(called).toBe(false);
  });
});
