import { describe, expect, test } from 'bun:test';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { powerDataOf } from '@helper-lambdas/stagePower/decide';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import { createFakeStage, FAKE_STAGE_SETTINGS, FAKE_WHEN_IDLE } from '@helper-lambdas/stagePower/fake-aws.fixture';
import { advanceSleep, beforeOf, isEmptyBefore, mutateDirectly } from '@helper-lambdas/stagePower/transition';
import { stagePowerReconciler, wakeStageLocally } from './stage-power-reconciler';

/**
 * `sleep.whenIdle` and the CLI: a deploy, rollback or `dev` update of a sleeping stage puts its routes back before
 * CloudFormation runs. CloudFormation compares the new template with the one it deployed, not with the live routes: a
 * route still pointing at the waker would stay there after the deploy.
 */

const SETTINGS: StagePowerSettings = { ...FAKE_STAGE_SETTINGS, whenIdle: FAKE_WHEN_IDLE };

const sleepingStage = async () => {
  let nowMs = Date.parse('2026-12-01T21:00:00Z');
  const stage = createFakeStage({ clock: () => nowMs });
  let state: FeatureState | undefined;
  const operation = {
    id: 'sleep-1',
    kind: 'sleep',
    startedAt: '2026-12-01T21:00:00.000Z',
    dueBy: '2026-12-01T21:40:00.000Z'
  };
  for (let round = 0; round < 12; round++) {
    const outcome = await advanceSleep({
      aws: stage.aws,
      settings: SETTINGS,
      positivelyNonProduction: true,
      access: {
        state: () => state,
        mutate: mutateDirectly(),
        update: async (update) => (state = update(structuredClone(state)))
      },
      operation,
      now: () => nowMs
    });
    if (outcome.status === 'done') break;
    stage.settle();
    nowMs += 20_000;
  }
  expect(stage.routes.get('route-api')).toBe('integrations/int-waker');
  stage.changes.length = 0;
  return {
    stage,
    state: () => state,
    updateState: async (update: (current: FeatureState | undefined) => FeatureState | undefined) => {
      state = update(structuredClone(state)) ?? state;
    },
    now: () => nowMs,
    passTime: () => {
      stage.settle();
      nowMs += 10_000;
    }
  };
};

describe('a deploy of a sleeping whenIdle stage', () => {
  test('finds the routes and rules back where the template says when CloudFormation starts', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    await wakeStageLocally({
      aws: stage.aws,
      state: state(),
      updateState,
      settings: SETTINGS,
      positivelyNonProduction: true,
      mode: 'infrastructure',
      info: () => {},
      confirmLease: async () => {},
      now,
      wait: async () => passTime()
    });
    expect(stage.routes.get('route-api')).toBe('integrations/int-api');
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
    expect(state()!.before).toBeUndefined();
  });

  test('puts the routes back also when a service does not become healthy: the deploy may be the fix', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    for (const service of stage.services.values()) service.unhealthy = 1;
    await wakeStageLocally({
      aws: stage.aws,
      state: state(),
      updateState,
      settings: SETTINGS,
      positivelyNonProduction: true,
      mode: 'infrastructure',
      info: () => {},
      confirmLease: async () => {},
      now,
      wait: async () => passTime()
    });
    expect(stage.routes.get('route-api')).toBe('integrations/int-api');
    expect(stage.rules.get('rule-api')).toEqual({ groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 });
  });

  test('a delete leaves the routes on the waker and on record, so a delete that stops early can still be woken', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    await wakeStageLocally({
      aws: stage.aws,
      state: state(),
      updateState,
      settings: SETTINGS,
      positivelyNonProduction: true,
      mode: 'delete',
      info: () => {},
      confirmLease: async () => {},
      now,
      wait: async () => passTime()
    });
    expect(stage.routes.get('route-api')).toBe('integrations/int-waker');
    expect((state()!.before as { routes: unknown[] }).routes).toHaveLength(1);
  });

  test('a route left on the waker alone is something to bring back, and the wake puts it back', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    // Someone started everything else by hand; only the swapped route and rule are left.
    const left: FeatureState = {
      ...state()!,
      before: { ...state()!.before, services: [], clusters: [], instances: [], groups: [] }
    };
    await updateState(() => left);
    expect(isEmptyBefore(beforeOf(left))).toBe(false);
    for (const service of stage.services.values()) service.desired = 2;
    for (const database of [...stage.clusters.values(), ...stage.instances.values()]) database.status = 'available';
    stage.settle();
    await wakeStageLocally({
      aws: stage.aws,
      state: left,
      updateState,
      settings: SETTINGS,
      positivelyNonProduction: true,
      mode: 'infrastructure',
      info: () => {},
      confirmLease: async () => {},
      now,
      wait: async () => passTime()
    });
    expect(stage.changes).toEqual(['route route-api integrations/int-api', 'rule rule-api tg-api:1']);
    expect(state()!.before).toBeUndefined();
  });
});

describe('the hold after a deploy of a whenIdle stage', () => {
  const unlimited = {
    signal: new AbortController().signal,
    deadline: Number.MAX_SAFE_INTEGER,
    stateWasReset: false,
    canFinishLater: () => {},
    cannotFinishLater: () => {},
    settingsAfterOperation: undefined
  };
  const settings = (whenIdle: StagePowerSettings['whenIdle']): StageSettingsRecord => ({
    formatVersion: 1,
    revision: 'r1',
    stack: { name: 'shop-pr-12', projectName: 'shop', stage: 'pr-12', region: 'eu-west-1' },
    stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
    alertChannels: [],
    features: { 'stage-power': { ...FAKE_STAGE_SETTINGS, ...(whenIdle && { whenIdle }) } }
  });
  const deploy = async (state: FeatureState | undefined, whenIdle: StagePowerSettings['whenIdle']) => {
    let current = state;
    await stagePowerReconciler.reconcile({
      operation: 'deploy',
      removingFeature: false,
      stack: { stackName: 'shop-pr-12', region: 'eu-west-1', accountId: '111111111111' },
      settings: settings(whenIdle),
      state: current,
      updateState: async (update) => {
        current = update(current) ?? current;
      },
      updateOtherState: async () => undefined,
      info: () => {},
      ...unlimited
    });
    return powerDataOf(current);
  };
  const minutesHeld = (data: ReturnType<typeof powerDataOf>) =>
    (Date.parse(data.heldAwakeUntil!) - Date.now()) / 60_000;

  test('lasts afterMinutes, so a preview sleeps soon after a push instead of two hours later', async () => {
    const data = await deploy({ phase: 'awake', data: {} }, { ...FAKE_WHEN_IDLE, afterMinutes: 10 });
    expect(data.request).toMatchObject({ target: 'awake', source: 'deploy' });
    expect(minutesHeld(data)).toBeGreaterThan(9.9);
    expect(minutesHeld(data)).toBeLessThanOrEqual(10);
  });

  test('never cuts short a longer hold that someone asked for by waking the stage', async () => {
    const heldAwakeUntil = new Date(Date.now() + 90 * 60_000).toISOString();
    const data = await deploy({ phase: 'awake', data: { heldAwakeUntil } }, { ...FAKE_WHEN_IDLE, afterMinutes: 10 });
    expect(data.heldAwakeUntil).toBe(heldAwakeUntil);
  });

  test('stays two hours without whenIdle', async () => {
    const data = await deploy({ phase: 'awake', data: {} }, undefined);
    expect(minutesHeld(data)).toBeGreaterThan(119);
  });
});
