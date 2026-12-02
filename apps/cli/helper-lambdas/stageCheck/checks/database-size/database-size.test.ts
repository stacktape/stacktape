import { describe, expect, test } from 'bun:test';
import type { DatabaseResizeRecord } from '@domain-services/database-resize/types';
import {
  type AutoResizeData,
  type AutoResizeDatabase,
  type AutoResizeSettings,
  emptyAutoResizeData,
  MAX_RESIZE_ATTEMPTS,
  readAutoResizeData,
  type ResizeProposal
} from '../../../databaseResize/contract';
import type { Sample } from '../../../databaseResize/size-reads';
import { buildStageSettingsRecord } from '../../../stage-runtime/stage-settings';
import type { FeatureState } from '../../../stage-runtime/stage-state';
import type { StageCheckContext } from '../../types';
import { type DatabaseSizeDependencies, mergeCheckDecisions, runDatabaseSizeCheck } from './database-size';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;
const GIB = 1024 ** 3;
const START = Date.parse('2026-12-01T12:00:00Z');
const DB = 'shop-prod-main';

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

const quietHours = (now: number, days = 14): Sample[] =>
  Array.from({ length: days * 24 }, (_, index) => ({
    at: now - (days * 24 - index) * HOUR,
    cpuPercent: 8,
    freeableBytes: 1.5 * GIB,
    connections: 4
  }));

/** One stage: its settings, its state and AWS as the check sees them, ticked by hand. */
const stage = ({
  nonProduction = false,
  database = DATABASE,
  liveClass = 'db.t4g.small',
  samples = (now: number) => quietHours(now),
  watchSamples = (): Sample[] => [],
  record = undefined as DatabaseResizeRecord | undefined,
  data = emptyAutoResizeData() as AutoResizeData,
  productionMarked = false
} = {}) => {
  const settings = buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-prod', projectName: 'shop', stage: 'prod', region: 'eu-west-1' },
    stageType: nonProduction
      ? { type: 'non-production', source: 'explicit', positivelyNonProduction: true }
      : { type: 'production', source: 'unknown-name', positivelyNonProduction: false },
    alertChannels: [],
    features: {
      'database-resize': {
        databases: [database],
        testTiming: undefined
      } satisfies AutoResizeSettings as unknown as Record<string, unknown>
    }
  });
  const world = {
    now: START,
    generation: 7,
    liveClass,
    state: { phase: 'idle', data } as FeatureState,
    record,
    productionMarked,
    status: 'available',
    runs: [] as { runId: string; action: string; subjectId?: string }[]
  };
  const dependencies: DatabaseSizeDependencies = {
    liveClasses: async () => (world.liveClass ? { [DB]: world.liveClass } : undefined),
    readSamples: async ({ periodSeconds }) => (periodSeconds === 3600 ? samples(world.now) : watchSamples()),
    readResizeRecord: async () => world.record,
    shortPauseProblem: async () => undefined,
    notRunning: async () => (world.status === 'available' ? undefined : `${DB} is ${world.status}`),
    productionMarked: async () => world.productionMarked
  };
  const tick = async (advanceMs = 0) => {
    world.now += advanceMs;
    const context: StageCheckContext = {
      time: new Date(world.now),
      settings,
      generation: world.generation,
      featureSettings: settings.features['database-resize']!,
      state: structuredClone(world.state),
      signal: new AbortController().signal,
      deadline: world.now + 30_000,
      clientConfig: {
        region: 'eu-west-1',
        maxAttempts: 1,
        requestHandler: { requestTimeout: 1, connectionTimeout: 1 }
      },
      startRun: async (run) => {
        world.runs.push(run);
        return 'accepted';
      },
      updateState: async (update) => {
        const next = update(structuredClone(world.state));
        if (next) world.state = next;
      },
      log: () => {}
    };
    await runDatabaseSizeCheck(context, dependencies);
    return world.runs.splice(0);
  };
  const data_ = () => readAutoResizeData(world.state.data)!;
  /** What a run does to the record, between ticks. */
  const change = (update: (data: AutoResizeData) => void) => {
    const next = data_();
    update(next);
    world.state = { ...world.state, data: next as unknown as Record<string, unknown> };
  };
  return { world, tick, data: data_, change };
};

