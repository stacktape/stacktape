import { describe, expect, test } from 'bun:test';
import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import { emptySpendData, type SpendData, type SpendProtectionSettings } from '../../../spendStop/contract';
import { createMemoryRecordStore } from '../../../stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '../../../stage-runtime/stage-settings';
import { emptyStageState, type StageStateRecord, updateFeatureState } from '../../../stage-runtime/stage-state';
import type { StageCheckContext } from '../../types';
import { batchMetricQueries, buildSpendAlertReport, runSpendCheck, type SpendCheckDependencies } from './spend';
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
      triggers: [{ mappingLogicalId: 'WorkerMapping0', source: 'sqs', sourceLogicalId: 'JobsQueue' }]
    }
  ],
  discover: ['nat-data'],
  prices: testPrices
};
const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [{ type: 'console-channel', properties: { channelName: 'ops' } }],
  features: { 'spend-stop': spend as unknown as Record<string, unknown> }
});

/**
 * One tick with the worker at `busySecondsPerWindow` of 1 GiB compute in each recent window, and 7 days of quiet
 * history at 3 seconds a window.
 */
const tick = async ({
  busySecondsPerWindow,
  data = emptySpendData()
}: {
  busySecondsPerWindow: number;
  data?: SpendData;
}) => {
  const state = createMemoryRecordStore({
    body: JSON.stringify({
      ...emptyStageState(),
      generation: 2,
      features: { 'spend-stop': { phase: 'watching', data } }
    } satisfies StageStateRecord),
    runtime: true
  });
  const metricCalls: { queries: number; start: number; end: number }[] = [];
  const put: Parameters<SpendCheckDependencies['putMetrics']>[0][] = [];
  const alerts: ReportAlarmEventParams[] = [];
  const runs: { runId: string; action: string; subjectId?: string }[] = [];
  const dependencies: SpendCheckDependencies = {
    listStackResources: async () => ({
      WorkerFunction: { physicalId: 'shop-staging-worker', type: 'AWS::Lambda::Function' },
      NatGateway0: { physicalId: 'nat-1', type: 'AWS::EC2::NatGateway' }
    }),
    getMetricData: async ({ queries, start, end }) => {
      metricCalls.push({ queries: queries.length, start, end });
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
      alerts.push(buildSpendAlertReport({ alert, settings, time: new Date(NOW).toISOString() }));
    }
  };
  const context = {
    time: new Date(NOW),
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
  await runSpendCheck(context, dependencies);
  const stored = state.json<StageStateRecord>().features['spend-stop']!;
  return { data: stored.data as unknown as SpendData, phase: stored.phase, metricCalls, put, alerts, runs };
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
    expect(data.baselines['worker:lambda']).toMatchObject({ historyHours: 7 * 24 });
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
    expect(alerts[0]!.details.description).toContain('Spend protection will disable its queue and stream triggers');
    expect(data.events[0]!.alertedAt).toBe(new Date(NOW).toISOString());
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
