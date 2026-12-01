import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  readSpendData,
  SPEND_FEATURE,
  type SpendData,
  type SpendProtectionSettings
} from '../../../spendStop/contract';
import {
  createLeverClients,
  type LeverClients,
  messagesWaiting,
  type PhysicalIds,
  stopStatus
} from '../../../spendStop/levers';
import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import type { StageCheck, StageCheckContext } from '../../types';
import {
  BASELINE_DAYS,
  BASELINE_MAX_AGE_MINUTES,
  computeBaseline,
  decideSpend,
  eventIntervals,
  type LiveStop,
  markAlerted,
  type SpendAlert,
  type SpendDecision,
  type SubjectRates
} from './decide';
import { hourlyRate, type MetricQuery, type WatchedSubject, watchedSubjects, WINDOW_SECONDS } from './meters';

/**
 * The `spend` check: every five minutes it estimates what each metered resource of the stack spends an hour, compares
 * it with the resource's own normal, raises an alert for one that spends far above it, and asks the `spend-stop`
 * workflow to stop a cause that can be stopped without losing work. It never changes a resource itself.
 *
 * What it costs: CloudWatch bills each metric a `GetMetricData` call requests, not each data point. Each tick reads the
 * last six windows of every metric in one batched request, which also picks up data that arrived late; the normal is
 * read once an hour. It writes one metric for the stack, plus one for each resource that is over its alert level, and
 * creates no alarm.
 */

const WINDOW_MS = WINDOW_SECONDS * 1000;
/** A window is complete this long after it ended. Lambda reports an invocation when it completes. */
export const SETTLE_MS = 3 * 60_000;
/** Each tick reads this many complete windows: the two it decides on and four more for late data. */
export const READ_WINDOWS = 6;
const MAX_QUERIES_PER_CALL = 500;
const MAX_DATAPOINTS_PER_CALL = 100_800;

export const COST_METRIC_NAMESPACE = 'Stacktape/Cost';
export const SPEND_METRIC_NAME = 'EstimatedSpendUsdPerHour';

/** Values of one query by window start (epoch milliseconds). */
type Series = Map<number, number>;

export type SpendCheckDependencies = {
  listStackResources: (stackName: string) => Promise<PhysicalIds>;
  /** One series per query, in the same order. */
  getMetricData: (input: { queries: MetricQuery[]; start: number; end: number }) => Promise<Series[]>;
  leverClients: Pick<LeverClients, 'lambda' | 'autoScaling' | 'sqs'>;
  putMetrics: (
    metrics: { dimensions: { Name: string; Value: string }[]; value: number; at: number }[]
  ) => Promise<void>;
  sendAlert: (alert: SpendAlert, settings: StageCheckContext['settings']) => Promise<void>;
};

