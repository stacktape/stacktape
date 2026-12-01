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
import { testPrices } from '../stageCheck/checks/spend/spend.fixture';
import { emptySpendData, type SpendData, type SpendProtectionSettings, type SpendStop } from './contract';
import type { LeverClients } from './levers';
import { runSpendStop } from './run';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;

const spendSettings = (overrides: Partial<SpendProtectionSettings> = {}): SpendProtectionSettings => ({
  alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
  subjects: [
    {
      meter: 'lambda',
      resourceName: 'worker',
      functionName: 'shop-worker',
      functionLogicalId: 'WorkerFunction',
      memoryMb: 1024,
      arm: false,
      provisionedConcurrency: false,
      triggers: [{ mappingLogicalId: 'WorkerMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }]
    },
    {
      meter: 'lambda',
      resourceName: 'api',
      functionName: 'shop-api',
      functionLogicalId: 'ApiFunction',
      memoryMb: 512,
      arm: false,
      provisionedConcurrency: false,
      triggers: []
    }
  ],
  discover: [],
  prices: testPrices,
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

const proposed = (overrides: Partial<SpendStop> = {}): SpendStop => ({
  stopId: 'worker.lambda.202612011150.disable-trigger',
  eventId: 'worker.lambda.202612011150',
  resourceName: 'worker',
  meter: 'lambda',
  lever: 'disable-trigger',
  state: 'proposed',
  automatic: true,
  proposedAt: new Date(NOW - 60_000).toISOString(),
  startedAt: null,
  expiresAt: new Date(NOW + HOUR).toISOString(),
  estimatedUsdPerHour: 12,
  heldBack: null,
  projectedUsdNotSpent: null,
  before: null,
  approvedAt: null,
  endedAt: null,
  endedBy: null,
  note: null,
  ...overrides
});

/** A fake AWS: event source mappings, function concurrency, one queue and its oldest message's age. */
const fakeAws = ({
  reservedConcurrency,
  retentionSeconds = 4 * 24 * 3600,
  oldestAgeSeconds = 60,
  deny = []
}: { reservedConcurrency?: number; retentionSeconds?: number; oldestAgeSeconds?: number; deny?: string[] } = {}) => {
  const mappings: Record<string, string> = { 'uuid-worker': 'Enabled' };
  const concurrency: Record<string, number | undefined> = { 'shop-api': reservedConcurrency };
  const calls: string[] = [];
  const sender = {
    send: async (command: { constructor: { name: string }; input: Record<string, any> }) => {
      const name = command.constructor.name.replace(/Command$/, '');
      const { input } = command;
      const target = input.UUID ?? input.FunctionName ?? input.QueueUrl ?? '';
      calls.push(`${name} ${target}`.trim());
      if (deny.includes(target)) throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
      switch (name) {
        case 'GetEventSourceMapping':
          if (!(input.UUID in mappings))
            throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException' });
          return { State: mappings[input.UUID] };
        case 'UpdateEventSourceMapping':
          mappings[input.UUID] = input.Enabled ? 'Enabled' : 'Disabled';
          return {};
        case 'ListProvisionedConcurrencyConfigs':
          return { ProvisionedConcurrencyConfigs: [] };
        case 'GetFunctionConcurrency':
          return { ReservedConcurrentExecutions: concurrency[input.FunctionName] };
        case 'PutFunctionConcurrency':
          concurrency[input.FunctionName] = input.ReservedConcurrentExecutions;
          return {};
        case 'DeleteFunctionConcurrency':
          delete concurrency[input.FunctionName];
          return {};
        case 'GetQueueAttributes':
          return {
            Attributes: {
              MessageRetentionPeriod: String(retentionSeconds),
              ApproximateNumberOfMessages: '40',
              ApproximateNumberOfMessagesDelayed: '2'
            }
          };
        case 'GetMetricData':
          return { MetricDataResults: [{ Values: [oldestAgeSeconds] }] };
        default:
          throw new Error(`unexpected ${name}`);
      }
    }
  };
  const clients: LeverClients = { lambda: sender, autoScaling: sender, ecs: sender, sqs: sender, cloudWatch: sender };
  return { clients, mappings, concurrency, calls };
};

const stage = ({
  stops = [proposed()],
  generation = 4,
  settingsRevision = record().revision
}: { stops?: SpendStop[]; generation?: number; settingsRevision?: string } = {}) => {
  const data: SpendData = { ...emptySpendData(), stops };
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation,
      settingsRevision,
      features: { 'spend-stop': { phase: 'watching', data } }
    } satisfies StageStateRecord),
    runtime: true
  });
  const lease = createMemoryRecordStore({ body: JSON.stringify({ released: true, releasedAtMs: 0 }), runtime: true });
  return { state, lease };
};

