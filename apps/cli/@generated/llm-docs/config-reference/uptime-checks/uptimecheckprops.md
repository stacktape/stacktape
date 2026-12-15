# UptimeCheckProps API Reference

## TypeScript definition

```typescript
import type { BodyContainsAssertion, ConsoleChannelIntegration, EmailIntegration, SlackAppIntegration, StatusCodeAssertion, UptimeCheckEvaluation } from 'stacktape';

type UptimeCheckProps = {
  /** The URL to monitor. */
  url: string;
  /** Conditions the response must meet for the probe to count as successful. */
  assertions?: Array<UptimeCheckAssertions>;
  /** Temporarily pause the check without deleting it. */
  enabled?: boolean;
  /** How many consecutive failed or successful evaluations flip the check between up and down. */
  evaluation?: UptimeCheckEvaluation;
  /** Whether the probe follows HTTP redirects (up to 5). */
  followRedirects?: boolean;
  /** How often each monitoring region probes the URL, in seconds. */
  intervalSeconds?: 30 | 60;
  /** HTTP method used for the probe. */
  method?: "GET" | "HEAD";
  /** Where to send notifications when the check goes down or recovers. */
  notificationChannels?: Array<UptimeCheckNotificationChannels>;
  /** AWS regions the URL is probed from. */
  regions?: Array<"af-south-1" | "ap-east-1" | "ap-northeast-1" | "ap-northeast-2" | "ap-northeast-3" | "ap-south-1" | "ap-southeast-1" | "ap-southeast-2" | "ca-central-1" | "eu-central-1" | "eu-north-1" | "eu-south-1" | "eu-west-1" | "eu-west-2" | "eu-west-3" | "me-south-1" | "sa-east-1" | "us-east-1" | "us-east-2" | "us-west-1" | "us-west-2">;
  /** How long to wait for a response before the probe counts as failed, in seconds. */
  timeoutSeconds?: number;
};

/** Union choices used by the properties above. */
type UptimeCheckAssertions =
  | StatusCodeAssertion
  | BodyContainsAssertion;

type UptimeCheckNotificationChannels =
  | SlackAppIntegration
  | EmailIntegration
  | ConsoleChannelIntegration;
```

## Property: `url`

- Required: yes
- Type: `string`

The URL to monitor.

The check periodically sends an HTTP request to this URL from multiple AWS regions and alerts you when it
stops responding successfully. Use a literal URL, or reference a deployed resource's URL with
`$ResourceParam()`.

Must be a publicly reachable `https://` or `http://` URL. Monitoring of VPC-internal endpoints is not
supported yet.

## Property: `assertions`

- Required: no
- Type: `Array<status-code | body-contains>`

Conditions the response must meet for the probe to count as successful.

When omitted, any `2xx` or `3xx` status code counts as up. All listed assertions must pass.

TLS certificate expiry is tracked automatically on every `https://` check and shown on the
check's Console page; expiry alerts are planned.

Choices:
- `status-code` (`StatusCodeAssertion`) — Require the response to have one of the listed status codes.. Properties: `accepted: Array<number>`.
- `body-contains` (`BodyContainsAssertion`) — Require the response body to contain a text.. Properties: `value: string`.

## Property: `enabled`

- Required: no
- Type: `boolean`
- Default: `true`

Temporarily pause the check without deleting it.

A paused check keeps its history and incidents but stops probing and alerting. Useful during planned
maintenance.

## Property: `evaluation`

- Required: no
- Type: `UptimeCheckEvaluation`

How many consecutive failed or successful evaluations flip the check between up and down.

Failures must be confirmed by multiple monitoring regions within the same evaluation window before the
check is considered down — a blip in a single region never pages you.

## Property: `followRedirects`

- Required: no
- Type: `boolean`
- Default: `true`

Whether the probe follows HTTP redirects (up to 5).

When disabled, a `3xx` response is evaluated directly against your assertions.

## Property: `intervalSeconds`

- Required: no
- Type: `number: 30 | 60`
- Default: `60`

How often each monitoring region probes the URL, in seconds.

With the default 3 monitoring regions, an interval of `60` means the endpoint is probed 3 times per
minute in total (once per region).

## Property: `method`

- Required: no
- Type: `string: "GET" | "HEAD"`
- Default: `GET`

HTTP method used for the probe.

`HEAD` is cheaper for endpoints that support it (no response body is transferred), but `body-contains`
assertions require `GET`.

## Property: `notificationChannels`

- Required: no
- Type: `Array<slack-app | email | console-channel>`

Where to send notifications when the check goes down or recovers.

The Stacktape Console decides when a check is down and delivers its notifications, so an uptime check accepts
only destinations that hold no credentials: channels configured in the Console (`console-channel`), channels of
the Slack workspace connected through the Stacktape Slack app (`slack-app`), and `email`. To notify a Slack bot,
MS Teams, Discord or a webhook, create the channel in the Console and reference it with `console-channel`.
State changes always appear in the Console's monitoring history, even with no channels configured.

Choices:
- `slack-app` (`SlackAppIntegration`) — Notify a Slack channel through the Stacktape Slack app. No bot token in your config.. Properties: `channel: string`.
- `email` (`EmailIntegration`) — Send the notification by email.. Properties: `sender: string`, `recipient: string`.
- `console-channel` (`ConsoleChannelIntegration`) — Notify a channel configured in the Stacktape Console, referenced by its name.. Properties: `channelName: string`.

## Property: `regions`

- Required: no
- Type: `Array<string: "af-south-1" | "ap-east-1" | "ap-northeast-1" | "ap-northeast-2" | "ap-northeast-3" | "ap-south-1" | "ap-southeast-1" | "ap-southeast-2" | "ca-central-1" | "eu-central-1" | "eu-north-1" | "eu-south-1" | "eu-west-1" | "eu-west-2" | "eu-west-3" | "me-south-1" | "sa-east-1" | "us-east-1" | "us-east-2" | "us-west-1" | "us-west-2">`

AWS regions the URL is probed from.

Probes run from lightweight monitoring functions in these regions of your own AWS account. Using multiple
distant regions gives you an outside view per geography and prevents a single region's network blip from
triggering a false alert.

When omitted, the check runs from the stack's region plus two distant regions.

## Property: `timeoutSeconds`

- Required: no
- Type: `number`
- Default: `10`

How long to wait for a response before the probe counts as failed, in seconds.

Allowed range: 1 to 30.

Probes run inside shared per-minute workers. When a worker is near its time budget — many slow
checks at once, or 30-second-interval checks sharing the region — a probe that cannot get its
full timeout is dropped for that tick instead of being reported as down.
