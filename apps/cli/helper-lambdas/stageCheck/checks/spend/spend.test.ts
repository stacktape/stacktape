import { describe, expect, test } from 'bun:test';
import { type ReportAlarmEventParams, reportAlarmEventInputSchema } from '@stacktape/console-api/aws-identity';
import { emptySpendData, type SpendData, type SpendProtectionSettings } from '../../../spendStop/contract';
import { createMemoryRecordStore } from '../../../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../../../stage-runtime/stage-settings';
import { emptyStageState, type StageStateRecord, updateFeatureState } from '../../../stage-runtime/stage-state';
import { runTick } from '../../dispatch';
import type { PausedCheckContext, StageCheck, StageCheckContext, StagePause } from '../../types';
import {
  batchMetricQueries,
  buildSpendAlertReport,
  createSpendCheckDependencies,
  runSpendCheck,
  spendCheck,
  type SpendCheckDependencies
} from './spend';
import { testPrices } from './spend.fixture';

const NOW = Date.parse('2026-12-01T12:07:00Z');
const WINDOW = 300_000;

const spend: SpendProtectionSettings = {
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
      triggers: [{ mappingLogicalId: 'WorkerMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }],
      otherIngress: [],
      publicIngress: false
    }
  ],
  discover: ['nat-data'],
  prices: testPrices,
  scheduleGroupName: 'shop-staging-spend'
};
const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [{ type: 'console-channel', properties: { channelName: 'ops' } }],
  features: { 'spend-stop': spend as unknown as Record<string, unknown> }
});

/**
 * AWS for a stack whose worker uses `busySecondsPerWindow` of 1 GiB compute in each recent window, after 7 days of
 * quiet history at 3 seconds a window.
 */
const fakeDependencies = ({
  busySecondsPerWindow,
  failMetricReads = false,
  failAlerts = false
}: {
  busySecondsPerWindow: number;
  failMetricReads?: boolean;
  failAlerts?: boolean;
}) => {
  const metricCalls: { queries: number; start: number; end: number }[] = [];
  const put: Parameters<SpendCheckDependencies['putMetrics']>[0][] = [];
  const alerts: ReportAlarmEventParams[] = [];
  const dependencies: SpendCheckDependencies = {
    listStackResources: async () => ({
      WorkerFunction: { physicalId: 'shop-staging-worker', type: 'AWS::Lambda::Function' },
      WorkerMapping0: { physicalId: 'uuid-worker', type: 'AWS::Lambda::EventSourceMapping' },
      JobsQueue: { physicalId: 'https://sqs.eu-west-1.amazonaws.com/1/jobs', type: 'AWS::SQS::Queue' },
      NatGateway0: { physicalId: 'nat-1', type: 'AWS::EC2::NatGateway' }
    }),
    getMetricData: async ({ queries, start, end }) => {
      metricCalls.push({ queries: queries.length, start, end });
      if (failMetricReads) throw Object.assign(new Error('throttled'), { name: 'ThrottlingException' });
      const recent = end - start <= 6 * WINDOW;
      return queries.map((query) => {
        const series = new Map<number, number>();
        if (query.metricName !== 'Duration' && query.metricName !== 'Invocations') return series;
        for (let at = start; at < end; at += WINDOW) {
          const seconds = recent ? busySecondsPerWindow : 3;
          series.set(at, query.metricName === 'Duration' ? seconds * 1000 : seconds * 10);
        }
        return series;
      });
    },
    leverClients: {
      lambda: { send: async () => ({}) },
      autoScaling: { send: async () => ({}) },
      sqs: { send: async () => ({}) }
    },
    putMetrics: async (metrics) => {
      put.push(metrics);
    },
    sendAlert: async (alert) => {
      if (failAlerts) throw Object.assign(new Error('unreachable'), { name: 'TimeoutError' });
      alerts.push(buildSpendAlertReport({ alert, settings, time: new Date(NOW).toISOString() }));
    }
  };
  return { dependencies, metricCalls, put, alerts };
};

const stateWith = (data: SpendData) =>
  createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation: 2,
      settingsRevision: settings.revision,
      features: { 'spend-stop': { phase: 'watching', data } }
    } satisfies StageStateRecord),
    runtime: true
  });