export const runSpendCheck = async (context: StageCheckContext, dependencies: SpendCheckDependencies) => {
  const { time, settings, featureSettings, state, startRun, updateState, log } = context;
  const spendSettings = featureSettings as SpendProtectionSettings;
  if (!spendSettings.alarm) return;
  const stored = readSpendData(state?.data);
  if (!stored) {
    log('the spend data in the state record is from a newer version; nothing is decided');
    return;
  }
  const now = time.getTime();
  const physicalIds = await dependencies.listStackResources(settings.stack.name);
  const watched = watchedSubjects({
    subjects: spendSettings.subjects,
    discover: spendSettings.discover,
    physicalIds,
    prices: spendSettings.prices
  });

  const end = Math.floor((now - SETTLE_MS) / WINDOW_MS) * WINDOW_MS;
  const start = end - READ_WINDOWS * WINDOW_MS;
  const rates = await readRates({ watched, start, end, dependencies });

  const stale = watched.filter(({ key }) => {
    const baseline = stored.baselines[key];
    return !baseline || now - Date.parse(baseline.computedAt) > BASELINE_MAX_AGE_MINUTES * 60_000;
  });
  const baselineUpdates = await readBaselines({ subjects: stale, data: stored, end, now, dependencies });

  const operationInFlight = Boolean(state?.operation);
  const liveStops: Record<string, LiveStop> = {};
  if (!operationInFlight) {
    for (const stop of stored.stops) {
      if (stop.state !== 'active' || !stop.before) continue;
      const status = await stopStatus(stop.before, dependencies.leverClients as LeverClients);
      const subject = spendSettings.subjects.find(
        ({ resourceName, meter }) => resourceName === stop.resourceName && meter === stop.meter
      );
      const waiting =
        status === 'in-effect' && stop.lever === 'disable-trigger' && subject?.meter === 'lambda'
          ? await messagesWaiting({ subject, physicalIds, clients: dependencies.leverClients }).catch(() => null)
          : null;
      liveStops[stop.stopId] = { status, messagesWaiting: waiting };
    }
  }

  let decision: SpendDecision | undefined;
  await updateState((current) => {
    const data = readSpendData(current?.data);
    if (!data) return undefined;
    decision = decideSpend({
      now,
      settings: spendSettings,
      positivelyNonProduction: settings.stageType.positivelyNonProduction,
      stageName: settings.stack.stage,
      data,
      rates,
      baselineUpdates,
      liveStops,
      operationInFlight: Boolean(current?.operation)
    });
    return withSpendData(current, decision.data);
  });
  if (!decision) return;

  const sent: SpendAlert[] = [];
  for (const alert of decision.alerts) {
    try {
      await dependencies.sendAlert(alert, settings);
      sent.push(alert);
    } catch (error) {
      log('a spend alert could not be sent; the next tick tries again', {
        eventId: alert.eventId,
        error: (error as { name?: string }).name ?? 'Error'
      });
    }
  }
  if (sent.length) {
    const at = new Date(now).toISOString();
    await updateState((current) => {
      const data = readSpendData(current?.data);
      return data && withSpendData(current, markAlerted(data, sent, at));
    });
  }

  for (const run of decision.runs) {
    const outcome = await startRun(run);
    log('spend run', { runId: run.runId, action: run.action, outcome });
  }

  const { stackUsdPerHour, overThreshold } = decision.metrics;
  if (stackUsdPerHour !== null) {
    const stackDimension = { Name: 'Stack', Value: settings.stack.name };
    await dependencies.putMetrics([
      { dimensions: [stackDimension], value: stackUsdPerHour, at: end - WINDOW_MS },
      ...overThreshold.map(({ resourceName, usdPerHour }) => ({
        dimensions: [stackDimension, { Name: 'Resource', Value: resourceName }],
        value: usdPerHour,
        at: end - WINDOW_MS
      }))
    ]);
  }
  log('spend checked', {
    subjects: watched.length,
    metrics: watched.reduce((total, { queries }) => total + queries.length, 0),
    baselinesRead: stale.length,
    alerts: sent.length,
    runs: decision.runs.length,
    stackUsdPerHour: stackUsdPerHour ?? -1
  });
};

const withSpendData = (current: Parameters<Parameters<StageCheckContext['updateState']>[0]>[0], data: SpendData) => ({
  ...current,
  phase: data.stops.some(({ state }) => state === 'active') ? 'stopped' : 'watching',
  data: data as unknown as Record<string, unknown>
});

/** The complete windows of every watched subject, with 0 for a window without data. */
const readRates = async ({
  watched,
  start,
  end,
  dependencies
}: {
  watched: WatchedSubject[];
  start: number;
  end: number;
  dependencies: SpendCheckDependencies;
}): Promise<SubjectRates[]> => {
  const queries = watched.flatMap(({ queries: subjectQueries }) => subjectQueries);
  const series = await dependencies.getMetricData({ queries, start, end });
  let offset = 0;
  return watched.flatMap(({ key, resourceName, meter, queries: subjectQueries, windowUsd }) => {
    const own = series.slice(offset, (offset += subjectQueries.length));
    const rates = [];
    for (let windowStart = start; windowStart < end; windowStart += WINDOW_MS) {
      const usd = windowUsd(own.map((values) => values.get(windowStart) ?? 0));
      if (usd === null) return [];
      rates.push({ start: windowStart, usdPerHour: hourlyRate(usd) });
    }
    return [{ key, resourceName, meter, rates }];
  });
};

