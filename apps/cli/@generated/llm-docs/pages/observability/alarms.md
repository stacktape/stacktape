# Alarms

Stacktape alarms watch CloudWatch metrics on deployed resources. Define an alarm on a resource in your stack config and deploy to apply it. `stacktape dev` skips alarms.

When an alarm fires on an awake stage, Stacktape notifies its configured `notificationChannels`. If the stack is connected to the [Stacktape Console](/stacktape-console/console-overview) and `includeInHistory` is `true` (the default), the Console records the state change. The alarm can open or join an [incident](/observability/incidents), which [notification rules](/observability/notifications) can route to [alert channels](/observability/alert-channels).

## When to use

Choose the metric that tells you when to investigate.

- **Lambda error rate:** catch deployment regressions or upstream failures within minutes.
- **Database CPU and free storage:** catch saturation before connections time out or disks fill.
- **API error rate:** detect increases in the combined rate of 4xx and 5xx responses. On an Application Load Balancer, the alarm counts responses from the targets.
- **SQS activity:** detect messages sent to a queue that should stay empty.

For production stages, start with error-rate alarms on public APIs and CPU alarms on relational databases. Review threshold changes alongside your code and deploy them together.

## When NOT to use

- **Debugging a single request:** use [logs](/observability/logs) and [`stacktape logs`](/cli/logs).
- **Inspecting trends over weeks:** use [metrics](/observability/metrics) in the Console.
- **Tracking application exceptions:** [error tracking](/observability/error-tracking) groups individual runtime errors from your code; alarms watch aggregate CloudWatch metrics.
- **Cost alerts:** use [budgets](/managing-costs/budgets) for monthly account or stage limits or [spend protection](/managing-costs/spend-protection) for per-resource spend spikes.

## Supported resources

Define alarms inline with the `alarms` property on these resources:

| Resource | Config property | Accepted alarm triggers |
|---|---|---|
| [Lambda function](/resources/compute/lambda-function) | `alarms` | `lambda-error-rate`, `lambda-duration` |
| [Durable workflow](/resources/compute/durable-workflow) | `alarms` | `lambda-error-rate`, `lambda-duration`, `durable-workflow-failed-runs`, `durable-workflow-timed-out-runs` |
| [Relational database](/resources/databases/relational-database) | `alarms` | `database-cpu-utilization`, `database-connection-count`, `database-read-latency`, `database-write-latency`, `database-free-storage`, `database-free-memory` |
| [Web service](/resources/compute/web-service) | `alarms` | `http-api-gateway-error-rate`, `http-api-gateway-latency` with default load balancing; Application Load Balancer triggers with `application-load-balancer` |
| [Convex](/resources/compute/convex) | `alarms` | Application Load Balancer triggers and Relational Database triggers |
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `alarms` | `http-api-gateway-error-rate`, `http-api-gateway-latency` |
| [Application Load Balancer](/resources/networking/application-load-balancer) | `alarms` | `application-load-balancer-error-rate`, `application-load-balancer-unhealthy-targets`, `application-load-balancer-custom` |
| [SQS queue](/resources/messaging/sqs-queue) | `alarms` | `sqs-queue-received-messages-count`, `sqs-queue-not-empty` |

## Trigger types

### Lambda function triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `lambda-error-rate` | `thresholdPercent` | % | n/a | `GreaterThanThreshold` |
| `lambda-duration` | `thresholdMilliseconds` | ms | `avg` | `GreaterThanThreshold` |

### Durable workflow triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `durable-workflow-failed-runs` | *(none)* | — | `sum` | `GreaterThanThreshold` |
| `durable-workflow-timed-out-runs` | *(none)* | — | `sum` | `GreaterThanThreshold` |

Stacktape deploys both run alarms by default for each [durable workflow](/resources/compute/durable-workflow). Defining one yourself replaces the built-in alarm for that trigger, for example to attach `notificationChannels`. Both triggers require `period: 60` and at least five evaluation periods. By default, one failed or timed-out run in the last five minutes breaches the corresponding alarm.

### Relational database triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `database-cpu-utilization` | `thresholdPercent` | % | `avg` | `GreaterThanThreshold` |
| `database-connection-count` | `thresholdCount` | count | `avg` | `GreaterThanThreshold` |
| `database-read-latency` | `thresholdSeconds` | s | `avg` | `GreaterThanThreshold` |
| `database-write-latency` | `thresholdSeconds` | s | `avg` | `GreaterThanThreshold` |
| `database-free-storage` | `thresholdMB` | MB | `min` | `LessThanThreshold` |
| `database-free-memory` | `thresholdMB` | MB | `avg` | `LessThanThreshold` |