const run = async ({
  event,
  settings = record(),
  aws = fakeAws(),
  stores = stage(),
  now = NOW
}: {
  event: unknown;
  settings?: ReturnType<typeof record> | null;
  aws?: ReturnType<typeof fakeAws>;
  stores?: ReturnType<typeof stage>;
  now?: number;
}) => {
  const result = await runSpendStop({
    event,
    dependencies: {
      settings,
      holderId: 'arn:aws:lambda:eu-west-1:1:function:shop-staging-stp_spendStop:1/durable-execution/run-1/x',
      listStackResources: async () => ({
        WorkerFunction: { physicalId: 'shop-worker', type: 'AWS::Lambda::Function' },
        ApiFunction: { physicalId: 'shop-api', type: 'AWS::Lambda::Function' },
        WorkerMapping0: { physicalId: 'uuid-worker', type: 'AWS::Lambda::EventSourceMapping' },
        JobsQueue: { physicalId: 'https://sqs.eu-west-1.amazonaws.com/1/jobs', type: 'AWS::SQS::Queue' }
      }),
      leverClients: aws.clients,
      openWriter: ({ expectedGeneration, resume }) =>
        openRuntimeWriter({
          feature: 'spend-stop',
          leaseStore: stores.lease.store,
          stateStore: stores.state.store,
          // The release in effect is the one the stage's record names; release changes are the foundation's tests.
          settingsRevision: (JSON.parse(stores.state.get()!) as StageStateRecord).settingsRevision!,
          stackStatus: async () => 'UPDATE_COMPLETE',
          holderId: 'run-1',
          operation: 'spend protection',
          expectedGeneration,
          resume,
          now: () => now
        }),
      isBackOffError,
      states: { withOperationStarted, withOperationFinished, withOperationFailed },
      now: () => now
    },
    step: (_name, work) => work(),
    wait: async () => {},
    leaseAttempts: 1
  });
  const stored = stores.state.json<StageStateRecord>().features['spend-stop']!;
  return { result, state: stored, data: stored.data as unknown as SpendData, aws };
};

