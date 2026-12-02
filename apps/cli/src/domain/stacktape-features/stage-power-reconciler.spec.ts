import { describe, expect, test } from 'bun:test';
import { StackLockLostError } from '@domain-services/stack-operation-lock/lock';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { powerDataOf } from '@helper-lambdas/stagePower/decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from '@helper-lambdas/stagePower/fake-aws.fixture';
import { advanceSleep, beforeFromLiveState, mutateDirectly } from '@helper-lambdas/stagePower/transition';
import { createMemoryRecordStore } from '@helper-lambdas/stage-runtime/memory-record-store.fixture';
import { type StageStateRecord, emptyStageState } from '@helper-lambdas/stage-runtime/stage-state';
import { holdRestoredSleepAwakeOnProduction, stagePowerReconciler, wakeStageLocally } from './stage-power-reconciler';

/** A stage put to sleep by the workflow's own steps, and the state record it leaves. */
const sleepingStage = async () => {
  let nowMs = Date.parse('2026-12-01T18:00:00Z');
  const stage = createFakeStage({ clock: () => nowMs });
  let state: FeatureState | undefined;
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
  test('before a deploy: databases, NAT and bastion run and the services have their counts back; health is not awaited', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    const said: string[] = [];
    const { seconds } = await wakeStageLocally({
      confirmLease: async () => {},
      mode: 'infrastructure',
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
    // The task counts and the scaling are back. Whether the tasks start is the deploy's business.
    expect([...stage.services.values()].map(({ desired }) => desired)).toEqual([2, 1]);
    expect(stage.scaling.get('service/shop-staging-api/api-svc')).toEqual({
      dynamicScalingIn: true,
      dynamicScalingOut: false,
      scheduledScaling: false
    });
    expect(stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect(stage.groups.get('shop-staging-nat-0')).toMatchObject({ minSize: 1, desiredCapacity: 1 });
    expect(state()).toMatchObject({ phase: 'awake' });
    expect(state()!.before).toBeUndefined();
    expect(said).toEqual(['Waiting for NAT instance 1, bastion, auroraDb, mainDb to start.']);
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
      mode: 'delete',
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
      const waits: number[] = [];
      await wakeStageLocally({
        confirmLease: async () => {},
        mode: 'infrastructure',
        aws: stage.aws,
        state: state(),
        updateState,
        settings: FAKE_STAGE_SETTINGS,
        positivelyNonProduction: true,
        info: () => {},
        now,
        wait: async (seconds) => {
          waits.push(seconds);
          // The connection works again from the second round on.
          if (++rounds === 1) stage.noAnswer.clear();
          passTime();
        }
      });
      // After the call without a clear answer, the next look waits the lease's guard time: a request still on its way
      // has landed by then (PR #587 review, finding 10).
      expect(waits[0]).toBe(30);
      expect(stage.instances.get('shop-staging-maindb')!.status).toBe('available');
      expect(stage.changes.filter((call) => call.startsWith('startInstance'))).toHaveLength(1);
      expect(state()).toMatchObject({ phase: 'awake' });
    }
  });

  test('a deploy goes on although a service does not start: the deploy may be the fix', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    // The image the API runs was deleted while the stage slept: its tasks never start.
    const settle = stage.settle;
    stage.settle = () => {
      settle();
      stage.services.get(SERVICE_ARN('api'))!.running = 0;
    };
    let rounds = 0;
    await wakeStageLocally({
      confirmLease: async () => {},
      mode: 'infrastructure',
      aws: stage.aws,
      state: state(),
      updateState,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      info: () => {},
      now,
      wait: async () => {
        rounds++;
        passTime();
      }
    });
    // Two waits: one for the databases to start, one for the NAT instance's first heartbeat. None for the API.
    expect(rounds).toBeLessThanOrEqual(2);
    expect(stage.services.get(SERVICE_ARN('api'))!.desired).toBe(2);
    expect(state()).toMatchObject({ phase: 'awake' });
    expect(state()!.before).toBeUndefined();
  });

  test('the wake waits for the NAT instance to forward traffic, not only to be in service', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    stage.natSilent.add('shop-staging-nat-0');
    const said: string[] = [];
    let waits = 0;
    const waking = wakeStageLocally({
      confirmLease: async () => {},
      mode: 'infrastructure',
      aws: stage.aws,
      state: state(),
      updateState,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      info: (message) => said.push(message),
      now,
      wait: async () => {
        // The instance starts forwarding after a few rounds.
        if (++waits === 4) stage.natSilent.clear();
        passTime();
      }
    });
    await waking;
    expect(waits).toBeGreaterThanOrEqual(4);
    expect(said).toContain('Waiting for NAT instance 1 to start.');
    // The services got their tasks only once the NAT instance forwarded traffic.
    expect(state()).toMatchObject({ phase: 'awake' });
  });

  test('every change is made only after the command confirmed that it still holds the stack lock', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    const confirmed: number[] = [];
    await wakeStageLocally({
      confirmLease: async () => {
        confirmed.push(stage.changes.length);
      },
      mode: 'infrastructure',
      aws: stage.aws,
      state: state(),
      updateState,
      settings: FAKE_STAGE_SETTINGS,
      positivelyNonProduction: true,
      info: () => {},
      now,
      wait: async () => passTime()
    });
    // One confirmation right before each change, and none after the last.
    expect(confirmed).toEqual(stage.changes.map((_, index) => index));
    // A lock that another operation took over stops the wake before its next change.
    const taken = await sleepingStage();
    await expect(
      wakeStageLocally({
        confirmLease: async () => {
          throw new StackLockLostError();
        },
        mode: 'infrastructure',
        aws: taken.stage.aws,
        state: taken.state(),
        updateState: taken.updateState,
        settings: FAKE_STAGE_SETTINGS,
        positivelyNonProduction: true,
        info: () => {},
        now: taken.now,
        wait: async () => taken.passTime()
      })
    ).rejects.toBeInstanceOf(StackLockLostError);
    expect(taken.stage.changes).toEqual([]);
    // Nothing recorded either: the operation that took over owns the stage now.
    expect(taken.state()!.failure).toBeUndefined();
  });

  test('a wake that AWS refuses stops the command, with the reason in plain words', async () => {
    const { stage, state, updateState, now, passTime } = await sleepingStage();
    stage.refuse.set('startInstance shop-staging-maindb', 'InsufficientDBInstanceCapacityFault');
    await expect(
      wakeStageLocally({
        confirmLease: async () => {},
        mode: 'infrastructure',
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
      ],
      routes: [],
      rules: []
    });
    // An awake stage shows nothing to start.
    const awake = createFakeStage();
    expect(await beforeFromLiveState({ aws: awake.aws, settings: FAKE_STAGE_SETTINGS })).toEqual({
      services: [],
      clusters: [],
      instances: [],
      groups: [],
      routes: [],
      rules: []
    });
  });
});

