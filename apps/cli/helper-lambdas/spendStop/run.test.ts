import { describe, expect, test } from 'bun:test';
import { createMemoryRecordStore } from '../stage-runtime/memory-record-store.fixture';
import { isBackOffError, openRuntimeWriter } from '../stage-runtime/runtime-writer';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import {
  emptyStageState,
  type StageStateRecord,
  updateStageState,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import { buildPlan } from '../stageCheck/checks/spend/decide';
import { testPrices } from '../stageCheck/checks/spend/spend.fixture';
import {
  emptySpendData,
  type SpendData,
  type SpendLever,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendSubject
} from './contract';
import type { LeverClients, PhysicalIds } from './levers';
import { type CallbackAnswer, runSpendStop } from './run';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;
const RUN_ARN = 'arn:aws:lambda:eu-west-1:1:function:shop-staging-stp_spendStop:1/durable-execution/run-1/x';

const SUBJECTS: SpendSubject[] = [
  {
    meter: 'lambda',
    resourceName: 'worker',
    functionName: 'shop-worker',
    functionLogicalId: 'WorkerFunction',
    memoryMb: 1024,
    arm: false,
    provisionedConcurrency: false,
    triggers: [{ mappingLogicalId: 'WorkerMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }],
    otherIngress: [],
    publicIngress: false
  },
  {
    meter: 'lambda',
    resourceName: 'api',
    functionName: 'shop-api',
    functionLogicalId: 'ApiFunction',
    memoryMb: 512,
    arm: false,
    provisionedConcurrency: false,
    triggers: [],
    otherIngress: ['application-load-balancer event'],
    publicIngress: false
  }
];

const spendSettings = (overrides: Partial<SpendProtectionSettings> = {}): SpendProtectionSettings => ({
  alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
  subjects: SUBJECTS,
  discover: [],
  prices: testPrices,
  scheduleGroupName: 'shop-staging-spend',
  ...overrides
});

const record = ({ nonProduction = true, spend = spendSettings() } = {}) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: nonProduction
      ? { type: 'non-production', source: 'name', positivelyNonProduction: true }
      : { type: 'production', source: 'unknown-name', positivelyNonProduction: false },
    alertChannels: [],
    features: { 'spend-stop': spend as unknown as Record<string, unknown> }
  });

const STACK: PhysicalIds = {
  WorkerFunction: { physicalId: 'shop-worker', type: 'AWS::Lambda::Function' },
  ApiFunction: { physicalId: 'shop-api', type: 'AWS::Lambda::Function' },
  WorkerMapping0: { physicalId: 'uuid-worker', type: 'AWS::Lambda::EventSourceMapping' },
  JobsQueue: { physicalId: 'https://sqs.eu-west-1.amazonaws.com/1/jobs', type: 'AWS::SQS::Queue' }
};

const proposed = ({
  lever = 'disable-trigger',
  automatic = true,
  settings = record(),
  overrides = {}
}: {
  lever?: SpendLever;
  automatic?: boolean;
  settings?: ReturnType<typeof record>;
  overrides?: Partial<SpendStop>;
} = {}): SpendStop => {
  const resourceName = lever === 'disable-trigger' ? 'worker' : 'api';
  const stopId = `${resourceName}.lambda.202612011150.${lever}`;
  const spend = settings.features['spend-stop'] as unknown as SpendProtectionSettings;
  return {
    stopId,
    eventId: `${resourceName}.lambda.202612011150`,
    resourceName,
    meter: 'lambda',
    lever,
    state: 'proposed',
    automatic,
    plan: buildPlan({
      stopId,
      settingsRevision: settings.revision,
      generation: 4,
      lever,
      targets:
        lever === 'disable-trigger'
          ? [{ logicalId: 'WorkerMapping0', physicalId: 'uuid-worker' }]
          : [{ logicalId: 'ApiFunction', physicalId: 'shop-api' }],
      ...(spend.stop ? { stop: spend.stop } : {}),
      positivelyNonProduction: settings.stageType.positivelyNonProduction,
      automatic
    }),
    runArn: null,
    awaiting: null,
    proposedAt: new Date(NOW - 60_000).toISOString(),
    startedAt: null,
    expiresAt: new Date(NOW + 6 * HOUR).toISOString(),
    scheduleName: null,
    estimatedUsdPerHour: 12,
    heldBack: null,
    projectedUsdNotSpent: null,
    before: null,
    approvedAt: null,
    endedAt: null,
    endedBy: null,
    note: null,
    ...overrides
  };
};

/** A fake AWS: mappings, function concurrency and policies, one queue and its oldest message's age, schedules. */
const fakeAws = ({
  reservedConcurrency = undefined as number | undefined,
  retentionSeconds = 4 * 24 * 3600,
  oldestAgeSeconds = 60 as number | null,
  extraMappings = [] as string[],
  policy = null as string | null,
  deny = [] as string[],
  /** Calls that fail once each, in order. A trailing `!` makes the change go through before the call fails. */
  failures = [] as string[]
} = {}) => {
  const mappings: Record<string, string> = { 'uuid-worker': 'Enabled', 'uuid-other': 'Enabled' };
  const concurrency: Record<string, number | undefined> = { 'shop-api': reservedConcurrency };
  const schedules: Record<string, Record<string, unknown>> = {};
  const calls: string[] = [];
  const sender = {
    // The parameter an AWS SDK client's `send` takes: a command.
    send: async (command: { constructor: { name: string }; input: object }) => {
      const name = command.constructor.name.replace(/Command$/, '');
      const input = isRecord(command.input) ? command.input : {};
      const target = text(input.UUID) ?? text(input.FunctionName) ?? text(input.QueueUrl) ?? text(input.Name) ?? '';
      calls.push(`${name} ${target}`.trim());
      if (deny.includes(target)) {
        throw Object.assign(new Error('denied'), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } });
      }
      const failing = failures.findIndex((entry) => entry.replace(/!$/, '') === `${name} ${target}`.trim());
      const [failure] = failing >= 0 ? failures.splice(failing, 1) : [];
      if (failure && !failure.endsWith('!'))
        throw Object.assign(new Error('throttled'), {
          name: 'ThrottlingException',
          $metadata: { httpStatusCode: 400 }
        });
      const response = await answer(name, input);
      // No answer: the request may still land, so the outcome is unknown.
      if (failure) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      return response;
    }
  };
  const answer = async (name: string, input: Record<string, unknown>) => {
    const uuid = text(input.UUID) ?? '';
    const functionName = text(input.FunctionName) ?? '';
    const scheduleName = text(input.Name) ?? '';
    switch (name) {
      case 'GetEventSourceMapping':
        if (!(uuid in mappings)) throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException' });
        return { State: mappings[uuid] };
      case 'UpdateEventSourceMapping':
        mappings[uuid] = input.Enabled ? 'Enabled' : 'Disabled';
        return {};
      case 'ListEventSourceMappings':
        return {
          EventSourceMappings: functionName.endsWith(':stp-live')
            ? []
            : ['uuid-worker', ...extraMappings].map((UUID) => ({
                UUID,
                EventSourceArn: `arn:aws:sqs:eu-west-1:1:${UUID}`
              }))
        };
      case 'GetPolicy':
        if (!policy || input.Qualifier) throw Object.assign(new Error('none'), { name: 'ResourceNotFoundException' });
        return { Policy: policy };
      case 'ListProvisionedConcurrencyConfigs':
        return { ProvisionedConcurrencyConfigs: [] };
      case 'GetFunctionConcurrency':
        return { ReservedConcurrentExecutions: concurrency[functionName] };
      case 'PutFunctionConcurrency':
        concurrency[functionName] =
          typeof input.ReservedConcurrentExecutions === 'number' ? input.ReservedConcurrentExecutions : undefined;
        return {};
      case 'DeleteFunctionConcurrency':
        delete concurrency[functionName];
        return {};
      case 'GetQueueAttributes':
        return {
          Attributes: {
            MessageRetentionPeriod: String(retentionSeconds),
            ApproximateNumberOfMessages: '40',
            ApproximateNumberOfMessagesDelayed: '2'
          }
        };
      case 'ListDeadLetterSourceQueues':
        return { queueUrls: [] };
      case 'GetMetricData':
        return {
          MetricDataResults: [
            oldestAgeSeconds === null
              ? { Values: [], Timestamps: [] }
              : { Values: [oldestAgeSeconds], Timestamps: [new Date(NOW - 30_000)] }
          ]
        };
      case 'CreateSchedule':
        if (schedules[scheduleName]) throw Object.assign(new Error('exists'), { name: 'ConflictException' });
        schedules[scheduleName] = input;
        return {};
      case 'DeleteSchedule':
        if (!schedules[scheduleName]) throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException' });
        delete schedules[scheduleName];
        return {};
      default:
        throw new Error(`unexpected ${name}`);
    }
  };
  const clients: LeverClients = {
    lambda: sender,
    sqs: sender,
    cloudWatch: sender,
    scheduler: sender
  };
  return { clients, mappings, concurrency, schedules, calls, failures };
};

