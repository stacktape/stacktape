# CloudWatch Logs

A `cloudwatch-log` trigger attaches a CloudWatch Logs subscription filter that invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) when matching records arrive in a log group.

## When to use

- **Error extraction and alerting:** scan log lines for error patterns and send structured alerts to Slack, PagerDuty, or an [SNS topic](/resources/messaging/sns-topic).
- **Custom log transformation:** redact, reformat, or enrich logs before shipping them to Datadog, Splunk, or Elasticsearch.
- **Security monitoring:** watch VPC flow logs or CloudTrail logs and trigger automated responses.
- **Derived metrics:** parse structured logs and write business metrics to CloudWatch or [DynamoDB](/resources/databases/dynamodb).

## When NOT to use

- **Reading logs:** open **Observability** → **Logs** in the Stacktape Console, or run [`stacktape logs`](/cli/logs) in the CLI.
- **Threshold alerting:** use [alarms as triggers](/resources/triggers/alarms-as-triggers) when reacting to a metric threshold.
- **High-volume batch analytics:** export logs to [S3](/resources/storage/s3-bucket) and process them with a [batch job](/resources/compute/batch-job).
- **Plain log forwarding:** use [log forwarding](/observability/log-forwarding) when you don't need custom transformation code.

## Basic example

Triggers whenever new records arrive in the specified Standard CloudWatch log group (must be in the same AWS account and region, as [CloudWatch Logs requires a same-account Lambda destination](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_PutSubscriptionFilter.html)):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const logProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/log-processor.ts'
    }),
    memory: 256,
    timeout: 60,
    events: [
      {
        type: 'cloudwatch-log',
        properties: {
          logGroupArn: 'arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/my-app:*'
        }
      }
    ]
  });

  return {
    resources: {
      logProcessor
    }
  };
});
```


## Filtering logs

Set `filter` using [CloudWatch filter and pattern syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html) so Lambda runs only on matching records (lowering cost and noise). Omit `filter` to forward every log event.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const errorMonitor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/error-monitor.ts'
    }),
    memory: 256,
    timeout: 60,
    events: [
      {
        type: 'cloudwatch-log',
        properties: {
          logGroupArn: 'arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/my-app:*',
          filter: '{ $.level = "error" }'
        }
      }
    ]
  });

  return {
    resources: {
      errorMonitor
    }
  };
});
```


| Pattern | Matches |
|---|---|
| `ERROR` | Any line containing `ERROR` |
| `ERROR -DEBUG` | Lines containing `ERROR` but not `DEBUG` |
| `{ $.level = "error" }` | JSON logs where `level` equals `"error"` |
| `{ $.statusCode >= 500 }` | JSON logs where `statusCode` is 500 or higher |
| `{ $.duration > 5000 }` | JSON logs where `duration` exceeds 5000 |

## Referencing log groups within a stack

For a resource in the same stack that exposes `logGroupArn` (check [referenceable parameters](/configuration/referenceable-parameters)), resolve it with [`$ResourceParam()`](/configuration/directives):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    memory: 512,
    timeout: 30
  });

  const logProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/log-processor.ts'
    }),
    memory: 256,
    timeout: 60,
    events: [
      {
        type: 'cloudwatch-log',
        properties: {
          logGroupArn: "$ResourceParam('api', 'logGroupArn')"
        }
      }
    ]
  });

  return {
    resources: {
      api,
      logProcessor
    }
  };
});
```


## Event payload

CloudWatch Logs always sends `event.awslogs.data` base64-encoded and gzip-compressed. Decode and gunzip it before calling `JSON.parse`:

```typescript
import { gunzipSync } from 'node:zlib';

export const handler = async (event: { awslogs: { data: string } }) => {
  const compressed = Buffer.from(event.awslogs.data, 'base64');
  const decompressed = gunzipSync(compressed);
  const logData = JSON.parse(decompressed.toString());

  // logData.logGroup — the source log group name
  // logData.logStream — the source log stream name
  // logData.logEvents — array of { id, timestamp, message }

  for (const logEvent of logData.logEvents) {
    const ts = new Date(logEvent.timestamp).toISOString();
    console.info(`[${ts}] ${logEvent.message}`);
  }
};
```

Each invocation delivers a batch in `logData.logEvents` (`{ id, timestamp, message }`), plus `logData.logGroup` and `logData.logStream` to identify the source.

## Throughput and delivery

Stacktape creates an `AWS::Logs::SubscriptionFilter` and invoke permission per trigger:

- **Batching:** AWS groups multiple log lines into one invocation; always iterate over `logData.logEvents`.
- **Two-subscription limit:** AWS allows at most **two subscription filters per log group** across all consumers. To fan out further, forward from one Lambda function to [SQS](/resources/messaging/sqs-queue), [SNS](/resources/messaging/sns-topic), or [EventBridge](/resources/messaging/event-bus).
- **Retries and duplicates:** CloudWatch Logs retries transient delivery failures; deduplicate by each event's `id` if your handler has side effects.

## API reference


### Definition: `CloudwatchLogIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `CloudwatchLogIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `logGroupArn` | yes | `string` | - |
| `filter` | no | `string` | - |


## FAQ

### When should I use a CloudWatch Logs trigger vs an alarm trigger?

Use an [alarm trigger](/resources/triggers/alarms-as-triggers) to react when a metric crosses a threshold (like error rate above 5%). Use a CloudWatch Logs trigger when you need to inspect or transform individual log lines.

### How many subscription filters can a single log group have?

Two, enforced by AWS across all consumers of that log group. To add more consumers, fan out from one Lambda function to [SQS](/resources/messaging/sqs-queue), [SNS](/resources/messaging/sns-topic), or [EventBridge](/resources/messaging/event-bus).

### What happens if my handler throws an error?

Once Lambda accepts a batch, [Lambda retries handler errors](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html) twice by default, and CloudWatch Logs separately [retries delivery](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html) for transient failures like throttling. `CloudwatchLogIntegrationProps` has no retry settings, so deduplicate by each event's `id`.
