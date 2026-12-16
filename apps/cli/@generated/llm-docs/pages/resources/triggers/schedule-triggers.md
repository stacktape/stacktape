# Schedule Triggers

A schedule trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) on a recurring AWS EventBridge rule (`AWS::Events::Rule`). Use it for cron jobs, cleanup, polling, or reports without paying for an always-on container.

## When to use

- **Periodic jobs**: database cleanup, reports, cache warming, digest emails, external API polling, or health checks.
- **Pay-per-run cost**: on-demand Lambda functions have no idle charge between runs.

**When not to use:**

- **Sub-minute intervals**: minimum interval is 1 minute. Use [Kinesis](/resources/triggers/kinesis-events) or a container with an internal timer for faster loops.
- **Event-driven work**: react directly to queues, uploads, or database changes with [SQS](/resources/triggers/sqs-events), [S3](/resources/triggers/s3-events), or [DynamoDB Streams](/resources/triggers/dynamodb-streams).
- **Multi-step workflows**: a schedule only starts work. For branches, waits, and step retries, schedule a [durable workflow](/resources/compute/durable-workflow) or [state machine](/resources/orchestration/state-machine).

## Basic example

Add `ScheduleIntegration` to `events` with a `rate()` or `cron()` expression in `scheduleRate`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const dailyCleanup = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/cleanup.ts'
    }),
    memory: 512,
    timeout: 300,
    events: [
      new ScheduleIntegration({
        scheduleRate: 'rate(1 day)'
      })
    ]
  });

  return {
    resources: {
      dailyCleanup
    }
  };
});
```


Stacktape creates the EventBridge rule and grants it permission to invoke `dailyCleanup` every 24 hours.

## Schedule formats

`scheduleRate` accepts AWS EventBridge **rate** or **cron** expressions, validated before deploy.

### Rate expressions

`rate(value unit)` runs on a fixed interval when exact wall-clock time doesn't matter. `unit` is `minute`, `minutes`, `hour`, `hours`, `day`, or `days` (use the singular unit for `1`).

| Expression | Fires |
|---|---|
| `rate(1 minute)` | Every minute |
| `rate(5 minutes)` | Every 5 minutes |
| `rate(1 hour)` | Every hour |
| `rate(12 hours)` | Every 12 hours |
| `rate(1 day)` | Once per day |
| `rate(7 days)` | Once per week |

### Cron expressions

AWS EventBridge uses a **6-field** cron format in **UTC** (not 5-field Unix cron):

```
cron(minutes hours day-of-month month day-of-week year)
```

| Field | Values | Wildcards |
|---|---|---|
| Minutes | 0–59 | `, - * /` |
| Hours | 0–23 | `, - * /` |
| Day of month | 1–31 | `, - * ? / L W` |
| Month | 1–12 or JAN–DEC | `, - * /` |
| Day of week | 1–7 or SUN–SAT | `, - * ? L #` |
| Year | 1970–2199 | `, - * /` |

Set either day-of-month or day-of-week to `?`—AWS rejects `*` in both day fields, and rejects 5-field Unix expressions missing the year field.


| Expression | Fires |
|---|---|
| `cron(0 9 * * ? *)` | Every day at 9:00 AM UTC |
| `cron(0 18 ? * MON-FRI *)` | Weekdays at 6:00 PM UTC |
| `cron(0 0 1 * ? *)` | First day of every month at midnight UTC |
| `cron(0/15 * * * ? *)` | Every 15 minutes |
| `cron(0 12 ? * 2#1 *)` | First Monday of every month at noon UTC |
| `cron(0 */2 * * ? *)` | Every 2 hours |


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const weekdayReport = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/report.ts'
    }),
    timeout: 900,
    events: [
      new ScheduleIntegration({
        scheduleRate: 'cron(0 18 ? * MON-FRI *)'
      })
    ]
  });

  return {
    resources: {
      weekdayReport
    }
  };
});
```


## Multiple schedules

Attach several `ScheduleIntegration` entries to one function and use `input` to distinguish which schedule fired:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const syncJob = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/sync.ts'
    }),
    timeout: 300,
    events: [
      new ScheduleIntegration({
        scheduleRate: 'rate(5 minutes)',
        input: { mode: 'incremental' }
      }),
      new ScheduleIntegration({
        scheduleRate: 'cron(0 3 * * ? *)',
        input: { mode: 'full' }
      })
    ]
  });

  return {
    resources: {
      syncJob
    }
  };
});
```


