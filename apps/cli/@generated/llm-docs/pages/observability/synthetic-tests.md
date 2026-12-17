# Synthetic Tests

Synthetic tests run Playwright browser scripts or multi-step HTTP API scripts on a schedule using AWS CloudWatch Synthetics in your own AWS account. Where an [uptime check](/observability/uptime-checks) checks whether an endpoint responds, a synthetic test verifies a full customer flow such as sign-in or checkout.

Use synthetic tests sparingly for the few critical production flows whose failure directly costs you customers. Do not use them for simple health checks (use [uptime checks](/observability/uptime-checks)), pre-deploy gates, or load testing.

## Viewing results in the Console

Open **Observability -> Synthetics** in the Console to see pass/fail verdicts, filter by status (**Failing**, **Passing**, **Waiting for first run**, **Stopped**), and catch missed schedules. Click a test to inspect its **Runs** history, per-run durations, Playwright failure screenshots, and quick links to **Logs**, **Failed traces**, **Errors**, and **Metrics**.


## Configuration


Example (TypeScript):

```typescript
import {
  defineConfig,
  ConsoleChannelIntegration,
  SyntheticBrowserTest,
  SyntheticTest
} from 'stacktape';

export default defineConfig(() => {
  const checkoutFlow = new SyntheticTest({
    test: new SyntheticBrowserTest({
      scriptPath: './e2e/checkout.canary.ts'
    }),
    scheduleRate: 'rate(15 minutes)', // Defaults to rate(5 minutes)
    timeoutSeconds: 60, // Default
    memory: 1024, // Default
    environment: [{ name: 'BASE_URL', value: 'https://app.example.com' }],
    notificationChannels: [
      new ConsoleChannelIntegration({
        channelName: 'on-call-slack'
      })
    ]
  });

  return {
    resources: {
      checkoutFlow
    }
  };
});
```


Choose the test class in TypeScript or set `test.type` in YAML.

- `SyntheticBrowserTest` (`browser`) drives real Chromium with [Playwright](https://playwright.dev).
- `SyntheticApiTest` (`api`) runs HTTP calls with per-step timing and no browser overhead (faster and cheaper).

## Writing the script

TypeScript works out of the box and is bundled at deploy time. You can import your own local helper files, but not external npm packages beyond what the CloudWatch Synthetics runtime provides.

### Browser test (`browser`)

Export `handler` and launch Chromium through `@aws/synthetics-playwright`. Throwing an error (including a failed `expect` assertion) fails the run. Screenshots saved to `/tmp` are uploaded to your deployment bucket alongside run artifacts.

```ts
import { synthetics } from '@aws/synthetics-playwright';
import { expect } from '@playwright/test';

export const handler = async () => {
  try {
    const browser = await synthetics.launch();
    const page = await synthetics.newPage(browser);
    await page.goto(process.env.BASE_URL, { timeout: 30000 });
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.screenshot({ path: '/tmp/signin.png' });
    expect(await page.title()).toContain('Sign in');
  } finally {
    await synthetics.close();
  }
};
```

`retentionDays` (default `31`) controls how long AWS keeps pass/fail run history; S3 artifacts and canary logs are not auto-deleted by AWS.

### API test (`api`)

Use `executeHttpStep` so each step records its own timing and status metrics:

```ts
const synthetics = require('Synthetics');

exports.handler = async () => {
  await synthetics.executeHttpStep('health', {
    hostname: 'api.example.com',
    method: 'GET',
    path: '/health',
    protocol: 'https:'
  });
};
```

## Failure alerts

Stacktape attaches a CloudWatch alarm to the canary's success rate. It fires whenever the average drops below 100% and recovers at 100% (period matches `rate(...)`, or 1 hour for `cron(...)`). Missing data keeps the alarm in its previous state, so a stopped canary does not page you.

Add at least one `notificationChannels` entry to receive [alarm notifications](/observability/alarms#notification-targets) and open [incidents](/observability/incidents) on failure. The first passing run of a new test sends no recovery alert, and alarm notifications are suppressed while a [stage sleeps](/managing-costs/sleeping-stages#alarms-and-uptime-checks).

## Cost

How often a test runs decides most of its price:


CloudWatch Synthetics bills roughly **$0.0012 per run** (first 100 runs/month free) plus Lambda, S3, and CloudWatch Logs usage:

- `rate(5 minutes)` (~8,900 runs/month): **~$15–20/month** for a browser test, **~$11–13/month** for an API test.
- `rate(15 minutes)`: roughly one-third of that.

## What leaves your AWS account

Run artifacts, Playwright screenshots, and canary logs stay in your AWS account; the Console reads them directly in your browser using short-lived credentials.

When `notificationChannels` is configured, failure and recovery alarm events are reported to the Console (event ID, test/alarm names, project, stage, region, stack name, state, timestamp, alarm metadata, AWS links, and `console-channel` / `slack-app` target identifiers). Inline Slack, Teams, Discord, email, and webhook notifications are sent by a service Lambda inside your AWS account, keeping their tokens and webhook URLs in your account.

## Limits

- **Schedule:** `rate(1 minute)` to `rate(1 hour)`, or a six-field `cron(...)` expression (timeout cannot exceed the gap between runs).
- **Timeout:** 3–840 seconds, never longer than the schedule interval.
- **Memory:** 960–3,008 MB in 64 MB increments (default `1024`).
- **Script size:** Bundled script up to **250 KB** each and **600 KB** per stack (embedded in CloudFormation).
- **Environment variables:** Letters, digits, and `_` (starting with a letter, no reserved `AWS_` names); 4 KB combined limit.
- **Lifecycle:** Skipped in [dev mode](/local-development/dev-mode-overview). Renaming a synthetic test replaces the canary and resets its run history.