describe('the spend-stop workflow trusts nothing in its input', () => {
  test('an unknown action, a missing stop ID, and a stop the state record does not hold are refused without any AWS call', async () => {
    for (const event of [
      { action: 'delete', subjectId: proposed().stopId },
      { action: 'stop' },
      { action: 'stop', subjectId: 'x'.repeat(200), authorizedBy: { generation: 4 } },
      null
    ]) {
      const { result, aws } = await run({ event });
      expect(result.outcome).toBe('refused');
      expect(aws.calls).toEqual([]);
    }
    // A forged target next to an ID that does not exist: the target is never read.
    const forged = await run({
      event: {
        action: 'stop',
        subjectId: 'made-up',
        authorizedBy: { generation: 4 },
        functionName: 'someone-elses-function',
        target: 'arn:aws:lambda:eu-west-1:2:function:x'
      }
    });
    expect(forged.result).toEqual({ outcome: 'refused', reason: 'Spend protection has no stop with this ID.' });
    expect(forged.aws.calls).toEqual([]);
  });

  test('a stop in the state record that names a resource the deployed settings do not watch is refused', async () => {
    const stores = stage({
      stops: [proposed({ resourceName: 'billing', stopId: 'billing.lambda.1.disable-trigger' })]
    });
    const { result, aws } = await run({
      event: { action: 'approve', subjectId: 'billing.lambda.1.disable-trigger' },
      stores
    });
    expect(result).toEqual({
      outcome: 'refused',
      reason: 'The deployed settings do not allow this stop on this resource.'
    });
    expect(aws.calls).toEqual([]);
  });

  test('`stop` without a person is refused where the deployed settings ask, and for concurrency 0 everywhere', async () => {
    const production = await run({
      event: { action: 'stop', subjectId: proposed().stopId, authorizedBy: { generation: 4 } },
      settings: record({ nonProduction: false })
    });
    expect(production.result).toEqual({ outcome: 'refused', reason: 'This stop needs a person to approve it.' });
    const zero = proposed({ stopId: 'api.lambda.1.zero-concurrency', resourceName: 'api', lever: 'zero-concurrency' });
    const automatic = record({ spend: spendSettings({ stop: 'automatic' }) });
    const zeroResult = await run({
      event: { action: 'stop', subjectId: zero.stopId, authorizedBy: { generation: 4 } },
      settings: automatic,
      stores: stage({ stops: [zero] })
    });
    expect(zeroResult.result).toEqual({ outcome: 'refused', reason: 'This stop needs a person to approve it.' });
    expect(zeroResult.aws.calls).toEqual([]);
  });

  test('`stop` is refused without the generation the stage check decided on', async () => {
    const { result, aws } = await run({ event: { action: 'stop', subjectId: proposed().stopId } });
    expect(result).toEqual({ outcome: 'refused', reason: 'Only the stage check starts a stop without a person.' });
    expect(aws.calls).toEqual([]);
  });

  test('the feature turned off in the deployed settings refuses everything', async () => {
    const { result } = await run({ event: { action: 'approve', subjectId: proposed().stopId }, settings: null });
    expect(result.outcome).toBe('feature-off');
  });
});

