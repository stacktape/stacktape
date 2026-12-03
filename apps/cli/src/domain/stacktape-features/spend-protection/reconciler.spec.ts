import { describe, expect, test } from 'bun:test';
import {
  emptySpendData,
  type SpendData,
  type SpendEvent,
  type SpendProtectionSettings,
  type SpendStop
} from '@helper-lambdas/spendStop/contract';
import type { LeverClients } from '@helper-lambdas/spendStop/levers';
import { decideSpend, markAlerted } from '@helper-lambdas/stageCheck/checks/spend/decide';
import { warnAboutStopsWhilePaused } from '@helper-lambdas/stageCheck/checks/spend/spend';
import { testPrices } from '@helper-lambdas/stageCheck/checks/spend/spend.fixture';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { keptByStackDelete } from '../reconcile';
import { reconcileSpendProtection } from './reconciler';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;

const stop = (overrides: Partial<SpendStop> = {}): SpendStop => ({
  stopId: 'worker.lambda.202612011100.disable-trigger',
  eventId: 'worker.lambda.202612011100',
  resourceName: 'worker',
  meter: 'lambda',
  lever: 'disable-trigger',
  state: 'active',
  automatic: true,
  plan: {
    planId: 'plan-1',
    settingsRevision: 'rev-1',
    generation: 3,
    lever: 'disable-trigger',
    targets: [{ logicalId: 'WorkerEventSourceMapping0', physicalId: 'uuid-1' }],
    positivelyNonProduction: true,
    automatic: true
  },
  runArn: 'arn:run-1',
  awaiting: 'undo',
  proposedAt: new Date(NOW - HOUR).toISOString(),
  startedAt: new Date(NOW - HOUR).toISOString(),
  expiresAt: new Date(NOW + 5 * HOUR).toISOString(),
  scheduleName: 'spend-worker',
  estimatedUsdPerHour: 12,
  heldBack: null,
  projectedUsdNotSpent: null,
  before: {
    lever: 'disable-trigger',
    mappings: [{ uuid: 'uuid-1', logicalId: 'WorkerEventSourceMapping0', state: 'Enabled', restored: false }]
  },
  approvedAt: null,
  endedAt: null,
  endedBy: null,
  note: null,
  ...overrides
});

const event = (overrides: Partial<SpendEvent> = {}): SpendEvent => ({
  eventId: 'worker.lambda.202612011100',
  resourceName: 'worker',
  meter: 'lambda',
  since: new Date(NOW - HOUR).toISOString(),
  usdPerHourNow: 12,
  peakUsdPerHour: 12,
  normalUsdPerHour: 0.5,
  alertAtUsdPerHour: 2.5,
  deployBefore: null,
  alertedAt: new Date(NOW - HOUR).toISOString(),
  endAlertedAt: null,
  endedAt: null,
  stopId: 'worker.lambda.202612011100.disable-trigger',
  noStopReason: null,
  ...overrides
});

/** The deployed settings, or with `spend` changed: the settings of the release a deploy puts in place. */
const settings = (spend: Partial<SpendProtectionSettings> = {}) =>
  buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
    alertChannels: [],
    features: {
      'spend-stop': {
        alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
        subjects: [
          {
            meter: 'lambda',
            resourceName: 'worker',
            functionName: 'shop-staging-worker',
            functionLogicalId: 'WorkerFunction',
            memoryMb: 1024,
            arm: false,
            provisionedConcurrency: false,
            triggers: [{ mappingLogicalId: 'WorkerEventSourceMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }],
            otherIngress: [],
            publicIngress: false
          }
        ],
        discover: [],
        prices: testPrices,
        scheduleGroupName: 'shop-staging-spend',
        ...spend
      }
    }
  });

