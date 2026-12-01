import { describe, expect, test } from 'bun:test';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { powerDataOf } from '@helper-lambdas/stagePower/decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from '@helper-lambdas/stagePower/fake-aws.fixture';
import { advanceSleep, beforeFromLiveState, mutateDirectly } from '@helper-lambdas/stagePower/transition';
import { stagePowerReconciler, wakeStageLocally } from './stage-power-reconciler';

/** A stage put to sleep by the workflow's own steps, and the state record it leaves. */
const sleepingStage = async () => {
  const stage = createFakeStage();
  let state: FeatureState | undefined;
  let nowMs = Date.parse('2026-12-01T18:00:00Z');
  const operation = {
    id: 'sleep-1',
    kind: 'sleep',
    startedAt: '2026-12-01T18:00:00.000Z',
    dueBy: '2026-12-01T18:40:00.000Z'
  };
  for (let round = 0; round < 10; round++) {
    const outcome = await advanceSleep({
      aws: stage.aws,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      access: {
        state: () => state,
        mutate: mutateDirectly(new AbortController().signal),
        update: async (update) => (state = update(structuredClone(state)))
      },
      operation,
      now: () => nowMs
    });
    if (outcome.status === 'done') break;
    stage.settle();
    nowMs += 20_000;
  }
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

/** A reconcile with all the time it wants and a state record that was not lost. */
const unlimited = { signal: new AbortController().signal, deadline: Number.MAX_SAFE_INTEGER, stateWasReset: false };

describe('waking a stage before a deploy or delete', () => {
  test('before a deploy: everything is back before the command continues, and the user is told what it waits for', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    const said: string[] = [];
    const { seconds } = await wakeStageLocally({
      aws: stage.aws,
      state: state(),
      updateState,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      info: (message) => said.push(message),
      now,
      wait: async () => passTime()
    });
    expect(seconds).toBeGreaterThan(0);
    expect([...stage.services.values()].map(({ running }) => running)).toEqual([2, 1]);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')).toMatchObject({ minSize: 1, desiredCapacity: 1 });
    expect(state()).toMatchObject({ phase: 'awake' });
    expect(state()!.before).toBeUndefined();
    expect(said).toEqual([
      'Waiting for NAT instance 1, bastion, auroraDb, mainDb to start.',
      'Waiting for api, worker to be healthy.'
    ]);
    expect(powerDataOf(state()).sleeps!.at(-1)!.to).toBeDefined();
  });

  test('before a delete: only the Aurora cluster is started, because AWS deletes it only while it runs', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    await wakeStageLocally({
      aws: stage.aws,
      state: state(),
      updateState,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      clustersOnly: true,
      info: () => {},
      now,
      wait: async () => passTime()
    });
    expect(stage.changes).toEqual(['startCluster shop-staging-auroradb']);
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(0);
  });

  test('a call without a clear answer does not stop the command: the next round reads what became of it', async () => {
    for (const fate of ['applied', 'dropped'] as const) {
      const { stage, state, updateState, now, passTime } = await sleepingStage();
      stage.noAnswer.set('startInstance shop-staging-maindb', fate);
      let rounds = 0;
      await wakeStageLocally({
        aws: stage.aws,
        state: state(),
        updateState,
        settings: FAKE_STAGE_SETTINGS,
        positivelyNonProduction: true,
        info: () => {},
        now,
        wait: async () => {
          // The connection works again from the second round on.
          if (++rounds === 1) stage.noAnswer.clear();
          passTime();
        }
      });
      expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
      expect(stage.changes.filter((call) => call.startsWith('startInstance'))).toHaveLength(1);
      expect(state()).toMatchObject({ phase: 'awake' });
    }
  });

  test('a wake that AWS refuses stops the command, with the reason in plain words', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    stage.refuse.set('startInstance shop-staging-maindb', 'InsufficientDBInstanceCapacityFault');
    await expect(
      wakeStageLocally({
        aws: stage.aws,
        state: state(),
        updateState,
        settings: FAKE_STAGE_SETTINGS,
        positivelyNonProduction: true,
        info: () => {},
        now,
        wait: async () => passTime()
      })
    ).rejects.toThrow('AWS refused to start the database mainDb (InsufficientDBInstanceCapacityFault).');
    expect(state()).toMatchObject({ phase: 'waking', failure: { kind: 'wake' } });
  });

  test('a deploy of an awake stage wakes nothing, and still holds the stage awake for two hours', async () => {
    let state: FeatureState | undefined = { phase: 'awake', data: { since: '2026-12-01T07:00:00.000Z' } };
    const said: string[] = [];
    await stagePowerReconciler.reconcile({
      operation: 'deploy',
      removingFeature: false,
      stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '111111111111' },
      settings: undefined,
      state,
      updateState: async (update) => {
        state = update(state) ?? state;
      },
      info: (message) => said.push(message),
      ...unlimited
    });
    expect(said).toEqual([]);
    const data = powerDataOf(state);
    expect(data.request).toMatchObject({ target: 'awake', source: 'deploy' });
    expect(Date.parse(data.heldAwakeUntil!) - Date.now()).toBeGreaterThan(119 * 60_000);
    expect(data.since).toBe('2026-12-01T07:00:00.000Z');
  });

  test('a delete of an awake stage, and the removal of the feature from one, touch nothing', async () => {
    for (const operation of ['delete', 'deploy'] as const) {
      let writes = 0;
      await stagePowerReconciler.reconcile({
        operation,
        removingFeature: true,
        stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '111111111111' },
        settings: undefined,
        state: { phase: 'awake' },
        updateState: async () => {
          writes += 1;
        },
        info: () => {},
        ...unlimited
      });
      expect(writes).toBe(0);
    }
  });

  test('when the state record was lost, what is stopped is found on the resources and started', async () => {
    const { stage } = await sleepingStage();
    const found = await beforeFromLiveState({ aws: stage.aws, settings: FAKE_STAGE_SETTINGS });
    expect(found).toEqual({
      // The counts from before the sleep are gone: one task each, and scaling resumed.
      services: [
        {
          resourceName: 'api',
          cluster: 'shop-staging-api',
          service: SERVICE_ARN('api'),
          desiredCount: 1,
          scaling: {
            resourceId: 'service/shop-staging-api/api-svc',
            suspended: { dynamicScalingIn: false, dynamicScalingOut: false, scheduledScaling: false }
          }
        },
        { resourceName: 'worker', cluster: 'shop-staging-worker', service: SERVICE_ARN('worker'), desiredCount: 1 }
      ],
      clusters: [{ resourceName: 'auroraDb', clusterId: 'shop-staging-auroradb' }],
      instances: [{ resourceName: 'mainDb', instanceId: 'shop-staging-maindb' }],
      groups: [
        { resourceName: 'NAT instance 1', groupName: 'shop-staging-nat-0', use: 'nat', minSize: 1, desiredCapacity: 1 },
        { resourceName: 'bastion', groupName: 'shop-staging-bastion', use: 'bastion', minSize: 1, desiredCapacity: 1 }
      ]
    });
    // An awake stage shows nothing to start.
    const awake = createFakeStage();
    expect(await beforeFromLiveState({ aws: awake.aws, settings: FAKE_STAGE_SETTINGS })).toEqual({
      services: [],
      clusters: [],
      instances: [],
      groups: []
    });
  });
});