Aurora clusters don't support `database-free-storage`. Aurora Serverless v2 also excludes `database-free-memory`.

All threshold-based triggers default to `GreaterThanThreshold` except `database-free-storage` and `database-free-memory`, which default to `LessThanThreshold` so they fire when free storage or memory drops below the threshold.

### HTTP API Gateway triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `http-api-gateway-error-rate` | `thresholdPercent` | % | n/a | `GreaterThanThreshold` |
| `http-api-gateway-latency` | `thresholdMilliseconds` | ms | `avg` | `GreaterThanThreshold` |

### Application Load Balancer triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `application-load-balancer-error-rate` | `thresholdPercent` | % | n/a | `GreaterThanThreshold` |
| `application-load-balancer-unhealthy-targets` | `thresholdPercent` | % | n/a | `GreaterThanThreshold` |
| `application-load-balancer-custom` | `threshold` (+ `metric`) | varies | `avg` | `GreaterThanThreshold` |

`application-load-balancer-custom` alarms on any supported ALB CloudWatch metric by specifying `metric` and `threshold`; see the [API reference](#api-reference). `application-load-balancer-unhealthy-targets` also accepts `onlyIncludeTargets` to scope monitoring to specific container services behind the load balancer.

### SQS queue triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `sqs-queue-received-messages-count` | `thresholdCount` | count | `avg` | `GreaterThanThreshold` |
| `sqs-queue-not-empty` | *(none)* | — | — | `GreaterThanThreshold` |

`sqs-queue-not-empty` checks whether the sum of visible, in-flight, received, and sent message counts exceeds zero. Even if consumers empty the queue before the period ends, a send or receive can still trigger the alarm.

### Customizing comparison and statistic

Most threshold-based triggers accept two optional overrides:

- **`comparisonOperator`:** `GreaterThanThreshold`, `GreaterThanOrEqualToThreshold`, `LessThanThreshold`, or `LessThanOrEqualToThreshold`.
- **`statistic`:** `avg`, `min`, `max`, `sum`, `p90`, `p95`, or `p99`. Available on triggers that aggregate over time; error-rate triggers compute a ratio directly and do not expose `statistic`.

## Defining alarms on resources

Define alarms inline on each resource under `alarms`. Each entry specifies a `trigger` and optionally `evaluation`, `description`, `includeInHistory`, and `notificationChannels`.

### Lambda function alarms

This example fires when more than 5% of invocations fail:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    alarms: [
      {
        trigger: {
          type: 'lambda-error-rate',
          properties: {
            thresholdPercent: 5
          }
        }
      }
    ]
  });

  return { resources: { api } };
});
```


### Database alarms

This [relational database](/resources/databases/relational-database) example combines a CPU alarm with a free-storage alarm. The CPU alarm ignores a single brief spike.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: '$Secret(db-password)'
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    alarms: [
      {
        trigger: {
          type: 'database-cpu-utilization',
          properties: { thresholdPercent: 80 }
        },
        evaluation: {
          period: 300,
          evaluationPeriods: 3,
          breachedPeriods: 2
        }
      },
      {
        trigger: {
          type: 'database-free-storage',
          properties: { thresholdMB: 1000 }
        }
      }
    ]
  });

  return { resources: { mainDb } };
});
```


The CPU alarm checks three 5-minute periods and fires if at least two breach 80%. The free-storage alarm needs only one 60-second period below its threshold.

### Multiple alarms with notifications