/** The normal of each subject from the last 7 days, read about once an hour. */
const readBaselines = async ({
  subjects,
  data,
  end,
  now,
  dependencies
}: {
  subjects: WatchedSubject[];
  data: SpendData;
  end: number;
  now: number;
  dependencies: SpendCheckDependencies;
}) => {
  if (!subjects.length) return {};
  const start = end - BASELINE_DAYS * 24 * 3_600_000;
  const queries = subjects.flatMap(({ queries: subjectQueries }) => subjectQueries);
  const series = await dependencies.getMetricData({ queries, start, end });
  const updates: Record<string, ReturnType<typeof computeBaseline>> = {};
  let offset = 0;
  for (const { key, queries: subjectQueries, windowUsd } of subjects) {
    const own = series.slice(offset, (offset += subjectQueries.length));
    const starts = [...new Set(own.flatMap((values) => [...values.keys()]))].sort((a, b) => a - b);
    const rates = [];
    for (const windowStart of starts) {
      const usd = windowUsd(own.map((values) => values.get(windowStart) ?? 0));
      if (usd !== null) rates.push({ start: windowStart, usdPerHour: hourlyRate(usd) });
    }
    const firstSeen = data.firstSeen[key];
    updates[key] = computeBaseline({
      rates,
      earliestDataAt: starts[0] ?? null,
      firstSeenAt: firstSeen ? Date.parse(firstSeen) : null,
      excluded: eventIntervals(data, key, now),
      now: end
    });
  }
  return updates;
};

/** Splits the queries so that each call stays within GetMetricData's quotas, and follows `NextToken`. */
export const batchMetricQueries = (queries: MetricQuery[], start: number, end: number) => {
  const windows = Math.max(1, Math.ceil((end - start) / WINDOW_MS));
  const perCall = Math.max(1, Math.min(MAX_QUERIES_PER_CALL, Math.floor(MAX_DATAPOINTS_PER_CALL / windows)));
  const batches: { queries: MetricQuery[]; indexes: number[]; usEast1: boolean }[] = [];
  for (const usEast1 of [false, true]) {
    const indexed = queries
      .map((query, index) => ({ query, index }))
      .filter(({ query }) => Boolean(query.usEast1) === usEast1);
    for (let from = 0; from < indexed.length; from += perCall) {
      const slice = indexed.slice(from, from + perCall);
      batches.push({ queries: slice.map(({ query }) => query), indexes: slice.map(({ index }) => index), usEast1 });
    }
  }
  return batches;
};

