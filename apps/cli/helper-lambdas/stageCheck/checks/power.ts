import { CloudWatchClient, GetMetricDataCommand, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DescribeDBClustersCommand, DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { STAGE_CHECK_INTERVAL_MINUTES } from '../../stage-runtime/contracts';
import type { FeatureState } from '../../stage-runtime/stage-state';
import {
  type PowerBefore,
  type PowerData,
  type StagePowerSettings,
  type WatchedQueue,
  POWER_METRIC_NAMESPACE,
  POWER_METRICS,
  runIdFor
} from '../../stagePower/contract';
import {
  asleepHoursLast7Days,
  decidePower,
  isCurrentRequest,
  phaseOf,
  planCheck,
  powerDataOf,
  queuesNearRetention,
  sleepStopsDatabase,
  withAttempt
} from '../../stagePower/decide';
import { nextWindowStart } from '../../stagePower/schedule';
import type { PausedCheckContext, StageCheck, StageCheckContext } from '../types';
import { type IdleReads, createIdleReads, observeIdle } from './power-idle';

/**
 * The `power` check: every five minutes it works out whether the stage should be awake or asleep (`decide.ts`) and,
 * when the stage is somewhere else and no run is working on it, starts a run of the `stage-power` workflow.
 *
 * That one rule covers the schedule, a hold that ran out, a run that failed or was stopped half-way, and a tick that
 * was missed: the check never waits for an edge, it compares where the stage is with where it should be. The request
 * and the attempt are written to the state record before the run is started, and only while the record still holds
 * the request the check decided on: a wake by hand that came in meanwhile wins.
 *
 * It also looks at what a sleep leaves behind:
 *
 * - The databases the sleep stopped. AWS starts a stopped database again after seven days; one that is running again
 *   gets a run that stops the databases again and nothing else.
 * - The queues that stopped services read from. When the oldest message of one gets close to the queue's retention,
 *   the stage is woken, also outside the awake hours: otherwise SQS deletes work that was accepted. A queue in which
 *   messages wait while CloudWatch has no age for it counts as close.
 *
 * A check that fails three ticks in a row records a `failure`, which the foundation reports like a failed sleep.
 */

const HOUR_MS = 3_600_000;
/** After this many failed ticks in a row the check reports itself. */
const FAILED_TICKS_REPORTED = 3;

/** Whether a database this sleep stopped is running again and can be stopped: AWS stops only an `available` one. */
const isStoppedDatabaseRunning = async (
  before: Partial<PowerBefore> | undefined,
  { clientConfig, signal }: Pick<StageCheckContext, 'clientConfig' | 'signal'>
) => {
  const clusters = before?.clusters ?? [];
  const instances = before?.instances ?? [];
  if (!clusters.length && !instances.length) return false;
  const rds = new RDSClient(clientConfig);
  // One database that is gone or cannot be read does not keep another from being stopped again.
  const statuses = await Promise.all([
    ...clusters.map(({ clusterId }) =>
      rds
        .send(new DescribeDBClustersCommand({ DBClusterIdentifier: clusterId }), { abortSignal: signal })
        .then(({ DBClusters }) => DBClusters?.[0]?.Status)
        .catch(() => undefined)
    ),
    ...instances.map(({ instanceId }) =>
      rds
        .send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: instanceId }), { abortSignal: signal })
        .then(({ DBInstances }) => DBInstances?.[0]?.DBInstanceStatus)
        .catch(() => undefined)
    )
  ]);
  return statuses.includes('available');
};

/**
 * The age of the oldest message of each queue, in seconds, from CloudWatch (`ApproximateAgeOfOldestMessage`). SQS
 * publishes the metric every minute while a queue holds messages; a queue without a recent datapoint is empty.
 */