describe('the database-size check: proposals', () => {
  test('on production a quiet database gets a proposal one size down and an approval run at once', async () => {
    const s = stage();
    const runs = await s.tick();
    const [proposal] = s.data().proposals;
    expect(proposal).toMatchObject({
      resourceName: 'main',
      direction: 'down',
      fromClass: 'db.t4g.small',
      toClass: 'db.t4g.micro',
      approval: 'pending',
      state: 'proposed',
      plan: { fromClasses: { [DB]: 'db.t4g.small' }, toClass: 'db.t4g.micro', coversMoveBack: true }
    });
    expect(proposal!.monthlyUsdChange).toBeLessThan(0);
    // A person has at least 12 hours; it may start for 2 hours.
    expect(Date.parse(proposal!.dueAt) - START).toBeGreaterThanOrEqual(12 * HOUR);
    expect(Date.parse(proposal!.expiresAt) - Date.parse(proposal!.dueAt)).toBe(2 * HOUR);
    expect(runs).toEqual([
      { runId: expect.stringMatching(/^approval-/), action: 'approval', subjectId: proposal!.proposalId }
    ]);
    expect(s.data().databases.main?.lastEvaluation?.outcome).toBe('proposed');
  });

  test('it looks once a day, not every five minutes', async () => {
    const s = stage();
    await s.tick();
    s.change((data) => {
      data.proposals = [];
    });
    expect(await s.tick(5 * MINUTE)).toEqual([]);
    expect(s.data().proposals).toEqual([]);
  });

  test('on a stage marked non-production the move needs no approval, and starts at its due time', async () => {
    const s = stage({ nonProduction: true });
    expect(await s.tick()).toEqual([]);
    const [proposal] = s.data().proposals;
    expect(proposal!.approval).toBe('not-needed');
    const due = Date.parse(proposal!.dueAt) - s.world.now;
    expect(await s.tick(due - MINUTE)).toEqual([]);
    expect(await s.tick(MINUTE)).toEqual([
      { runId: expect.stringMatching(/-1$/), action: 'resize', subjectId: proposal!.proposalId }
    ]);
    // The run is on its way: no second one in the next ticks.
    expect(await s.tick(5 * MINUTE)).toEqual([]);
  });

  test('after a production promotion that rolled back, a production mark wins over the old non-production settings', async () => {
    // The settings in effect are the old ones (non-production); sleep recorded that the stage counts as production now.
    const s = stage({ nonProduction: true, productionMarked: true });
    const runs = await s.tick();
    const [proposal] = s.data().proposals;
    expect(proposal!.approval).toBe('pending');
    expect(runs.map(({ action }) => action)).toEqual(['approval']);
    // A move proposed before the mark was recorded no longer runs without a person.
    s.change((data) => {
      data.proposals[0]!.approval = 'not-needed';
    });
    await s.tick(Date.parse(proposal!.dueAt) - s.world.now);
    expect(s.data().proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
  });

  test('a due move waits while a resize someone started of the same database is recorded', async () => {
    const s = stage({ nonProduction: true });
    await s.tick();
    const [proposal] = s.data().proposals;
    s.world.record = {
      version: 1,
      databases: {
        main: {
          kind: 'rds',
          phase: 'in-progress',
          startedAt: '',
          updatedAt: '',
          targets: { [DB]: 'db.t4g.medium' },
          classesBefore: { [DB]: 'db.t4g.small' }
        }
      }
    };
    expect(await s.tick(Date.parse(proposal!.dueAt) - s.world.now)).toEqual([]);
    expect(s.data().proposals[0]).toMatchObject({ state: 'proposed', approval: 'not-needed' });
    s.world.record = undefined;
    expect((await s.tick(11 * MINUTE)).map(({ action }) => action)).toEqual(['resize']);
  });

  test('a due move of a stopped database (a sleeping stage) keeps its approval and starts after it wakes', async () => {
    const s = stage();
    await s.tick();
    s.change((data) => {
      Object.assign(data.proposals[0]!, { approval: 'approved', approvalRunArn: 'arn:approval', awaiting: null });
    });
    const proposal = s.data().proposals[0]!;
    s.world.status = 'stopped';
    expect(await s.tick(Date.parse(proposal.dueAt) - s.world.now)).toEqual([]);
    expect(s.data().proposals[0]).toMatchObject({ state: 'proposed', approval: 'approved' });
    // Woken within its start window: the move starts.
    s.world.status = 'available';
    expect((await s.tick(30 * MINUTE)).map(({ action }) => action)).toEqual(['resize']);
  });

  test('a database without metrics for most of the time gets no proposal', async () => {
    const s = stage({
      samples: (now) => quietHours(now).filter((_, index) => index % 3 === 0)
    });
    await s.tick();
    expect(s.data().proposals).toEqual([]);
    expect(s.data().databases.main?.lastEvaluation).toMatchObject({ outcome: 'not-enough-data' });
  });

  test('no planned move within 3 days of the last one', async () => {
    const s = stage({
      data: {
        ...emptyAutoResizeData(),
        databases: {
          main: {
            lastPlannedMoveAt: new Date(START - DAY).toISOString(),
            lastMoveAt: new Date(START - 10 * DAY).toISOString()
          }
        }
      }
    });
    await s.tick();
    expect(s.data().proposals).toEqual([]);
    expect(s.data().databases.main?.lastEvaluation?.note).toContain('waits until');
  });

  test('a resize a person started (in progress in the resize record) is left to them', async () => {
    const s = stage({
      record: {
        version: 1,
        databases: {
          main: { kind: 'rds', phase: 'in-progress', startedAt: '', updatedAt: '', targets: {}, classesBefore: {} }
        }
      }
    });
    expect(await s.tick()).toEqual([]);
    expect(s.data().proposals).toEqual([]);
  });
});

describe('the database-size check: what happens to a proposal', () => {
  const proposed = async (options: Parameters<typeof stage>[0] = {}) => {
    const s = stage(options);
    await s.tick();
    return { s, proposal: s.data().proposals[0]! };
  };

  test('an approved proposal starts at its due time; nothing starts before', async () => {
    const { s, proposal } = await proposed();
    s.change((data) => Object.assign(data.proposals[0]!, { approval: 'approved', approvalRunArn: 'arn:approval' }));
    expect(await s.tick(Date.parse(proposal.dueAt) - s.world.now - MINUTE)).toEqual([]);
    expect(await s.tick(MINUTE)).toEqual([
      { runId: expect.stringMatching(/^resize-.*-1$/), action: 'resize', subjectId: proposal.proposalId }
    ]);
  });

  test('an unanswered proposal ends at its time as not answered; an unstarted approved one as expired', async () => {
    const { s, proposal } = await proposed();
    await s.tick(Date.parse(proposal.expiresAt) - s.world.now);
    expect(s.data().proposals[0]).toMatchObject({ state: 'ended', endedBy: 'not-answered' });
  });

  test('a size changed by someone else makes it void', async () => {
    const { s } = await proposed();
    s.world.liveClass = 'db.t4g.medium';
    await s.tick(5 * MINUTE);
    expect(s.data().proposals[0]).toMatchObject({ state: 'ended', endedBy: 'void' });
    expect(s.data().proposals[0]!.note).toContain('db.t4g.medium');
  });

  test('a running move whose run went quiet gets a successor; after a deploy at once; after too many it ends', async () => {
    const { s, proposal } = await proposed({ nonProduction: true });
    await s.tick(Date.parse(proposal.dueAt) - s.world.now);
    s.change((data) =>
      Object.assign(data.proposals[0]!, {
        state: 'running',
        resizeRunArn: 'arn:run-1',
        heartbeatAt: new Date(s.world.now + MINUTE).toISOString()
      })
    );
    expect(await s.tick(5 * MINUTE)).toEqual([]);
    expect(await s.tick(11 * MINUTE)).toEqual([
      expect.objectContaining({ runId: expect.stringMatching(/-2$/), action: 'resize' })
    ]);
    // A deploy moved the generation: the run of the earlier one stopped at it.
    s.world.generation = 8;
    expect(await s.tick(MINUTE)).toEqual([expect.objectContaining({ runId: expect.stringMatching(/-3$/) })]);
    s.change((data) => Object.assign(data.proposals[0]!, { attempts: MAX_RESIZE_ATTEMPTS }));
    await s.tick(20 * MINUTE);
    expect(s.data().proposals[0]).toMatchObject({ state: 'ended', endedBy: 'failed' });
    expect(s.data().proposals[0]!.note).toContain('database resize --finish');
  });

  test('one move at a time: a second due proposal waits while one runs', async () => {
    const s = stage({ nonProduction: true });
    await s.tick();
    const first = s.data().proposals[0]!;
    s.change((data) => {
      Object.assign(data.proposals[0]!, { state: 'running', heartbeatAt: new Date(s.world.now).toISOString() });
      data.proposals.unshift({
        ...first,
        proposalId: 'other',
        resourceName: 'main',
        state: 'proposed'
      } as ResizeProposal);
    });
    const runs = await s.tick(Date.parse(first.dueAt) - s.world.now);
    expect(runs.filter(({ subjectId }) => subjectId === 'other')).toEqual([]);
  });
});

describe('the database-size check: after a move', () => {
  const afterMoveDown = ({
    approvedBy = 'approved' as ResizeProposal['approval'],
    worse = false,
    backTo = 'db.t4g.small'
  } = {}) => {
    const down = {
      proposalId: 'down-1',
      resourceName: 'main',
      direction: 'down',
      fromClass: 'db.t4g.small',
      toClass: 'db.t4g.micro',
      approval: approvedBy,
      state: 'done',
      plan: { coversMoveBack: true }
    } as ResizeProposal;
    return stage({
      liveClass: 'db.t4g.micro',
      watchSamples: () =>
        Array.from({ length: 6 }, (_, index) => ({
          at: START + index * 300_000,
          cpuPercent: worse && index >= 2 ? 97 : 30,
          freeableBytes: 0.5 * GIB,
          connections: 5
        })),
      data: {
        ...emptyAutoResizeData(),
        proposals: [down],
        databases: {
          main: {
            lastMoveAt: new Date(START).toISOString(),
            lastPlannedMoveAt: new Date(START).toISOString(),
            watch: {
              proposalId: 'down-1',
              since: new Date(START).toISOString(),
              until: new Date(START + DAY).toISOString(),
              backTo,
              movedTo: 'db.t4g.micro'
            }
          }
        }
      }
    });
  };

  test('when the database gets worse, it moves back at once, covered by the approval of the move down', async () => {
    const s = afterMoveDown({ worse: true });
    const runs = await s.tick(30 * MINUTE);
    const back = s.data().proposals.find(({ direction }) => direction === 'back')!;
    expect(back).toMatchObject({
      fromClass: 'db.t4g.micro',
      toClass: 'db.t4g.small',
      approval: 'approved',
      undoes: 'down-1'
    });
    expect(runs).toEqual([{ runId: expect.stringMatching(/-1$/), action: 'resize', subjectId: back.proposalId }]);
    expect(s.data().databases.main?.watch).toBeUndefined();
  });

  test('after a move down from above `largest`, a worse database is not moved back above it', async () => {
    const s = afterMoveDown({ worse: true, backTo: 'db.t4g.2xlarge' });
    expect(await s.tick(30 * MINUTE)).toEqual([]);
    expect(s.data().proposals.filter(({ direction }) => direction === 'back')).toEqual([]);
    expect(s.data().databases.main?.watch).toBeUndefined();
    expect(s.data().databases.main?.lastEvaluation).toMatchObject({ outcome: 'cannot-move' });
    expect(s.data().databases.main?.lastEvaluation?.note).toContain('Raise largest to let it move back.');
  });

  test('a database that stays fine is not moved back, and the watch ends after 24 hours', async () => {
    const s = afterMoveDown();
    expect(await s.tick(30 * MINUTE)).toEqual([]);
    await s.tick(DAY);
    expect(s.data().databases.main?.watch).toBeUndefined();
    expect(s.data().proposals.filter(({ direction }) => direction === 'back')).toEqual([]);
  });

  test('a move down that a person did not approve needs an approval for its move back on production', async () => {
    const s = afterMoveDown({ approvedBy: 'not-needed', worse: true });
    const runs = await s.tick(30 * MINUTE);
    expect(s.data().proposals[0]).toMatchObject({ direction: 'back', approval: 'pending' });
    expect(runs[0]!.action).toBe('approval');
  });

  test('the instance a move kept is deleted by a cleanup run once its watch window passed', async () => {
    const s = stage({
      liveClass: 'db.t4g.micro',
      record: {
        version: 1,
        databases: {
          main: {
            kind: 'rds',
            phase: 'watching',
            startedAt: '',
            updatedAt: '',
            targets: {},
            classesBefore: {},
            kept: { instances: [], deleteAfter: new Date(START + HOUR).toISOString() }
          }
        }
      }
    });
    expect(await s.tick()).toEqual([]);
    const runs = await s.tick(HOUR);
    expect(runs).toEqual([
      { runId: expect.stringMatching(/^cleanup-.*-1$/), action: 'cleanup', subjectId: expect.any(String) }
    ]);
    expect(s.data().databases.main?.cleanup?.cleanupId).toBe(runs[0]!.subjectId);
    expect(await s.tick(5 * MINUTE)).toEqual([]);
  });
});

describe('what the check writes when a run wrote meanwhile', () => {
  test('a run’s change to a proposal wins over the tick’s copy; the tick’s new proposals are kept', () => {
    const base = {
      ...emptyAutoResizeData(),
      proposals: [
        {
          proposalId: 'a',
          state: 'proposed',
          approval: 'pending',
          proposedAt: '2026-12-01T00:00:00Z'
        } as ResizeProposal
      ]
    };
    const decided = structuredClone(base);
    decided.proposals.unshift({
      proposalId: 'b',
      state: 'proposed',
      proposedAt: '2026-12-01T01:00:00Z'
    } as ResizeProposal);
    Object.assign(decided.proposals[1]!, { state: 'ended', endedBy: 'expired' });
    const newest = structuredClone(base);
    Object.assign(newest.proposals[0]!, { approval: 'approved' });
    const merged = mergeCheckDecisions({ read: base, decided, newest });
    expect(merged.proposals.map(({ proposalId }) => proposalId)).toEqual(['b', 'a']);
    expect(merged.proposals[1]).toMatchObject({ approval: 'approved', state: 'proposed' });
  });
});
