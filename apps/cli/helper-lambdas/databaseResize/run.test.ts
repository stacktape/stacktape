import {
  AccessDeniedException,
  type CloudWatchLogsClient,
  DeleteLogGroupCommand,
  DescribeLogGroupsCommand,
  ResourceNotFoundException
} from '@aws-sdk/client-cloudwatch-logs';
import { describe, expect, test } from 'bun:test';
import { createFakeRds, type FakeRds, Killed } from '@domain-services/database-resize/fake-rds';
import type { ResizeIo, ResizeRdsApi } from '@domain-services/database-resize/types';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { isBackOffError, openRuntimeWriter, type RuntimeWriter } from '../stage-runtime/runtime-writer';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import {
  emptyStageState,
  type StageStateRecord,
  updateFeatureState,
  updateStageState,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import type { Sample } from './size-reads';
import {
  type AutoResizeData,
  type AutoResizeDatabase,
  type AutoResizeSettings,
  buildPlanId,
  emptyAutoResizeData,
  productionMarkedIn,
  readAutoResizeData,
  type ResizeProposal
} from './contract';
import { createWorkflowLogGroups, createWorkflowResizeIo, ResizeOutcomeUnknownError } from './resize-io';
import { type AutoResizeRunResult, type CallbackAnswer, runAutoResize } from './run';

const DB = 'shop-prod-main';
const STACK = 'shop-prod';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GIB = 1024 ** 3;

const DATABASE: AutoResizeDatabase = {
  resourceName: 'main',
  kind: 'rds',
  engineType: 'postgres',
  databaseId: DB,
  instanceIds: [DB],
  smallest: 'db.t4g.micro',
  largest: 'db.t4g.medium',
  approval: 'production',
  ladder: [
    { instanceClass: 'db.t4g.micro', vcpu: 2, memoryGib: 1, usdPerHour: 0.017 },
    { instanceClass: 'db.t4g.small', vcpu: 2, memoryGib: 2, usdPerHour: 0.035 },
    { instanceClass: 'db.t4g.medium', vcpu: 2, memoryGib: 4, usdPerHour: 0.069 }
  ]
};

const settingsRecord = ({
  nonProduction = false,
  database = DATABASE
}: { nonProduction?: boolean; database?: AutoResizeDatabase } = {}) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: STACK, projectName: 'shop', stage: 'prod', region: 'eu-west-1' },
    stageType: nonProduction
      ? { type: 'non-production', source: 'explicit', positivelyNonProduction: true }
      : { type: 'production', source: 'unknown-name', positivelyNonProduction: false },
    alertChannels: [],
    features: {
      'database-resize': { databases: [database] } satisfies AutoResizeSettings as unknown as Record<string, unknown>
    }
  });

/** A proposal the check made: `main` from small to micro, due now. */
const proposal = ({
  now,
  direction = 'down',
  fromClass = 'db.t4g.small',
  toClass = 'db.t4g.micro',
  approval = 'approved',
  overrides = {}
}: {
  now: number;
  direction?: ResizeProposal['direction'];
  fromClass?: string;
  toClass?: string;
  approval?: ResizeProposal['approval'];
  overrides?: Partial<ResizeProposal>;
}): ResizeProposal => {
  const expiresAt = new Date(now + 2 * HOUR).toISOString();
  const plan = {
    resourceName: 'main',
    databaseId: DB,
    fromClasses: { [DB]: fromClass },
    toClass,
    expiresAt,
    coversMoveBack: direction === 'down'
  };
  const planId = buildPlanId(plan);
  return {
    proposalId: 'resize-main-1',
    resourceName: 'main',
    direction,
    fromClass,
    toClass,
    reason: 'It fits.',
    facts: {},
    planId,
    plan: { ...plan, planId },
    proposedAt: new Date(now - HOUR).toISOString(),
    dueAt: new Date(now).toISOString(),
    expiresAt,
    approval,
    state: 'proposed',
    approvalRunArn: approval === 'approved' ? 'arn:approval-run' : null,
    awaiting: null,
    approvedAt: approval === 'approved' ? new Date(now - 30 * MINUTE).toISOString() : null,
    resizeRunArn: null,
    heartbeatAt: null,
    startedAt: null,
    endedAt: null,
    endedBy: null,
    note: null,
    monthlyUsdChange: -13.14,
    ...overrides
  };
};

/** Quiet samples of the last day: 10% CPU, 1.5 GB free of 2 GB, 5 connections. */
const quiet = (now: number): Sample[] =>
  Array.from({ length: 24 }, (_, index) => ({
    at: now - (24 - index) * HOUR,
    cpuPercent: 10,
    freeableBytes: 1.5 * GIB,
    connections: 5
  }));

type Harness = ReturnType<typeof harness>;

