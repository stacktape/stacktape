# AlarmDefinition API Reference

## TypeScript definition

```typescript
import type { AlarmEvaluation, ApplicationLoadBalancerCustomTrigger, ApplicationLoadBalancerErrorRateTrigger, ApplicationLoadBalancerUnhealthyTargetsTrigger, ConsoleChannelIntegration, DiscordIntegration, DurableWorkflowFailedRunsTrigger, DurableWorkflowTimedOutRunsTrigger, EmailIntegration, HttpApiGatewayErrorRateTrigger, HttpApiGatewayLatencyTrigger, LambdaDurationTrigger, LambdaErrorRateTrigger, MsTeamsIntegration, RelationalDatabaseCPUUtilizationTrigger, RelationalDatabaseConnectionCountTrigger, RelationalDatabaseFreeMemoryTrigger, RelationalDatabaseFreeStorageTrigger, RelationalDatabaseReadLatencyTrigger, RelationalDatabaseWriteLatencyTrigger, SlackAppIntegration, SlackIntegration, SqsQueueNotEmptyTrigger, SqsQueueReceivedMessagesCountTrigger, WebhookIntegration } from 'stacktape';

type AlarmDefinition = {
  /** A unique name for this alarm (e.g., `api-error-rate`, `db-cpu-high`). */
  name: string;
  /** The metric and threshold that fires this alarm. */
  trigger: AlarmDefinitionTrigger;
  /** Custom alarm description used in notification messages and the AWS console. */
  description?: string;
  /** How long and how often to evaluate the metric before triggering. */
  evaluation?: AlarmEvaluation;
  /** Only activate this alarm for these services. If omitted, applies to all services. */
  forServices?: Array<string>;
  /** Only activate this alarm for these stages (e.g., `production`). If omitted, applies to all stages. */
  forStages?: Array<string>;
  /** Whether alarm state changes should appear in monitoring history. */
  includeInHistory?: boolean;
  /** Where to send notifications when the alarm fires and when it recovers. */
  notificationChannels?: Array<AlarmDefinitionNotificationChannels>;
};

/** Union choices used by the properties above. */
type AlarmDefinitionTrigger =
  | ApplicationLoadBalancerCustomTrigger
  | ApplicationLoadBalancerErrorRateTrigger
  | ApplicationLoadBalancerUnhealthyTargetsTrigger
  | SqsQueueReceivedMessagesCountTrigger
  | SqsQueueNotEmptyTrigger
  | LambdaErrorRateTrigger
  | LambdaDurationTrigger
  | DurableWorkflowFailedRunsTrigger
  | DurableWorkflowTimedOutRunsTrigger
  | HttpApiGatewayErrorRateTrigger
  | HttpApiGatewayLatencyTrigger
  | RelationalDatabaseReadLatencyTrigger
  | RelationalDatabaseWriteLatencyTrigger
  | RelationalDatabaseCPUUtilizationTrigger
  | RelationalDatabaseFreeStorageTrigger
  | RelationalDatabaseFreeMemoryTrigger
  | RelationalDatabaseConnectionCountTrigger;

type AlarmDefinitionNotificationChannels =
  | SlackIntegration
  | SlackAppIntegration
  | MsTeamsIntegration
  | EmailIntegration
  | DiscordIntegration
  | WebhookIntegration
  | ConsoleChannelIntegration;
```

## Property: `name`

- Required: yes
- Type: `string`

A unique name for this alarm (e.g., `api-error-rate`, `db-cpu-high`).

## Property: `trigger`

- Required: yes
- Type: `application-load-balancer-custom | application-load-balancer-error-rate | application-load-balancer-unhealthy-targets | sqs-queue-received-messages-count | sqs-queue-not-empty | lambda-error-rate | lambda-duration | durable-workflow-failed-runs | durable-workflow-timed-out-runs | http-api-gateway-error-rate | http-api-gateway-latency | database-read-latency | database-write-latency | database-cpu-utilization | database-free-storage | database-free-memory | database-connection-count`

The metric and threshold that fires this alarm.

