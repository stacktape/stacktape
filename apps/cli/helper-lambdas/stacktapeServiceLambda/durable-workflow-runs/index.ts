import type { DurableWorkflowRunCheckInput } from '@domain-services/config-manager/resolved-types/alarms';
import { CloudWatchClient, type MetricDatum, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { type ExecutionStatus, LambdaClient, ListDurableExecutionsByFunctionCommand } from '@aws-sdk/client-lambda';
import { DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, DURABLE_WORKFLOW_RUN_METRICS } from 'src/config/constants';

/**
 * Counts a durable workflow's runs that ended as FAILED or TIMED_OUT, once a minute, from Lambda's API. The workflow's
 * run alarms watch this count besides AWS's own metric, so a failed run raises the alarm, and through it the usual
 * notifications and Console incident, also when AWS does not emit `DurableExecutionFailed` for it. On 30 Nov 2026 AWS
 * emitted the metric, and the matching `Durable Execution Status Change` event, for 16 of 22 failed runs; the API
 * listed all 22.
 *
 * Each check counts the runs that ended in one whole minute: the minute before the previous one, so a run that just
 * ended is already listed. Consecutive checks cover consecutive minutes, so a run is counted once. Nothing is sent from
 * here. The alarm groups the runs: a burst of failures is one datapoint with their number, one ALARM notification, and
 * one recovery after five quiet minutes. A failed call fails the invocation, so Lambda retries the check.
 */
const cloudWatch = new CloudWatchClient({ maxAttempts: 5 });
const lambda = new LambdaClient({ maxAttempts: 5 });

const MINUTE_MS = 60_000;
/** Bounds one check's listing. A workflow with more failed runs than this has fresh ones on the first pages. */
const MAX_PAGES = 5;
const PAGE_SIZE = 1000;
/** Clock difference allowed between a run's start plus its timeout and its recorded end. */
const TIMEOUT_SLACK_MS = 2 * MINUTE_MS;

export const isDurableWorkflowRunCheckEvent = (event: unknown): event is DurableWorkflowRunCheckInput =>
  Boolean((event as Partial<DurableWorkflowRunCheckInput>)?.durableWorkflowRunCheck?.functionName);

/** The whole minute a check counts: the one before the minute preceding the scheduled time. */
export const getCheckedWindow = (time: string) => {
  const scheduled = Date.parse(time);
  const minute = Math.floor((Number.isNaN(scheduled) ? Date.now() : scheduled) / MINUTE_MS) * MINUTE_MS;
  return { start: minute - 2 * MINUTE_MS, end: minute - MINUTE_MS };
};

/**
 * Where to look for runs of a status that ended in the window. A run never ends later than `runTimeout` after it
 * started, and a timed-out run ends exactly then.
 */
export const getStartRange = ({
  status,
  window,
  runTimeoutSeconds
}: {
  status: keyof typeof DURABLE_WORKFLOW_RUN_METRICS;
  window: { start: number; end: number };
  runTimeoutSeconds: number;
}) => {
  const runTimeoutMs = runTimeoutSeconds * 1000;
  return status === 'TIMED_OUT'
    ? { after: window.start - runTimeoutMs - TIMEOUT_SLACK_MS, before: window.end - runTimeoutMs + TIMEOUT_SLACK_MS }
    : { after: window.start - runTimeoutMs, before: window.end };
};

const countRunsEndedIn = async ({
  functionName,
  status,
  window,
  runTimeoutSeconds
}: {
  functionName: string;
  status: keyof typeof DURABLE_WORKFLOW_RUN_METRICS;
  window: { start: number; end: number };
  runTimeoutSeconds: number;
}) => {
  const range = getStartRange({ status, window, runTimeoutSeconds });
  let count = 0;
  let marker: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await lambda.send(
      new ListDurableExecutionsByFunctionCommand({
        FunctionName: functionName,
        Statuses: [status as ExecutionStatus],
        StartedAfter: new Date(range.after),
        StartedBefore: new Date(range.before),
        // Newest first: a burst of failures is on the first page.
        ReverseOrder: true,
        MaxItems: PAGE_SIZE,
        Marker: marker
      })
    );
    for (const run of response.DurableExecutions ?? []) {
      const ended = run.EndTimestamp?.getTime();
      if (ended !== undefined && ended >= window.start && ended < window.end) count += 1;
    }
    marker = response.NextMarker;
    if (!marker) break;
  }
  return count;
};

/** The datapoints of one check: one per status with runs that ended in the window. */
export const getRunCheckData = async (
  { durableWorkflowRunCheck: check }: DurableWorkflowRunCheckInput,
  now = new Date()
): Promise<MetricDatum[]> => {
  const window = getCheckedWindow(check.time);
  const statuses = Object.keys(DURABLE_WORKFLOW_RUN_METRICS) as (keyof typeof DURABLE_WORKFLOW_RUN_METRICS)[];
  const counts = await Promise.all(
    statuses.map((status) =>
      countRunsEndedIn({
        functionName: check.functionName,
        status,
        window,
        runTimeoutSeconds: check.runTimeoutSeconds
      })
    )
  );
  return statuses.flatMap((status, index) =>
    counts[index]
      ? [
          {
            MetricName: DURABLE_WORKFLOW_RUN_METRICS[status].stacktape,
            Dimensions: [{ Name: 'FunctionName', Value: check.functionName }],
            Value: counts[index],
            Unit: 'Count',
            // When written, not when the runs ended: a datapoint for a minute the alarm already evaluated would not
            // raise it.
            Timestamp: now
          } satisfies MetricDatum
        ]
      : []
  );
};

export default async (event: DurableWorkflowRunCheckInput) => {
  const data = await getRunCheckData(event);
  if (!data.length) return;
  const { workflowName } = event.durableWorkflowRunCheck;
  console.info(
    JSON.stringify({
      message: 'Durable workflow runs ended',
      workflowName,
      ...Object.fromEntries(data.map(({ MetricName, Value }) => [MetricName!, Value]))
    })
  );
  await cloudWatch.send(
    new PutMetricDataCommand({ Namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, MetricData: data })
  );
};
