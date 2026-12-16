# Alarms

Stacktape alarms watch CloudWatch metrics on deployed resources. Define `alarms` directly on a resource in your stack config and deploy to apply them (`stacktape dev` skips alarms).

By default (`includeInHistory: true`), alarm state changes on an awake stage appear in the Console under **Alerting → Alarms** and open or join an [incident](/observability/incidents), which [notification rules](/observability/notifications) route to your [alert channels](/observability/alert-channels). You can also attach `notificationChannels` directly to an alarm.


> Picture: The two ways an alarm reaches your team. The alarm on api sends every state change to the Stacktape Console, where it opens or joins an incident, and notification rules send the incident to your channels. An alarm with notificationChannels also sends straight from your AWS account to the channel, with a credential that never leaves the account.


## When to use alarms

Use alarms to catch aggregate service degradation:

- **Lambda & API error rates:** catch deployment regressions or upstream failures within minutes (on an ALB, counts target 4xx/5xx responses).
- **Database CPU & free storage:** catch saturation before connections time out or disks fill.
- **SQS activity:** detect messages entering a queue that should stay empty (such as a dead-letter queue).

For other signals, use the dedicated tool instead: [logs](/observability/logs) to debug a single request, [metrics](/observability/metrics) for multi-week trends, [error tracking](/observability/error-tracking) to group individual code exceptions, and [budgets](/managing-costs/budgets) or [spend protection](/managing-costs/spend-protection) for cost alerts.

## Viewing alarm states

### Console

Open **Alerting → Alarms** in the Console to view deployed alarms across all connected AWS accounts and stages:

- **Filter** by AWS account, search text, project, state (**Firing**, **OK**, **No data**), or toggle **Autoscaling alarms**.
- **Scan** columns for **State**, **Alarm**, **Project / stage**, **Fired in last 7 days**, and **State changed**.
- **Inspect history:** click any alarm to see its metric chart, open incident link, and 30 days of CloudWatch state changes.

To change thresholds or evaluation windows, edit your stack config and redeploy.


### CLI

Use [`stacktape alarm list`](/cli/alarms) to check alarms from your terminal:

```bash
stacktape alarm list --stage production --region eu-west-1
```

`INSUFFICIENT_DATA` (**No data** in the Console) usually means the resource hasn't emitted enough metric points yet (common right after a deploy or on low-traffic resources), not that the alarm is misconfigured.

## Supported resources

| Resource | Config property | Accepted alarm triggers |
|---|---|---|
| [Lambda function](/resources/compute/lambda-function) | `alarms` | `lambda-error-rate`, `lambda-duration` |
| [Durable workflow](/resources/compute/durable-workflow) | `alarms` | `lambda-error-rate`, `lambda-duration`, `durable-workflow-failed-runs`, `durable-workflow-timed-out-runs` |
| [Relational database](/resources/databases/relational-database) | `alarms` | `database-cpu-utilization`, `database-connection-count`, `database-read-latency`, `database-write-latency`, `database-free-storage`, `database-free-memory` |
| [Web service](/resources/compute/web-service) | `alarms` | `http-api-gateway-error-rate`, `http-api-gateway-latency` (default load balancing); ALB triggers with `application-load-balancer` |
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

Stacktape deploys both run alarms automatically for every [durable workflow](/resources/compute/durable-workflow). Defining one yourself replaces the built-in alarm (for example, to add `notificationChannels`). Both require `period: 60` and at least `5` evaluation periods; by default, one failed or timed-out run in 5 minutes breaches the alarm.

### Relational database triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `database-cpu-utilization` | `thresholdPercent` | % | `avg` | `GreaterThanThreshold` |
| `database-connection-count` | `thresholdCount` | count | `avg` | `GreaterThanThreshold` |
| `database-read-latency` | `thresholdSeconds` | s | `avg` | `GreaterThanThreshold` |
| `database-write-latency` | `thresholdSeconds` | s | `avg` | `GreaterThanThreshold` |
| `database-free-storage` | `thresholdMB` | MB | `min` | `LessThanThreshold` |
| `database-free-memory` | `thresholdMB` | MB | `avg` | `LessThanThreshold` |