/** One tick of the spend check. `paused`: nothing may act in the stage, so the check gets no `startRun`. */
const tick = async ({
  busySecondsPerWindow,
  data = emptySpendData(),
  failMetricReads = false,
  failAlerts = false,
  paused
}: {
  busySecondsPerWindow: number;
  data?: SpendData;
  failMetricReads?: boolean;
  failAlerts?: boolean;
  paused?: StagePause;
}) => {
  const state = stateWith(data);
  const { dependencies, metricCalls, put, alerts } = fakeDependencies({
    busySecondsPerWindow,
    failMetricReads,
    failAlerts
  });
  const runs: { runId: string; action: string; subjectId?: string }[] = [];
  const context = {
    time: new Date(NOW),
    generation: 2,
    settings,
    featureSettings: spend as unknown as Record<string, unknown>,
    state: JSON.parse(state.get()!).features['spend-stop'],
    signal: new AbortController().signal,
    deadline: NOW + 10_000,
    clientConfig: { region: 'eu-west-1', maxAttempts: 1, requestHandler: { requestTimeout: 1, connectionTimeout: 1 } },
    startRun: async (run) => {
      runs.push(run);
      return 'accepted' as const;
    },
    updateState: async (update) => {
      await updateFeatureState({ store: state.store, feature: 'spend-stop', update, expectedGeneration: 2 });
    },
    log: () => {}
  } satisfies StageCheckContext;
  const { startRun: _startRun, ...withoutRuns } = context;
  const warning = await runSpendCheck(
    paused ? ({ ...withoutRuns, pause: paused } satisfies PausedCheckContext) : context,
    dependencies
  );
  const stored = state.json<StageStateRecord>().features['spend-stop']!;
  return { data: stored.data as unknown as SpendData, phase: stored.phase, metricCalls, put, alerts, runs, warning };
};

/** Watched for two days already: outside the grace period of a resource the check has just seen. */
const watchedForTwoDays = () => {
  const watched = emptySpendData();
  watched.firstSeen['worker:lambda'] = new Date(NOW - 48 * 3_600_000).toISOString();
  return watched;
};

