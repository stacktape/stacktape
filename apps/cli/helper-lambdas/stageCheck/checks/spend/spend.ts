import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  readSpendData,
  SPEND_FEATURE,
  type SpendBaseline,
  type SpendData,
  type SpendLever,
  type SpendProtectionSettings
} from '../../../spendStop/contract';
import {
  createLeverClients,
  type LeverClients,
  messagesWaiting,
  ownQueueUrl,
  type PhysicalIds,
  stopStatus
} from '../../../spendStop/levers';
import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import type { PausedCheckContext, StageCheck, StageCheckContext } from '../../types';
import {
  BASELINE_DAYS,
  BASELINE_MAX_AGE_MINUTES,
  computeBaseline,
  decideSpend,
  eventIntervals,
  leverFor,
  type LiveStop,
  markAlerted,
  type SpendAlert,
  type SpendDecision,
  type SubjectRates,
  timeOfDay
} from './decide';
import {
  hourlyRate,
  leverTargets,
  type MetricQuery,
  subjectIdentity,
  type WatchedSubject,
  watchedSubjects,
  WINDOW_SECONDS
} from './meters';

/**
 * The `spend` check: every five minutes it estimates what each metered resource of the stack spends an hour, compares
 * it with the resource's own normal, raises an alert for one that spends far above it, and asks the `spend-stop`
 * workflow to stop a cause that can be stopped without losing work. It never changes a resource itself.
 *
 * While the stage is paused (a deploy that was killed left its lock), it goes on alerting: reading metrics and sending
 * an alert need no run. It proposes no stop and starts no run then, and says which stops stay in effect.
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

/** Values of one query by window start (epoch milliseconds). `null` when the read did not complete. */
type Series = Map<number, number> | null;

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

/**
 * One tick of the check. In its paused form (`PausedCheckContext`) it returns what the pause is about to cost: the
 * stops that stay in effect.
 */