const stage = ({
  stops = [proposed()],
  generation = 4,
  settingsRevision = record().revision,
  production
}: {
  stops?: SpendStop[];
  generation?: number;
  settingsRevision?: string;
  production?: StageStateRecord['production'];
} = {}) => {
  const data: SpendData = { ...emptySpendData(), stops };
  // S3's clock, shared by the records: a lease left to end ends when the run's waits move it on.
  const clock = { now: 0 };
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation,
      settingsRevision,
      features: { 'spend-stop': { phase: 'watching', data } },
      ...(production && { production })
    } satisfies StageStateRecord),
    runtime: true,
    clock
  });
  const lease = createMemoryRecordStore({
    body: JSON.stringify({ released: true, releasedAtMs: 0 }),
    runtime: true,
    clock
  });
  return { state, lease, clock };
};

/** What the run's callbacks get: by default nobody answers. */
type Answers = Partial<Record<'approval' | 'undo', CallbackAnswer | (() => Promise<CallbackAnswer>)>>;

const run = async ({
  event,
  settings = record(),
  aws = fakeAws(),
  stores = stage(),
  stack = STACK,
  answers = {},
  clock = { now: NOW },
  holderId = RUN_ARN
}: {
  event: unknown;
  settings?: ReturnType<typeof record> | null;
  aws?: ReturnType<typeof fakeAws>;
  stores?: ReturnType<typeof stage>;
  stack?: PhysicalIds;
  answers?: Answers;
  clock?: { now: number };
  holderId?: string;
}) => {
  const callbacks: string[] = [];
  const waits: string[] = [];
  const result = await runSpendStop({
    event,
    dependencies: {
      settings,
      holderId,
      listStackResources: async () => stack,
      leverClients: aws.clients,
      schedulerRoleArn: 'arn:aws:iam::1:role/shop-staging-SpendStopSchedulerRole',
      openWriter: ({ expectedGeneration, resume }) =>
        openRuntimeWriter({
          feature: 'spend-stop',
          leaseStore: stores.lease.store,
          stateStore: stores.state.store,
          settingsRevision: settings?.revision ?? record().revision,
          stackStatus: async () => 'UPDATE_COMPLETE',
          holderId,
          operation: 'spend protection',
          expectedGeneration,
          resume,
          now: () => clock.now
        }),
      isBackOffError,
      states: { withOperationStarted, withOperationFinished, withOperationFailed },
      now: () => clock.now
    },
    step: (_name, work) => work(),
    wait: async (name, seconds) => {
      waits.push(name);
      stores.clock.now += seconds * 1000;
      clock.now += seconds * 1000;
    },
    callback: async (name) => {
      callbacks.push(name);
      const answer = answers[name] ?? { outcome: 'failed' };
      return typeof answer === 'function' ? answer() : answer;
    },
    leaseAttempts: 1
  });
  const stored = stores.state.json<StageStateRecord>().features['spend-stop']!;
  return { result, state: stored, data: stored.data as unknown as SpendData, aws, callbacks, waits };
};