describe('a stop and its exact undo', () => {
  test('lever 1 disables the queue trigger, records what was there, and ends before the oldest message would expire', async () => {
    const aws = fakeAws({ retentionSeconds: 10 * 3600, oldestAgeSeconds: 3600 });
    const stores = stage();
    const stopped = await run({
      event: { action: 'stop', subjectId: proposed().stopId, authorizedBy: { generation: 4 } },
      aws,
      stores
    });
    expect(stopped.result).toEqual({ outcome: 'stopped', stopId: proposed().stopId });
    expect(aws.mappings['uuid-worker']).toBe('Disabled');
    expect(stopped.data.stops[0]).toMatchObject({
      state: 'active',
      startedAt: new Date(NOW).toISOString(),
      // 10 hours of retention, 1 hour already waited, 2 hours of margin: 7 hours.
      expiresAt: new Date(NOW + 7 * HOUR).toISOString(),
      before: {
        lever: 'disable-trigger',
        mappings: [{ uuid: 'uuid-worker', logicalId: 'WorkerMapping0', state: 'Enabled' }]
      }
    });
    expect(stopped.state.phase).toBe('stopped');
    expect(stopped.state.operation).toBeUndefined();

    const undone = await run({
      event: { action: 'release', subjectId: proposed().stopId },
      aws,
      stores,
      now: NOW + HOUR
    });
    expect(undone.result).toEqual({ outcome: 'released', stopId: proposed().stopId });
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(undone.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'person' });
    expect(undone.state.phase).toBe('watching');
  });

  test('a queue that cannot hold its messages long enough is not stopped', async () => {
    const aws = fakeAws({ retentionSeconds: 3 * 3600, oldestAgeSeconds: 1800 });
    const { result, data } = await run({
      event: { action: 'stop', subjectId: proposed().stopId, authorizedBy: { generation: 4 } },
      aws
    });
    expect(result.outcome).toBe('not-stopped');
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });
    expect(data.stops[0]!.note).toContain('would expire before the stop ends');
  });

  for (const reservedConcurrency of [undefined, 25]) {
    test(`lever 3 needs approval and restores ${reservedConcurrency === undefined ? 'no reserved concurrency with DeleteFunctionConcurrency' : 'the previous reserved concurrency'}`, async () => {
      const aws = fakeAws({ reservedConcurrency });
      const zero = proposed({
        stopId: 'api.lambda.1.zero-concurrency',
        resourceName: 'api',
        lever: 'zero-concurrency',
        automatic: false
      });
      const stores = stage({ stops: [zero] });
      const approved = await run({
        event: { action: 'approve', subjectId: zero.stopId },
        aws,
        stores,
        settings: record({ nonProduction: false })
      });
      expect(approved.result.outcome).toBe('stopped');
      expect(aws.concurrency['shop-api']).toBe(0);
      expect(approved.data.stops[0]!.before).toEqual({
        lever: 'zero-concurrency',
        functionName: 'shop-api',
        reservedConcurrency: reservedConcurrency ?? null
      });
      expect(approved.data.stops[0]!.approvedAt).toBe(new Date(NOW).toISOString());
      await run({ event: { action: 'release', subjectId: zero.stopId }, aws, stores });
      expect(aws.concurrency['shop-api']).toBe(reservedConcurrency);
      expect(aws.calls).toContain(
        reservedConcurrency === undefined ? 'DeleteFunctionConcurrency shop-api' : 'PutFunctionConcurrency shop-api'
      );
    });
  }

  test('undo leaves a value alone that a deploy or a person changed meanwhile', async () => {
    const aws = fakeAws();
    const stores = stage();
    await run({
      event: { action: 'stop', subjectId: proposed().stopId, authorizedBy: { generation: 4 } },
      aws,
      stores
    });
    aws.mappings['uuid-worker'] = 'Enabled';
    const updates = aws.calls.filter((call) => call.startsWith('UpdateEventSourceMapping')).length;
    await run({ event: { action: 'release', subjectId: proposed().stopId }, aws, stores });
    expect(aws.calls.filter((call) => call.startsWith('UpdateEventSourceMapping')).length).toBe(updates);
  });

  test('a refused AWS call puts back what went through and records the failure', async () => {
    const aws = fakeAws({ deny: ['shop-api'] });
    const zero = proposed({ stopId: 'api.lambda.1.zero-concurrency', resourceName: 'api', lever: 'zero-concurrency' });
    const { result, data, state } = await run({
      event: { action: 'approve', subjectId: zero.stopId },
      aws,
      stores: stage({ stops: [zero] })
    });
    expect(result.outcome).toBe('not-stopped');
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'refused' });
    expect(data.stops[0]!.note).toContain('AccessDeniedException');
    expect(state.operation).toBeUndefined();
  });

  test('reject drops a proposal; a deploy between the two steps stops the run before it changes anything', async () => {
    const rejected = await run({ event: { action: 'reject', subjectId: proposed().stopId } });
    expect(rejected.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'rejected' });

    const aws = fakeAws();
    const stores = stage();
    const original = stores.state.store.replace;
    let writes = 0;
    stores.state.store.replace = async (body, etag) => {
      const written = await original(body, etag);
      // Right after the run recorded what it is about to do, a deploy moves the generation.
      if (++writes === 1)
        await updateStageState({
          store: { ...stores.state.store, replace: original },
          update: (current) => ({ ...current, generation: current.generation + 1 })
        });
      return written;
    };
    const superseded = await run({
      event: { action: 'stop', subjectId: proposed().stopId, authorizedBy: { generation: 4 } },
      aws,
      stores
    });
    expect(superseded.result.outcome).toBe('superseded');
    expect(aws.mappings['uuid-worker']).toBe('Enabled');
  });
});
