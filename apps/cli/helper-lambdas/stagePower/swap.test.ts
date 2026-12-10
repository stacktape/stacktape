import { describe, expect, test } from 'bun:test';
import type { FeatureState, StageOperation } from '../stage-runtime/stage-state';
import type { StagePowerSettings } from './contract';
import { powerDataOf, withRequest } from './decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, FAKE_WHEN_IDLE, SERVICE_ARN } from './fake-aws.fixture';
import {
  type PowerStateAccess,
  type TransitionOutcome,
  advanceSleep,
  advanceWake,
  beforeFromLiveState,
  beforeOf,
  mutateDirectly
} from './transition';

/**
 * `sleep.whenIdle`: a sleep points the routes and load balancer rules of the services it stops at the waker before
 * any task stops, and a wake points them back only once the services are healthy, and only where they still lead to
 * the waker.
 */

const at = (iso: string) => Date.parse(iso);
const SETTINGS: StagePowerSettings = { ...FAKE_STAGE_SETTINGS, whenIdle: FAKE_WHEN_IDLE };
const ROUTE_TO_APP = 'integrations/int-api';
const ROUTE_TO_WAKER = 'integrations/int-waker';

const setUp = (settings: StagePowerSettings = SETTINGS) => {
  let nowMs = at('2026-12-01T20:35:00Z');
  // A NAT instance writes its heartbeat with the test's clock, so a wake sees it fresh.
  const stage = createFakeStage({ clock: () => nowMs });
  let state: FeatureState | undefined;
  const access: PowerStateAccess = {
    state: () => state,
    mutate: mutateDirectly(),
    update: async (update) => {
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
    settings,
    positivelyNonProduction: true,
    access,
    operation: op,
    ...(requestId && { requestId }),
    now: () => nowMs
  });
  const run = async (kind: 'sleep' | 'wake', id: string, { settle = true } = {}) => {
    const op = operation(kind, id);
    let outcome: TransitionOutcome = { status: 'waiting', waitSeconds: 0, waitingFor: '' };
    for (let round = 0; round < 20 && outcome.status === 'waiting'; round++) {
      outcome = kind === 'sleep' ? await advanceSleep(context(op)) : await advanceWake(context(op));
      if (settle) stage.settle();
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
    }
  };
};

describe('a sleep with whenIdle', () => {
  test('sends the routes to the waker before any task stops, and records what to put back', async () => {
    const { stage, context, operation, state, run } = setUp();
    const op = operation('sleep', 'sleep-1');
    expect(await advanceSleep(context(op))).toMatchObject({
      status: 'waiting',
      waitingFor: 'the requests of api, api to reach the waker'
    });
    // Nothing else changed in this round: the tasks still run and answer the requests that are on their way.
    expect(stage.changes).toEqual([`route route-api ${ROUTE_TO_WAKER}`, 'rule rule-api tg-api:0,tg-waker:1']);
    expect(beforeOf(state())).toMatchObject({
      routes: [
        {
          resourceName: 'api',
          apiId: 'api123',
          routeId: 'route-api',
          target: ROUTE_TO_APP,
          wakerTarget: ROUTE_TO_WAKER
        }
      ],
      rules: [{ resourceName: 'api', ruleArn: 'rule-api', targetGroupArn: 'tg-api', wakerTargetGroupArn: 'tg-waker' }]
    });

    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.changes.slice(2, 5)).toEqual([
      'suspend service/shop-staging-api/api-svc true,true,true',
      'desiredCount api-svc 0',
      'desiredCount worker-svc 0'
    ]);
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_WAKER);
    expect(stage.rules.get('rule-api')).toEqual({
      groups: [
        { targetGroupArn: 'tg-api', weight: 0 },
        { targetGroupArn: 'tg-waker', weight: 1 }
      ],
      order: 1
    });
  });

  test('leaves the routes of a service that keeps running, and a route someone else changed', async () => {
    const { stage, run, state } = setUp();
    stage.services.get(SERVICE_ARN('api'))!.stoppable = false;
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_APP);
    expect(beforeOf(state()).routes).toEqual([]);
  });

  test("the review's case: a route someone else changed keeps its service running, and what the service uses", async () => {
    const { stage, run, state } = setUp();
    stage.routes.set('route-api', 'integrations/someone-elses');
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    // A request to that route could never reach the waker, so nothing would wake a stopped service.
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(stage.routes.get('route-api')).toBe('integrations/someone-elses');
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(beforeOf(state()).routes).toEqual([]);
    expect(beforeOf(state()).rules).toEqual([]);
    expect(beforeOf(state()).services.map(({ resourceName }) => resourceName)).not.toContain('api');
    expect(powerDataOf(state()).stillBilling).toContainEqual({
      resourceName: 'api',
      reason:
        'A route or load balancer rule to it was changed outside Stacktape, so a visit could not wake it. It keeps running.',
      monthlyUsd: null
    });
  });

  test('a service that turns out to keep running gets its routes back before the sleep ends', async () => {
    const { stage, run, state } = setUp();
    // The scaling target lacks the stack's tag, so the role may not suspend it: the service keeps running.
    stage.refuse.set('suspend service/shop-staging-api/api-svc true,true,true', 'AccessDeniedException');
    expect(await run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_APP);
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(beforeOf(state()).routes).toEqual([]);
    expect(beforeOf(state()).rules).toEqual([]);
  });

  test('a stage without whenIdle keeps its routes', async () => {
    const { stage, run } = setUp(FAKE_STAGE_SETTINGS);
    await run('sleep', 'sleep-1');
    expect(stage.changes.filter((change) => change.startsWith('route') || change.startsWith('rule'))).toEqual([]);
  });
});