const checkStarts = (stop: SpendStop) => ({ action: 'stop', subjectId: stop.stopId, authorizedBy: { generation: 4 } });
const approve = (stop: SpendStop): CallbackAnswer => ({
  outcome: 'answered',
  result: JSON.stringify({ planId: stop.plan.planId })
});
const changes = (calls: string[]) =>
  calls.filter((call) => /^(Update|Put|Delete|Register|Create)/.test(call) && !call.startsWith('DeleteSchedule'));

describe('nothing in a run’s input approves, refuses or undoes a stop (P0-1)', () => {
  test('a run started by hand with any action other than the check’s is refused without an AWS call', async () => {
    const stop = proposed({ lever: 'zero-concurrency', automatic: false, settings: record({ nonProduction: false }) });
    for (const event of [
      { action: 'approve', subjectId: stop.stopId },
      { action: 'approve', subjectId: stop.stopId, authorizedBy: { generation: 4 } },
      { action: 'reject', subjectId: stop.stopId },
      { action: 'release', subjectId: stop.stopId },
      { action: 'undo', subjectId: stop.stopId },
      { action: 'stop' },
      { action: 'stop', subjectId: 'x'.repeat(200), authorizedBy: { generation: 4 } },
      null
    ]) {
      const { result, aws, data } = await run({
        event,
        settings: record({ nonProduction: false }),
        stores: stage({ stops: [stop] })
      });
      expect(result.outcome).toBe('refused');
      expect(aws.calls).toEqual([]);
      expect(data.stops[0]).toMatchObject({ state: 'proposed', runArn: null });
    }
  });

  test('`stop` without the generation the check decided on is refused', async () => {
    const { result, aws } = await run({ event: { action: 'stop', subjectId: proposed().stopId } });
    expect(result).toEqual({ outcome: 'refused', reason: 'Only the stage check starts a stop.' });
    expect(aws.calls).toEqual([]);
  });

  test('a forged target next to an ID the state record does not hold is never read', async () => {
    const forged = await run({
      event: {
        ...checkStarts(proposed()),
        subjectId: 'made-up',
        functionName: 'someone-elses',
        target: 'arn:aws:lambda:eu-west-1:2:function:x'
      }
    });
    expect(forged.result).toEqual({ outcome: 'refused', reason: 'Spend protection has no stop with this ID.' });
    expect(forged.aws.calls).toEqual([]);
  });

  test('a production concurrency-0 proposal started by the check waits for its approval callback; without an answer nothing changes', async () => {
    const settings = record({ nonProduction: false });
    const stop = proposed({ lever: 'zero-concurrency', automatic: false, settings });
    const clock = { now: NOW };
    const { result, aws, data, callbacks } = await run({
      event: checkStarts(stop),
      settings,
      stores: stage({ stops: [stop], settingsRevision: settings.revision }),
      clock,
      answers: {
        approval: async () => {
          clock.now = Date.parse(stop.expiresAt!);
          return { outcome: 'failed' };
        }
      }
    });
    expect(callbacks).toEqual(['approval']);
    expect(result).toEqual({ outcome: 'not-answered', stopId: stop.stopId });
    expect(changes(aws.calls)).toEqual([]);
    expect(aws.concurrency['shop-api']).toBeUndefined();
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'not-answered' });
  });

  test('an answer that names another plan is refused; one that names this plan stops it', async () => {
    const settings = record({ nonProduction: false });
    const stop = proposed({ lever: 'zero-concurrency', automatic: false, settings });
    const wrong = await run({
      event: checkStarts(stop),
      settings,
      stores: stage({ stops: [stop], settingsRevision: settings.revision }),
      answers: { approval: { outcome: 'answered', result: JSON.stringify({ planId: 'another-plan' }) } }
    });
    expect(wrong.result.outcome).toBe('refused');
    expect(changes(wrong.aws.calls)).toEqual([]);
    expect(wrong.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });

    const aws = fakeAws();
    let whileStopped: number | undefined;
    const right = await run({
      event: checkStarts(stop),
      settings,
      aws,
      stores: stage({ stops: [stop], settingsRevision: settings.revision }),
      answers: {
        approval: approve(stop),
        undo: async () => {
          whileStopped = aws.concurrency['shop-api'];
          return { outcome: 'answered', result: '{}' };
        }
      }
    });
    expect(whileStopped).toBe(0);
    expect(aws.concurrency['shop-api']).toBeUndefined();
    expect(right.data.stops[0]).toMatchObject({
      state: 'released',
      endedBy: 'person',
      approvedAt: new Date(NOW).toISOString()
    });
  });

  test('a refusal through the callback drops the proposal', async () => {
    const stop = proposed({ lever: 'zero-concurrency', automatic: false });
    const { result, aws, data } = await run({
      event: checkStarts(stop),
      stores: stage({ stops: [stop] }),
      answers: { approval: { outcome: 'failed' } }
    });
    expect(result).toEqual({ outcome: 'rejected', stopId: stop.stopId });
    expect(changes(aws.calls)).toEqual([]);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'rejected' });
  });

  test('a second run for the same stop is refused', async () => {
    const stop = proposed({ overrides: { runArn: 'arn:another-run' } });
    const { result, aws } = await run({ event: checkStarts(stop), stores: stage({ stops: [stop] }) });
    expect(result).toEqual({ outcome: 'refused', reason: 'Another run carries this stop.' });
    expect(aws.calls).toEqual([]);
  });

  test('`expire` does nothing before the stop’s end', async () => {
    const active = proposed({
      overrides: {
        state: 'active',
        startedAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + HOUR).toISOString(),
        before: {
          lever: 'disable-trigger',
          mappings: [{ uuid: 'uuid-worker', logicalId: 'WorkerMapping0', state: 'Enabled', restored: false }]
        }
      }
    });
    const { result, aws } = await run({
      event: { action: 'expire', subjectId: active.stopId },
      stores: stage({ stops: [active] })
    });
    expect(result).toEqual({ outcome: 'refused', reason: 'This stop has not reached its end.' });
    expect(changes(aws.calls)).toEqual([]);
  });
});

