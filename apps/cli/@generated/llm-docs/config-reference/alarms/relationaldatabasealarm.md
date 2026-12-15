# RelationalDatabaseAlarm API Reference

## TypeScript definition

```typescript
import type { AlarmEvaluation, ConsoleChannelIntegration, DiscordIntegration, EmailIntegration, MsTeamsIntegration, RelationalDatabaseCPUUtilizationTrigger, RelationalDatabaseConnectionCountTrigger, RelationalDatabaseFreeMemoryTrigger, RelationalDatabaseFreeStorageTrigger, RelationalDatabaseReadLatencyTrigger, RelationalDatabaseWriteLatencyTrigger, SlackAppIntegration, SlackIntegration, WebhookIntegration } from 'stacktape';

type RelationalDatabaseAlarm = {
  trigger: RelationalDatabaseAlarmTrigger;
  /** Custom alarm description used in notification messages and the AWS console. */
  description?: string;
  /** How long and how often to evaluate the metric before triggering. */
  evaluation?: AlarmEvaluation;
  /** Whether alarm state changes should appear in monitoring history. */
  includeInHistory?: boolean;
  /** Where to send notifications when the alarm fires and when it recovers. */
  notificationChannels?: Array<RelationalDatabaseAlarmNotificationChannels>;
};

/** Union choices used by the properties above. */
type RelationalDatabaseAlarmTrigger =
  | RelationalDatabaseReadLatencyTrigger
  | RelationalDatabaseWriteLatencyTrigger
  | RelationalDatabaseCPUUtilizationTrigger
  | RelationalDatabaseFreeStorageTrigger
  | RelationalDatabaseFreeMemoryTrigger
  | RelationalDatabaseConnectionCountTrigger;

type RelationalDatabaseAlarmNotificationChannels =
  | SlackIntegration
  | SlackAppIntegration
  | MsTeamsIntegration
  | EmailIntegration
  | DiscordIntegration
  | WebhookIntegration
  | ConsoleChannelIntegration;
```

## Property: `trigger`

- Required: yes
- Type: `database-read-latency | database-write-latency | database-cpu-utilization | database-free-storage | database-free-memory | database-connection-count`

Choices:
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
