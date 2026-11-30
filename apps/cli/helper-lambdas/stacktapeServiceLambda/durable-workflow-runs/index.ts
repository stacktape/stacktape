import type { DurableWorkflowRunStatusChangeInput } from '@domain-services/config-manager/resolved-types/alarms';
import { CloudWatchClient, type MetricDatum, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, DURABLE_WORKFLOW_RUN_METRICS } from 'src/config/constants';

/**
 * Counts a durable workflow run that ended as FAILED or TIMED_OUT. The workflow's run alarms watch this count besides
 * AWS's own metric, so a failed run raises the alarm, and through it the usual notifications and Console incident,
 * even when AWS does not emit `DurableExecutionFailed`.
 *
 * Nothing is sent from here. The alarm groups the runs: a burst of failures is one ALARM notification with the number
 * of runs that crossed the threshold, and one recovery after five quiet minutes. A failed write fails the invocation,
 * so Lambda retries the event; a retry can count a run twice, which changes the number, not whether the alarm fires.
 */
const cloudWatch = new CloudWatchClient({ maxAttempts: 5 });

export const isDurableWorkflowRunStatusChangeEvent = (event: unknown): event is DurableWorkflowRunStatusChangeInput =>
  Boolean((event as Partial<DurableWorkflowRunStatusChangeInput>)?.durableWorkflowRunStatusChange?.functionName);

/**
 * The datapoint for one ended run, or none for a status the alarms do not count. It is stamped with the time it is
 * written, not the run's end time: a retried event would otherwise land in a period the alarm has already evaluated.
 */
export const getRunMetricDatum = (
  { durableWorkflowRunStatusChange: change }: DurableWorkflowRunStatusChangeInput,
  now = new Date()
): MetricDatum | undefined => {
  const metrics = DURABLE_WORKFLOW_RUN_METRICS[change.status as keyof typeof DURABLE_WORKFLOW_RUN_METRICS];
  if (!metrics) return undefined;
  return {
    MetricName: metrics.stacktape,
    Dimensions: [{ Name: 'FunctionName', Value: change.functionName }],
    Value: 1,
    Unit: 'Count',
    Timestamp: now
  };
};

export default async (event: DurableWorkflowRunStatusChangeInput) => {
  const datum = getRunMetricDatum(event);
  if (!datum) return;
  const { workflowName, runName, status, startTime, endTime } = event.durableWorkflowRunStatusChange;
  // The run's name and times only; the run's input and output never reach this function.
  console.info(
    JSON.stringify({ message: 'Durable workflow run ended', workflowName, runName, status, startTime, endTime })
  );
  await cloudWatch.send(
    new PutMetricDataCommand({ Namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, MetricData: [datum] })
  );
};