describe('a wake with whenIdle', () => {
  const asleep = async () => {
    const setup = setUp();
    expect(await setup.run('sleep', 'sleep-1')).toEqual({ status: 'done', phase: 'asleep' });
    setup.stage.changes.length = 0;
    return setup;
  };

  test('points the routes back only after the services are healthy, one round later', async () => {
    const { stage, run, context, operation, state } = await asleep();
    const op = operation('wake', 'wake-1');
    // Round 1: instance groups and databases. Round 2 and later: the services.
    for (let round = 0; round < 6; round++) {
      const outcome = await advanceWake(context(op));
      if (outcome.status !== 'waiting') break;
      expect(stage.routes.get('route-api')).toBe(ROUTE_TO_WAKER);
      if (outcome.waitingFor === 'the services to settle') {
        // The services are back, the routes still lead to the waker.
        expect(stage.routes.get('route-api')).toBe(ROUTE_TO_WAKER);
        expect(beforeOf(state()).services).toEqual([]);
        break;
      }
      stage.settle();
    }
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    const routeBack = stage.changes.indexOf(`route route-api ${ROUTE_TO_APP}`);
    expect(routeBack).toBeGreaterThan(stage.changes.indexOf('desiredCount api-svc 2'));
    expect(stage.changes).toContain('rule rule-api tg-api:1');
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_APP);
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(state()!.before).toBeUndefined();
  });

  test('keeps the routes on the waker while a service is not healthy', async () => {
    const { stage, context, operation } = await asleep();
    stage.services.get(SERVICE_ARN('api'))!.unhealthy = 1;
    const op = operation('wake', 'wake-1');
    for (let round = 0; round < 8; round++) {
      expect(await advanceWake(context(op))).toMatchObject({ status: 'waiting' });
      stage.settle();
    }
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_WAKER);
    expect(stage.changes.some((change) => change.startsWith('route'))).toBe(false);
  });

  test('puts a route back only while it still leads to the waker', async () => {
    const { stage, run, state } = await asleep();
    stage.routes.set('route-api', 'integrations/someone-elses');
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.routes.get('route-api')).toBe('integrations/someone-elses');
    expect(stage.changes.some((change) => change.startsWith('route'))).toBe(false);
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(state()!.before).toBeUndefined();
  });

  test('a rule that leads to the waker alone, as an earlier version left it, is put back too', async () => {
    const { stage, run, state } = await asleep();
    stage.rules.set('rule-api', { groups: [{ targetGroupArn: 'tg-waker', weight: 1 }], order: 1 });
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(state()!.before).toBeUndefined();
  });

  test('records what woke the stage and how long it took', async () => {
    const { run, state, access, advanceClock } = await asleep();
    advanceClock(60 * 60_000);
    await access.update((current) =>
      withRequest(current, {
        target: 'awake',
        source: 'visit',
        hold: false,
        awakeHours: undefined,
        stopsDatabase: false,
        whenIdle: true,
        positivelyNonProduction: true,
        nowMs: at('2026-12-01T21:30:00Z')
      })
    );
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(powerDataOf(state()).lastWake).toMatchObject({ by: 'visit' });
    expect(powerDataOf(state()).lastWake!.seconds).toBeGreaterThan(0);
  });

  test('a visit while the stage is still going to sleep: the sleep stops, the wake puts everything back', async () => {
    const { stage, context, operation, access, state, run } = setUp();
    await access.update((current) =>
      withRequest(current, {
        target: 'asleep',
        source: 'idle',
        hold: false,
        awakeHours: undefined,
        stopsDatabase: false,
        whenIdle: true,
        positivelyNonProduction: true,
        nowMs: at('2026-12-01T20:35:00Z'),
        id: 'asleep-idle-1'
      })
    );
    const sleep = operation('sleep', 'sleep-1');
    // The routes swap, the tasks start to stop.
    await advanceSleep(context(sleep, 'asleep-idle-1'));
    await advanceSleep(context(sleep, 'asleep-idle-1'));
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
    // The waker records the visit.
    await access.update((current) =>
      withRequest(current, {
        target: 'awake',
        source: 'visit',
        hold: false,
        awakeHours: undefined,
        stopsDatabase: false,
        whenIdle: true,
        positivelyNonProduction: true,
        nowMs: at('2026-12-01T20:36:00Z'),
        id: 'awake-visit-1'
      })
    );
    expect(await advanceSleep(context(sleep, 'asleep-idle-1'))).toEqual({ status: 'superseded' });
    expect(await run('wake', 'wake-1')).toEqual({ status: 'done', phase: 'awake' });
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(stage.routes.get('route-api')).toBe(ROUTE_TO_APP);
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(state()!.before).toBeUndefined();
  });

  test('a delete wakes only the databases and leaves the routes to whoever comes next', async () => {
    const { stage, context, operation } = await asleep();
    const op = operation('wake', 'delete-1');
    for (let round = 0; round < 6; round++) {
      const outcome = await advanceWake({ ...context(op), mode: 'delete' });
      stage.settle();
      if (outcome.status !== 'waiting') break;
    }
    expect(stage.changes.some((change) => change.startsWith('route') || change.startsWith('rule'))).toBe(false);
  });

  test('when the state record was lost, a route that leads to the waker is found and put back', async () => {
    const { stage } = await asleep();
    const found = await beforeFromLiveState({ aws: stage.aws, settings: SETTINGS });
    expect(found.routes).toEqual([
      { resourceName: 'api', apiId: 'api123', routeId: 'route-api', target: ROUTE_TO_APP, wakerTarget: ROUTE_TO_WAKER }
    ]);
    expect(found.rules).toEqual([
      { resourceName: 'api', ruleArn: 'rule-api', targetGroupArn: 'tg-api', wakerTargetGroupArn: 'tg-waker' }
    ]);
    const awake = createFakeStage();
    expect(await beforeFromLiveState({ aws: awake.aws, settings: SETTINGS })).toMatchObject({ routes: [], rules: [] });
  });
});

describe('a wake on Fargate Spot without capacity', () => {
  test('says so in the state while it waits, and in the failure when its time is up', async () => {
    const setup = setUp();
    await setup.run('sleep', 'sleep-1');
    const { stage, context, operation, state, advanceClock } = setup;
    const op = operation('wake', 'wake-1');
    const api = stage.services.get(SERVICE_ARN('api'))!;
    // AWS takes the desired count but starts no task.
    let outcome = await advanceWake(context(op));
    stage.settle();
    outcome = await advanceWake(context(op));
    api.running = 0;
    api.spotShortAt = new Date(Date.parse(op.startedAt) + 30_000).toISOString();
    outcome = await advanceWake(context(op));
    expect(outcome).toMatchObject({ status: 'waiting' });
    expect(powerDataOf(state()).spotShortage).toMatchObject({ resourceNames: ['api'] });
    advanceClock(41 * 60_000);
    outcome = await advanceWake(context(op));
    expect(outcome).toMatchObject({ status: 'failed' });
    expect((outcome as { message: string }).message).toContain('no Fargate Spot capacity for api');
  });
});