This example adds two alarms to one Lambda function and sends error-rate alerts to Slack:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    alarms: [
      {
        trigger: {
          type: 'lambda-error-rate',
          properties: { thresholdPercent: 5 }
        },
        description: 'API error rate exceeds 5%',
        evaluation: {
          period: 60,
          evaluationPeriods: 3,
          breachedPeriods: 2
        },
        notificationChannels: [
          {
            type: 'slack',
            properties: {
              conversationId: 'C01234ABCDE',
              accessToken: '$Secret(slack-bot-token)'
            }
          }
        ]
      },
      {
        trigger: {
          type: 'lambda-duration',
          properties: {
            thresholdMilliseconds: 5000,
            statistic: 'p95'
          }
        },
        description: 'P95 duration exceeds 5s'
      }
    ]
  });

  return { resources: { api } };
});
```


The `description` property adds context to notification messages. The `statistic: 'p95'` override on the duration alarm fires only when the 95th percentile exceeds the threshold, filtering out occasional slow invocations.

## Evaluation windows

The `evaluation` block controls how CloudWatch evaluates a metric before firing, filtering out brief spikes while catching sustained issues:

| Property | Default | Description |
|---|---|---|
| `period` | `60` | Duration of one evaluation window in seconds. Must be a multiple of 60. |
| `evaluationPeriods` | `1` | How many recent periods to look at (`5` by default and at least `5` for durable workflow run alarms). |
| `breachedPeriods` | `1` for workflow run alarms, otherwise omitted | How many periods must breach the threshold. Set this explicitly for a custom evaluation window. It can't exceed `evaluationPeriods`. |

For example, with `period: 300`, `evaluationPeriods: 5`, and `breachedPeriods: 3`, at least three of the last five 5-minute periods must breach the threshold.

For production error-rate alarms, try `period: 60`, `evaluationPeriods: 3`, and `breachedPeriods: 2` to ignore a single bad minute. The default free-storage alarm needs only one period below its threshold.

## Notification targets

Configure `notificationChannels` on an alarm to send messages when it fires and when it recovers.

Inline targets (`slack`, `ms-teams`, `discord`, `email`, and `webhook`) are sent by the stack's own service Lambda from your AWS account. The Lambda reads `$Secret` and secure SSM values at send time; tokens, webhook URLs, signing secrets, and headers are never sent to Stacktape. Email goes through Amazon SES in your account from the `sender` address. Microsoft Teams, Discord, and webhook receivers get the same request format as from a Console [alert channel](/observability/alert-channels). A webhook request carries the alarm's EventBridge event ID as `id`, so receivers can deduplicate retries.

The service Lambda sends inline notifications when the alarm fires and when it returns to `OK` after firing. A new alarm's first evaluation to `OK` sends nothing. If one inline target fails, the Lambda retries only that target. Muting an incident in the Console doesn't silence inline targets.

To reuse a named Console [alert channel](/observability/alert-channels), add a `console-channel` entry to `notificationChannels`. The Console delivers `console-channel` and `slack-app` targets with the credentials it stores (both require a Console connection and `includeInHistory: true`):


Example (YAML):

```yaml
notificationChannels:
  - type: console-channel
    properties:
      channelName: production-alerts
