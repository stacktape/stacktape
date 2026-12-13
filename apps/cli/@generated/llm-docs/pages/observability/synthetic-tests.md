# Synthetic Tests

A synthetic test runs your script on a schedule from AWS CloudWatch Synthetics in your own account and can alert you when a run fails. Where an [uptime check](/observability/uptime-checks) asks "does the endpoint respond?", a synthetic test verifies a whole flow: sign-in, checkout, a multi-step API sequence with assertions.

## When to use

Write a synthetic test for the handful of flows whose breakage costs you customers, typically sign-up, sign-in, and payment. One browser test per critical flow in production is usually enough; each additional test adds real monthly cost (see below).

## When NOT to use

- **"Is it up?"** An [uptime check](/observability/uptime-checks) answers that for a fraction of the cost.
- **Pre-deploy verification:** synthetic tests monitor continuously; they do not gate deployments.
- **Load testing:** canaries run one execution at a time, on a schedule.

## Configuration

```yaml
resources:
  checkoutFlow:
    type: synthetic-test
    properties:
      test:
        type: browser
        properties:
          scriptPath: ./e2e/checkout.canary.ts
      scheduleRate: rate(15 minutes) # default rate(5 minutes)
      timeoutSeconds: 60 # default 60
      memory: 1024 # default 1024
      environment:
        - name: BASE_URL
          value: https://app.example.com
      notificationChannels:
        - type: console-channel
          properties:
            channelName: on-call-slack
```

`test.type` is `browser` (drives a real Chromium browser with [Playwright](https://playwright.dev)) or `api` (HTTP calls with per-step timing; no browser, so runs are faster and cheaper).

## Writing the script

TypeScript works out of the box; Stacktape bundles the script at deploy time. Imports of your own helper files are allowed; npm packages are not, except the ones the Synthetics runtime provides.

A browser test exports a `handler` and gets the browser from the runtime's `synthetics` helper:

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

A run fails when the handler throws (including failed `expect` assertions). Screenshots written to `/tmp` are stored with the run's results in your deployment bucket. `retentionDays` (default 31) controls how long the pass/fail run history is kept; the S3 artifacts themselves and the canary's logs are not auto-deleted by AWS.

An `api` test uses `executeHttpStep` so every step gets its own timing and success metrics:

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

Stacktape creates a CloudWatch alarm on the test's success rate. It fires when the average drops below 100% and recovers when the average returns to 100%. The alarm period matches the `rate(...)` interval or is one hour for `cron(...)`. Missing data leaves the alarm in its last state, so a stopped canary does not page you. Check its status on the Synthetics page.

Set at least one `notificationChannels` entry to send [alarm notifications](/observability/alarms#notification-targets) on failure and recovery. The first passing run of a new test sends no recovery notification. The stack delivers inline channels, and the Console delivers `console-channel` and `slack-app` notifications and lists them in Sent alerts. Stacktape suppresses alarm notifications while a [stage sleeps](/managing-costs/sleeping-stages#alarms-and-uptime-checks).

## What leaves your AWS account

Run results, screenshots and the canary's logs stay in your account. The Console's Synthetics page reads them from your account in your browser, with short-lived credentials, and Stacktape's servers do not store them.

On a Console-connected stack with at least one `notificationChannels` entry, the stack reports failures and recoveries to the Console. The event includes the event ID, test and alarm names, project, stage, region, stack name, state, time, alarm description, trigger type, comparison, statistic, unit, and AWS links to the alarm and canary. It also includes `console-channel` names and `slack-app` channel names, channel IDs and connection IDs. The stack's service Lambda delivers inline notifications (Slack, Microsoft Teams, Discord, email and webhooks) from your account, so their tokens, webhook URLs and secrets stay there.

## Cost

CloudWatch Synthetics charges roughly $0.0012 per run (first 100 runs each month are free), plus the underlying Lambda, S3 and CloudWatch Logs usage. A browser test at `rate(5 minutes)` runs about 8,900 times a month: roughly $11 in run charges and $15–20 all-in. An `api` test runs shorter and lands closer to $11–13. Slower schedules cost proportionally less: `rate(15 minutes)` is about a third of that.

## Limits

- Schedules between `rate(1 minute)` and `rate(1 hour)`, or a six-field `cron(...)` expression. For cron schedules, AWS rejects a timeout longer than the gap between runs.
- Run timeout between 3 and 840 seconds, never above the schedule interval.
- Bundled scripts can be up to 250 KB each and 600 KB per stack because they ship inside the CloudFormation template.
- Environment variable names must start with a letter, use only letters, digits and `_`, and avoid the reserved `AWS_`/Lambda runtime names; the combined limit is 4 KB.
- Memory between 960 and 3008 MB (multiples of 64).
- Synthetic tests are skipped in [dev mode](/local-development/dev-mode-overview).
- Renaming a synthetic test replaces its canary, and the run history starts over.