const readOldestMessageAges = async (
  queues: WatchedQueue[],
  { clientConfig, signal, time }: Pick<StageCheckContext, 'clientConfig' | 'signal' | 'time'>
): Promise<Record<string, number>> => {
  if (!queues.length) return {};
  const { MetricDataResults = [] } = await new CloudWatchClient(clientConfig).send(
    new GetMetricDataCommand({
      StartTime: new Date(time.getTime() - 15 * 60_000),
      EndTime: time,
      ScanBy: 'TimestampDescending',
      MetricDataQueries: queues.map(({ queueName }, index) => ({
        Id: `q${index}`,
        MetricStat: {
          Metric: {
            Namespace: 'AWS/SQS',
            MetricName: 'ApproximateAgeOfOldestMessage',
            Dimensions: [{ Name: 'QueueName', Value: queueName }]
          },
          Period: 60,
          Stat: 'Maximum'
        }
      }))
    }),
    { abortSignal: signal }
  );
  const ages: Record<string, number> = {};
  for (const { Id, Values = [] } of MetricDataResults) {
    const queue = queues[Number(Id?.slice(1))];
    // The newest datapoint comes first.
    if (queue && Values.length) ages[queue.queueName] = Values[0]!;
  }
  return ages;
};

/**
 * How many messages wait in each queue (visible or delayed), from SQS itself. A queue whose count cannot be read is
 * left out, and then only its CloudWatch age counts. Reading a queue also keeps its CloudWatch metrics coming.
 */
const readWaitingMessages = async (
  queues: WatchedQueue[],
  { clientConfig, signal }: Pick<StageCheckContext, 'clientConfig' | 'signal'>
): Promise<Record<string, number>> => {
  const sqs = new SQSClient(clientConfig);
  const counts: Record<string, number> = {};
  await Promise.all(
    queues.map(async ({ queueName, queueUrl }) => {
      if (!queueUrl) return;
      const { Attributes = {} } = await sqs
        .send(
          new GetQueueAttributesCommand({
            QueueUrl: queueUrl,
            AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesDelayed']
          }),
          { abortSignal: signal }
        )
        .catch(() => ({ Attributes: undefined }));
      if (!Attributes.ApproximateNumberOfMessages) return;
      counts[queueName] =
        Number(Attributes.ApproximateNumberOfMessages) + Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0);
    })
  );
  return counts;
};

/** A PutMetricData call takes at most 1000 values; a sleep never leaves that many targets running. */
const MAX_KEPT_RUNNING_SERIES = 50;

/**
 * One number per tick while the stage sleeps. Their sum over a week is the time the stage slept. Each target the sleep
 * left running (`keptRunning`) gets the same number in its own `KeptRunningSeconds` series, so a preview's receipt
 * counts its hours as awake. A stage whose sleep stopped everything writes no such series and pays for none.
 */
const putAsleepSeconds = async (
  { settings, time, clientConfig, signal }: StageCheckContext,
  keptRunning: readonly string[] = []
) => {
  const value = { Value: STAGE_CHECK_INTERVAL_MINUTES * 60, Unit: 'Seconds' as const, Timestamp: time };
  const stack = { Name: 'Stack', Value: settings.stack.name };
  await new CloudWatchClient(clientConfig).send(
    new PutMetricDataCommand({
      Namespace: POWER_METRIC_NAMESPACE,
      MetricData: [
        // One dimension only: every further value would be another billed series.
        { MetricName: POWER_METRICS.asleepSeconds, Dimensions: [stack], ...value },
        ...keptRunning.slice(0, MAX_KEPT_RUNNING_SERIES).map((resourceName) => ({
          MetricName: POWER_METRICS.keptRunningSeconds,
          Dimensions: [stack, { Name: 'Resource', Value: resourceName }],
          ...value
        }))
      ]
    }),
    { abortSignal: signal }
  );
};

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

/** The state after a tick that failed: counted, and from the third one on reported as a failure. */
const withCheckFailure = (
  state: FeatureState | undefined,
  { error, at }: { error: string; at: string }
): FeatureState | undefined => {
  if (!state) return undefined;
  const data = powerDataOf(state);
  const checkFailures = {
    count: (data.checkFailures?.count ?? 0) + 1,
    since: data.checkFailures?.since ?? at,
    error
  };
  const next: FeatureState = { ...state, data: { ...data, checkFailures } };
  if (checkFailures.count < FAILED_TICKS_REPORTED || state.failure) return next;
  return {
    ...next,
    failure: {
      operationId: 'stage-check',
      kind: phaseOf(state) === 'asleep' ? 'wake' : 'sleep',
      at,
      message: `The stage check has failed since ${checkFailures.since} (${error}), so this stage does not sleep or wake by its schedule. Stacktape keeps trying every five minutes.`
    }
  };
};