describe('the spend check', () => {
  test('reads complete windows only, back-fills the last six, and reads the normal once', async () => {
    const { metricCalls, data } = await tick({ busySecondsPerWindow: 3 });
    const recent = metricCalls[0]!;
    // 12:07 minus three minutes to settle: the last complete window ends at 12:00.
    expect(new Date(recent.end).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect((recent.end - recent.start) / WINDOW).toBe(6);
    // Two function metrics and two NAT metrics, in one request.
    expect(recent.queries).toBe(4);
    expect(metricCalls[1]!.end - metricCalls[1]!.start).toBe(7 * 24 * 3_600_000);
    // History counts from the check's first sight of the resource, not from the oldest data under its name (P1-3).
    expect(data.baselines['worker:lambda']).toMatchObject({ historyHours: 0 });
    // A second tick within the hour does not read the history again.
    expect((await tick({ busySecondsPerWindow: 3, data })).metricCalls).toHaveLength(1);
  });

  test('a runaway: one alert through the alarm path, a stop run, and the spend metric for the stack and the resource', async () => {
    // Watched for two days already: outside the grace period of a resource the check has just seen.
    const watched = emptySpendData();
    watched.firstSeen['worker:lambda'] = new Date(NOW - 48 * 3_600_000).toISOString();
    const { alerts, runs, put, data } = await tick({ busySecondsPerWindow: 6000, data: watched });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      sourceEventId: `stacktape:eu-west-1:shop-staging:spend-stop:${data.events[0]!.eventId}:alarm`,
      type: 'ALARM_TRIGGERED',
      alarmName: 'Spend protection: worker',
      project: 'shop',
      stage: 'staging',
      channels: [{ name: 'ops', type: 'console-channel', properties: {} }]
    });
    expect(alerts[0]!.details.description).toContain(
      'Spend protection will disable its only trigger, a queue of this stack'
    );
    expect(data.events[0]!.alertedAt).toBe(new Date(NOW).toISOString());
    // The facts the Console presents, and a payload the Console's schema takes.
    expect(reportAlarmEventInputSchema.parse(alerts[0]).details?.spendAlert).toMatchObject({
      kind: 'raise',
      resourceName: 'worker',
      meter: 'lambda',
      usdPerHour: 1.344,
      stop: {
        stopId: data.stops[0]!.stopId,
        lever: 'disable-trigger',
        automatic: true,
        undoCommand: `stacktape spend undo ${data.stops[0]!.stopId} --stage staging`
      }
    });
    expect(runs).toEqual([expect.objectContaining({ action: 'stop', subjectId: data.stops[0]!.stopId })]);
    expect(put[0]!.map(({ dimensions }) => dimensions.map(({ Value }) => Value).join('/'))).toEqual([
      'shop-staging',
      'shop-staging/worker'
    ]);
    // 6,000 GB-seconds and 60,000 requests a window (20 invocations running all the time): about $1.34 an hour.
    expect(put[0]![1]!.value).toBeCloseTo((6000 * 0.0000166667 + 60_000 * 0.0000002) * 12, 4);
    // The next tick sends nothing new.
    expect((await tick({ busySecondsPerWindow: 6000, data })).alerts).toHaveLength(0);
  });

  // P1-4, P0-5: a failed read is not zero spending, and does not keep stops from being followed.
  test('a failed metric read ends no event, and an expired stop still gets its run', async () => {
    const watched = emptySpendData();
    watched.firstSeen['worker:lambda'] = new Date(NOW - 48 * 3_600_000).toISOString();
    const opened = await tick({ busySecondsPerWindow: 6000, data: watched });
    const stop = opened.data.stops[0]!;
    Object.assign(stop, {
      state: 'active',
      startedAt: new Date(NOW - 3 * 3_600_000).toISOString(),
      expiresAt: new Date(NOW - 20 * 60_000).toISOString(),
      before: {
        lever: 'disable-trigger',
        mappings: [{ uuid: 'uuid-worker', logicalId: 'WorkerMapping0', state: 'Enabled', restored: false }]
      }
    });
    const { data, runs } = await tick({ busySecondsPerWindow: 0, data: opened.data, failMetricReads: true });
    expect(data.events[0]!.endedAt).toBeNull();
    expect(runs).toEqual([expect.objectContaining({ action: 'expire', subjectId: stop.stopId })]);
  });

  // P1-7: an alert that could not be delivered is tried again on the next tick.
  test('an undelivered alert stays pending and goes out on the next tick', async () => {
    const watched = emptySpendData();
    watched.firstSeen['worker:lambda'] = new Date(NOW - 48 * 3_600_000).toISOString();
    const failed = await tick({ busySecondsPerWindow: 6000, data: watched, failAlerts: true });
    expect(failed.data.events[0]!.alertedAt).toBeNull();
    const retried = await tick({ busySecondsPerWindow: 6000, data: failed.data, failMetricReads: true });
    expect(retried.alerts).toHaveLength(1);
    expect(retried.data.events[0]!.alertedAt).toBe(new Date(NOW).toISOString());
  });

  test('splits large reads within the quotas of one GetMetricData call', () => {
    const queries = Array.from({ length: 1200 }, () => ({
      namespace: 'AWS/Lambda',
      metricName: 'Duration',
      dimensions: [],
      stat: 'Sum' as const
    }));
    expect(batchMetricQueries(queries, 0, 6 * WINDOW).map(({ queries: batch }) => batch.length)).toEqual([
      500, 500, 200
    ]);
    // Seven days of five-minute windows: 2,016 data points per metric, at most 50 metrics per call.
    expect(
      batchMetricQueries(queries.slice(0, 120), 0, 7 * 24 * 12 * WINDOW).map(({ queries: batch }) => batch.length)
    ).toEqual([50, 50, 20]);
  });
});

