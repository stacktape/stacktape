import type { ApplicationLoadBalancerCustomTrigger } from './alarm-metrics';
import type { NotificationChannel } from './notification-channels';


export interface AlarmDefinitionBase {
  /**
   * #### How long and how often to evaluate the metric before triggering.
   *
   * ---
   *
   * Controls the evaluation window (period), how many periods to look at, and how many must breach
   * the threshold to fire the alarm. Useful for filtering out short spikes.
   */
  evaluation?: AlarmEvaluation;
  /**
   * #### Where to send notifications when the alarm fires and when it recovers.
   *
   * ---
   *
   * Inline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) are delivered by the stack's own service
   * Lambda, from your AWS account. Their tokens, webhook URLs, signing secrets and headers, including values from
   * `$Secret` and secure SSM parameters, are read there and never sent to Stacktape. `console-channel` and `slack-app`
   * channels are delivered by the Stacktape Console, which keeps their credentials.
   */
  notificationChannels?: NotificationChannel[];
  /**
   * #### Whether alarm state changes should appear in monitoring history.
   *
   * ---
   *
   * When `false`, the alarm's state changes are not reported to the Stacktape Console, so they open no incident and
   * appear in no history. Inline notification channels are still delivered from your account. `console-channel` and
   * `slack-app` channels are delivered by the Console, so they need this to stay `true`.
   *
   * @default true
   */
  includeInHistory?: boolean;
  /**
   * #### Custom alarm description used in notification messages and the AWS console.
   */
  description?: string;
}


export interface ApplicationLoadBalancerAlarm extends AlarmDefinitionBase {
  trigger: ApplicationLoadBalancerAlarmTrigger;
}


export interface HttpApiGatewayAlarm extends AlarmDefinitionBase {
  trigger: HttpApiGatewayAlarmTrigger;
}


export interface LambdaAlarm extends AlarmDefinitionBase {
  trigger: LambdaAlarmTrigger;
}


export interface RelationalDatabaseAlarm extends AlarmDefinitionBase {
  trigger: RelationalDatabaseAlarmTrigger;
}


export interface SqsQueueAlarm extends AlarmDefinitionBase {
  trigger: SqsQueueAlarmTrigger;
}


export interface DurableWorkflowAlarm extends AlarmDefinitionBase {
  trigger: LambdaAlarmTrigger | DurableWorkflowAlarmTrigger;
}


export type ApplicationLoadBalancerAlarmTrigger =
  | ApplicationLoadBalancerErrorRateTrigger
  | ApplicationLoadBalancerUnhealthyTargetsTrigger
  | ApplicationLoadBalancerCustomTrigger;

export type SqsQueueAlarmTrigger = SqsQueueReceivedMessagesCountTrigger | SqsQueueNotEmptyTrigger;

export type LambdaAlarmTrigger = LambdaErrorRateTrigger | LambdaDurationTrigger;

export type DurableWorkflowAlarmTrigger = DurableWorkflowFailedRunsTrigger | DurableWorkflowTimedOutRunsTrigger;

export type HttpApiGatewayAlarmTrigger = HttpApiGatewayErrorRateTrigger | HttpApiGatewayLatencyTrigger;

export type RelationalDatabaseAlarmTrigger =
  | RelationalDatabaseReadLatencyTrigger
  | RelationalDatabaseWriteLatencyTrigger
  | RelationalDatabaseCPUUtilizationTrigger
  | RelationalDatabaseFreeStorageTrigger
  | RelationalDatabaseFreeMemoryTrigger
  | RelationalDatabaseConnectionCountTrigger;

export type AlarmTrigger =
  | LambdaAlarmTrigger
  | RelationalDatabaseAlarmTrigger
  | HttpApiGatewayAlarmTrigger
  | ApplicationLoadBalancerAlarmTrigger
  | SqsQueueAlarmTrigger
  | DurableWorkflowAlarmTrigger;

export interface AlarmDefinition extends AlarmDefinitionBase {
  /**
   * #### A unique name for this alarm (e.g., `api-error-rate`, `db-cpu-high`).
   */
  name: string;
  /**
   * #### The metric and threshold that fires this alarm.
   *
   * ---
   *
   * `type` selects what to monitor (error rate, CPU, latency, etc.) and `properties` set the threshold.
   */
  trigger: AlarmTrigger;
  /**
   * #### Only activate this alarm for these services. If omitted, applies to all services.
   */
  forServices?: string[];
  /**
   * #### Only activate this alarm for these stages (e.g., `production`). If omitted, applies to all stages.
   */
  forStages?: string[];
}