const harness = ({
  fake = createFakeRds(),
  data,
  settings = settingsRecord(),
  generation = 7,
  samples
}: {
  fake?: FakeRds;
  data?: (now: number) => AutoResizeData;
  settings?: ReturnType<typeof settingsRecord>;
  generation?: number;
  samples?: (now: number) => Sample[];
} = {}) => {
  if (!fake.instances.has(DB)) {
    fake.seedRdsInstance({
      instanceId: DB,
      instanceClass: 'db.t4g.small',
      tags: [{ Key: 'stp:stack-name', Value: STACK }]
    });
  }
  // S3's clock is the fake's: a lease left to end ends when the fake's time moves on.
  const clock = {
    get now() {
      return fake.now();
    }
  };
  const start = fake.now();
  const initial = data?.(start) ?? { ...emptyAutoResizeData(), proposals: [proposal({ now: start })] };
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation,
      settingsRevision: settings.revision,
      features: { 'database-resize': { phase: 'idle', data: initial as unknown as Record<string, unknown> } }
    } satisfies StageStateRecord),
    runtime: true,
    clock
  });
  const lease = createMemoryRecordStore({
    body: JSON.stringify({ released: true, releasedAtMs: 0 }),
    runtime: true,
    clock
  });
  const metrics: unknown[] = [];
  return { fake, state, lease, clock, settings, metrics, samples: samples ?? quiet, productionMarked: false };
};

/** The fake's RDS calls that change something, through the writer's `mutate`, as the workflow's client sends them. */
const guardedApi = (fake: FakeRds, writer: RuntimeWriter, killed: { value: boolean }): ResizeRdsApi => {
  const guard =
    <Args extends unknown[], Result>(description: string, call: (...args: Args) => Promise<Result>) =>
    async (...args: Args) => {
      let died = false;
      const result = await writer.mutate(description, async () => {
        try {
          return await call(...args);
        } catch (error) {
          // The process dies right before or after the request: the request may have landed.
          if (error instanceof Killed) died = true;
          throw error;
        }
      });
      if (died) {
        killed.value = true;
        throw new Killed();
      }
      if (result.outcome === 'succeeded') return result.value;
      if (result.outcome === 'refused') throw result.error;
      throw new ResizeOutcomeUnknownError(description);
    };
  const { api } = fake;
  return {
    ...api,
    createInstance: guard('create', api.createInstance),
    modifyInstance: guard('modify', api.modifyInstance),
    modifyCluster: guard('modify cluster', api.modifyCluster),
    failoverCluster: guard('fail over', api.failoverCluster),
    deleteInstance: guard('delete', api.deleteInstance),
    addTags: guard('tag', api.addTags),
    createBlueGreenDeployment: guard('create copy', api.createBlueGreenDeployment),
    switchoverBlueGreenDeployment: guard('switch', api.switchoverBlueGreenDeployment),
    deleteBlueGreenDeployment: guard('delete deployment', api.deleteBlueGreenDeployment),
    deleteRetainedBackups: guard('delete backups', api.deleteRetainedBackups)
  };
};

/**
 * CloudWatch Logs as the workflow's clients see it, over the fake's log groups: two names a page, and the errors AWS
 * gives for a missing log group and for a role without `logs:DeleteLogGroup`.
 */
const fakeLogs = (fake: FakeRds): Pick<CloudWatchLogsClient, 'send'> => ({
  send: (async (command: unknown) => {
    const $metadata = { httpStatusCode: 400, attempts: 1 };
    if (command instanceof DescribeLogGroupsCommand) {
      const { logGroupNamePrefix = '', nextToken } = command.input;
      const names = [...fake.logGroups].filter((name) => name.startsWith(logGroupNamePrefix)).toSorted();
      const start = Number(nextToken ?? 0);
      return {
        logGroups: names.slice(start, start + 2).map((logGroupName) => ({ logGroupName })),
        nextToken: start + 2 < names.length ? String(start + 2) : undefined
      };
    }
    if (command instanceof DeleteLogGroupCommand) {
      const { logGroupName = '' } = command.input;
      if (fake.behaviour.logGroupDeleteDenied) {
        throw new AccessDeniedException({ message: 'not authorized to perform: logs:DeleteLogGroup', $metadata });
      }
      if (!fake.logGroups.delete(logGroupName)) {
        throw new ResourceNotFoundException({ message: 'The specified log group does not exist.', $metadata });
      }
      fake.calls.push({ name: 'DeleteLogGroup', input: { logGroupName }, at: fake.now() });
      return {};
    }
    throw new Error(`The fake CloudWatch Logs has no ${String(command)}.`);
  }) as never
});