describe('a proposal acts only on what it was made for (P0-2, rule 3)', () => {
  test('a queue trigger replaced since the proposal is not touched, and the proposal is void', async () => {
    const { result, aws, data } = await run({
      event: checkStarts(proposed()),
      stack: { ...STACK, WorkerMapping0: { physicalId: 'uuid-other', type: 'AWS::Lambda::EventSourceMapping' } }
    });
    expect(result.outcome).toBe('refused');
    expect(aws.mappings).toEqual({ 'uuid-worker': 'Enabled', 'uuid-other': 'Enabled' });
    expect(changes(aws.calls)).toEqual([]);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
    expect(data.stops[0]!.note).toContain('replaced');
  });

  test.each([
    ['a changed `stop` setting', record({ spend: spendSettings({ stop: 'ask' }) })],
    ['a stage that is now production', record({ nonProduction: false })]
  ])('%s makes an automatic proposal void', async (_, settings) => {
    const stop = proposed();
    const { result, aws, data } = await run({
      event: checkStarts(stop),
      settings,
      stores: stage({ stops: [stop], settingsRevision: settings.revision })
    });
    expect(result.outcome).toBe('refused');
    expect(changes(aws.calls)).toEqual([]);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
  });

  // PR "cross-feature interactions" P0 1, the reviewer's scenario: promoting the stage to production failed, and
  // CloudFormation restored settings that say non-production. The queue consumer's only trigger stays on.
  test('the production mark of a stage whose restored settings say otherwise makes an automatic proposal void', async () => {
    const stop = proposed();
    const production = { since: '2026-12-01T09:00:00.000Z', why: 'The stage counted as production.' };
    const { result, aws, data } = await run({
      event: checkStarts(stop),
      stores: stage({ stops: [stop], production })
    });
    expect(result.outcome).toBe('refused');
    expect(changes(aws.calls)).toEqual([]);
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
  });

  test('an approval that arrives after a redeploy acts on nothing', async () => {
    const stop = proposed({ lever: 'zero-concurrency', automatic: false });
    const stores = stage({ stops: [stop] });
    const { result, aws } = await run({
      event: checkStarts(stop),
      stores,
      answers: {
        approval: async () => {
          // While the run waits, a deploy replaces the release and voids the proposal.
          await updateStageState({
            store: stores.state.store,
            update: (current) => {
              const data = current.features['spend-stop']!.data as unknown as SpendData;
              Object.assign(data.stops[0]!, { state: 'released', endedBy: 'void' });
              return { ...current, generation: current.generation + 1, settingsRevision: 'rev-after-deploy' };
            }
          });
          return approve(stop);
        }
      }
    });
    expect(['refused', 'backed-off']).toContain(result.outcome);
    expect(changes(aws.calls)).toEqual([]);
    expect(aws.concurrency['shop-api']).toBeUndefined();
  });

  test('an automatic stop waits for a person when AWS shows another way the function is invoked', async () => {
    for (const aws of [
      fakeAws({ extraMappings: ['uuid-second-queue'] }),
      fakeAws({ policy: JSON.stringify({ Statement: [{ Principal: { Service: 'apigateway.amazonaws.com' } }] }) })
    ]) {
      const clock = { now: NOW };
      const { result, data, callbacks } = await run({
        event: checkStarts(proposed()),
        aws,
        clock,
        answers: {
          approval: async () => {
            clock.now = Date.parse(proposed().expiresAt!);
            return { outcome: 'failed' };
          }
        }
      });
      expect(callbacks).toEqual(['approval']);
      expect(result).toEqual({ outcome: 'not-answered', stopId: proposed().stopId });
      expect(aws.mappings['uuid-worker']).toBe('Enabled');
      expect(data.stops[0]!.automatic).toBe(false);
      expect(data.stops[0]!.note).toContain('other ways the function is invoked');
    }
  });
});