const reconcile = async ({
  stops,
  events = [],
  operation = 'deploy',
  removingFeature = false,
  stateWasReset = false,
  mappingState = 'Disabled',
  failEnable = false,
  failScheduleDelete = false,
  failFirstWrite = false,
  schedules = { 'spend-worker': JSON.stringify({ Uuid: 'uuid-1', Enabled: true }) } as Record<string, string>,
  operationInState,
  concurrencyRefused = false,
  reservedConcurrency,
  sleep,
  service,
  deployedTemplate,
  settingsAfter = settings()
}: {
  stops: SpendStop[];
  events?: SpendEvent[];
  operation?: 'deploy' | 'rollback' | 'delete' | 'dev';
  removingFeature?: boolean;
  stateWasReset?: boolean;
  mappingState?: string;
  failEnable?: boolean;
  /** EventBridge Scheduler refuses to delete a schedule (throttled). */
  failScheduleDelete?: boolean;
  /** The first write of the state record fails. */
  failFirstWrite?: boolean;
  schedules?: Record<string, string>;
  operationInState?: FeatureState['operation'];
  /** The function's reserved concurrency is 0, and AWS refuses to set it back to its old value. */
  concurrencyRefused?: boolean;
  /** The function's reserved concurrency now. */
  reservedConcurrency?: number;
  /** Sleep's state: the services it stopped. */
  sleep?: FeatureState;
  /** A container service's scaling target and desired count, as AWS has them. */
  service?: { minCapacity: number; maxCapacity: number; desiredCount: number };
  /** A delete: the deployed template, whose deletion policies say what CloudFormation keeps. */
  deployedTemplate?: Parameters<typeof keptByStackDelete>[0];
  /** The settings of the release after the operation. `null`: not known. By default the same as now. */
  settingsAfter?: ReturnType<typeof settings> | null;
}) => {
  let sleepState = sleep;
  let state: FeatureState | undefined = stateWasReset
    ? undefined
    : {
        phase: 'stopped',
        data: { ...emptySpendData(), stops, events } as unknown as Record<string, unknown>,
        ...(operationInState ? { operation: operationInState } : {})
      };
  const enabled: string[] = [];
  const stoppedRuns: string[] = [];
  let concurrency: number | undefined = concurrencyRefused ? 0 : reservedConcurrency;
  const sender = {
    send: async (command: { constructor: { name: string }; input: Record<string, any> }) => {
      const name = command.constructor.name.replace(/Command$/, '');
      if (name === 'GetEventSourceMapping') return { State: mappingState };
      if (name === 'UpdateEventSourceMapping') {
        if (failEnable) throw Object.assign(new Error('conflict'), { name: 'ResourceConflictException' });
        enabled.push(command.input.UUID);
        mappingState = 'Enabled';
        return {};
      }
      if (name === 'GetSchedule') {
        const input = schedules[command.input.Name];
        if (!input) throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException' });
        return { Target: { Input: input } };
      }
      if (name === 'DeleteSchedule') {
        if (failScheduleDelete) throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
        delete schedules[command.input.Name];
        return {};
      }
      if (name === 'DescribeScalableTargets' && service) {
        return { ScalableTargets: [{ MinCapacity: service.minCapacity, MaxCapacity: service.maxCapacity }] };
      }
      if (name === 'RegisterScalableTarget' && service) {
        // Application Auto Scaling moves the count into the new range.
        service.maxCapacity = command.input.MaxCapacity;
        service.desiredCount = Math.max(service.desiredCount, service.minCapacity);
        return {};
      }
      if (name === 'DescribeServices' && service) return { services: [{ desiredCount: service.desiredCount }] };
      if (name === 'UpdateService' && service) {
        service.desiredCount = command.input.desiredCount;
        return {};
      }
      if (name === 'GetFunctionConcurrency') return { ReservedConcurrentExecutions: concurrency };
      if (name === 'PutFunctionConcurrency' && concurrencyRefused) {
        throw Object.assign(new Error('below the unreserved minimum'), {
          name: 'InvalidParameterValueException',
          $metadata: { httpStatusCode: 400, attempts: 1 }
        });
      }
      if (name === 'PutFunctionConcurrency') {
        concurrency = command.input.ReservedConcurrentExecutions;
        return {};
      }
      if (name === 'DeleteFunctionConcurrency') {
        concurrency = undefined;
        return {};
      }
      return {};
    }
  };
  const info: string[] = [];
  /** Whether the reconciler said the stage check can finish what a failure leaves (`canFinishLater`). */
  let finishableLater = false;
  /** Why the stage check could not finish it (`cannotFinishLater`). */
  let notFinishableLater: string | undefined;
  let writes = 0;
  const outcome = await reconcileSpendProtection(
    {
      operation,
      removingFeature,
      stack: { stackName: 'shop-staging', region: 'eu-west-1', accountId: '1' },
      settings: settings(),
      state,
      updateState: async (update) => {
        if (failFirstWrite && writes++ === 0) throw new Error('S3 is unavailable');
        state = update(state) ?? state;
      },
      updateOtherState: async (feature, update) => {
        if (feature !== 'stage-power') throw new Error(`no hand-over to ${feature}`);
        sleepState = update(sleepState) ?? sleepState;
        return sleepState;
      },
      info: (message) => info.push(message),
      canFinishLater: () => {
        finishableLater = true;
      },
      cannotFinishLater: (reason) => {
        notFinishableLater = reason;
      },
      settingsAfterOperation: settingsAfter ?? undefined,
      signal: new AbortController().signal,
      deadline: NOW + 60_000,
      stateWasReset,
      ...(deployedTemplate && { keptByStackDelete: keptByStackDelete(deployedTemplate) })
    },
    {
      clients: () =>
        ({ lambda: sender, scheduler: sender, autoScaling: sender, ecs: sender }) as unknown as LeverClients,
      stopRunOf: async (runArn) => {
        stoppedRuns.push(runArn);
      },
      now: NOW
    }
  ).then(
    () => undefined,
    (error: Error) => error
  );
  return {
    outcome,
    state,
    data: state?.data as unknown as SpendData,
    enabled,
    stoppedRuns,
    schedules,
    info,
    finishableLater,
    notFinishableLater,
    concurrency: () => concurrency,
    sleep: () => sleepState
  };
};