const run = async (
  h: Harness,
  {
    event,
    holderId = 'arn:run-1',
    answer,
    settings = h.settings
  }: {
    event: unknown;
    holderId?: string;
    answer?: CallbackAnswer | (() => CallbackAnswer);
    settings?: ReturnType<typeof settingsRecord> | null;
  }
): Promise<AutoResizeRunResult> => {
  const killed = { value: false };
  const stores = { leaseStore: h.lease.store, stateStore: h.state.store };
  return runAutoResize({
    event,
    dependencies: {
      settings,
      holderId,
      openWriter: ({ expectedGeneration }) =>
        openRuntimeWriter({
          feature: 'database-resize',
          ...stores,
          settingsRevision: h.settings.revision,
          stackStatus: async () => 'UPDATE_COMPLETE',
          holderId,
          operation: 'database resize',
          expectedGeneration,
          now: () => h.fake.now()
        }),
      isBackOffError,
      states: { withOperationStarted, withOperationFinished, withOperationFailed },
      updateData: async (update) => {
        await updateFeatureState({
          store: h.state.store,
          feature: 'database-resize',
          update: (state) => {
            const data = readAutoResizeData(state?.data);
            const next = data && update(structuredClone(data));
            return next && { ...(state ?? { phase: 'idle' }), data: next as unknown as Record<string, unknown> };
          }
        });
      },
      resizeIo: (writer): ResizeIo => ({
        ...h.fake.io,
        rds: guardedApi(h.fake, writer, killed),
        logGroups: createWorkflowLogGroups({ writer, logsReads: fakeLogs(h.fake), logsChanges: fakeLogs(h.fake) }),
        confirmLock: async () => {
          await writer.confirm();
        },
        watchWindowMs: 24 * HOUR
      }),
      sizeReads: {
        liveClasses: async (database) =>
          Object.fromEntries(
            database.instanceIds
              .map((instanceId) => [instanceId, h.fake.instances.get(instanceId)?.DBInstanceClass])
              .filter(([, instanceClass]) => instanceClass)
          ) as Record<string, string>,
        readSamples: async () => h.samples(h.fake.now()),
        notRunning: async (database) => {
          const status = h.fake.instances.get(database.databaseId)?.DBInstanceStatus;
          return status && status !== 'available' ? `${database.databaseId} is ${status}` : undefined;
        }
      },
      productionMarked: async () => h.productionMarked,
      putResizeEvent: async (event) => {
        h.metrics.push(event);
      },
      now: () => h.fake.now()
    },
    step: async (_name, work) => {
      const result = await work();
      if (killed.value) throw new Killed();
      return result;
    },
    wait: async (_name, seconds) => {
      h.fake.advance(seconds * 1000);
    },
    callback: async () => (typeof answer === 'function' ? answer() : (answer ?? { outcome: 'failed' }))
  });
};

const stateOf = (h: Harness) => JSON.parse(h.state.get()!) as StageStateRecord;
const dataOf = (h: Harness) => readAutoResizeData(stateOf(h).features['database-resize']?.data)!;
const resize = (generation = 7) => ({ action: 'resize', subjectId: 'resize-main-1', authorizedBy: { generation } });

/** Runs, and after a kill starts the next run as the check would: once the run stopped showing it is alive. */
const runUntilDone = async (h: Harness, { generation = 7 } = {}) => {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return await run(h, { event: resize(generation), holderId: `arn:run-${attempt}` });
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      h.fake.behaviour.killAfterChange = undefined;
      h.fake.behaviour.killBeforeChange = undefined;
      h.fake.advance(11 * MINUTE);
    }
  }
  throw new Error('did not finish');
};

describe('the database-resize workflow: what starts it', () => {
  test.each([
    ['an action it does not know', { action: 'approve', subjectId: 'resize-main-1', authorizedBy: { generation: 7 } }],
    ['no proposal', { action: 'resize', authorizedBy: { generation: 7 } }],
    ['a resize started by hand, without the check’s generation', { action: 'resize', subjectId: 'resize-main-1' }],
    ['an approval started by hand', { action: 'approval', subjectId: 'resize-main-1' }],
    [
      'a forged database name as the subject',
      { action: 'resize', subjectId: 'shop-prod-other', authorizedBy: { generation: 7 } }
    ]
  ])('refuses %s, and calls nothing in AWS', async (_label, event) => {
    const h = harness();
    const result = await run(h, { event });
    expect(result.outcome).toBe('refused');
    expect(h.fake.calls).toEqual([]);
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
  });

  test('a run of a stage whose settings have no autoResize does nothing', async () => {
    const h = harness();
    expect(await run(h, { event: resize(), settings: null })).toEqual({ outcome: 'feature-off' });
    expect(h.fake.calls).toEqual([]);
  });
});