describe('a disabled queue trigger ends by itself before its messages expire (P0-4, P0-5)', () => {
  test('the stop creates a one-time schedule that turns the trigger back on at its end, and removes it on undo', async () => {
    const aws = fakeAws({ retentionSeconds: 10 * 3600, oldestAgeSeconds: 3600 });
    const stores = stage();
    let scheduleAtUndo: Record<string, unknown> | undefined;
    const { result, data, callbacks } = await run({
      event: checkStarts(proposed()),
      aws,
      stores,
      answers: {
        undo: async () => {
          scheduleAtUndo = structuredClone(aws.schedules['spend-worker']);
          expect(aws.mappings['uuid-worker']).toBe('Disabled');
          return { outcome: 'answered', result: '{}' };
        }
      }
    });
    expect(callbacks).toEqual(['undo']);
    // 10 hours of retention, 1 hour already waited, a margin of 2.5 hours (a quarter of the retention): 6.5 hours.
    const end = new Date(NOW + 6.5 * HOUR).toISOString().slice(0, 19);
    expect(scheduleAtUndo).toMatchObject({
      GroupName: 'shop-staging-spend',
      ScheduleExpression: `at(${end})`,
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: 'arn:aws:scheduler:::aws-sdk:lambda:updateEventSourceMapping',
        Input: JSON.stringify({ Uuid: 'uuid-worker', Enabled: true })
      }
    });
    expect(result).toEqual({ outcome: 'released', stopId: proposed().stopId });
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(aws.schedules).toEqual({});
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'person', scheduleName: null });
  });

  test('a queue that cannot hold its messages long enough, or whose oldest message’s age is unknown, is not stopped', async () => {
    for (const aws of [
      fakeAws({ retentionSeconds: 3 * 3600, oldestAgeSeconds: 1800 }),
      fakeAws({ oldestAgeSeconds: null })
    ]) {
      const { result, data } = await run({ event: checkStarts(proposed()), aws });
      expect(result.outcome).toBe('not-stopped');
      expect(aws.mappings['uuid-worker']).toBe('Enabled');
      expect(aws.schedules).toEqual({});
      expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });
    }
  });

  test('without its schedule group the trigger is not disabled', async () => {
    const settings = record({ spend: spendSettings({ scheduleGroupName: undefined }) });
    const stop = proposed({ settings });
    const { result, aws } = await run({
      event: checkStarts(stop),
      settings,
      stores: stage({ stops: [stop], settingsRevision: settings.revision })
    });
    expect(result.outcome).toBe('not-stopped');
    expect(changes(aws.calls)).toEqual([]);
  });
});