describe('the spend check while the stage is paused', () => {
  const pause: StagePause = {
    message: 'The last deploy of this stage did not finish.',
    recovery: 'stacktape deploy --stage staging --region eu-west-1'
  };

  test('a runaway is alerted, with why nothing stops it; the next tick after the pause proposes the stop', async () => {
    const paused = await tick({ busySecondsPerWindow: 6000, data: watchedForTwoDays(), paused: pause });
    expect(paused.alerts).toHaveLength(1);
    expect(paused.runs).toEqual([]);
    expect(paused.data.stops).toEqual([]);
    expect(paused.data.events[0]!.noStopReason).toBe(
      'nothing acts in this stage until someone runs `stacktape deploy --stage staging --region eu-west-1`'
    );
    expect(paused.alerts[0]!.details.description).toContain(
      'Spend protection does not stop it: nothing acts in this stage until someone runs `stacktape deploy --stage staging --region eu-west-1`.'
    );
    expect(paused.warning).toBeUndefined();
    // The deploy ended the pause: the same runaway gets its stop, and no second alert.
    const after = await tick({ busySecondsPerWindow: 6000, data: paused.data });
    expect(after.alerts).toEqual([]);
    expect(after.runs).toEqual([expect.objectContaining({ action: 'stop', subjectId: after.data.stops[0]!.stopId })]);
  });

  test('a stop past its end time gets no run, and the check says the stop stays in effect', async () => {
    const opened = await tick({ busySecondsPerWindow: 6000, data: watchedForTwoDays() });
    Object.assign(opened.data.stops[0]!, {
      state: 'active',
      awaiting: null,
      startedAt: new Date(NOW - 3 * 3_600_000).toISOString(),
      expiresAt: new Date(NOW - 20 * 60_000).toISOString(),
      before: {
        lever: 'zero-concurrency',
        functionName: 'shop-staging-worker',
        reservedConcurrency: 40,
        restored: false
      }
    });
    const { runs, warning } = await tick({ busySecondsPerWindow: 0, data: opened.data, paused: pause });
    expect(runs).toEqual([]);
    expect(warning).toContain('While Stacktape is paused here, nothing ends them, also after their end time.');
  });

  test('under the lock of a killed deploy, a tick sends the spend alert and starts no run', async () => {
    const state = stateWith(watchedForTwoDays());
    const fake = fakeDependencies({ busySecondsPerWindow: 6000 });
    // The real check, with AWS faked; its alert goes out through the tick's own alert path.
    const withFakeAws = (context: Omit<StageCheckContext, 'startRun'>): SpendCheckDependencies => ({
      ...createSpendCheckDependencies(context),
      listStackResources: fake.dependencies.listStackResources,
      getMetricData: fake.dependencies.getMetricData,
      putMetrics: fake.dependencies.putMetrics
    });
    const check: StageCheck = {
      ...spendCheck,
      run: async (context) => {
        await runSpendCheck(context, withFakeAws(context));
      },
      whilePaused: (context) => runSpendCheck(context, withFakeAws(context))
    };
    const started: unknown[] = [];
    const reported: ReportAlarmEventParams[] = [];
    const result = await runTick({
      event: {
        stacktapeStageCheck: {
          stackId: 'stack-1',
          settingsRevision: settings.revision,
          time: new Date(NOW - 3000).toISOString()
        }
      },
      environment: { stackId: 'stack-1', settingsRevision: settings.revision, region: 'eu-west-1' },
      checks: [check],
      dependencies: {
        readSettings: async (revision) => (revision === settings.revision ? settings : undefined),
        stateStore: state.store,
        readLease: async () => ({
          holder: {
            invocationId: 'deploy-1',
            operation: 'deploy',
            renewedAtMs: NOW - 10 * 60_000,
            heldBy: 'jane@laptop',
            tenureId: 'tenure-of-the-killed-deploy'
          },
          ended: true
        }),
        startRun: async (run) => {
          started.push(run);
          return 'accepted';
        },
        listFailedRuns: async () => [],
        reportAlert: async (alert) => {
          reported.push(alert);
        },
        now: () => NOW,
        log: () => {}
      }
    });
    expect(result).toMatchObject({ status: 'ran', paused: 'operation-abandoned', runsStarted: [] });
    expect(started).toEqual([]);
    expect(reported.map(({ alarmName }) => alarmName)).toContain('Spend protection: worker');
    // The pause itself is reported too, and says that spend alerts still go out.
    const pauseReport = reported.find(({ alarmName }) => alarmName !== 'Spend protection: worker');
    expect(pauseReport?.details.description).toContain('Spend alerts still go out meanwhile.');
    const data = state.json<StageStateRecord>().features['spend-stop']!.data as unknown as SpendData;
    expect(data.stops).toEqual([]);
    expect(data.events[0]!.alertedAt).toBe(new Date(NOW).toISOString());
  });
});