describe('the database-resize workflow: a move', () => {
  test('moves an RDS database with Blue/Green, records the move, keeps the previous instance and starts the watch', async () => {
    const h = harness();
    const result = await run(h, { event: resize() });
    expect(result).toMatchObject({ outcome: 'moved', proposalId: 'resize-main-1' });
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
    expect(h.fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
    expect(h.fake.record()?.databases.main).toMatchObject({
      phase: 'watching',
      kept: { instances: [{ instanceId: `${DB}-old1` }] }
    });
    const state = stateOf(h).features['database-resize']!;
    expect(state.operation).toBeUndefined();
    expect(state.phase).toBe('watching');
    const data = dataOf(h);
    expect(data.proposals[0]).toMatchObject({ state: 'done', endedBy: 'done' });
    expect(data.history[0]).toMatchObject({
      resourceName: 'main',
      fromClass: 'db.t4g.small',
      toClass: 'db.t4g.micro',
      approvedBy: 'person'
    });
    expect(data.databases.main?.watch).toMatchObject({ backTo: 'db.t4g.small', movedTo: 'db.t4g.micro' });
    expect(data.databases.main?.lastPlannedMoveAt).toBeDefined();
    expect(h.metrics).toHaveLength(1);
  });

  const changingCalls = async () => {
    const h = harness();
    await run(h, { event: resize() });
    return h.fake.changeCount();
  };

  test('killed right after each change, the next run continues from what AWS shows and the move happens once', async () => {
    const total = await changingCalls();
    expect(total).toBeGreaterThanOrEqual(4);
    for (let n = 1; n <= total; n++) {
      const h = harness();
      h.fake.behaviour.killAfterChange = n;
      const result = await runUntilDone(h);
      expect(result.outcome).toBe('moved');
      expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
      expect(h.fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
      expect(h.fake.callNames().filter((name) => name === 'SwitchoverBlueGreenDeployment')).toHaveLength(1);
      expect(dataOf(h).history).toHaveLength(1);
      expect(stateOf(h).features['database-resize']!.operation).toBeUndefined();
    }
  });

  test('killed right before each change, the next run continues and the move happens once', async () => {
    const total = await changingCalls();
    for (let n = 1; n <= total; n++) {
      const h = harness();
      h.fake.behaviour.killBeforeChange = n;
      const result = await runUntilDone(h);
      expect(result.outcome).toBe('moved');
      expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
      expect(h.fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
      expect(dataOf(h).history).toHaveLength(1);
    }
  });

  test('a run that finds another run alive for the move does nothing', async () => {
    const h = harness({
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [
          proposal({
            now,
            overrides: {
              state: 'running',
              resizeRunArn: 'arn:other',
              heartbeatAt: new Date(now).toISOString(),
              heartbeatGeneration: 7
            }
          })
        ]
      })
    });
    expect(await run(h, { event: resize() })).toMatchObject({
      outcome: 'refused',
      reason: 'Another run carries this move.'
    });
    expect(h.fake.calls).toEqual([]);
  });

  test('a deploy in between: the run stops at its next step, and a run for the new generation finishes the move', async () => {
    const h = harness();
    let steps = 0;
    // The deploy's reconcile moves the generation after the copy was requested.
    const original = h.fake.api.createBlueGreenDeployment;
    h.fake.api.createBlueGreenDeployment = async (input) => {
      const created = await original(input);
      steps += 1;
      await updateStageState({
        store: h.state.store,
        update: ({ writer: _writer, ...current }) => ({ ...current, generation: current.generation + 1 })
      });
      return created;
    };
    expect(await run(h, { event: resize(7) })).toEqual({ outcome: 'superseded' });
    expect(steps).toBe(1);
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
    const result = await run(h, { event: resize(8), holderId: 'arn:run-after-deploy' });
    expect(result.outcome).toBe('moved');
    expect(h.fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
  });

  test('after a deploy, the run the check starts for the new generation takes the move over at once', async () => {
    const h = harness();
    const original = h.fake.api.createBlueGreenDeployment;
    h.fake.api.createBlueGreenDeployment = async (input) => {
      const created = await original(input);
      await updateStageState({
        store: h.state.store,
        update: ({ writer: _writer, ...current }) => ({ ...current, generation: current.generation + 1 })
      });
      return created;
    };
    expect(await run(h, { event: resize(7) })).toEqual({ outcome: 'superseded' });
    // What the check's `startResize` writes when the generation moved: it must not make the stopped run look alive.
    await updateFeatureState({
      store: h.state.store,
      feature: 'database-resize',
      update: (state) => {
        const data = readAutoResizeData(state?.data)!;
        Object.assign(data.proposals[0]!, {
          attempts: 2,
          lastRunStartedAt: new Date(h.fake.now()).toISOString(),
          runGeneration: 8
        });
        return { ...state!, data: data as unknown as Record<string, unknown> };
      }
    });
    h.fake.advance(3 * MINUTE);
    expect(await run(h, { event: resize(8), holderId: 'arn:run-after-deploy' })).toMatchObject({ outcome: 'moved' });
  });

  test('a call without a clear answer: the run records nothing, waits for its lease to end and continues', async () => {
    const h = harness();
    let unknownOnce = true;
    const original = h.fake.api.switchoverBlueGreenDeployment;
    h.fake.api.switchoverBlueGreenDeployment = async (input) => {
      await original(input);
      if (unknownOnce) {
        unknownOnce = false;
        throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
      }
    };
    const result = await run(h, { event: resize() });
    expect(result.outcome).toBe('moved');
    expect(h.fake.callNames().filter((name) => name === 'SwitchoverBlueGreenDeployment')).toHaveLength(1);
  });

  test('a move a person must approve is not made without the approval', async () => {
    const h = harness({
      data: (now) => ({ ...emptyAutoResizeData(), proposals: [proposal({ now, approval: 'pending' })] })
    });
    expect(await run(h, { event: resize() })).toMatchObject({
      outcome: 'refused',
      reason: 'it waits for a person’s approval'
    });
    expect(h.fake.calls).toEqual([]);
    expect(dataOf(h).proposals[0]!.state).toBe('proposed');
  });

  test('on a stage marked non-production, the default policy needs no approval', async () => {
    const h = harness({
      settings: settingsRecord({ nonProduction: true }),
      data: (now) => ({ ...emptyAutoResizeData(), proposals: [proposal({ now, approval: 'not-needed' })] })
    });
    expect((await run(h, { event: resize() })).outcome).toBe('moved');
    expect(dataOf(h).history[0]!.approvedBy).toBe('not-needed');
  });

  test('a move down is checked against the last day again: a busier database is not moved', async () => {
    const h = harness({
      samples: (now) => quiet(now).map((sample, index) => (index > 20 ? { ...sample, cpuPercent: 95 } : sample))
    });
    const result = await run(h, { event: resize() });
    expect(result.outcome).toBe('refused');
    expect(h.fake.calls).toEqual([]);
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'refused' });
  });

  test('a size that changed since the proposal makes it void', async () => {
    const h = harness();
    h.fake.instances.get(DB)!.DBInstanceClass = 'db.t4g.medium';
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
    expect(h.fake.calls).toEqual([]);
  });

  test('bounds that no longer include the target make it void', async () => {
    const settings = settingsRecord({
      database: { ...DATABASE, smallest: 'db.t4g.small', ladder: DATABASE.ladder.slice(1) }
    });
    const h = harness({ settings });
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ endedBy: 'void' });
  });

  test('a move from above `largest` into the bounds is made; the size above the bounds need not be on the ladder', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({
      instanceId: DB,
      instanceClass: 'db.t4g.large',
      tags: [{ Key: 'stp:stack-name', Value: STACK }]
    });
    const h = harness({
      fake,
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [proposal({ now, fromClass: 'db.t4g.large', toClass: 'db.t4g.medium' })]
      })
    });
    expect(await run(h, { event: resize() })).toMatchObject({ outcome: 'moved' });
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.medium');
  });

  test('a busy database above `largest` is not moved down into the bounds', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({
      instanceId: DB,
      instanceClass: 'db.t4g.large',
      tags: [{ Key: 'stp:stack-name', Value: STACK }]
    });
    const h = harness({
      fake,
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [proposal({ now, fromClass: 'db.t4g.large', toClass: 'db.t4g.medium' })]
      }),
      samples: (now) => quiet(now).map((sample) => ({ ...sample, cpuPercent: 95 }))
    });
    expect(await run(h, { event: resize() })).toMatchObject({ outcome: 'refused' });
    expect(dataOf(h).proposals[0]!.note).toContain('it got busier since the proposal');
    expect(h.fake.calls).toEqual([]);
  });

  test('a move back never goes above `largest`', async () => {
    const h = harness({
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [
          proposal({
            now,
            direction: 'back',
            fromClass: 'db.t4g.small',
            toClass: 'db.t4g.large',
            approval: 'not-needed'
          })
        ]
      }),
      settings: settingsRecord({ nonProduction: true })
    });
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
    expect(h.fake.calls).toEqual([]);
  });

  test('a planned move within 3 days of the last one is void; a move back is not', async () => {
    const h = harness({
      data: (now) => ({
        ...emptyAutoResizeData(),
        databases: { main: { lastPlannedMoveAt: new Date(now - 24 * HOUR).toISOString() } },
        proposals: [proposal({ now })]
      })
    });
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ endedBy: 'void' });
  });

  test('after a production promotion that rolled back, a production mark needs a person again', async () => {
    // The settings in effect say non-production (the old release); the record says the stage counts as production.
    const h = harness({
      settings: settingsRecord({ nonProduction: true }),
      data: (now) => ({ ...emptyAutoResizeData(), proposals: [proposal({ now, approval: 'not-needed' })] })
    });
    h.productionMarked = true;
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
    expect(dataOf(h).proposals[0]!.note).toContain('need a person’s approval');
    expect(h.fake.calls).toEqual([]);
  });

  test("the production mark autoResize reads is the stage's own, the one sleep and spend protection read", () => {
    const marked = { production: { since: '2026-12-01T10:00:00.000Z', why: 'A deploy said the stage is production.' } };
    expect(productionMarkedIn(marked)).toBe(true);
    expect(productionMarkedIn({})).toBe(false);
    expect(productionMarkedIn(undefined)).toBe(false);
  });

  test('a due move waits while a resize someone started of the same database is recorded, and keeps its approval', async () => {
    const h = harness();
    h.fake.setRecord({
      version: 1,
      databases: {
        main: {
          kind: 'rds',
          phase: 'in-progress',
          startedAt: new Date(h.fake.now()).toISOString(),
          updatedAt: new Date(h.fake.now()).toISOString(),
          targets: { [DB]: 'db.t4g.medium' },
          classesBefore: { [DB]: 'db.t4g.small' }
        }
      }
    } as never);
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'proposed', approval: 'approved' });
    expect(h.fake.calls).toEqual([]);
    expect(h.fake.record()?.databases.main?.targets).toEqual({ [DB]: 'db.t4g.medium' });
  });

  test('a move never changes the target of a resize someone else recorded', async () => {
    const h = harness({
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [
          proposal({
            now,
            overrides: { state: 'running', resizeRunArn: 'arn:gone', heartbeatAt: new Date(now - HOUR).toISOString() }
          })
        ]
      })
    });
    h.fake.setRecord({
      version: 1,
      databases: {
        main: {
          kind: 'rds',
          phase: 'in-progress',
          startedAt: new Date(h.fake.now()).toISOString(),
          updatedAt: new Date(h.fake.now()).toISOString(),
          targets: { [DB]: 'db.t4g.medium' },
          classesBefore: { [DB]: 'db.t4g.small' }
        }
      }
    } as never);
    const result = await run(h, { event: resize() });
    expect(result.outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
    expect(h.fake.calls).toEqual([]);
    expect(h.fake.record()?.databases.main?.targets).toEqual({ [DB]: 'db.t4g.medium' });
    expect(stateOf(h).features['database-resize']!.operation).toBeUndefined();
  });

  test('a database stopped by sleep keeps the approved move waiting; after it wakes, the move runs', async () => {
    const h = harness();
    h.fake.instances.get(DB)!.DBInstanceStatus = 'stopped';
    expect((await run(h, { event: resize() })).outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'proposed', approval: 'approved' });
    expect(h.fake.calls).toEqual([]);
    h.fake.instances.get(DB)!.DBInstanceStatus = 'available';
    h.fake.advance(5 * MINUTE);
    expect((await run(h, { event: resize(), holderId: 'arn:run-after-wake' })).outcome).toBe('moved');
  });

  test('AWS refusing a step ends the move with what AWS said, and leaves the database as it was', async () => {
    const h = harness();
    h.fake.behaviour.refuseOnce.set(
      'CreateBlueGreenDeployment',
      Object.assign(new Error('User is not authorized to perform rds:CreateBlueGreenDeployment'), {
        name: 'AccessDenied',
        $metadata: { httpStatusCode: 403 }
      })
    );
    const result = await run(h, { event: resize() });
    expect(result.outcome).toBe('failed');
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
    const state = stateOf(h).features['database-resize']!;
    expect(state.failure?.message).toContain('stopped');
    expect(state.operation).toBeUndefined();
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'failed' });
  });

  test('a long answer from AWS is cut to what the Console reads, so the stage stays visible there', async () => {
    const h = harness();
    h.fake.behaviour.refuseOnce.set(
      'CreateBlueGreenDeployment',
      Object.assign(new Error(`User is not authorized: ${'x'.repeat(2000)}`), {
        name: 'AccessDenied',
        $metadata: { httpStatusCode: 403 }
      })
    );
    expect((await run(h, { event: resize() })).outcome).toBe('failed');
    const note = dataOf(h).proposals[0]!.note!;
    expect(note.length).toBe(500);
    expect(note.endsWith('…')).toBe(true);
  });
});