## Pausing a schedule

Set `enabled: false` to keep the rule deployed without firing it. Setting `enabled` back to `true` (default) resumes from the next scheduled time.

## Event payload customization

By default, EventBridge passes its standard scheduled event (`id`, `time`, `region`, `account`, `resources`). Replace or reshape it with **one** of `input`, `inputPath`, or `inputTransformer` (Stacktape rejects configs that set more than one):

- **`input`**: passes a fixed object or JSON string directly as `event`.
- **`inputPath`**: extracts a single field from the EventBridge event with a JSONPath expression (such as `$.time`).
- **`inputTransformer`**: maps fields via `inputPathsMap` into a custom `inputTemplate` using `<variableName>` placeholders.

### Fixed input


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const cleanup = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/cleanup.ts'
    }),
    events: [
      new ScheduleIntegration({
        scheduleRate: 'rate(1 hour)',
        input: { task: 'expire-sessions', ttlHours: 24 }
      })
    ]
  });

  return {
    resources: {
      cleanup
    }
  };
});
```


### Input path


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const timeLogger = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/time-logger.ts'
    }),
    events: [
      new ScheduleIntegration({
        scheduleRate: 'rate(1 hour)',
        inputPath: '$.time'
      })
    ]
  });

  return {
    resources: {
      timeLogger
    }
  };
});
```


### Input transformer


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    events: [
      new ScheduleIntegration({
        scheduleRate: 'rate(1 hour)',
        inputTransformer: {
          inputPathsMap: {
            eventTime: '$.time'
          },
          inputTemplate: {
            message: 'Scheduled run at <eventTime>',
            source: 'hourly-processor'
          }
        }
      })
    ]
  });

  return {
    resources: {
      processor
    }
  };
});
```


## Handler example

With no payload customization, type your handler as `ScheduledHandler` from `aws-lambda` (otherwise type `event` to match your custom payload):

```typescript
import type { ScheduledHandler } from 'aws-lambda';

const handler: ScheduledHandler = async (event) => {
  console.info('Scheduled invocation', JSON.stringify(event));

  // Perform the periodic task
  const deleted = await deleteExpiredSessions();
  console.info(`Cleaned up ${deleted} expired sessions`);
};

export default handler;
```

## Monitoring scheduled functions

Open **Logs** (`/logs`) or **Metrics** (`/metrics`) under **Observability** in the Stacktape Console to inspect runs and errors, and set up an [alarm](/observability/alarms) under **Alarms** (`/alarms`) so a failing background job alerts your team. From the CLI, run [`stacktape logs <functionName>`](/cli/logs).

## API reference


### Definition: `ScheduleIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `ScheduleIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `scheduleRate` | yes | `string` | - |
| `enabled` | no | `boolean` | `true` |
| `input` | no | `unknown` | - |
| `inputPath` | no | `string` | - |
| `inputTransformer` | no | `EventInputTransformer` | - |


## FAQ

### What is the minimum schedule interval?

One minute (`rate(1 minute)` or an every-minute cron). EventBridge rules don't support sub-minute schedules; use a container with an internal timer or [Kinesis](/resources/triggers/kinesis-events) for higher frequency.

### Are schedule times in UTC or local time?

Always UTC. Adjust for your timezone offset (and daylight saving time if needed) in the expression or in handler code.

### What happens if my function is still running when the next schedule fires?

Lambda starts a second overlapping run if concurrency is available. Keep jobs idempotent or acquire a lock (for example in DynamoDB or Redis) at the start of the handler.

### How much does a scheduled Lambda function cost?

You pay only for Lambda requests and execution time (plus warm instances if you set `provisionedConcurrency`). EventBridge scheduled rules targeting Lambda carry no separate rule charge.