/** The state after a tick that worked: the count of failed ticks goes, and the failure it reported with it. */
const withCheckWorking = (state: FeatureState | undefined): FeatureState | undefined => {
  const data = powerDataOf(state);
  if (!state || !data.checkFailures) return undefined;
  const { checkFailures: _gone, ...rest } = data;
  const { failure, ...others } = state;
  return { ...others, ...(failure && failure.operationId !== 'stage-check' && { failure }), data: rest as PowerData };
};

const hoursOrDays = (seconds: number) =>
  seconds >= 48 * 3600 ? `${Math.round(seconds / 86_400)} days` : `${Math.max(1, Math.round(seconds / 3600))} hours`;

/**
 * While the stage is paused, nothing wakes it for its queues. A sleeping stage whose stopped services have messages
 * waiting gets a warning as soon as they wait, not when they are close to their retention: by then nobody may be
 * there to end the pause.
 */
const warnAboutQueues = async (
  context: PausedCheckContext,
  {
    oldestMessageAges,
    waitingMessages
  }: { oldestMessageAges: typeof readOldestMessageAges; waitingMessages: typeof readWaitingMessages }
) => {
  const queues = (context.featureSettings as StagePowerSettings).queues ?? [];
  // An awake stage stays awake while nothing acts, and its services work the queues off.
  if (!queues.length || phaseOf(context.state) === 'awake') return undefined;
  const [ages, waiting] = await Promise.all([oldestMessageAges(queues, context), waitingMessages(queues, context)]);
  const holding = queues.filter(({ queueName }) => (ages[queueName] ?? 0) > 0 || (waiting[queueName] ?? 0) > 0);
  if (!holding.length) return undefined;
  const lines = holding.map(({ queueName, retentionSeconds, consumers }) => {
    const age = ages[queueName];
    const waited = age ? `the oldest has waited ${hoursOrDays(age)}` : `${waiting[queueName]} wait`;
    return `queue ${queueName} (read by ${consumers.join(', ')}): ${waited}, and SQS deletes a message after ${hoursOrDays(retentionSeconds)}`;
  });
  return `The stage sleeps while messages wait for its stopped services: ${lines.join('; ')}. While Stacktape is paused here, nothing wakes the stage for them. Once the pause ends, Stacktape wakes it before SQS deletes them.`;
};

export const createPowerCheck = ({
  databaseRunning = isStoppedDatabaseRunning,
  oldestMessageAges = readOldestMessageAges,
  waitingMessages = readWaitingMessages,
  putMetric = putAsleepSeconds,
  idleReads = createIdleReads
}: {
  databaseRunning?: typeof isStoppedDatabaseRunning;
  oldestMessageAges?: typeof readOldestMessageAges;
  waitingMessages?: typeof readWaitingMessages;
  putMetric?: typeof putAsleepSeconds;
  /** `sleep.whenIdle`: request counts and queue depths. */
  idleReads?: (context: StageCheckContext) => IdleReads;
} = {}): StageCheck => ({
  feature: 'stage-power',
  name: 'power',
  whilePaused: (context) => warnAboutQueues(context, { oldestMessageAges, waitingMessages }),
  run: async (context) => {
    const { time, state, updateState, log } = context;
    try {
      await runPowerCheck(context, { databaseRunning, oldestMessageAges, waitingMessages, putMetric, idleReads });
    } catch (error) {
      // Recorded, so that a check that cannot work is seen in the Console and not only in its log.
      await updateState((current) =>
        withCheckFailure(current, { error: errorName(error), at: time.toISOString() })
      ).catch(() => {});
      throw error;
    }
    if (powerDataOf(state).checkFailures) {
      await updateState(withCheckWorking);
      log('power: works again', {});
    }
  }
});

