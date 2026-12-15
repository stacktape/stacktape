# SyntheticTestProps API Reference

## TypeScript definition

```typescript
import type { ConsoleChannelIntegration, DiscordIntegration, EmailIntegration, EnvironmentVar, MsTeamsIntegration, SlackAppIntegration, SlackIntegration, SyntheticApiTest, SyntheticBrowserTest, WebhookIntegration } from 'stacktape';

type SyntheticTestProps = {
  /** What the test does: drive a real browser, or call APIs directly. */
  test: SyntheticTestTest;
  /** Environment variables available to the test script. */
  environment?: Array<EnvironmentVar>;
  /** Memory available to the test run, in MB. */
  memory?: number;
  /** Where to send an alert when the test starts failing (and when it recovers). */
  notificationChannels?: Array<SyntheticTestNotificationChannels>;
  /** How long run results (pass/fail history and reports) are kept, in days. */
  retentionDays?: number;
  /** How often the test runs. */
  scheduleRate?: string;
  /** How long one run may take before it counts as failed, in seconds. */
  timeoutSeconds?: number;
};

/** Union choices used by the properties above. */
type SyntheticTestTest =
  | SyntheticBrowserTest
  | SyntheticApiTest;

type SyntheticTestNotificationChannels =
  | SlackIntegration
  | SlackAppIntegration
  | MsTeamsIntegration
  | EmailIntegration
  | DiscordIntegration
  | WebhookIntegration
  | ConsoleChannelIntegration;
```

## Property: `test`

- Required: yes
- Type: `browser | api`

What the test does: drive a real browser, or call APIs directly.

A synthetic test runs your script on a schedule from AWS CloudWatch Synthetics in your own
account, and alerts you when a run fails. Use it to continuously verify flows a simple uptime
check cannot: sign-in, checkout, a multi-step API sequence with assertions.

`browser` — the script drives a real Chromium browser with
[Playwright](https://playwright.dev). Screenshots taken during the run are stored with each
run's results.
`api` — the script makes HTTP calls with per-step timing and assertions; no browser starts,
so runs are faster and cheaper.

Choices:
- `browser` (`SyntheticBrowserTest`) — Run a Playwright script in a real browser.. Properties: `scriptPath: string`.
- `api` (`SyntheticApiTest`) — Run a script that makes HTTP calls, without a browser.. Properties: `scriptPath: string`.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables available to the test script.

Available via `process.env` in the script. Values are limited to 4 KB in total and are not
encrypted — put secrets in [Stacktape secrets](https://docs.stacktape.com/configuration/secrets/)
and reference them with `$Secret()` instead of pasting them here.

## Property: `memory`

- Required: no
- Type: `number`
- Default: `1024`

Memory available to the test run, in MB.

Between 960 and 3008, in multiples of 64. Browser tests are memory-hungry; raise this if runs
die without a script error.

## Property: `notificationChannels`

- Required: no
- Type: `Array<slack | slack-app | ms-teams | email | discord | webhook | console-channel>`

Where to send an alert when the test starts failing (and when it recovers).

Accepts the same channels as alarms and uptime checks: inline `slack`, `ms-teams`, `discord`,
`email` or `webhook` definitions, or `console-channel` references to channels managed in the
Stacktape Console. Without a channel, failures are still visible in the Console.

Choices:
- `slack` (`SlackIntegration`) — Notify a Slack channel with the bot token of your own Slack app.. Properties: `conversationId: string`, `accessToken: string`.
- `slack-app` (`SlackAppIntegration`) — Notify a Slack channel through the Stacktape Slack app. No bot token in your config.. Properties: `channel: string`.
- `ms-teams` (`MsTeamsIntegration`) — Notify a Microsoft Teams channel through an incoming webhook.. Properties: `webhookUrl: string`.
- `email` (`EmailIntegration`) — Send the notification by email.. Properties: `sender: string`, `recipient: string`.
- `discord` (`DiscordIntegration`) — Notify a Discord channel through a webhook.. Properties: `webhookUrl: string`.
- `webhook` (`WebhookIntegration`) — Send the notification to your own URL as an HTTP POST request.. Properties: `url: string`, `secret?: string`, `headers?: unknown`.
- `console-channel` (`ConsoleChannelIntegration`) — Notify a channel configured in the Stacktape Console, referenced by its name.. Properties: `channelName: string`.

## Property: `retentionDays`

- Required: no
- Type: `number`
- Default: `31`

How long run results (pass/fail history and reports) are kept, in days.

Between 1 and 455. Applies to both successful and failed runs.

This controls the CloudWatch Synthetics run history. Artifacts the runs produce — screenshots
and HAR files stored in the stack's deployment bucket, and the canary's CloudWatch logs — are
not deleted automatically by AWS; clean them up manually if storage cost matters.

## Property: `scheduleRate`

- Required: no
- Type: `string`
- Default: `rate(5 minutes)`

How often the test runs.

Accepts `rate(n minutes)` (between `rate(1 minute)` and `rate(1 hour)`) or a
`cron(...)` expression.

Cost scales with frequency: CloudWatch Synthetics charges ~$0.0012 per run, so a browser test
at `rate(5 minutes)` costs about $11/month in run charges plus a few dollars of Lambda and
storage — budget roughly $15–20/month. An `api` test runs shorter and lands closer to
$11–13/month. Slower schedules cost proportionally less.

## Property: `timeoutSeconds`

- Required: no
- Type: `number`
- Default: `60`

How long one run may take before it counts as failed, in seconds.

Between 3 and 840 seconds, and never more than the schedule interval.