describe('the database-resize workflow: moving back', () => {
  test('a move back first deletes the instance the move down kept, then moves the database back', async () => {
    const h = harness();
    await run(h, { event: resize() });
    const down = dataOf(h).proposals[0]!;
    const now = h.fake.now();
    // The check proposed the move back, covered by the approval of the move down.
    const back = proposal({
      now,
      direction: 'back',
      fromClass: 'db.t4g.micro',
      toClass: 'db.t4g.small',
      approval: 'approved',
      overrides: { proposalId: 'resize-main-2', undoes: down.proposalId, approvalRunArn: null }
    });
    await updateFeatureState({
      store: h.state.store,
      feature: 'database-resize',
      update: (state) => {
        const data = readAutoResizeData(state?.data)!;
        data.proposals.unshift(back);
        return { ...state!, data: data as unknown as Record<string, unknown> };
      }
    });
    const result = await run(h, {
      event: { action: 'resize', subjectId: 'resize-main-2', authorizedBy: { generation: 7 } },
      holderId: 'arn:run-back'
    });
    expect(result).toMatchObject({ outcome: 'moved' });
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
    // The instance the move down kept went first; the move back keeps the one it replaced, on the smaller size.
    expect(h.fake.callNames()).toContain('DeleteDBInstance');
    expect(h.fake.record()?.databases.main?.kept?.instances[0]?.instanceClass).toBe('db.t4g.micro');
    const data = dataOf(h);
    expect(data.history.map(({ direction }) => direction)).toEqual(['back', 'down']);
    expect(data.history[0]!.approvedBy).toBe('earlier-approval');
    expect(data.databases.main?.watch).toBeUndefined();
  });
});