describe('after CloudFormation went back to a release with sleep (PR #587 review, finding 3)', () => {
  const restore = async ({
    explicitStageType,
    stageName = 'staging'
  }: {
    explicitStageType?: string;
    stageName?: string;
  }) => {
    const store = createMemoryRecordStore({ body: JSON.stringify(emptyStageState()) });
    const warnings: string[] = [];
    await holdRestoredSleepAwakeOnProduction({
      bucketName: 'bucket',
      settingsRevision: 'r1',
      stageName,
      ...(explicitStageType && { explicitStageType }),
      warn: (message) => warnings.push(message),
      now: () => Date.parse('2026-12-01T12:00:00Z'),
      readSettings: async () => ({ features: { 'stage-power': FAKE_STAGE_SETTINGS } }),
      stores: { store: store.store }
    });
    return { power: store.json<StageStateRecord>().features['stage-power'], warnings };
  };

  test('a stage that counts as production now is marked, so nothing puts it to sleep', async () => {
    const { power, warnings } = await restore({ explicitStageType: 'production' });
    expect(powerDataOf(power).production).toMatchObject({ since: '2026-12-01T12:00:00.000Z' });
    expect(warnings[0]).toContain('counts as production now');
    // A name that says nothing counts as production too.
    expect(powerDataOf((await restore({ stageName: 'main' })).power).production).toBeDefined();
  });

  test('a stage that is non-production now is left as it is', async () => {
    const { power, warnings } = await restore({});
    expect(power).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  test('the next deploy that keeps sleep removes the mark', async () => {
    let state: FeatureState | undefined = {
      phase: 'awake',
      data: { production: { since: '2026-12-01T12:00:00.000Z', why: 'rolled back' } }
    };
    await stagePowerReconciler.reconcile({
      operation: 'deploy',
      removingFeature: false,
      stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '111111111111' },
      settings: undefined,
      state,
      updateState: async (update) => {
        state = update(state) ?? state;
      },
      info: () => {},
      ...unlimited
    });
    expect(powerDataOf(state).production).toBeUndefined();
  });

  // The reviewer's scenario: a deploy that made `staging` production failed, and CloudFormation's rollback too, which
  // marked the stage. `cf:rollback` or `stacktape rollback` then runs without the project's config (PR #587 final
  // review, P1 2).
  test('a rollback keeps the mark: without a config nothing it checks outweighs the failed deploy', async () => {
    let state: FeatureState | undefined = {
      phase: 'awake',
      data: { production: { since: '2026-12-01T12:00:00.000Z', why: 'rolled back' } }
    };
    await stagePowerReconciler.reconcile({
      operation: 'rollback',
      removingFeature: false,
      stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '111111111111' },
      settings: undefined,
      state,
      updateState: async (update) => {
        state = update(state) ?? state;
      },
      info: () => {},
      ...unlimited
    });
    expect(powerDataOf(state).production).toEqual({ since: '2026-12-01T12:00:00.000Z', why: 'rolled back' });
    // The hold is still set, so the stage stays awake either way.
    expect(powerDataOf(state).request).toMatchObject({ target: 'awake', source: 'deploy' });
  });
});
