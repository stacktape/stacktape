# CloudWatch Logs

A `cloudwatch-log` trigger creates a CloudWatch Logs subscription filter that invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) when matching records arrive in a log group.

## When to use

Use a CloudWatch Logs trigger when you need custom code to inspect raw log lines as they arrive:

- **Error extraction and alerting:** scan logs for error patterns and send structured alerts to Slack, PagerDuty, or an [SNS topic](/resources/messaging/sns-topic).
- **Custom log transformation:** reformat, redact, or enrich logs before sending them to Datadog, Splunk, or Elasticsearch.
- **Security monitoring:** watch VPC flow logs or CloudTrail logs and run automated responses.
- **Derived metrics:** parse structured logs to compute business metrics and write them to CloudWatch or a [DynamoDB table](/resources/databases/dynamodb).

## When NOT to use

- **Viewing logs:** use [`stacktape logs`](/cli/logs) or the Stacktape Console.
- **Threshold alerting:** [alarms as triggers](/resources/triggers/alarms-as-triggers) are simpler when you only need to react to a metric crossing a threshold.
- **High-volume batch analytics:** export logs to [S3](/resources/storage/s3-bucket) and process them with a [batch job](/resources/compute/batch-job).
- **Plain log forwarding:** if you do not need custom transformation logic, [log forwarding](/observability/log-forwarding) forwards logs without a Lambda function.

## Basic example

This function triggers whenever new log records are written to the specified CloudWatch log group:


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
    resources: { logProcessor }
  };
});
```


Set `logGroupArn` to a Standard log group in the same AWS account and region as the function. [CloudWatch Logs requires a same-account Lambda destination](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_PutSubscriptionFilter.html).

For a resource in the same stack, resolve its ARN with [`$ResourceParam()`](/configuration/directives) using `logGroupArn` (check [referenceable parameters](/configuration/referenceable-parameters) to see which resources expose it).

## Filtering logs

Set `filter` to invoke the function only on matching records. Omit `filter` to forward every log event from the group.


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
    resources: { errorMonitor }
  };
});
```


The `filter` property uses [AWS CloudWatch filter and pattern syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html). Filtering reduces unnecessary invocations, which lowers both cost and noise.

| Pattern | Matches |
| --- | --- |
| `ERROR` | Any log line containing the word "ERROR" |
| `ERROR -DEBUG` | Lines containing "ERROR" but not "DEBUG" |
| `{ $.level = "error" }` | JSON logs where the `level` field equals `"error"` |
| `{ $.statusCode >= 500 }` | JSON logs where `statusCode` is 500 or higher |
| `{ $.duration > 5000 }` | JSON logs where `duration` exceeds 5000 |

For the full pattern syntax reference including logical operators, numeric comparisons, and multi-term patterns, see the [AWS documentation](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html).

## Referencing log groups within a stack

When the monitored resource lives in the same stack, resolve its ARN at deploy time with [`$ResourceParam()`](/configuration/directives) instead of hardcoding it:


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
    resources: { api, logProcessor }
  };
});
```


## Event payload

AWS CloudWatch Logs always delivers `awslogs.data` base64-encoded and gzip-compressed. Decode and gunzip it before parsing JSON:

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

Each invocation receives a batch in `logData.logEvents`, where each item has:

- `id`: unique log event identifier.
- `timestamp`: Unix epoch in milliseconds.
- `message`: raw log line string.

`logData.logGroup` and `logData.logStream` identify the source when one handler monitors multiple log groups.


> **Warning:** CloudWatch Logs always sends `awslogs.data` base64-encoded and gzipped. Skipping the decode and gunzip step produces garbled binary data.


## Throughput and delivery

Stacktape creates an `AWS::Logs::SubscriptionFilter` and invoke permission for each `cloudwatch-log` event. Batching, retries, and latency are controlled by AWS:

- **Batching:** AWS groups multiple log lines into one Lambda invocation depending on log volume. Always loop through `logData.logEvents`.
- **Two-subscription limit:** AWS limits each CloudWatch log group to **two subscription filters** across all consumers. To fan out to more consumers, forward from one Lambda function to an [SQS queue](/resources/messaging/sqs-queue), [SNS topic](/resources/messaging/sns-topic), or [EventBridge event bus](/resources/messaging/event-bus).
- **Retries and duplicates:** CloudWatch Logs retries transient delivery failures, so the same batch can arrive more than once. Deduplicate using each event's `id` if your handler has side effects.

## API reference


### Definition: `CloudwatchLogIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `CloudwatchLogIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `logGroupArn` | yes | `string` | - |
| `filter` | no | `string` | - |


## FAQ

### When should I use a CloudWatch Logs trigger vs a CloudWatch alarm?

Use an [alarm trigger](/resources/triggers/alarms-as-triggers) when you want to react to a metric crossing a threshold (such as error rate above 5%). Use a CloudWatch Logs trigger when you need the actual log line contents for custom parsing or forwarding.

### How many subscription filters can a single log group have?

Two, enforced by AWS across all consumers of that log group. If you need more consumers, have one Lambda function fan out to [SQS](/resources/messaging/sqs-queue), [SNS](/resources/messaging/sns-topic), or [EventBridge](/resources/messaging/event-bus).

### Is the function invoked once per log line?

No. AWS batches multiple log events into `logData.logEvents` on each invocation. Always iterate over the array.

### Why is my handler receiving garbled or binary data?

`awslogs.data` is always base64-encoded and gzip-compressed. Base64-decode and gunzip it (for example, with `gunzipSync` from `node:zlib`) before calling `JSON.parse`.

### How does this differ from log forwarding in Stacktape?

[Log forwarding](/observability/log-forwarding) streams logs to external destinations without writing handler code. Use a `cloudwatch-log` trigger when you need custom parsing, filtering, redaction, or routing in code.

### What happens if my handler throws an error?

After Lambda accepts a batch, [Lambda retries handler errors](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html) twice by default. CloudWatch Logs separately [retries delivery](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html) for transient errors such as throttling. Deduplicate using each log event's `id`. `CloudwatchLogIntegrationProps` has no retry settings.