```


An alarm reported to the Console while the stage is awake can open or join an [incident](/observability/incidents). If [notification rules](/observability/notifications) already route incidents to a destination, adding it to `notificationChannels` can send duplicate alerts.

### Alarm description

Set `description` on an alarm to include custom context in notifications and the AWS console, making multiple alarms on the same resource easy to tell apart.

### History tracking

The `includeInHistory` property controls whether alarm state changes should appear in monitoring history. It defaults to `true`. Set it to `false` on noisy development-stage alarms that would clutter the history view. Such an alarm is not reported to the Console, so it opens no incident. Its inline targets are still notified. `console-channel` and `slack-app` targets need history, and the deploy refuses an alarm that combines them with `includeInHistory: false`.

### What leaves your AWS account

When an alarm with history changes state, the stack's service Lambda sends the Console the alarm event: the alarm name and trigger type, the project, stage and region, the new state and its time, the alarm's description, ARN and condition (comparison, statistic and unit), the stack name, the affected resource with its AWS console link, a link to the alarm, and the EventBridge event ID. It also sends the `console-channel` names and resolved `slack-app` channel IDs, which the Console delivers. Inline targets and their settings stay in your account.

## Migrating legacy Console alarm rules

The Console no longer creates or edits alarm rules. Existing rules appear under **Legacy alarm rules** on the Alarms page. They keep applying to matching deployments until the stack defines its alarms in configuration.

Run `stacktape alarm export` to print those rules as config entries, including their project and stage scope. Add each entry to the `alarms` list of every resource it should monitor, preserve stage-specific behavior with [stage-based configuration](/configuration/stages-and-environments), and deploy each affected stage. Verify the resulting alarms before deleting the legacy rule in the Console.

`disabledGlobalAlarms` excludes named legacy rules from a resource while you migrate. For new alarms, edit the resource's `alarms` list directly.

## Viewing alarm states

### CLI

Use [`stacktape alarm list`](/cli/alarms) to inspect alarms from the CLI. See the [CLI reference](/cli/alarms) for flags and output details.

```bash
stacktape alarm list --stage production --region eu-west-1
```

`INSUFFICIENT_DATA` usually means the resource has not emitted enough metric data yet (common right after a deploy or on low-traffic resources), not that the alarm is misconfigured.

### Console

The Console's **Alarms** page shows deployed alarms and their states across projects and stages. Open an alarm to inspect its state history. To change thresholds or evaluation windows, edit your stack config and deploy.

## Alarms as event triggers

Alarm state changes can trigger a [Lambda function](/resources/compute/lambda-function) for automated remediation. See [alarms as triggers](/resources/triggers/alarms-as-triggers).

## API reference


### Definition: `AlarmDefinition`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/alarms` with definition name `AlarmDefinition`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `name` | yes | `string` | - |
| `trigger` | yes | `application-load-balancer-custom \| application-load-balancer-error-rate \| application-load-balancer-unhealthy-targets \| sqs-queue-received-messages-count \| sqs-queue-not-empty \| lambda-error-rate \| lambda-duration \| durable-workflow-failed-runs \| durable-workflow-timed-out-runs \| http-api-gateway-error-rate \| http-api-gateway-latency \| database-read-latency \| database-write-latency \| database-cpu-utilization \| database-free-storage \| database-free-memory \| database-connection-count` | - |
| `description` | no | `string` | - |
| `evaluation` | no | `AlarmEvaluation` | - |
| `forServices` | no | `Array<string>` | - |
| `forStages` | no | `Array<string>` | - |
| `includeInHistory` | no | `boolean` | `true` |
| `notificationChannels` | no | `Array<slack \| slack-app \| ms-teams \| email \| discord \| webhook \| console-channel>` | - |


## FAQ

### How much do CloudWatch alarms cost?

AWS CloudWatch charges per alarm-metric per month. Stacktape alarms use standard resolution (periods must be multiples of 60 seconds). For most stacks, alarm costs are a small fraction of overall compute and database spend. See [managing costs](/managing-costs/overview) for broader cost guidance.

### Can I set different alarm thresholds for production vs development?

Yes. Use [stage-based configuration](/configuration/stages-and-environments) in your TypeScript config to select thresholds or omit alarms for a stage, then deploy each affected stage.

### Do alarms fire while a stage sleeps?

Their state in CloudWatch changes, but nothing is sent: a stopped database sends no metrics, and the waker answers requests with a `503`, so these firings are not outages. See [Sleeping stages](/managing-costs/sleeping-stages#alarms-and-uptime-checks).

### How do I avoid false alarms from short traffic spikes?

Tune the `evaluation` property. Increase `evaluationPeriods` (how many periods to look at) and set `breachedPeriods` to require multiple periods in breach before firing. For example, `evaluationPeriods: 5` with `breachedPeriods: 3` means the threshold must be breached in at least 3 of the last 5 periods. Increasing `period` from 60 to 300 seconds also smooths out short spikes by aggregating metric data over a wider window.

### Where do I change an alarm rule?

Edit the resource's `alarms` list in the stack configuration and deploy. If the alarm comes from a legacy Console rule, [export it into configuration](#migrating-legacy-console-alarm-rules) first.

### Can I alarm on custom CloudWatch metrics from my application?

No. Stacktape provides fixed trigger types per resource rather than arbitrary custom SDK metrics. The exception is `application-load-balancer-custom`, which accepts any supported ALB CloudWatch `metric` name and `threshold`; see the [API reference](#api-reference).

### How do I test that my alarms work?

Deploy a test stage with alarms configured and run [`stacktape alarm list`](/cli/alarms) to confirm they exist. To test delivery, choose a threshold your test traffic will breach and redeploy. Wait for the evaluation window, verify delivery, then restore the original threshold and redeploy.

### When should I use alarms vs error tracking?

[Alarms](/observability/alarms) fire on aggregate CloudWatch metrics (error rates, CPU, latency) to tell you something is degraded. [Error tracking](/observability/error-tracking) groups individual runtime exceptions from your logs to show which specific bugs are throwing. Most production stacks use both.