describe('the database-resize workflow: approval', () => {
  const pending = (now: number) => ({
    ...emptyAutoResizeData(),
    proposals: [proposal({ now, approval: 'pending' })]
  });
  const approval = { action: 'approval', subjectId: 'resize-main-1', authorizedBy: { generation: 7 } };

  test('an answer that names the plan approves it; nothing changes in AWS', async () => {
    const h = harness({ data: pending });
    const planId = dataOf(h).proposals[0]!.plan.planId;
    const result = await run(h, {
      event: approval,
      answer: { outcome: 'answered', result: JSON.stringify({ planId }) }
    });
    expect(result).toEqual({ outcome: 'approved', proposalId: 'resize-main-1' });
    expect(dataOf(h).proposals[0]).toMatchObject({ approval: 'approved', awaiting: null, state: 'proposed' });
    expect(h.fake.calls).toEqual([]);
  });

  test('an answer that names another plan approves nothing', async () => {
    const h = harness({ data: pending });
    const result = await run(h, {
      event: approval,
      answer: { outcome: 'answered', result: JSON.stringify({ planId: 'plan-other' }) }
    });
    expect(result.outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ state: 'ended', endedBy: 'refused', approval: 'pending' });
  });

  test('a refusal ends the proposal; no answer before its time ends it as not answered', async () => {
    const refused = harness({ data: pending });
    expect(await run(refused, { event: approval, answer: { outcome: 'failed' } })).toMatchObject({
      outcome: 'rejected'
    });
    expect(dataOf(refused).proposals[0]).toMatchObject({ endedBy: 'rejected', approval: 'rejected' });

    const silent = harness({ data: pending });
    const result = await run(silent, {
      event: approval,
      answer: () => {
        silent.fake.advance(3 * HOUR);
        return { outcome: 'failed' };
      }
    });
    expect(result).toMatchObject({ outcome: 'not-answered' });
    expect(dataOf(silent).proposals[0]).toMatchObject({ endedBy: 'not-answered' });
  });

  test('a proposal that was voided while the run waited stays void', async () => {
    const h = harness({ data: pending });
    const planId = dataOf(h).proposals[0]!.plan.planId;
    const result = await run(h, {
      event: approval,
      answer: () => {
        // The check voided it meanwhile.
        const state = stateOf(h);
        const data = readAutoResizeData(state.features['database-resize']!.data)!;
        Object.assign(data.proposals[0]!, { state: 'ended', endedBy: 'void' });
        h.state.set(
          JSON.stringify({
            ...state,
            features: { 'database-resize': { phase: 'idle', data } }
          } satisfies StageStateRecord)
        );
        return { outcome: 'answered', result: JSON.stringify({ planId }) };
      }
    });
    expect(result.outcome).toBe('refused');
    expect(dataOf(h).proposals[0]).toMatchObject({ endedBy: 'void', approval: 'pending' });
  });

  test('a second approval run for the same proposal is refused', async () => {
    const h = harness({
      data: (now) => ({
        ...emptyAutoResizeData(),
        proposals: [
          proposal({ now, approval: 'pending', overrides: { approvalRunArn: 'arn:first', awaiting: 'approval' } })
        ]
      })
    });
    expect((await run(h, { event: approval, holderId: 'arn:second' })).outcome).toBe('refused');
  });
});