/** The stage check's spend decisions at each step after the command, with the spending at `usdPerHour`. */
const checksAfter = (data: SpendData, steps: number, usdPerHour: number, stepMs = HOUR) => {
  const spend = settings().features['spend-stop'] as SpendProtectionSettings;
  const ticks: ReturnType<typeof decideSpend>[] = [];
  let current: SpendData = {
    ...data,
    baselines: { 'worker:lambda': { usdPerHour: 0.5, historyHours: 48, computedAt: new Date(NOW).toISOString() } },
    firstSeen: { 'worker:lambda': new Date(NOW - 48 * HOUR).toISOString() }
  };
  for (let step = 1; step <= steps; step++) {
    const at = NOW + step * stepMs;
    const tick = decideSpend({
      now: at,
      settings: spend,
      settingsRevision: 'rev-1',
      generation: 4,
      positivelyNonProduction: true,
      stageName: 'staging',
      data: current,
      // Twelve five-minute windows, the last one starting ten minutes before the tick.
      rates: [
        {
          key: 'worker:lambda',
          resourceName: 'worker',
          meter: 'lambda',
          rates: Array.from({ length: 12 }, (_, index) => ({ start: at - (13 - index) * 300_000, usdPerHour }))
        }
      ],
      targets: { 'worker:lambda': [{ logicalId: 'WorkerEventSourceMapping0', physicalId: 'uuid-1' }] },
      liveStops: Object.fromEntries(
        current.stops
          .filter(({ state }) => state === 'active')
          .map(({ stopId }) => [stopId, { items: ['in-effect' as const], messagesWaiting: 40 }])
      )
    });
    ticks.push(tick);
    current = markAlerted(tick.data, tick.alerts, new Date(at).toISOString());
  }
  return ticks;
};