`type` selects what to monitor (error rate, CPU, latency, etc.) and `properties` set the threshold.

Choices:
- `application-load-balancer-custom` (`ApplicationLoadBalancerCustomTrigger`) — Triggers an alarm based on any Application Load Balancer CloudWatch metric.. Properties: `metric: string: "ActiveConnectionCount" | "AnomalousHostCount" | "ClientTLSNegotiationErrorCount" | "ConsumedLCUs" | "DesyncMitigationMode_NonCompliant_Request_Count" | "DroppedInvalidHeaderRequestCount" | "ELBAuthError" | "ELBAuthFailure" | "ELBAuthLatency" | "ELBAuthRefreshTokenSuccess" | "ELBAuthSuccess" | "ELBAuthUserClaimsSizeExceeded" | "ForwardedInvalidHeaderRequestCount" | "GrpcRequestCount" | "HTTPCode_ELB_3XX_Count" | "HTTPCode_ELB_4XX_Count" | "HTTPCode_ELB_500_Count" | "HTTPCode_ELB_502_Count" | "HTTPCode_ELB_503_Count" | "HTTPCode_ELB_504_Count" | "HTTPCode_ELB_5XX_Count" | "HTTPCode_Target_2XX_Count" | "HTTPCode_Target_3XX_Count" | "HTTPCode_Target_4XX_Count" | "HTTPCode_Target_5XX_Count" | "HTTP_Fixed_Response_Count" | "HTTP_Redirect_Count" | "HTTP_Redirect_Url_Limit_Exceeded_Count" | "HealthyHostCount" | "HealthyStateDNS" | "HealthyStateRouting" | "IPv6ProcessedBytes" | "IPv6RequestCount" | "LambdaInternalError" | "LambdaTargetProcessedBytes" | "LambdaUserError" | "MitigatedHostCount" | "NewConnectionCount" | "NonStickyRequestCount" | "ProcessedBytes" | "RejectedConnectionCount" | "RequestCount" | "RequestCountPerTarget" | "RuleEvaluations" | "TargetConnectionErrorCount" | "TargetResponseTime" | "TargetTLSNegotiationErrorCount" | "UnHealthyHostCount" | "UnhealthyRoutingRequestCount" | "UnhealthyStateDNS" | "UnhealthyStateRouting"`, `threshold: number`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `application-load-balancer-error-rate` (`ApplicationLoadBalancerErrorRateTrigger`) — Triggers an alarm when the share of 4xx/5xx responses from the load balancer exceeds the threshold.. Properties: `thresholdPercent: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `application-load-balancer-unhealthy-targets` (`ApplicationLoadBalancerUnhealthyTargetsTrigger`) — Triggers an alarm when the percentage of unhealthy targets behind the load balancer exceeds the threshold.. Properties: `thresholdPercent: number`, `onlyIncludeTargets?: Array<string>`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `sqs-queue-received-messages-count` (`SqsQueueReceivedMessagesCountTrigger`) — Triggers an alarm when the number of messages received from the queue crosses the threshold.. Properties: `thresholdCount: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `sqs-queue-not-empty` (`SqsQueueNotEmptyTrigger`) — Triggers an alarm when the queue is not empty. Useful for dead-letter queues.
- `lambda-error-rate` (`LambdaErrorRateTrigger`) — Triggers an alarm when the percentage of failed function invocations exceeds the threshold.. Properties: `thresholdPercent: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `lambda-duration` (`LambdaDurationTrigger`) — Triggers an alarm when function execution time exceeds the threshold (in milliseconds).. Properties: `thresholdMilliseconds: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `durable-workflow-failed-runs` (`DurableWorkflowFailedRunsTrigger`) — Triggers an alarm when a run of the durable workflow fails.
- `durable-workflow-timed-out-runs` (`DurableWorkflowTimedOutRunsTrigger`) — Triggers an alarm when a run of the durable workflow exceeds its run timeout.
- `http-api-gateway-error-rate` (`HttpApiGatewayErrorRateTrigger`) — Triggers an alarm when the share of 4xx/5xx responses from the HTTP API Gateway exceeds the threshold.. Properties: `thresholdPercent: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `http-api-gateway-latency` (`HttpApiGatewayLatencyTrigger`) — Triggers an alarm when HTTP API Gateway latency exceeds the threshold.. Properties: `thresholdMilliseconds: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-read-latency` (`RelationalDatabaseReadLatencyTrigger`) — Triggers an alarm when the average time of database read operations exceeds the threshold.. Properties: `thresholdSeconds: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-write-latency` (`RelationalDatabaseWriteLatencyTrigger`) — Triggers an alarm when the average time of database write operations exceeds the threshold.. Properties: `thresholdSeconds: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-cpu-utilization` (`RelationalDatabaseCPUUtilizationTrigger`) — Triggers an alarm when database CPU utilization exceeds the threshold.. Properties: `thresholdPercent: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-free-storage` (`RelationalDatabaseFreeStorageTrigger`) — Triggers an alarm when free database storage falls below the threshold (in MB).. Properties: `thresholdMB: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-free-memory` (`RelationalDatabaseFreeMemoryTrigger`) — Triggers an alarm when free database memory falls below the threshold (in MB).. Properties: `thresholdMB: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `database-connection-count` (`RelationalDatabaseConnectionCountTrigger`) — Triggers an alarm when the number of database connections exceeds the threshold.. Properties: `thresholdCount: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.

## Property: `description`

- Required: no
- Type: `string`

Custom alarm description used in notification messages and the AWS console.

## Property: `evaluation`

- Required: no
- Type: `AlarmEvaluation`

How long and how often to evaluate the metric before triggering.

Controls the evaluation window (period), how many periods to look at, and how many must breach
the threshold to fire the alarm. Useful for filtering out short spikes.

## Property: `forServices`

- Required: no
- Type: `Array<string>`

Only activate this alarm for these services. If omitted, applies to all services.

## Property: `forStages`

- Required: no
- Type: `Array<string>`

Only activate this alarm for these stages (e.g., `production`). If omitted, applies to all stages.

## Property: `includeInHistory`

- Required: no
- Type: `boolean`
- Default: `true`

Whether alarm state changes should appear in monitoring history.

When `false`, the alarm's state changes are not reported to the Stacktape Console, so they open no incident and
appear in no history. Inline notification channels are still delivered from your account. `console-channel` and
`slack-app` channels are delivered by the Console, so they need this to stay `true`.

## Property: `notificationChannels`

- Required: no
- Type: `Array<slack | slack-app | ms-teams | email | discord | webhook | console-channel>`

Where to send notifications when the alarm fires and when it recovers.

Inline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) are delivered by the stack's own service
Lambda, from your AWS account. Their tokens, webhook URLs, signing secrets and headers, including values from
`$Secret` and secure SSM parameters, are read there and never sent to Stacktape. `console-channel` and `slack-app`
channels are delivered by the Stacktape Console, which keeps their credentials.

Choices:
- `slack` (`SlackIntegration`) — Notify a Slack channel with the bot token of your own Slack app.. Properties: `conversationId: string`, `accessToken: string`.
- `slack-app` (`SlackAppIntegration`) — Notify a Slack channel through the Stacktape Slack app. No bot token in your config.. Properties: `channel: string`.
- `ms-teams` (`MsTeamsIntegration`) — Notify a Microsoft Teams channel through an incoming webhook.. Properties: `webhookUrl: string`.
- `email` (`EmailIntegration`) — Send the notification by email.. Properties: `sender: string`, `recipient: string`.
- `discord` (`DiscordIntegration`) — Notify a Discord channel through a webhook.. Properties: `webhookUrl: string`.
- `webhook` (`WebhookIntegration`) — Send the notification to your own URL as an HTTP POST request.. Properties: `url: string`, `secret?: string`, `headers?: unknown`.
- `console-channel` (`ConsoleChannelIntegration`) — Notify a channel configured in the Stacktape Console, referenced by its name.. Properties: `channelName: string`.