export interface AlarmEvaluation {
  /**
   * #### Duration of one evaluation period in seconds. Must be a multiple of 60.
   *
   * @default 60
   */
  period?: number;
  /**
   * #### How many recent periods to evaluate. Prevents alarms from firing on short spikes.
   *
   * ---
   *
   * Example: set to `5` with `breachedPeriods: 3` — the alarm fires only if the threshold is breached
   * in at least 3 of the last 5 periods.
   *
   * @default 1
   */
  evaluationPeriods?: number;
  /**
   * #### How many periods (within `evaluationPeriods`) must breach the threshold to fire the alarm.
   *
   * ---
   *
   * Must be ≤ `evaluationPeriods`.
   *
   * @default 1
   */
  breachedPeriods?: number;
}


/** #### Triggers an alarm when a run of the durable workflow fails. */
export interface DurableWorkflowFailedRunsTrigger {
  /**
   * #### Fires when a run of the workflow fails.
   *
   * ---
   *
   * Every durable workflow has this alarm without any configuration. Define it yourself to add notification channels
   * or change its evaluation; your definition replaces the built-in one.
   *
   * It counts failed runs from Lambda's `DurableExecutionFailed` metric and from a check of the workflow's runs once a
   * minute, because AWS doesn't emit the metric for every failed run. It stays in alarm until five minutes pass without
   * a failed run (`evaluationPeriods` defaults to 5 here), so a burst of failures is one notification. The check counts
   * a run up to about three minutes after it ends, so `evaluationPeriods` is at least 5 and `period` stays 60.
   */
  type: 'durable-workflow-failed-runs';
}


/** #### Triggers an alarm when a run of the durable workflow exceeds its run timeout. */
export interface DurableWorkflowTimedOutRunsTrigger {
  /**
   * #### Fires when a run of the workflow exceeds its `runTimeout`.
   *
   * ---
   *
   * Every durable workflow has this alarm without any configuration. Define it yourself to add notification channels
   * or change its evaluation; your definition replaces the built-in one.
   *
   * Like `durable-workflow-failed-runs`, it counts runs from both the `DurableExecutionTimedOut` metric and the check
   * once a minute, and stays in alarm until five minutes pass without a timed-out run. `evaluationPeriods` is at least 5
   * and `period` stays 60.
   */
  type: 'durable-workflow-timed-out-runs';
}


/** #### Triggers an alarm when the queue is not empty. Useful for dead-letter queues. */
export interface SqsQueueNotEmptyTrigger {
  /**
   * #### Fires when the SQS queue has unprocessed messages.
   *
   * ---
   *
   * The queue is considered "not empty" if any of these are non-zero: visible messages,
   * in-flight messages, messages received, or messages sent.
   */
  type: 'sqs-queue-not-empty';
}


/** #### Triggers an alarm when the number of messages received from the queue crosses the threshold. */
export interface SqsQueueReceivedMessagesCountTrigger {
  type: 'sqs-queue-received-messages-count';
  properties: SqsQueueReceivedMessagesCountTriggerProps;
}


export interface SqsQueueReceivedMessagesCountTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when received message count crosses this threshold.
   *
   * ---
   *
   * Default: fires if **average** messages received per period > `thresholdCount`.
   * Customize with `statistic` and `comparisonOperator`.
   */
  thresholdCount: number;
}


/** #### Triggers an alarm when the share of 4xx/5xx responses from the load balancer exceeds the threshold. */
export interface ApplicationLoadBalancerErrorRateTrigger {
  type: 'application-load-balancer-error-rate';
  properties: ApplicationLoadBalancerErrorRateTriggerProps;
}


export interface ApplicationLoadBalancerErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when 4xx/5xx error rate exceeds this percentage.
   *
   * ---
   *
   * Example: `5` fires the alarm if more than 5% of requests return errors.
   */
  thresholdPercent: number;
}


/** #### Triggers an alarm when the percentage of unhealthy targets behind the load balancer exceeds the threshold. */
export interface ApplicationLoadBalancerUnhealthyTargetsTrigger {
  type: 'application-load-balancer-unhealthy-targets';
  properties: ApplicationLoadBalancerUnhealthyTargetsTriggerProps;
}


export interface ApplicationLoadBalancerUnhealthyTargetsTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when the percentage of unhealthy targets exceeds this value.
   *
   * ---
   *
   * If the load balancer has multiple target groups, the alarm fires if *any* group breaches the threshold.
   */
  thresholdPercent: number;
  /**
   * #### Only monitor health of these target container services. If omitted, monitors all targets.
   *
   * ---
   *
   * Only services actually targeted by the load balancer can be listed.
   */
  onlyIncludeTargets?: string[];
}


/** #### Triggers an alarm when the share of 4xx/5xx responses from the HTTP API Gateway exceeds the threshold. */
export interface HttpApiGatewayErrorRateTrigger {
  type: 'http-api-gateway-error-rate';
  properties: HttpApiGatewayErrorRateTriggerProps;
}


export interface HttpApiGatewayErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when 4xx/5xx error rate exceeds this percentage.
   */
  thresholdPercent: number;
}


