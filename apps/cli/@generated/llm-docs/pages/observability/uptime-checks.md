# Uptime Checks

Uptime checks probe public HTTP endpoints from multiple AWS regions inside your own AWS account and alert you before users notice an outage. Stacktape runs a small shared prober Lambda in each region, so there is no external monitoring vendor or per-check subscription fee.

Add one check per public-facing production service (APIs, web apps, webhook receivers). For multi-step user flows like sign-in or checkout, use [synthetic tests](/observability/synthetic-tests); for VPC-internal services, probers cannot reach private endpoints over the internet.

## Viewing results in the Console

Open **Observability -> Uptime** in the Console to see every check's live status, 24-hour availability strip, average latency, and TLS certificate expiry warnings. Click a check to view its per-region **Regions** table, latency history, **Incidents** timeline, and quick links to **Logs**, **Failed traces**, **Errors**, and **Metrics**.

## Configuration

The only required property is `url`:


Example (TypeScript):

```typescript
import { defineConfig, UptimeCheck } from 'stacktape';

export default defineConfig(() => {
  const apiHealth = new UptimeCheck({
    url: 'https://api.example.com/health'
  });

  return {
    resources: {
      apiHealth
    }
  };
});
```


A full example with assertions, evaluation thresholds, regions, and notifications:


Example (TypeScript):

```typescript
import {
  defineConfig,
  BodyContainsAssertion,
  ConsoleChannelIntegration,
  StatusCodeAssertion,
  UptimeCheck
} from 'stacktape';

export default defineConfig(() => {
  const apiHealth = new UptimeCheck({
    url: 'https://api.example.com/health',
    method: 'GET', // GET or HEAD, defaults to GET
    intervalSeconds: 60, // 30 or 60, defaults to 60
    timeoutSeconds: 10, // Default
    followRedirects: true, // Default
    assertions: [
      new StatusCodeAssertion({
        accepted: [200, 204]
      }),
      new BodyContainsAssertion({
        value: '"status":"ok"'
      })
    ],
    evaluation: {
      consecutiveFailures: 3, // Defaults to 2
      consecutiveSuccesses: 2 // Default
    },
    regions: ['eu-west-1', 'us-east-1', 'ap-southeast-1'],
    notificationChannels: [
      new ConsoleChannelIntegration({
        channelName: 'on-call-slack'
      })
    ]
  });

  return {
    resources: {
      apiHealth
    }
  };
});
```


- **Defaults:** Without `assertions`, any 2xx or 3xx status passes. Without `regions`, Stacktape probes from three regions (the stack's region plus two distant regions).
- **Pause without losing history:** Set `enabled: false`.

### Notification channels

Uptime checks accept three credential-free channel types so bot tokens and webhook URLs never leave your Console settings:

- `console-channel`: references a channel created on **Alerting -> Channels** by name (Slack with own bot token, Microsoft Teams, Discord, webhooks). See [alert channels](/observability/alert-channels).
- `slack-app`: a channel in your connected Stacktape Slack workspace (for example `#alerts`).
- `email`: a `sender` and `recipient` address.

Inline `slack`, `ms-teams`, `discord`, and `webhook` blocks (which [alarms](/observability/alarms) accept) are rejected here; create the channel in the Console once and reference it by name instead:


Example (TypeScript):

```typescript
import { defineConfig, ConsoleChannelIntegration, SlackAppIntegration, UptimeCheck } from 'stacktape';

export default defineConfig(() => {
  const apiHealth = new UptimeCheck({
    url: 'https://api.example.com/health',
    notificationChannels: [
      new ConsoleChannelIntegration({
        channelName: 'on-call-slack'
      }),
      new SlackAppIntegration({
        channel: '#alerts'
      })
    ]
  });

  return {
    resources: {
      apiHealth
    }
  };
});
```


Without `notificationChannels`, failures still open [incidents](/observability/incidents) in the Console.

## How it works

One region that can't reach you is usually that region's network. The check goes down, and alerts you, only when a second region fails too:


> Picture: An example of an uptime check that runs every minute from three regions. Between minutes 1 and 4 only us-east-1 fails, so the check stays up and nobody is alerted. At minute 7 both eu-west-1 and us-east-1 start to fail. After their second failed probe in a row, at minute 8, the check goes down and the incident opens. The endpoint answers again from minute 11, and after two good probes the check is up at minute 12.


- **Multi-region quorum:** A check probes every 30 or 60 seconds and is marked down only when at least two regions fail at the same time (for multi-region checks; a region stays failing for up to 10 minutes after its last failing report) across `consecutiveFailures` consecutive evaluations. Recovery requires `consecutiveSuccesses` consecutive passing evaluations.
- **Silent-prober detection:** If a prober stops reporting (for example, if deleted manually), the Console opens a monitoring-silent incident so a dead monitor never looks healthy.
- **Sleeping stages:** Probes on a [sleeping stage](/managing-costs/sleeping-stages#alarms-and-uptime-checks) count neither as failures nor successes.
- **Cleanup:** Deleting the check or stack stops probing; the idle shared prober Lambda costs nothing meaningful.

## What leaves your AWS account

| When | Data sent to Stacktape Console |
|---|---|
| On deploy | Project, stage, check definition (name, revision, enabled, URL, method, interval, timeout, redirect setting, assertions, regions, thresholds) and credential-free `notificationChannels` metadata. |
| Every probe | Project, stage, check name, region, up/down result, HTTP status, total latency plus DNS/connect/TLS/TTFB timings, failure reason (up to 500 chars), and TLS cert expiry date. |

Response bodies are evaluated inside the prober Lambda in your AWS account for `body-contains` assertions and are never sent to Stacktape.

## Limits

- Supports `GET` and `HEAD` only (no request bodies).
- Up to **100** uptime checks per stack and **5** regions per check. Keep high-`timeoutSeconds` checks few, since each region's shared prober has a bounded per-minute budget (probes that cannot fit their full timeout are dropped rather than falsely marked down).
- `body-contains` reads up to **512 KB** of response body; asserted text is capped at **2,000** characters.
- Skipped in [dev mode](/local-development/dev-mode-overview).
