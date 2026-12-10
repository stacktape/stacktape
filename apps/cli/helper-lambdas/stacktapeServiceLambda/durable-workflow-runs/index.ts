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
 * ended is already listed. Its datapoint carries that minute, the minute AWS's own metric carries for the same runs, so
 * a run both see is one breaching period, and the alarm takes the larger count. The alarm reads this series with the
 * Maximum statistic: a check that runs again for the same minute (Lambda's retry, a redelivered event) writes the same
 * count for the same minute and changes nothing. Nothing is sent from here; the alarm groups the runs into one
 * notification. A failed call fails the invocation, so Lambda retries the check.
 */
const cloudWatch = new CloudWatchClient({ maxAttempts: 5 });
const lambda = new LambdaClient({ maxAttempts: 5 });

const MINUTE_MS = 60_000;
const PAGE_SIZE = 1000;
/**
 * Bounds one check's listing per status. A page of 1,000 runs takes about 0.3 s (measured on 30 Nov 2026), so this is
 * at most about 30 s. Only a workflow with more than 100,000 failed runs in its history retention reaches it.
 */
export const MAX_PAGES = 100;

type RunStatus = keyof typeof DURABLE_WORKFLOW_RUN_METRICS;

export const isDurableWorkflowRunCheckEvent = (event: unknown): event is DurableWorkflowRunCheckInput =>
  Boolean((event as Partial<DurableWorkflowRunCheckInput>)?.durableWorkflowRunCheck?.functionName);

/** The whole minute a check counts: the one before the minute preceding the scheduled time. */
export const getCheckedWindow = (time: string) => {
  const scheduled = Date.parse(time);
  const minute = Math.floor((Number.isNaN(scheduled) ? Date.now() : scheduled) / MINUTE_MS) * MINUTE_MS;
  return { start: minute - 2 * MINUTE_MS, end: minute - MINUTE_MS };
};

/**
 * Counts the runs of a status that ended in the window. AWS filters runs by start time only, so the list cannot be
 * narrowed to an end time. Any start time can still end in the window: a paused run's timeout does not count while it
 * is paused, and a run keeps the timeout of the version that started it. So the list has no lower start bound. AWS
 * lists a finished run only until its history retention ends (at most 90 days), which bounds the scan. It reads newest
 * first (AWS's default order), so a run that started recently, most of those that end in a given minute, is on the
 * first page.
 */
const countRunsEndedIn = async ({
  functionName,
  status,
  window
}: {
  functionName: string;
  status: RunStatus;
  window: { start: number; end: number };
}) => {
  let count = 0;
  let listed = 0;
  let marker: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await lambda.send(
      new ListDurableExecutionsByFunctionCommand({
        FunctionName: functionName,
        Statuses: [status as ExecutionStatus],
        // A run that started after the window cannot have ended in it.
        StartedBefore: new Date(window.end),
        MaxItems: PAGE_SIZE,
        Marker: marker
      })
    );
    for (const run of response.DurableExecutions ?? []) {
      listed += 1;
      const ended = run.EndTimestamp?.getTime();
      if (ended !== undefined && ended >= window.start && ended < window.end) count += 1;
    }
    marker = response.NextMarker;
    if (!marker) return { count, listed, complete: true };
  }
  return { count, listed, complete: false };
};

/** The datapoints of one check: one per status with runs that ended in the window, stamped with that minute. */
export const getRunCheckData = async ({
  durableWorkflowRunCheck: check
}: DurableWorkflowRunCheckInput): Promise<MetricDatum[]> => {
  const window = getCheckedWindow(check.time);
  const statuses = Object.keys(DURABLE_WORKFLOW_RUN_METRICS) as RunStatus[];
  const results = await Promise.all(
    statuses.map((status) => countRunsEndedIn({ functionName: check.functionName, status, window }))
  );
  statuses.forEach((status, index) => {
    const { complete, listed, count } = results[index]!;
    if (complete) return;
    // The runs not listed started earliest. The count is a floor, which still raises the alarm when it is above zero.
    console.warn(
      JSON.stringify({
        message: 'Durable workflow run check stopped listing before the oldest run; the count is a floor',
        workflowName: check.workflowName,
        status,
        listed,
        count
      })
    );
  });
  return statuses.flatMap((status, index) =>
    results[index]!.count
      ? [
          {
            MetricName: DURABLE_WORKFLOW_RUN_METRICS[status].stacktape,
            Dimensions: [{ Name: 'FunctionName', Value: check.functionName }],
            Value: results[index]!.count,
            Unit: 'Count',
            Timestamp: new Date(window.start)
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
      minute: data[0]!.Timestamp,
      ...Object.fromEntries(data.map(({ MetricName, Value }) => [MetricName!, Value]))
    })
  );
  await cloudWatch.send(
    new PutMetricDataCommand({ Namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, MetricData: data })
  );
};
