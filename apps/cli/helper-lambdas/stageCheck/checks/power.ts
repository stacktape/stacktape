import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DescribeDBClustersCommand, DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import { STAGE_CHECK_INTERVAL_MINUTES } from '../../stage-runtime/contracts';
import {
  type PowerBefore,
  type StagePowerSettings,
  POWER_METRIC_NAMESPACE,
  POWER_METRICS,
  runIdFor
} from '../../stagePower/contract';
import {
  asleepHoursLast7Days,
  decidePower,
  phaseOf,
  planCheck,
  powerDataOf,
  withAttempt
} from '../../stagePower/decide';
import type { StageCheck, StageCheckContext } from '../types';

/**
 * The `power` check: every five minutes it works out whether the stage should be awake or asleep (`decide.ts`) and,
 * when the stage is somewhere else and no run is working on it, starts a run of the `stage-power` workflow.
 *
 * That one rule covers the schedule, a hold that ran out, a run that failed or was stopped half-way, and a tick that
 * was missed: the check never waits for an edge, it compares where the stage is with where it should be. The request
 * and the attempt are written to the state record before the run is started.
 *
 * While the stage sleeps it also looks at the databases the sleep stopped. AWS starts a stopped database again after
 * seven days; one that is running again gets another sleep run, which stops it under the stack's lock.
 */

const HOUR_MS = 3_600_000;

/** Whether a database this sleep stopped is running again and can be stopped: AWS stops only an `available` one. */
const isStoppedDatabaseRunning = async (
  before: Partial<PowerBefore> | undefined,
  { clientConfig, signal }: Pick<StageCheckContext, 'clientConfig' | 'signal'>
) => {
  const clusters = before?.clusters ?? [];
  const instances = before?.instances ?? [];
  if (!clusters.length && !instances.length) return false;
  const rds = new RDSClient(clientConfig);
  const statuses = await Promise.all([
    ...clusters.map(({ clusterId }) =>
      rds
        .send(new DescribeDBClustersCommand({ DBClusterIdentifier: clusterId }), { abortSignal: signal })
        .then(({ DBClusters }) => DBClusters?.[0]?.Status)
    ),
    ...instances.map(({ instanceId }) =>
      rds
        .send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: instanceId }), { abortSignal: signal })
        .then(({ DBInstances }) => DBInstances?.[0]?.DBInstanceStatus)
    )
  ]);
  return statuses.includes('available');
};

/** One number per tick while the stage sleeps. Their sum over a week is the time the stage slept. */
const putAsleepSeconds = async ({ settings, time, clientConfig, signal }: StageCheckContext) => {
  await new CloudWatchClient(clientConfig).send(
    new PutMetricDataCommand({
      Namespace: POWER_METRIC_NAMESPACE,
      MetricData: [
        {
          MetricName: POWER_METRICS.asleepSeconds,
          // One dimension only: every further value would be another billed series.
          Dimensions: [{ Name: 'Stack', Value: settings.stack.name }],
          Value: STAGE_CHECK_INTERVAL_MINUTES * 60,
          Unit: 'Seconds',
          Timestamp: time
        }
      ]
    }),
    { abortSignal: signal }
  );
};

export const createPowerCheck = ({
  databaseRunning = isStoppedDatabaseRunning,
  putMetric = putAsleepSeconds
}: {
  databaseRunning?: typeof isStoppedDatabaseRunning;
  putMetric?: typeof putAsleepSeconds;
} = {}): StageCheck => ({
  feature: 'stage-power',
  name: 'power',
  run: async (context) => {
    const { time, settings, featureSettings, state, startRun, updateState, log } = context;
    const power = featureSettings as StagePowerSettings;
    const nowMs = time.getTime();
    const data = powerDataOf(state);
    const phase = phaseOf(state);
    const decision = decidePower({
      awakeHours: power.awakeHours,
      // A deploy that classified the stage as production disarms sleep: the stage is woken and stays awake.
      positivelyNonProduction: settings.stageType.positivelyNonProduction,
      data,
      nowMs
    });

    const asleepInPlace = phase === 'asleep' && decision.desired === 'asleep' && !state?.operation;
    const restop = asleepInPlace && (await databaseRunning(state?.before as Partial<PowerBefore> | undefined, context));
    const plan = planCheck({ decision, state, nowMs, databaseRunning: restop });

    if (plan.do === 'start') {
      const { request, attempt } = plan;
      // First the record, then the run: a request is never lost because a run was not ready for it.
      await updateState((current) => withAttempt(current, { request, attempt, nowMs }));
      const runId = runIdFor(request, attempt);
      const outcome = await startRun({ runId, action: plan.action, subjectId: request.id });
      log('power run started', { runId, outcome, source: request.source, restop: Boolean(plan.restop) });
      return;
    }
    log('power: nothing to do', { phase, desired: decision.desired, why: plan.why });

    if (phase === 'asleep') await putMetric(context);

    // What `stage status` and the Console show between changes. Written at most once an hour, and only when it moved.
    const hours = asleepHoursLast7Days(data.sleeps, nowMs);
    const stale = !data.statsAt || nowMs - Date.parse(data.statsAt) >= HOUR_MS;
    const moved = hours !== data.asleepHoursLast7Days || decision.nextChangeAt !== (data.nextChangeAt ?? null);
    if (stale && moved && state) {
      await updateState(
        (current) =>
          current && {
            ...current,
            data: {
              ...powerDataOf(current),
              asleepHoursLast7Days: hours,
              nextChangeAt: decision.nextChangeAt,
              statsAt: time.toISOString()
            }
          }
      );
    }
  }
});

export const powerCheck = createPowerCheck();