Aurora clusters don't support `database-free-storage`, and Aurora Serverless v2 also excludes `database-free-memory`.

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

`application-load-balancer-custom` accepts any supported ALB CloudWatch `metric` and `threshold` (see the [API reference](#api-reference)). `application-load-balancer-unhealthy-targets` accepts `onlyIncludeTargets` to scope monitoring to specific container services.

### SQS queue triggers

| Trigger type | Threshold property | Unit | Default statistic | Default comparison |
|---|---|---|---|---|
| `sqs-queue-received-messages-count` | `thresholdCount` | count | `avg` | `GreaterThanThreshold` |
| `sqs-queue-not-empty` | *(none)* | — | — | `GreaterThanThreshold` |

`sqs-queue-not-empty` sums visible, in-flight, received, and sent message counts; any activity during the period can breach it even if consumers empty the queue right away.

### Customizing comparison and statistic

Most threshold-based triggers support:

- **`comparisonOperator`:** `GreaterThanThreshold`, `GreaterThanOrEqualToThreshold`, `LessThanThreshold`, or `LessThanOrEqualToThreshold` (all default to `GreaterThanThreshold` except `database-free-storage` and `database-free-memory`, which default to `LessThanThreshold`).
- **`statistic`:** `avg`, `min`, `max`, `sum`, `p90`, `p95`, or `p99` (error-rate triggers compute a ratio directly and don't expose `statistic`).

## Defining alarms on resources

### Lambda function alarms

Fires when more than 5% of invocations fail:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  LambdaErrorRateTrigger
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    alarms: [
      {
        trigger: new LambdaErrorRateTrigger({
          thresholdPercent: 5
        })
      }
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


### Database alarms

Combines a sustained CPU alarm (2 of 3 five-minute periods above 80%) with an immediate free-storage alarm:


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  RelationalDatabaseCPUUtilizationTrigger,
  RelationalDatabaseFreeStorageTrigger,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db-password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    alarms: [
      {
        trigger: new RelationalDatabaseCPUUtilizationTrigger({ thresholdPercent: 80 }),
        evaluation: {
          period: 300,
          evaluationPeriods: 3,
          breachedPeriods: 2
        }
      },
      {
        trigger: new RelationalDatabaseFreeStorageTrigger({ thresholdMB: 1000 })
      }
    ]
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


### Multiple alarms with notifications

Adds an error-rate alarm with an inline Slack target and a P95 duration alarm:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  LambdaErrorRateTrigger,
  LambdaDurationTrigger,
  SlackIntegration,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    alarms: [
      {
        trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
        description: 'API error rate exceeds 5%',
        evaluation: {
          period: 60,
          evaluationPeriods: 3,
          breachedPeriods: 2
        },
        notificationChannels: [
          new SlackIntegration({
            conversationId: 'C01234ABCDE',
            accessToken: $Secret('slack-bot-token')
          })
        ]
      },
      {
        trigger: new LambdaDurationTrigger({
          thresholdMilliseconds: 5000,
          statistic: 'p95'
        }),
        description: 'P95 duration exceeds 5s'
      }
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


Set `description` to distinguish multiple alarms on the same resource in notifications and the AWS console.

## Evaluation windows

Use `evaluation` to filter out brief spikes:

| Property | Default | Description |
|---|---|---|
| `period` | `60` | Window duration in seconds (must be a multiple of 60). |
| `evaluationPeriods` | `1` | Number of recent periods to check (`5` default and minimum for durable workflow run alarms). |
| `breachedPeriods` | `1` (workflow run alarms), otherwise omitted | How many periods must breach the threshold (cannot exceed `evaluationPeriods`). |

For production error-rate alarms, `period: 60`, `evaluationPeriods: 3`, and `breachedPeriods: 2` avoids paging on a single bad minute:


> Picture: An example of an error rate over 14 minutes against a 5% threshold, with 60-second periods and 2 breached out of 3. One bad minute at 9% does not fire the alarm. Later the rate stays above 5% for four minutes: the alarm fires at the end of the second bad minute and returns to OK when only one of the last three is bad.


## Notification targets

You can route alarm notifications through the Console or send them directly from your AWS account via `notificationChannels`:

- **Console channels (`console-channel`, `slack-app`):** reuse named Console [alert channels](/observability/alert-channels) without duplicating secrets (requires `includeInHistory: true`). Because reported alarms also open or join an [incident](/observability/incidents), avoid listing a destination in both `notificationChannels` and incident [notification rules](/observability/notifications) to prevent duplicate alerts.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  LambdaErrorRateTrigger,
  ConsoleChannelIntegration
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' }),
    alarms: [
      {
        trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
        notificationChannels: [
          new ConsoleChannelIntegration({ channelName: 'production-alerts' })
        ]
      }
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


- **Inline targets (`slack`, `ms-teams`, `discord`, `email`, `webhook`):** sent by the stack's service Lambda directly from your AWS account on fire and recovery (a new alarm's initial `OK` sends nothing; failed targets retry individually). `$Secret` and SSM values are read at send time and never leave your AWS account. Email sends via Amazon SES from `sender`; webhooks carry the EventBridge event ID as `id` for deduplication. Muting an incident in the Console doesn't silence inline targets.
- **History (`includeInHistory`):** defaults to `true`. Set `false` on noisy dev alarms to keep them out of Console history and incidents (inline targets still fire; deploys reject combining `includeInHistory: false` with `console-channel` or `slack-app`).

### What leaves your AWS account

When an alarm with `includeInHistory: true` changes state, the stack's service Lambda sends the Console: alarm name, trigger type, project, stage, region, new state and timestamp, description, ARN, condition (comparison, statistic, unit), stack name, affected resource and AWS console link, alarm link, EventBridge event ID, plus any `console-channel` names or resolved `slack-app` channel IDs. Inline target settings and credentials stay in your AWS account.

## Migrating legacy Console alarm rules

The Console no longer creates or edits organization-wide alarm rules. Existing ones appear under **Alerting → Alarms → Legacy alarm rules** and keep applying until replaced in config:

1. Run `stacktape alarm export` to print legacy rules as config entries (with project and stage scope).
2. Add them to each resource's `alarms` array, using [stage-based configuration](/configuration/stages-and-environments) where stages differ.
3. Deploy each affected stage, verify the new alarms, then delete the legacy rule in the Console.

Use `disabledGlobalAlarms` on a resource to exclude a named legacy rule while migrating.

## Alarms as event triggers

Alarm state changes can also invoke a [Lambda function](/resources/compute/lambda-function) for automated remediation. See [Alarms as triggers](/resources/triggers/alarms-as-triggers).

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

AWS bills per standard-resolution CloudWatch alarm-metric per month (periods must be multiples of 60 seconds). Alarm charges are included in pre-deploy [cost estimates](/managing-costs/cost-estimates) and are typically a tiny share of your bill.

### Can I set different alarm thresholds for production vs. development?

Yes. Use [stage-based configuration](/configuration/stages-and-environments) in `stacktape.ts` to vary thresholds or omit alarms on non-production stages, then deploy.

### Do alarms fire while a stage sleeps?

CloudWatch still updates their state, but Stacktape suppresses notifications during sleep, wake, and recovery so stopped databases and waker `503` responses don't page you. See [Sleeping stages](/managing-costs/sleeping-stages#alarms-and-uptime-checks).

### Can I alarm on custom CloudWatch metrics from my application?

No. Stacktape supports fixed trigger types per resource, except `application-load-balancer-custom`, which accepts any supported ALB CloudWatch `metric` and `threshold` (see the [API reference](#api-reference)).

### How do I test that my alarms work?

Deploy to a test stage and check **Alerting → Alarms** (or [`stacktape alarm list`](/cli/alarms)). To verify end-to-end delivery, temporarily deploy a low threshold your test traffic breaches, confirm the alert arrives, then restore your production threshold.
