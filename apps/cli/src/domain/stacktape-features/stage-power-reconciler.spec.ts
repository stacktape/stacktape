import { describe, expect, test } from 'bun:test';
import { StackLockLostError } from '@domain-services/stack-operation-lock/lock';
import { createMemoryRecordStore } from '@helper-lambdas/stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import { type FeatureState, type StageStateRecord, emptyStageState } from '@helper-lambdas/stage-runtime/stage-state';
import { powerDataOf } from '@helper-lambdas/stagePower/decide';
import { createFakeStage, FAKE_STAGE_SETTINGS, SERVICE_ARN } from '@helper-lambdas/stagePower/fake-aws.fixture';
import { advanceSleep, beforeFromLiveState, mutateDirectly } from '@helper-lambdas/stagePower/transition';
import { stagePowerReconciler, wakeStageBeforeDatabaseResize, wakeStageLocally } from './stage-power-reconciler';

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
const unlimited = {
  signal: new AbortController().signal,
  deadline: Number.MAX_SAFE_INTEGER,
  stateWasReset: false,
  updateOtherState: async () => undefined,
  canFinishLater: () => {},
  cannotFinishLater: () => {},
  settingsAfterOperation: undefined
};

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

// PR "cross-feature interactions" P1 5, the reviewer's scenario: a resize stopped after it made the temporary
// instance, and the schedule then put the stage to sleep. The resize refuses a stopped database, so
// `database resize --finish` wakes the stage first, the way a deploy does.
describe('before a database resize', () => {
  const settings = buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: { type: 'non-production', source: 'explicit', positivelyNonProduction: true },
    alertChannels: [],
    features: { 'stage-power': FAKE_STAGE_SETTINGS as unknown as Record<string, unknown> }
  });
  const resize = async (power: FeatureState | undefined, fake: Awaited<ReturnType<typeof sleepingStage>>) => {
    const store = createMemoryRecordStore({
      body: JSON.stringify({
        ...emptyStageState(),
        generation: 5,
        settingsRevision: settings.revision,
        features: power ? { 'stage-power': power } : {}
      })
    });
    const said: string[] = [];
    await wakeStageBeforeDatabaseResize({
      bucketName: 'bucket',
      settingsRevision: settings.revision,
      stackName: 'shop-staging',
      info: (message) => said.push(message),
      readSettings: async () => settings,
      stores: { store: store.store },
      aws: () => fake.stage.aws,
      confirmLease: async () => {},
      now: fake.now,
      wait: async () => fake.passTime()
    });
    return { record: store.json<StageStateRecord>(), said };
  };

  test('a sleeping stage wakes in infrastructure mode and stays awake for two hours', async () => {
    const fake = await sleepingStage();
    const startedAt = fake.now();
    const { record, said } = await resize(fake.state(), fake);
    expect(fake.stage.clusters.get('shop-staging-auroradb')!.status).toBe('available');
    expect(fake.stage.instances.get('shop-staging-maindb')!.status).toBe('available');
    expect([...fake.stage.services.values()].map(({ desired }) => desired)).toEqual([2, 1]);
    const power = record.features['stage-power'];
    expect(power).toMatchObject({ phase: 'awake' });
    expect(power!.before).toBeUndefined();
    const data = powerDataOf(power);
    expect(data.request).toMatchObject({ target: 'awake', source: 'manual' });
    expect(Date.parse(data.heldAwakeUntil!) - startedAt).toBe(2 * 60 * 60_000);
    // The generation stays: runs of other features started before the command stop on the lease, not on a deploy.
    expect(record.generation).toBe(5);
    expect(said[0]).toContain('This stage is asleep. Waking it before the database resize');
    expect(said.at(-1)).toMatch(/^The stage is awake \(\d+ s\)\.$/);
  });

  test('an awake stage, and a stage without sleep, are left as they are', async () => {
    const fake = await sleepingStage();
    for (const power of [undefined, { phase: 'awake', data: { since: '2026-12-01T07:00:00.000Z' } }]) {
      const { record, said } = await resize(power, fake);
      expect(record.features['stage-power']).toEqual(power);
      expect(said).toEqual([]);
    }
    expect(fake.stage.changes).toEqual([]);
  });
});