const runPowerCheck = async (
  context: StageCheckContext,
  {
    databaseRunning,
    oldestMessageAges,
    waitingMessages,
    putMetric,
    idleReads
  }: {
    databaseRunning: typeof isStoppedDatabaseRunning;
    oldestMessageAges: typeof readOldestMessageAges;
    waitingMessages: typeof readWaitingMessages;
    putMetric: typeof putAsleepSeconds;
    idleReads: (context: StageCheckContext) => IdleReads;
  }
) => {
  const { time, settings, featureSettings, startRun, updateState, log } = context;
  const power = featureSettings as StagePowerSettings;
  // With `whenIdle`, an unused stage gets a request to sleep and a sleeping one with queued work a request to wake.
  const state = await observeIdle(context, power, idleReads(context));
  const nowMs = time.getTime();
  const data = powerDataOf(state);
  const phase = phaseOf(state);
  const positivelyNonProduction = settings.stageType.positivelyNonProduction;
  const inputs = {
    awakeHours: power.awakeHours,
    whenIdle: Boolean(power.whenIdle),
    stopsDatabase: sleepStopsDatabase(power),
    positivelyNonProduction,
    phase,
    data,
    nowMs
  };
  const withoutQueues = decidePower(inputs);

  // The queues matter whenever the stage is, or is about to be, without its workers.
  const queues = power.queues ?? [];
  const workersAway = phase !== 'awake' || withoutQueues.desired === 'asleep';
  const due =
    queues.length && workersAway
      ? await Promise.all([oldestMessageAges(queues, context), waitingMessages(queues, context)]).then(
          ([ages, waiting]) => queuesNearRetention({ queues, ages, waiting, lastWakeSeconds: data.lastWakeSeconds })
        )
      : [];
  if (due.length)
    log('power: queue messages near their retention', { queues: due.map(({ queueName }) => queueName).join(', ') });
  const decision = due.length ? decidePower({ ...inputs, queueDue: true }) : withoutQueues;

  const asleepInPlace = phase === 'asleep' && decision.desired === 'asleep' && !state?.operation;
  const restop = asleepInPlace && (await databaseRunning(state?.before as Partial<PowerBefore> | undefined, context));
  const plan = planCheck({ decision, state, nowMs, databaseRunning: restop });

  if (plan.do === 'start') {
    const { request, attempt } = plan;
    const observed = data.request?.id;
    let current = true;
    // First the record, then the run: a request is never lost because a run was not ready for it. Only over the
    // request this tick decided on: one that came in meanwhile (a wake by hand) is newer than this decision.
    await updateState((fresh) => {
      current = isCurrentRequest(fresh, { request, observed });
      return current ? withAttempt(fresh, { request, attempt, nowMs }) : undefined;
    });
    if (!current) {
      log('power: a newer request came in, nothing started', { planned: request.id });
      return;
    }
    const runId = runIdFor(request, attempt);
    const outcome = await startRun({ runId, action: plan.action, subjectId: request.id });
    log('power run started', { runId, outcome, source: request.source, scope: request.scope ?? 'all' });
    return;
  }
  log('power: nothing to do', { phase, desired: decision.desired, why: plan.why });

  if (phase === 'asleep') await putMetric(context, data.keptRunning ?? []);

  // What `stage status` and the Console show between changes. Written at most once an hour, and only when it moved;
  // a changed `whenIdle` at once, so the Console never says the stage sleeps at a time it would not.
  const hours = asleepHoursLast7Days(data.sleeps, nowMs);
  const idleAfterMinutes = power.whenIdle?.afterMinutes ?? null;
  const nextStart = power.awakeHours ? nextWindowStart(power.awakeHours, nowMs) : null;
  const nextAwakeHoursAt = nextStart === null ? null : new Date(nextStart).toISOString();
  const stale = !data.statsAt || nowMs - Date.parse(data.statsAt) >= HOUR_MS;
  const moved =
    hours !== data.asleepHoursLast7Days ||
    decision.nextChangeAt !== (data.nextChangeAt ?? null) ||
    nextAwakeHoursAt !== data.nextAwakeHoursAt;
  const idleChanged = idleAfterMinutes !== (data.idleAfterMinutes ?? null);
  if (((stale && moved) || idleChanged) && state) {
    await updateState(
      (current) =>
        current && {
          ...current,
          data: {
            ...powerDataOf(current),
            asleepHoursLast7Days: hours,
            nextChangeAt: decision.nextChangeAt,
            nextAwakeHoursAt,
            idleAfterMinutes,
            statsAt: time.toISOString()
          }
        }
    );
  }
};

export const powerCheck = createPowerCheck();