describe('an end schedule left by a stop that ended outside spend protection (final review)', () => {
  const ended = (stopId: string, state: SpendStop['state']) =>
    proposed({
      overrides: {
        stopId,
        state,
        startedAt: new Date(NOW - HOUR).toISOString(),
        endedBy: state === 'released' ? 'deploy' : null,
        scheduleName: 'spend-worker',
        before: {
          lever: 'disable-trigger',
          mappings: [{ uuid: 'uuid-worker', logicalId: 'WorkerMapping0', state: 'Enabled', restored: false }]
        }
      }
    });

  test('is removed by `expire`, and the record says it is gone', async () => {
    const aws = fakeAws();
    aws.schedules['spend-worker'] = { Name: 'spend-worker' };
    const stop = ended('worker.lambda.1.disable-trigger', 'released');
    const { result, data } = await run({
      event: { action: 'expire', subjectId: stop.stopId },
      aws,
      stores: stage({ stops: [stop] })
    });
    expect(result).toEqual({ outcome: 'released', stopId: stop.stopId });
    expect(aws.schedules).toEqual({});
    expect(data.stops[0]!.scheduleName).toBeNull();
    expect(changes(aws.calls)).toEqual([]);
  });

  test('is kept while a later stop of the resource uses the same schedule', async () => {
    const aws = fakeAws();
    aws.schedules['spend-worker'] = { Name: 'spend-worker' };
    const old = ended('worker.lambda.1.disable-trigger', 'released');
    const current = ended('worker.lambda.2.disable-trigger', 'active');
    const { data } = await run({
      event: { action: 'expire', subjectId: old.stopId },
      aws,
      stores: stage({ stops: [current, old] })
    });
    expect(aws.schedules['spend-worker']).toBeDefined();
    expect(data.stops.find(({ stopId }) => stopId === old.stopId)!.scheduleName).toBeNull();
  });
});