describe('before a deploy, a rollback or a dev update', () => {
  // P0-8: a stop taken on a non-production release never reaches the release a rollback goes back to.
  test.each(['rollback', 'deploy', 'dev'] as const)(
    'a %s ends every stop in effect, restores it exactly and removes its end schedule',
    async (operation) => {
      const { data, enabled, stoppedRuns, schedules, info, state } = await reconcile({ stops: [stop()], operation });
      expect(enabled).toEqual(['uuid-1']);
      expect(schedules).toEqual({});
      expect(stoppedRuns).toEqual(['arn:run-1']);
      expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'deploy' });
      expect(data.stops[0]!.note).toContain(`a ${operation} replaces the release it was taken under`);
      expect(info[0]).toContain('ending the stop of worker');
      expect(state!.phase).toBe('watching');
    }
  );

  // P0-2: an old proposal can never act on the release that replaces it.
  test('a proposal is void and its run stopped; nothing in AWS changes', async () => {
    const proposal = stop({
      state: 'proposed',
      before: null,
      startedAt: null,
      awaiting: 'approval',
      scheduleName: null
    });
    const { data, enabled, stoppedRuns } = await reconcile({ stops: [proposal] });
    expect(enabled).toEqual([]);
    expect(stoppedRuns).toEqual(['arn:run-1']);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
    expect(data.stops[0]!.note).toContain('a deploy replaced the release it was proposed for');
  });

  test('an open event is closed, so a runaway that goes on is alerted again against the new release', async () => {
    const { data } = await reconcile({ stops: [], events: [event({ stopId: null })] });
    expect(data.events[0]!.endedAt).toBe(new Date(NOW).toISOString());
    expect(data.events[0]!.note).toContain('Closed by a deploy');
    expect(data.deploys[0]).toEqual({ at: new Date(NOW).toISOString(), operation: 'deploy' });
  });

  test('a value someone changed meanwhile is left as it is', async () => {
    const { enabled, data } = await reconcile({ stops: [stop()], mappingState: 'Enabled' });
    expect(enabled).toEqual([]);
    expect(data.stops[0]!.state).toBe('released');
  });

  // P0-7: a restore that fails keeps the stop recorded. The reconcile warns (`onFailure`), and the stage check ends
  // the stop right after the command.
  test('a restore that fails keeps the stop, records that the deploy ended it, and the next check ends it', async () => {
    const { outcome, data, schedules, stoppedRuns, finishableLater } = await reconcile({
      stops: [stop()],
      failEnable: true
    });
    expect(outcome).toMatchObject({ code: 'SPEND_STOP_NOT_RESTORED' });
    expect(outcome?.message).toBe('Spend protection could not yet restore what it stopped on worker.');
    expect(finishableLater).toBe(true);
    expect(stoppedRuns).toEqual(['arn:run-1']);
    // Nothing waits for an undo any more, and the end time is now.
    expect(data.stops[0]).toMatchObject({
      state: 'active',
      awaiting: null,
      expiresAt: new Date(NOW).toISOString(),
      scheduleName: 'spend-worker'
    });
    expect(data.stops[0]!.note).toBe(
      'A deploy ended this stop. What it changed and is not restored yet, the stage check restores.'
    );
    expect(schedules['spend-worker']).toBeDefined();
    // The first check after the command starts the run that ends it.
    const [first] = checksAfter(data, 1, 0.1, 5 * 60_000);
    expect(first!.runs).toMatchObject([{ action: 'expire', subjectId: data.stops[0]!.stopId }]);
  });

  test('a stop that was past its end keeps its end time', async () => {
    const late = new Date(NOW - 20 * 60_000).toISOString();
    const { data } = await reconcile({ stops: [stop({ expiresAt: late })], failEnable: true });
    expect(data.stops[0]).toMatchObject({ state: 'active', awaiting: null, expiresAt: late });
  });

  // PR #628 review, P1: the deploy that turns stops off, or no longer covers the resource, cannot leave a stop for the
  // stage check: the next release's workflow has no right to restore it.
  test.each([
    [
      'with `stop: never` after the deploy',
      settings({ stop: 'never' }),
      'spend protection may not change resources after this deploy (`stop: never`)'
    ],
    [
      'for a resource the release after the deploy no longer covers',
      settings({ subjects: [] }),
      'after this deploy, spend protection no longer stops worker the way it did'
    ],
    [
      'when the release after the operation is not known',
      null,
      'Stacktape does not know what spend protection may change after this deploy'
    ]
  ])('a restore that fails %s stops the command, and says why', async (_, settingsAfter, reason) => {
    const { outcome, finishableLater, notFinishableLater, data } = await reconcile({
      stops: [stop()],
      failEnable: true,
      settingsAfter
    });
    expect(outcome).toMatchObject({ code: 'SPEND_STOP_NOT_RESTORED' });
    expect(finishableLater).toBe(false);
    expect(notFinishableLater).toBe(reason);
    // The record still says what is left, for the next command.
    expect(data.stops[0]).toMatchObject({ state: 'active', awaiting: null });
  });

  test('a zero-concurrency stop is finished later only where the next release may throttle the function', async () => {
    const zero = stop({
      lever: 'zero-concurrency',
      scheduleName: null,
      before: {
        lever: 'zero-concurrency',
        functionName: 'shop-staging-worker',
        reservedConcurrency: 40,
        restored: false
      }
    });
    // The worker's only way in is its queue, so lever 1 fits it, not lever 3: that release's role cannot set its
    // concurrency.
    const queueOnly = await reconcile({ stops: [zero], reservedConcurrency: 0, concurrencyRefused: true });
    expect(queueOnly.finishableLater).toBe(false);
    expect(queueOnly.notFinishableLater).toBe(
      'after this deploy, spend protection no longer stops worker the way it did'
    );
    // With an HTTP route too, lever 3 fits on a non-production stage.
    const withRoute = settings({
      subjects: [
        {
          ...(settings().features['spend-stop'] as SpendProtectionSettings).subjects[0]!,
          publicIngress: true
        } as SpendProtectionSettings['subjects'][number]
      ]
    });
    const routed = await reconcile({ stops: [zero], reservedConcurrency: 0, settingsAfter: withRoute });
    expect(routed.finishableLater).toBe(true);
  });

  test('a record that cannot be written stops the command before anything changes', async () => {
    const { outcome, enabled, stoppedRuns, finishableLater, data } = await reconcile({
      stops: [stop()],
      failFirstWrite: true
    });
    expect(outcome?.message).toBe('S3 is unavailable');
    // The stage check would not know to end the stop: the reconcile does not say it can finish later.
    expect(finishableLater).toBe(false);
    expect(enabled).toEqual([]);
    expect(stoppedRuns).toEqual([]);
    expect(data.stops[0]).toMatchObject({ state: 'active', awaiting: 'undo' });
  });

  test('an end schedule that cannot be removed is left to the stage check; the stop ends', async () => {
    const { outcome, data, enabled, schedules } = await reconcile({ stops: [stop()], failScheduleDelete: true });
    expect(outcome).toBeUndefined();
    expect(enabled).toEqual(['uuid-1']);
    expect(schedules['spend-worker']).toBeDefined();
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'deploy', scheduleName: 'spend-worker' });
    // The next check starts a run that removes it.
    const [first] = checksAfter(data, 1, 0.1, 5 * 60_000);
    expect(first!.runs).toMatchObject([{ action: 'expire', subjectId: data.stops[0]!.stopId }]);
  });

  test('a run that died half-way through a stop is undone and its operation cleared', async () => {
    const halfDone = stop({ state: 'proposed', startedAt: null });
    const { data, enabled, state } = await reconcile({
      stops: [halfDone],
      operationInState: {
        id: `stop-${halfDone.stopId}`,
        kind: 'stop',
        startedAt: new Date(NOW - 60_000).toISOString(),
        dueBy: new Date(NOW + 60_000).toISOString()
      }
    });
    expect(enabled).toEqual(['uuid-1']);
    expect(data.stops[0]!.state).toBe('released');
    expect(state!.operation).toBeUndefined();
  });

  test('after the state record was lost, a trigger named by a left-over end schedule is turned back on', async () => {
    const { enabled, schedules } = await reconcile({ stops: [], stateWasReset: true });
    expect(enabled).toEqual(['uuid-1']);
    expect(schedules).toEqual({});
  });
});