export const createSpendCheckDependencies = (context: StageCheckContext): SpendCheckDependencies => {
  const { clientConfig, signal, settings } = context;
  const cloudWatch = new CloudWatchClient(clientConfig);
  const cloudWatchUsEast1 = new CloudWatchClient({ ...clientConfig, region: 'us-east-1' });
  const cloudFormation = new CloudFormationClient(clientConfig);
  const leverClients = createLeverClients(clientConfig);
  const options = { abortSignal: signal };
  return {
    leverClients,
    listStackResources: async (stackName) => {
      const physicalIds: PhysicalIds = {};
      let NextToken: string | undefined;
      do {
        const page = await cloudFormation.send(
          new ListStackResourcesCommand({ StackName: stackName, NextToken }),
          options
        );
        for (const {
          LogicalResourceId,
          PhysicalResourceId,
          ResourceType,
          ResourceStatus
        } of page.StackResourceSummaries ?? []) {
          if (!LogicalResourceId || !PhysicalResourceId || ResourceStatus?.startsWith('DELETE')) continue;
          physicalIds[LogicalResourceId] = { physicalId: PhysicalResourceId, type: ResourceType ?? '' };
        }
        NextToken = page.NextToken;
      } while (NextToken);
      return physicalIds;
    },
    getMetricData: async ({ queries, start, end }) => {
      const series: Series[] = queries.map(() => new Map());
      for (const batch of batchMetricQueries(queries, start, end)) {
        let NextToken: string | undefined;
        do {
          const page = await (batch.usEast1 ? cloudWatchUsEast1 : cloudWatch).send(
            new GetMetricDataCommand({
              StartTime: new Date(start),
              EndTime: new Date(end),
              NextToken,
              MetricDataQueries: batch.queries.map((query, index) => ({
                Id: `m${index}`,
                ReturnData: true,
                MetricStat: {
                  Metric: { Namespace: query.namespace, MetricName: query.metricName, Dimensions: query.dimensions },
                  Period: WINDOW_SECONDS,
                  Stat: query.stat
                }
              }))
            }),
            options
          );
          for (const result of page.MetricDataResults ?? []) {
            const index = batch.indexes[Number(result.Id?.slice(1))];
            if (index === undefined) continue;
            (result.Timestamps ?? []).forEach((timestamp, position) => {
              series[index]!.set(new Date(timestamp).getTime(), result.Values?.[position] ?? 0);
            });
          }
          NextToken = page.NextToken;
        } while (NextToken);
      }
      return series;
    },
    putMetrics: async (metrics) => {
      if (!metrics.length) return;
      await cloudWatch.send(
        new PutMetricDataCommand({
          Namespace: COST_METRIC_NAMESPACE,
          MetricData: metrics.map(({ dimensions, value, at }) => ({
            MetricName: SPEND_METRIC_NAME,
            Dimensions: dimensions,
            Value: value,
            Unit: 'None',
            Timestamp: new Date(at)
          }))
        }),
        options
      );
    },
    // A stack that is not connected to the Console has no one to tell: the alert stays in the state record and the log.
    sendAlert: async (alert) => {
      await context.reportAlert?.(buildSpendAlertReport({ alert, settings, time: context.time.toISOString() }));
    }
  };
};

/**
 * The alert as the Console takes it, like the foundation's failure alerts: one per spend event, raised when it starts
 * and resolved when the spending is back under the level. Its source event ID is its identity, so a repeated tick
 * reports nothing twice.
 */
export const buildSpendAlertReport = ({
  alert,
  settings,
  time
}: {
  alert: SpendAlert;
  settings: StageCheckContext['settings'];
  time: string;
}): ReportAlarmEventParams => {
  const raised = alert.action === 'raise';
  const { name: stackName, projectName, stage, region } = settings.stack;
  return {
    sourceEventId: `stacktape:${region}:${stackName}:${SPEND_FEATURE}:${alert.eventId}:${raised ? 'alarm' : 'ok'}`,
    type: raised ? 'ALARM_TRIGGERED' : 'ALARM_RESOLVED',
    alarmName: alert.title,
    sourceConfigName: alert.title,
    // Not a CloudWatch alarm, so none of the config's trigger types fits.
    triggerType: 'stacktape-spend-protection',
    project: projectName,
    stage,
    region,
    title: raised ? `Alarm "${alert.title}" triggered` : `Alarm "${alert.title}" resolved`,
    channels: settings.alertChannels.map((channel) =>
      channel.type === 'console-channel'
        ? { name: channel.properties.channelName, type: 'console-channel' as const, properties: {} }
        : {
            name: `#${String(channel.properties.channel ?? '').replace(/^#/u, '')}`,
            type: 'slack_app' as const,
            properties: channel.properties
          }
    ),
    details: {
      description: alert.message,
      time,
      state: raised ? 'ALARM' : 'OK',
      alarmArn: `${stackName}-stacktape-spend-protection`,
      stackName,
      affectedResource: { displayName: alert.title.replace('Spend protection: ', ''), link: '' },
      measuringUnit: 'USD an hour',
      statFunction: '',
      alarmLink: ''
    }
  };
};

export const spendCheck: StageCheck = {
  feature: SPEND_FEATURE,
  name: 'spend',
  run: (context) => runSpendCheck(context, createSpendCheckDependencies(context))
};
