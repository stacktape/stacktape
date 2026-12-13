# Schedule Triggers

A schedule trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) on a recurring time-based schedule using an AWS EventBridge rule (`AWS::Events::Rule`). Use it for cron jobs, periodic cleanup, cache warming, or reports without paying for an always-on container.

## When to use

- **Periodic background work**: database cleanup, report generation, cache invalidation, digest emails, data aggregation.
- **Polling external systems**: check an API or sync data on a fixed interval.
- **Scheduled health checks**: ping endpoints or third-party services every few minutes.
- **Pay-per-run jobs**: an on-demand Lambda function has no idle compute charge between invocations.

## When NOT to use

- **Real-time event processing**: if an incoming message, file upload, or database change starts the work, use [SQS](/resources/triggers/sqs-events), [S3](/resources/triggers/s3-events), or [DynamoDB Streams](/resources/triggers/dynamodb-streams) triggers instead.
- **Sub-minute intervals**: the minimum interval is one minute. For faster polling, use a stream trigger like [Kinesis](/resources/triggers/kinesis-events) or a container with an internal timer.
- **Coordinating multiple steps**: a schedule sets the start time. Use a [durable workflow](/resources/compute/durable-workflow) or a [state machine](/resources/orchestration/state-machine) for branches and retries. You can start a durable workflow on a schedule.

## Basic example

Add a `ScheduleIntegration` to the `events` array with a `rate()` or `cron()` expression in `scheduleRate`:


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
    resources: { dailyCleanup }
  };
});
```


`./src/cleanup.ts` runs once every 24 hours. `memory` and `timeout` are standard [Lambda function](/resources/compute/lambda-function) settings; `ScheduleIntegration` creates the EventBridge rule and grants it permission to invoke the function.

## Schedule formats

`scheduleRate` accepts AWS EventBridge **rate** or **cron** expressions.

### Rate expressions

Rate expressions run on a fixed interval: `rate(value unit)`, where `unit` is `minute`, `minutes`, `hour`, `hours`, `day`, or `days`. Use the singular unit when the value is `1` (Stacktape validates this before deploying).

| Expression | Fires |
|---|---|
| `rate(1 minute)` | Every minute |
| `rate(5 minutes)` | Every 5 minutes |
| `rate(1 hour)` | Every hour |
| `rate(12 hours)` | Every 12 hours |
| `rate(1 day)` | Once per day |
| `rate(7 days)` | Once per week |

Use `rate()` when you only care about the interval and not the exact clock time.

### Cron expressions

AWS EventBridge uses a **6-field** cron format, not the 5-field Unix format. All times are **UTC**.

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

Set either day-of-month or day-of-week to `?`. AWS rejects cron expressions that use `*` in both day fields at once.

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
    resources: { weekdayReport }
  };
});
```


This runs every weekday at 6:00 PM UTC. Use `cron()` when the wall-clock time matters, such as business-hour reports or first-of-month billing runs.

### Invalid expressions

Stacktape validates `scheduleRate` during deployment. Two common errors are passing a 5-field Unix cron expression (missing the year field) and putting `*` in both the day-of-month and day-of-week fields (one must be `?`).

## Multiple schedules

One function can have multiple `ScheduleIntegration` entries in `events`, each with its own `scheduleRate` and optional payload:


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
    resources: { syncJob }
  };
});
```


Here `syncJob` runs an incremental sync every 5 minutes and a full sync at 3:00 AM UTC daily. `input` tells the handler which schedule triggered the run.

## Pausing a schedule

Set `enabled: false` on a schedule to deploy it without running it. The rule stays in your stack with its expression and payload, and setting `enabled` back to `true` (the default) resumes it from the next scheduled time.

## Event payload customization

By default, EventBridge passes its standard scheduled event object (with `id`, `time`, `region`, `account`, and `resources`). You can replace or reshape that payload with `input`, `inputPath`, or `inputTransformer`. Stacktape rejects configs that set more than one of the three on the same schedule.

### Fixed input

`input` passes a fixed object or a string containing valid JSON as the event payload instead of the default EventBridge event.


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
    resources: { cleanup }
  };
});
```


The handler receives `{ task: 'expire-sessions', ttlHours: 24 }` directly as `event`.

### Input path

`inputPath` extracts one field from the EventBridge event with a JSONPath expression and passes only that value to the function.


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
    resources: { timeLogger }
  };
});
```


Here the function receives only the `time` string from the EventBridge event. For schedules, `input` or `inputTransformer` is usually more useful because the default EventBridge schedule event carries few fields.

### Input transformer

`inputTransformer` extracts values from the EventBridge event via `inputPathsMap` and builds a custom payload from `inputTemplate` using `<variableName>` placeholders.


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
    resources: { processor }
  };
});
```


Use this when you want a custom event shape that still includes dynamic fields like `$.time`.

## Handler example

With no custom payload options, the handler receives an EventBridge scheduled event (`ScheduledHandler` from `aws-lambda`):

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

When you set `input`, `inputPath`, or `inputTransformer`, type `event` to match the payload your handler receives.

## Monitoring scheduled functions

Inspect logs with [`stacktape logs <functionName>`](/cli/logs). Add [alarms](/observability/alarms) on invocation errors so a broken background job doesn't go unnoticed.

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

One minute (`rate(1 minute)` or an every-minute cron expression). EventBridge rules do not support sub-minute intervals; for higher frequency, use a stream trigger like [Kinesis](/resources/triggers/kinesis-events) or a long-running container with an internal timer.

### Are schedule times in UTC or local time?

EventBridge scheduled rules use UTC. Account for your UTC offset (and daylight saving changes if needed) in the expression or inside your handler code.

### What happens if my function is still running when the next schedule fires?

The next invocation can overlap the previous one if Lambda has concurrency available. If overlapping runs would corrupt state, make the job idempotent or acquire a lock (for example in DynamoDB or Redis) at the start of the handler.

### How do I pass different payloads for different schedules on the same function?

Add multiple `ScheduleIntegration` entries to `events`, each with its own `scheduleRate` and `input` (or `inputTransformer`). See [Multiple schedules](#multiple-schedules).

### How much does a scheduled Lambda function cost?

You pay for requests and execution time. If you enable `provisionedConcurrency`, you also pay for warm instances between invocations. EventBridge scheduled rules targeting Lambda have no separate rule charge.

### When should I use a schedule trigger vs a Step Functions state machine?

Use a schedule trigger for single-step periodic jobs like cleanup, polling, or reports. When the job needs branching, parallel steps, long waits, or step-level retries, use a [durable workflow](/resources/compute/durable-workflow) or a [state machine](/resources/orchestration/state-machine).