describe('the final review’s P2s', () => {
  test('the end schedule a released stop left behind is removed', async () => {
    const released = stop({ state: 'released', endedBy: 'deploy', endedAt: new Date(NOW - HOUR).toISOString() });
    const { data, schedules, enabled } = await reconcile({ stops: [released] });
    expect(schedules).toEqual({});
    expect(enabled).toEqual([]);
    expect(data.stops[0]!.scheduleName).toBeNull();
  });

  test('a proposal whose run recorded its change is restored, not skipped', async () => {
    const started = stop({ state: 'proposed', startedAt: null, awaiting: null });
    const { data, enabled } = await reconcile({ stops: [started] });
    expect(enabled).toEqual(['uuid-1']);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'deploy', scheduleName: null });
  });

  test('a reserved concurrency AWS refuses to set back is removed instead; the deploy goes on', async () => {
    const zero = stop({
      stopId: 'api.lambda.202612011100.zero-concurrency',
      resourceName: 'api',
      lever: 'zero-concurrency',
      scheduleName: null,
      before: { lever: 'zero-concurrency', functionName: 'shop-staging-api', reservedConcurrency: 900, restored: false }
    });
    const { outcome, data, info } = await reconcile({ stops: [zero], concurrencyRefused: true });
    expect(outcome).toBeUndefined();
    expect(data.stops[0]!.state).toBe('released');
    expect(data.stops[0]!.note).toContain('the function is unreserved now');
    expect(info.some((line) => line.includes('the function is unreserved now'))).toBe(true);
  });
});