export const runSpendCheck = async (
  context: StageCheckContext | PausedCheckContext,
  dependencies: SpendCheckDependencies
): Promise<string | undefined> => {
  const { time, settings, featureSettings, state, updateState, log } = context;
  const pause = 'pause' in context ? context.pause : undefined;
  const spendSettings = featureSettings as SpendProtectionSettings;
  if (!spendSettings.alarm) return undefined;
  const stored = readSpendData(state?.data);
  if (!stored) {
    log('the spend data in the state record is from a newer version; nothing is decided');
    return undefined;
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
  // A failed read leaves every subject unknown for this tick: no event ends on it, and stops are still followed and
  // ended below.
  const rates = await readRates({ watched, start, end, dependencies }).catch((error) => {
    log('the spend metrics could not be read; this tick decides nothing about spending', { error: errorName(error) });
    return [] as SubjectRates[];
  });

  const stale = watched.filter(({ key }) => {
    const baseline = stored.baselines[key];
    return !baseline || now - Date.parse(baseline.computedAt) > BASELINE_MAX_AGE_MINUTES * 60_000;
  });
  const baselineUpdates = await readBaselines({ subjects: stale, data: stored, end, now, dependencies }).catch(
    () => ({}) as Record<string, SpendBaseline>
  );

  const operationInFlight = Boolean(state?.operation);
  const positivelyNonProduction = settings.stageType.positivelyNonProduction;
  const liveStops: Record<string, LiveStop> = {};
  if (!operationInFlight) {
    for (const stop of stored.stops) {
      if (stop.state !== 'active' || !stop.before) continue;
      const items = await stopStatus(stop.before, dependencies.leverClients).catch(() => undefined);
      // Unknown this tick: the stop stays as recorded.
      if (!items) continue;
      const subject = spendSettings.subjects.find(
        ({ resourceName, meter }) => resourceName === stop.resourceName && meter === stop.meter
      );
      const queueUrl = subject && stop.lever === 'disable-trigger' ? ownQueueUrl(subject, physicalIds) : undefined;
      const waiting =
        queueUrl && items.includes('in-effect')
          ? await messagesWaiting({ queueUrl, clients: dependencies.leverClients }).catch(() => null)
          : null;
      liveStops[stop.stopId] = { items, messagesWaiting: waiting };
    }
  }
  // What each subject is now, and what its lever would act on: a stop is bound to these when it is proposed.
  const identities: Record<string, string> = {};
  const targets: Record<string, { logicalId: string; physicalId: string }[]> = {};
  for (const subject of spendSettings.subjects) {
    const key = `${subject.resourceName}:${subject.meter}`;
    const identity = subjectIdentity(subject, physicalIds);
    if (identity) identities[key] = identity;
    const fit = leverFor(subject, positivelyNonProduction);
    const leverTarget = 'lever' in fit ? leverTargets(subject, fit.lever, physicalIds) : undefined;
    if (leverTarget) targets[key] = leverTarget;
  }
  for (const { key, resourceName, meter } of watched) {
    if (meter === 'nat-data' || meter === 'cdn-data') identities[key] ??= physicalIds[resourceName]?.physicalId ?? key;
  }
  // When CloudFormation last finished changing a resource of the stack: the grace period after a deploy counts from it.
  const updatedAt = Object.values(physicalIds).flatMap(({ updatedAt }) => (updatedAt ? [updatedAt] : []));
  const deployFinishedAt = updatedAt.length ? Math.max(...updatedAt) : null;

  let decision: SpendDecision | undefined;
  await updateState((current) => {
    const data = readSpendData(current?.data);
    if (!data) return undefined;
    decision = decideSpend({
      now,
      settings: spendSettings,
      settingsRevision: settings.revision,
      generation: context.generation,
      positivelyNonProduction,
      stageName: settings.stack.stage,
      data,
      rates,
      identities,
      targets,
      deployFinishedAt,
      baselineUpdates,
      liveStops,
      operationInFlight: Boolean(current?.operation),
      ...(pause && {
        paused: `nothing acts in this stage until someone runs ${pause.recovery ? `\`${pause.recovery}\`` : 'a deploy, rollback or delete of it'}`
      })
    });
    return withSpendData(current, decision.data);
  });
  if (!decision) return undefined;

  const sent: SpendAlert[] = [];
  for (const alert of decision.alerts) {
    try {
      await dependencies.sendAlert(alert, settings);
      sent.push(alert);
    } catch (error) {
      log('a spend alert could not be sent; the next tick tries again', {
        eventId: alert.eventId,
        error: errorName(error)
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

  // A paused decision has no runs, and the paused context cannot start one.
  if ('startRun' in context) {
    for (const run of decision.runs) {
      const outcome = await context.startRun(run);
      log('spend run', { runId: run.runId, action: run.action, outcome });
    }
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
    stackUsdPerHour: stackUsdPerHour ?? -1,
    paused: Boolean(pause)
  });
  return pause ? warnAboutStopsWhilePaused(context) : undefined;
};

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

const withSpendData = (current: Parameters<Parameters<StageCheckContext['updateState']>[0]>[0], data: SpendData) => ({
  ...current,
  phase: data.stops.some(({ state }) => state === 'active') ? 'stopped' : 'watching',
  data: data as unknown as Record<string, unknown>
});

/**
 * The complete windows of every watched subject, with 0 for a window without data points. A subject with a read that
 * did not complete is left out: unknown data never counts as no spending.
 */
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
    if (own.some((values) => values === null)) return [];
    const rates = [];
    for (let windowStart = start; windowStart < end; windowStart += WINDOW_MS) {
      const usd = windowUsd(own.map((values) => values!.get(windowStart) ?? 0));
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
    if (own.some((values) => values === null)) continue;
    const starts = [...new Set(own.flatMap((values) => [...values!.keys()]))].sort((a, b) => a - b);
    const rates = [];
    for (const windowStart of starts) {
      const usd = windowUsd(own.map((values) => values!.get(windowStart) ?? 0));
      if (usd !== null) rates.push({ start: windowStart, usdPerHour: hourlyRate(usd) });
    }
    // History counts from the check's first sight of this physical resource at this shape, never earlier.
    const firstSeen = data.firstSeen[key];
    updates[key] = computeBaseline({
      rates,
      historyFrom: firstSeen ? Date.parse(firstSeen) : now,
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

export const createSpendCheckDependencies = (context: Omit<StageCheckContext, 'startRun'>): SpendCheckDependencies => {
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
          ResourceStatus,
          LastUpdatedTimestamp
        } of page.StackResourceSummaries ?? []) {
          if (!LogicalResourceId || !PhysicalResourceId || ResourceStatus?.startsWith('DELETE')) continue;
          physicalIds[LogicalResourceId] = {
            physicalId: PhysicalResourceId,
            type: ResourceType ?? '',
            ...(LastUpdatedTimestamp ? { updatedAt: new Date(LastUpdatedTimestamp).getTime() } : {})
          };
        }
        NextToken = page.NextToken;
      } while (NextToken);
      return physicalIds;
    },
    getMetricData: async ({ queries, start, end }) => {
      const series: Series[] = queries.map(() => new Map<number, number>());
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
            // A read that AWS did not complete (`InternalError`, `Forbidden`) is unknown, not zero.
            if (result.StatusCode && result.StatusCode !== 'Complete' && result.StatusCode !== 'PartialData') {
              series[index] = null;
              continue;
            }
            const values = series[index];
            (result.Timestamps ?? []).forEach((timestamp, position) => {
              values?.set(new Date(timestamp).getTime(), result.Values?.[position] ?? 0);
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
 * and resolved when the spending is back under the level. A stop proposed after the raise is raised again as an
 * `offer`, once per stop, with the proposal's time. Its source event ID is its identity, so a repeated tick reports
 * nothing twice. `details.spendAlert` carries the facts the Console presents; `details.description` stays the whole
 * message for a Console that does not read them.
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
  const raised = alert.action !== 'resolve';
  const { name: stackName, projectName, stage, region } = settings.stack;
  const offer = alert.action === 'offer' ? `:offer:${alert.facts.stop?.stopId}` : '';
  return {
    sourceEventId: `stacktape:${region}:${stackName}:${SPEND_FEATURE}:${alert.eventId}${offer}:${raised ? 'alarm' : 'ok'}`,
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
      time: alert.time ?? time,
      state: raised ? 'ALARM' : 'OK',
      alarmArn: `${stackName}-stacktape-spend-protection`,
      stackName,
      affectedResource: { displayName: alert.title.replace('Spend protection: ', ''), link: '' },
      measuringUnit: 'USD an hour',
      statFunction: '',
      alarmLink: '',
      spendAlert: alert.facts
    }
  };
};

/** What a stop that stays in effect does, in a few words. */
const IN_EFFECT: Record<SpendLever, string> = {
  'disable-trigger': 'its queue trigger is off, so messages wait in the queue',
  'cap-tasks': 'its maximum number of tasks is held at its normal, so ECS runs no more tasks than that',
  'zero-concurrency': 'its reserved concurrency is 0, so every invocation is throttled'
};

/**
 * While the stage is paused no run starts, so nothing ends a stop at its end time. A delete that ended the stops' runs
 * and then stopped before CloudFormation had it (`spend-protection/reconciler.ts`) leaves exactly that. A disabled
 * queue trigger with an end schedule is the exception: AWS turns it back on by itself. Said as soon as the pause starts,
 * with each stop's end time, so that someone can end the pause before it matters.
 */
export const warnAboutStopsWhilePaused = (context: Pick<PausedCheckContext, 'time' | 'state'>): string | undefined => {
  const now = context.time.getTime();
  const lines = (readSpendData(context.state?.data)?.stops ?? []).flatMap(
    ({ state, before, scheduleName, ...stop }) => {
      if (!before || state === 'released' || (before.lever === 'disable-trigger' && scheduleName)) return [];
      const endsAt = Date.parse(stop.expiresAt ?? '');
      const end = Number.isNaN(endsAt) ? '' : `; it ${endsAt <= now ? 'was to end' : 'ends'} at ${timeOfDay(endsAt)}`;
      return [`${stop.resourceName}: ${IN_EFFECT[before.lever]}${end}`];
    }
  );
  if (!lines.length) return undefined;
  return `Spend protection's stops stay in effect (${lines.join('. ')}). While Stacktape is paused here, nothing ends them, also after their end time.`;
};

export const spendCheck: StageCheck = {
  feature: SPEND_FEATURE,
  name: 'spend',
  run: async (context) => {
    await runSpendCheck(context, createSpendCheckDependencies(context));
  },
  whilePaused: (context) => runSpendCheck(context, createSpendCheckDependencies(context))
};