describe('the database-resize workflow: the kept previous instance', () => {
  /** A cleanup run once the watch window has passed, as the stage check starts it. */
  const cleanUp = async (h: Harness) => {
    const cleanupId = 'cleanup-main-1';
    await updateFeatureState({
      store: h.state.store,
      feature: 'database-resize',
      update: (state) => {
        const data = readAutoResizeData(state?.data)!;
        data.databases.main = {
          ...data.databases.main,
          cleanup: { cleanupId, attempts: 1, startedAt: new Date(h.fake.now()).toISOString() }
        };
        return { ...state!, data: data as unknown as Record<string, unknown> };
      }
    });
    const result = await run(h, {
      event: { action: 'cleanup', subjectId: cleanupId, authorizedBy: { generation: 7 } },
      holderId: 'arn:cleanup'
    });
    expect(result).toEqual({ outcome: 'cleaned-up', subjectId: cleanupId });
  };

  test.each([
    ['available', 'a cleanup run deletes it once its watch window passed, and keeps its automated backups'],
    // Cross-feature review 2, P1 4: the stage slept past the deadline, so the current instance is stopped.
    ['stopped', "the review's case: a cleanup run deletes it while sleep keeps the current instance stopped"]
  ])('current instance %s: %s', async (status) => {
    const h = harness();
    await run(h, { event: resize() });
    h.fake.advance(25 * HOUR);
    h.fake.instances.get(DB)!.DBInstanceStatus = status;
    await cleanUp(h);
    expect(h.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(h.fake.record()?.databases.main).toBeUndefined();
    expect(h.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
    expect(dataOf(h).databases.main?.cleanup).toBeUndefined();
    expect(stateOf(h).features['database-resize']!.operation).toBeUndefined();
  });

  // PR 612 review, finding 4: `--finish` deleted these, an unattended cleanup left them.
  test('a cleanup run deletes the log groups RDS created for the previous instance and the copy, and no others', async () => {
    const h = harness();
    await run(h, { event: resize() });
    const removed = [
      `/aws/rds/instance/${DB}-old1/postgresql`,
      `/aws/rds/instance/${DB}-old1/upgrade`,
      `/aws/rds/instance/${DB}-green-ihecmr/postgresql`,
      `/aws/rds/instance/${DB}-green-ihecmr/upgrade`
    ];
    const kept = [
      `/aws/rds/instance/${DB}/postgresql`,
      `/aws/rds/instance/${DB}/upgrade`,
      `/aws/rds/instance/${DB}-old10/postgresql`,
      `/aws/rds/instance/${DB}-green-not-a-copy/postgresql`,
      `/aws/rds/instance/${DB}2-green-abcdef/postgresql`
    ];
    for (const name of [...removed, ...kept]) h.fake.logGroups.add(name);
    h.fake.advance(25 * HOUR);
    await cleanUp(h);
    expect(h.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(h.fake.calls.filter(({ name }) => name === 'DeleteLogGroup').map(({ input }) => input.logGroupName)).toEqual(
      removed.toSorted()
    );
    // After the instance itself is gone.
    expect(h.fake.callNames().indexOf('DeleteLogGroup')).toBeGreaterThan(
      h.fake.callNames().indexOf('DeleteDBInstance')
    );
    expect([...h.fake.logGroups].toSorted()).toEqual(kept.toSorted());
  });

  test('a role without logs:DeleteLogGroup still finishes the cleanup, and the log groups stay', async () => {
    const h = harness();
    await run(h, { event: resize() });
    h.fake.logGroups.add(`/aws/rds/instance/${DB}-old1/postgresql`);
    h.fake.behaviour.logGroupDeleteDenied = true;
    h.fake.advance(25 * HOUR);
    await cleanUp(h);
    expect(h.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(h.fake.record()?.databases.main).toBeUndefined();
    expect(dataOf(h).databases.main?.cleanup).toBeUndefined();
    expect([...h.fake.logGroups]).toEqual([`/aws/rds/instance/${DB}-old1/postgresql`]);
  });

  test("the workflow's IO lists every page, counts a log group already gone as deleted, and stops on an unclear delete", async () => {
    const answered = (outcome: 'succeeded' | 'unknown') =>
      ({
        mutate: async <T>(_description: string, call: (signal: AbortSignal) => Promise<T> | T) => {
          if (outcome === 'unknown') return { outcome, error: new Error('timed out') };
          try {
            return { outcome: 'succeeded', value: await call(new AbortController().signal) };
          } catch (error) {
            return { outcome: 'refused', code: (error as Error).name, error };
          }
        },
        confirm: async () => undefined
      }) as unknown as RuntimeWriter;
    const fake = createFakeRds();
    const names = ['a', 'b', 'c'].map((type) => `/aws/rds/instance/${DB}-old1/${type}`);
    for (const name of names) fake.logGroups.add(name);
    const ioOf = (writer: RuntimeWriter) =>
      createWorkflowResizeIo({
        writer,
        rdsReads: { send: async () => ({}) },
        rdsChanges: { send: async () => ({}) },
        cloudWatch: { send: async () => ({}) },
        logsReads: fakeLogs(fake),
        logsChanges: fakeLogs(fake),
        s3: { send: async () => ({}) },
        bucketName: 'bucket',
        stackTags: [],
        watchWindowMs: 24 * HOUR
      }).logGroups!;
    expect(await ioOf(answered('succeeded')).list(`/aws/rds/instance/${DB}-old1/`)).toEqual(names);
    await ioOf(answered('succeeded')).delete(`/aws/rds/instance/${DB}-green-gone00/postgresql`);
    await expect(ioOf(answered('unknown')).delete(names[0]!)).rejects.toBeInstanceOf(ResizeOutcomeUnknownError);
  });
});