// PR "cross-feature interactions" P0 2 and its review's P1: a delete can still stop before CloudFormation accepts it
// (a hook, Ctrl+C while the bucket is emptied, a lost lock, AWS refusing the delete). The stage then keeps going, so
// the delete must leave nothing a runaway can get past: a stop stays in effect, and a voided proposal's event closes.
describe('before a delete', () => {
  test("the review's case: a stop stays in effect through six hourly checks after a delete that stopped early", async () => {
    const { outcome, data, enabled, schedules, stoppedRuns } = await reconcile({
      stops: [stop({ expiresAt: new Date(NOW + 6 * HOUR + 30 * 60_000).toISOString() })],
      events: [event()],
      operation: 'delete',
      removingFeature: true
    });
    expect(outcome).toBeUndefined();
    // Nothing in AWS changed: the trigger stays off and its end schedule stays.
    expect(enabled).toEqual([]);
    expect(schedules).toEqual({ 'spend-worker': JSON.stringify({ Uuid: 'uuid-1', Enabled: true }) });
    expect(stoppedRuns).toEqual(['arn:run-1']);
    expect(data.stops[0]).toMatchObject({ state: 'active', awaiting: null, scheduleName: 'spend-worker' });
    expect(data.stops[0]!.note).toContain('ends at its end time');
    expect(data.events[0]!.endedAt).toBeNull();

    const ticks = checksAfter(data, 7, 0.1);
    for (const tick of ticks.slice(0, 6)) {
      expect(tick.data.stops[0]!.state).toBe('active');
      expect(tick.data.events[0]!.endedAt).toBeNull();
      expect(tick.runs).toEqual([]);
      expect(tick.alerts).toEqual([]);
    }
    // At its end time the check starts the run that ends it.
    expect(ticks[6]!.runs).toMatchObject([{ action: 'expire', subjectId: data.stops[0]!.stopId }]);
  });

  test('a stop that holds a function at zero concurrency keeps it there; only its run is stopped', async () => {
    const zero = stop({
      stopId: 'api.lambda.202612011100.zero-concurrency',
      resourceName: 'api',
      lever: 'zero-concurrency',
      scheduleName: null,
      before: { lever: 'zero-concurrency', functionName: 'shop-staging-api', reservedConcurrency: 40, restored: false }
    });
    const { outcome, data, concurrency, stoppedRuns } = await reconcile({
      stops: [zero],
      operation: 'delete',
      removingFeature: true,
      reservedConcurrency: 0
    });
    expect(outcome).toBeUndefined();
    expect(concurrency()).toBe(0);
    expect(stoppedRuns).toEqual(['arn:run-1']);
    expect(data.stops[0]).toMatchObject({ state: 'active', awaiting: null });
    expect(data.stops[0]!.before).toMatchObject({ restored: false });
  });

  // Cross-feature review 2, P0 2: a Lambda that CloudFormation keeps outlives the stage check and the stop's record,
  // so a stop left in effect would hold it at zero concurrency for good.
  test("the review's case: a stop on a function CloudFormation keeps ends before the delete and restores it", async () => {
    const zero = stop({
      stopId: 'worker.lambda.202612011100.zero-concurrency',
      lever: 'zero-concurrency',
      automatic: false,
      approvedAt: new Date(NOW - HOUR).toISOString(),
      scheduleName: null,
      before: {
        lever: 'zero-concurrency',
        functionName: 'shop-staging-worker',
        reservedConcurrency: 40,
        restored: false
      }
    });
    const retained = {
      Resources: {
        WorkerFunction: { Type: 'AWS::Lambda::Function', DeletionPolicy: 'Retain' },
        WorkerEventSourceMapping0: { Type: 'AWS::Lambda::EventSourceMapping' }
      }
    };
    const { outcome, data, concurrency, stoppedRuns, info } = await reconcile({
      stops: [structuredClone(zero)],
      events: [event({ stopId: zero.stopId })],
      operation: 'delete',
      removingFeature: true,
      reservedConcurrency: 0,
      deployedTemplate: retained
    });
    expect(outcome).toBeUndefined();
    expect(concurrency()).toBe(40);
    expect(stoppedRuns).toEqual(['arn:run-1']);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'feature-off', awaiting: null });
    expect(data.stops[0]!.note).toBe(
      'Ended before a delete because CloudFormation keeps worker when it deletes the stack, and nothing would end the stop after that.'
    );
    expect(info.join(' ')).toContain('restoring what was there');
    // If the delete stops early, a runaway that goes on is a new event.
    expect(data.events[0]!.endedAt).toBe(new Date(NOW).toISOString());

    // The same stop on a function CloudFormation deletes stays in effect, as before.
    const deleted = await reconcile({
      stops: [structuredClone(zero)],
      operation: 'delete',
      removingFeature: true,
      reservedConcurrency: 0,
      deployedTemplate: { Resources: { ...retained.Resources, WorkerFunction: { Type: 'AWS::Lambda::Function' } } }
    });
    expect(deleted.concurrency()).toBe(0);
    expect(deleted.data.stops[0]).toMatchObject({ state: 'active', awaiting: null });
  });

  // Cross-feature review 2, P0 2, the lost process: the delete ended the stop's run, then died in a start hook before
  // CloudFormation had the delete. Its lease is abandoned, so the stage is paused and no run ends the stop.
  test("the review's lost-process case: the paused stage check says the stop stays in effect past its end", async () => {
    const zero = stop({
      stopId: 'worker.lambda.202612011100.zero-concurrency',
      lever: 'zero-concurrency',
      scheduleName: null,
      expiresAt: new Date(NOW + 2 * HOUR).toISOString(),
      before: {
        lever: 'zero-concurrency',
        functionName: 'shop-staging-worker',
        reservedConcurrency: 40,
        restored: false
      }
    });
    const { data, concurrency } = await reconcile({
      stops: [zero],
      operation: 'delete',
      removingFeature: true,
      reservedConcurrency: 0,
      deployedTemplate: { Resources: { WorkerFunction: { Type: 'AWS::Lambda::Function' } } }
    });
    expect(concurrency()).toBe(0);
    const whilePaused = (state: SpendData, at: number) =>
      warnAboutStopsWhilePaused({
        time: new Date(at),
        state: { phase: 'stopped', data: state as unknown as Record<string, unknown> }
      });
    // Said on the first paused tick, before the end time.
    expect(whilePaused(data, NOW + 5 * 60_000)).toBe(
      "Spend protection's stops stay in effect (worker: its reserved concurrency is 0, so every invocation is throttled; it ends at 2026-12-01 14:00 UTC). While Stacktape is paused here, nothing ends them, also after their end time."
    );
    expect(whilePaused(data, NOW + 3 * HOUR)).toContain('it was to end at 2026-12-01 14:00 UTC');
    // A disabled trigger with an end schedule is turned back on by AWS itself: nothing to say.
    const trigger = await reconcile({ stops: [stop()], operation: 'delete', removingFeature: true });
    expect(trigger.data.stops[0]).toMatchObject({ state: 'active', scheduleName: 'spend-worker' });
    expect(whilePaused(trigger.data, NOW + 5 * 60_000)).toBeUndefined();
  });

  test('a disabled trigger CloudFormation keeps is turned back on; a kept function with a deleted trigger is not', async () => {
    const kept = await reconcile({
      stops: [stop()],
      operation: 'delete',
      removingFeature: true,
      deployedTemplate: {
        Resources: {
          WorkerEventSourceMapping0: { Type: 'AWS::Lambda::EventSourceMapping', DeletionPolicy: 'RetainExceptOnCreate' }
        }
      }
    });
    expect(kept.enabled).toEqual(['uuid-1']);
    expect(kept.data.stops[0]).toMatchObject({ state: 'released', endedBy: 'feature-off' });
    const gone = await reconcile({
      stops: [stop()],
      operation: 'delete',
      removingFeature: true,
      deployedTemplate: { Resources: { WorkerFunction: { Type: 'AWS::Lambda::Function', DeletionPolicy: 'Retain' } } }
    });
    expect(gone.enabled).toEqual([]);
    expect(gone.data.stops[0]).toMatchObject({ state: 'active' });
  });

  test('without the deployed template, every stop ends before the delete', () => {
    expect(keptByStackDelete(undefined)('WorkerFunction')).toBe(true);
    expect(keptByStackDelete({ Resources: { WorkerFunction: { DeletionPolicy: 'Delete' } } })('WorkerFunction')).toBe(
      false
    );
  });

  test('a proposal is void and its event closed, so a runaway that goes on is proposed and alerted again', async () => {
    const proposal = stop({
      state: 'proposed',
      runArn: 'arn:run-2',
      awaiting: 'approval',
      startedAt: null,
      expiresAt: new Date(NOW + 2 * HOUR).toISOString(),
      scheduleName: null,
      before: null
    });
    const { data, stoppedRuns } = await reconcile({
      stops: [proposal],
      events: [event()],
      operation: 'delete',
      removingFeature: true
    });
    expect(stoppedRuns).toEqual(['arn:run-2']);
    expect(data.stops[0]).toMatchObject({ state: 'released', endedBy: 'void' });
    expect(data.events[0]!.endedAt).toBe(new Date(NOW).toISOString());

    const [first] = checksAfter(data, 1, 12);
    expect(first!.alerts.map(({ action }) => action).sort()).toEqual(['raise', 'resolve']);
    expect(first!.data.events.filter(({ endedAt }) => !endedAt)).toHaveLength(1);
    expect(first!.data.stops.filter(({ state }) => state === 'proposed')).toHaveLength(1);
    expect(first!.runs).toMatchObject([{ action: 'stop' }]);
  });
});