/**
 * #### Triggers an alarm when HTTP API Gateway latency exceeds the threshold.
 *
 * ---
 *
 * Latency is measured from receiving the request to sending the response.
 */
export interface HttpApiGatewayLatencyTrigger {
  type: 'http-api-gateway-latency';
  properties: HttpApiGatewayLatencyTriggerProps;
}


export interface HttpApiGatewayLatencyTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when request-to-response latency exceeds this value (ms).
   *
   * ---
   *
   * Default: fires if **average** latency > threshold. Customize with `statistic` and `comparisonOperator`.
   */
  thresholdMilliseconds: number;
}


/** #### Triggers an alarm when the percentage of failed function invocations exceeds the threshold. */
export interface LambdaErrorRateTrigger {
  type: 'lambda-error-rate';
  properties: LambdaErrorRateTriggerProps;
}


export interface LambdaErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when the percentage of failed Lambda invocations exceeds this value.
   */
  thresholdPercent: number;
}


/** #### Triggers an alarm when function execution time exceeds the threshold (in milliseconds). */
export interface LambdaDurationTrigger {
  type: 'lambda-duration';
  properties: LambdaDurationTriggerProps;
}


export interface LambdaDurationTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when Lambda execution time exceeds this value (ms).
   *
   * ---
   *
   * Default: fires if **average** duration > threshold. Customize with `statistic` and `comparisonOperator`.
   */
  thresholdMilliseconds: number;
}


/** #### Triggers an alarm when free database memory falls below the threshold (in MB). */
export interface RelationalDatabaseFreeMemoryTrigger {
  type: 'database-free-memory';
  properties: RelationalDatabaseFreeMemoryTriggerProps;
}


export interface RelationalDatabaseFreeMemoryTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when free memory drops below this value (MB).
   *
   * ---
   *
   * Default: fires if **average** free memory < threshold. Customize with `statistic` and `comparisonOperator`.
   */
  thresholdMB: number;
}


/** #### Triggers an alarm when the average time of database read operations exceeds the threshold. */
export interface RelationalDatabaseReadLatencyTrigger {
  type: 'database-read-latency';
  properties: RelationalDatabaseReadLatencyTriggerProps;
}


export interface RelationalDatabaseReadLatencyTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when average read I/O latency exceeds this value (seconds).
   */
  thresholdSeconds: number;
}


/** #### Triggers an alarm when the average time of database write operations exceeds the threshold. */
export interface RelationalDatabaseWriteLatencyTrigger {
  type: 'database-write-latency';
  properties: RelationalDatabaseWriteLatencyTriggerProps;
}


export interface RelationalDatabaseWriteLatencyTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when average write I/O latency exceeds this value (seconds).
   */
  thresholdSeconds: number;
}


/** #### Triggers an alarm when database CPU utilization exceeds the threshold. */
export interface RelationalDatabaseCPUUtilizationTrigger {
  type: 'database-cpu-utilization';
  properties: RelationalDatabaseCPUUtilizationTriggerProps;
}


export interface RelationalDatabaseCPUUtilizationTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when CPU utilization exceeds this percentage.
   */
  thresholdPercent: number;
}


/** #### Triggers an alarm when free database storage falls below the threshold (in MB). */
export interface RelationalDatabaseFreeStorageTrigger {
  type: 'database-free-storage';
  properties: RelationalDatabaseFreeStorageTriggerProps;
}


export interface RelationalDatabaseFreeStorageTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when free disk space drops below this value (MB).
   *
   * ---
   *
   * Default: fires if **minimum** free storage < threshold.
   */
  thresholdMB: number;
}


/** #### Triggers an alarm when the number of database connections exceeds the threshold. */
export interface RelationalDatabaseConnectionCountTrigger {
  type: 'database-connection-count';
  properties: RelationalDatabaseConnectionCountTriggerProps;
}


export interface RelationalDatabaseConnectionCountTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when the number of active database connections exceeds this value.
   */
  thresholdCount: number;
}


export interface TriggerWithCustomStatFunction {
  /**
   * #### How to aggregate metric values within each period: `avg`, `sum`, `min`, `max`, `p90`, `p95`, `p99`.
   *
   * @default avg
   */
  statistic?: StatisticFunction;
}

export interface TriggerWithCustomComparison {
  /**
   * #### How to compare the metric value against the threshold.
   *
   * @default GreaterThanThreshold
   */
  comparisonOperator?: ComparisonOperator;
}


export type StatisticFunction = 'avg' | 'p90' | 'p95' | 'p99' | 'min' | 'max' | 'sum';


export type ComparisonOperator =
  | 'GreaterThanThreshold'
  | 'GreaterThanOrEqualToThreshold'
  | 'LessThanThreshold'
  | 'LessThanOrEqualToThreshold';