describe('undo restores exactly, and finishes after a retry (P0-7)', () => {
  for (const reservedConcurrency of [undefined, 25]) {
    test(`concurrency 0 restores ${reservedConcurrency === undefined ? 'no reserved concurrency' : 'the previous reserved concurrency'}`, async () => {
      const aws = fakeAws({ reservedConcurrency });
      const stop = proposed({ lever: 'zero-concurrency', automatic: false });
      const { data } = await run({
        event: checkStarts(stop),
        aws,
        stores: stage({ stops: [stop] }),
        answers: { approval: approve(stop), undo: { outcome: 'answered', result: '{}' } }
      });
      expect(aws.concurrency['shop-api']).toBe(reservedConcurrency);
      expect(aws.calls).toContain(
        reservedConcurrency === undefined ? 'DeleteFunctionConcurrency shop-api' : 'PutFunctionConcurrency shop-api'
      );
      expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'person' });
    });
  }

  test('a failed restore keeps the stop in effect, and the next attempt finishes it', async () => {
    const aws = fakeAws();
    const { result, data } = await run({
      event: checkStarts(proposed()),
      aws,
      answers: {
        undo: async () => {
          // The first attempt to turn the trigger back on is throttled.
          aws.failures.push('UpdateEventSourceMapping uuid-worker');
          return { outcome: 'answered', result: '{}' };
        }
      }
    });
    expect(aws.calls.filter((call) => call === 'UpdateEventSourceMapping uuid-worker')).toHaveLength(3);
    expect(result).toEqual({ outcome: 'released', stopId: proposed().stopId });
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(aws.schedules).toEqual({});
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'person' });
  });

  test('a change AWS refused is put back and nothing is stopped', async () => {
    const aws = fakeAws({ failures: ['UpdateEventSourceMapping uuid-worker'] });
    const { result, data } = await run({ event: checkStarts(proposed()), aws });
    expect(result.outcome).toBe('failed');
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(aws.schedules).toEqual({});
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });
  });

  // The final check of the foundation: after a change without a clear answer the run records nothing, reads nothing,
  // lets its lease end, then a fresh writer reads what is really there and puts it back.
  test('a change without a clear answer is recorded no further; after the lease ends, the run reads and puts it back', async () => {
    const aws = fakeAws({ failures: ['UpdateEventSourceMapping uuid-worker!'] });
    const stores = stage();
    const { result, data, state, waits, callbacks } = await run({ event: checkStarts(proposed()), aws, stores });
    expect(waits).toContain('change-unknown');
    expect(callbacks).toEqual([]);
    expect(result).toEqual({
      outcome: 'not-stopped',
      stopId: proposed().stopId,
      reason: 'AWS did not answer clearly whether the change went through, so what it may have changed was put back.'
    });
    // The change had landed: the fresh writer read the trigger disabled and turned it back on.
    expect(aws.calls.filter((call) => call === 'UpdateEventSourceMapping uuid-worker')).toHaveLength(2);
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(aws.schedules).toEqual({});
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });
    expect(data.stops[0]!.note).toContain('did not answer clearly');
    expect(state.operation).toBeUndefined();
    expect((state as { unknownOutcome?: unknown }).unknownOutcome).toBeUndefined();
  });

  test('an undo without a clear answer is tried again after the lease ends, and finishes', async () => {
    const aws = fakeAws();
    const { result, data, waits } = await run({
      event: checkStarts(proposed()),
      aws,
      answers: {
        undo: async () => {
          aws.failures.push('UpdateEventSourceMapping uuid-worker!');
          return { outcome: 'answered', result: '{}' };
        }
      }
    });
    expect(waits).toContain('release-busy-1');
    expect(result).toEqual({ outcome: 'released', stopId: proposed().stopId });
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'person' });
  });
});
