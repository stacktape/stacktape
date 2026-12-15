# DurableWorkflowAlarm API Reference

## TypeScript definition

```typescript
import type { AlarmEvaluation, ConsoleChannelIntegration, DiscordIntegration, DurableWorkflowFailedRunsTrigger, DurableWorkflowTimedOutRunsTrigger, EmailIntegration, LambdaDurationTrigger, LambdaErrorRateTrigger, MsTeamsIntegration, SlackAppIntegration, SlackIntegration, WebhookIntegration } from 'stacktape';

type DurableWorkflowAlarm = {
  trigger: DurableWorkflowAlarmTrigger;
  /** Custom alarm description used in notification messages and the AWS console. */
  description?: string;
  /** How long and how often to evaluate the metric before triggering. */
  evaluation?: AlarmEvaluation;
  /** Whether alarm state changes should appear in monitoring history. */
  includeInHistory?: boolean;
  /** Where to send notifications when the alarm fires and when it recovers. */
  notificationChannels?: Array<DurableWorkflowAlarmNotificationChannels>;
};

/** Union choices used by the properties above. */
type DurableWorkflowAlarmTrigger =
  | LambdaErrorRateTrigger
  | LambdaDurationTrigger
  | DurableWorkflowFailedRunsTrigger
  | DurableWorkflowTimedOutRunsTrigger;

type DurableWorkflowAlarmNotificationChannels =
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
- Type: `lambda-error-rate | lambda-duration | durable-workflow-failed-runs | durable-workflow-timed-out-runs`

Choices:
- `lambda-error-rate` (`LambdaErrorRateTrigger`) — Triggers an alarm when the percentage of failed function invocations exceeds the threshold.. Properties: `thresholdPercent: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`.
- `lambda-duration` (`LambdaDurationTrigger`) — Triggers an alarm when function execution time exceeds the threshold (in milliseconds).. Properties: `thresholdMilliseconds: number`, `comparisonOperator?: string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`, `statistic?: string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`.
- `durable-workflow-failed-runs` (`DurableWorkflowFailedRunsTrigger`) — Triggers an alarm when a run of the durable workflow fails.
- `durable-workflow-timed-out-runs` (`DurableWorkflowTimedOutRunsTrigger`) — Triggers an alarm when a run of the durable workflow exceeds its run timeout.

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