// P1 1: while sleep still holds a service, an undone cap goes into what sleep brings back, not into the service.
test('a deploy that undoes a cap on a service sleep holds starts no task; its count goes into what sleep saved', async () => {
  const service = { minCapacity: 1, maxCapacity: 1, desiredCount: 0 };
  const cap = stop({
    stopId: 'web.fargate.202612011100.cap-tasks',
    resourceName: 'web',
    meter: 'fargate',
    lever: 'cap-tasks',
    scheduleName: null,
    before: {
      lever: 'cap-tasks',
      resourceId: 'service/shop-staging/web',
      maxCapacity: 12,
      desiredCount: 8,
      serviceArn: 'arn:web',
      clusterArn: 'arn:cluster',
      cappedAt: 1,
      restored: { maxCapacity: false, desiredCount: false }
    }
  });
  const { outcome, data, sleep } = await reconcile({
    stops: [cap],
    operation: 'deploy',
    service,
    sleep: {
      phase: 'asleep',
      before: {
        services: [{ resourceName: 'web', cluster: 'shop-staging', service: 'arn:web', desiredCount: 1 }],
        clusters: [],
        instances: [],
        groups: []
      }
    }
  });
  expect(outcome).toBeUndefined();
  expect(service).toEqual({ minCapacity: 1, maxCapacity: 12, desiredCount: 0 });
  expect(sleep()?.before).toMatchObject({ services: [{ service: 'arn:web', desiredCount: 8 }] });
  expect(data.stops[0]).toMatchObject({ state: 'released' });
});
