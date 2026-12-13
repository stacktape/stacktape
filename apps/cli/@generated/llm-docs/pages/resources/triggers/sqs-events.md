# SQS Events

An SQS event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) when messages arrive in an [SQS queue](/resources/messaging/sqs-queue). Lambda polls the queue through an event-source mapping and delivers messages in batches whenever `batchSize` is reached, `maxBatchWindowSeconds` expires, or the 6 MB payload limit is hit.

## When to use

- **Work queues**: an API enqueues background jobs (image processing, email sending, reports) and a worker Lambda processes them at its own pace.
- **Traffic smoothing**: a bursty producer writes faster than a database or third-party API can accept. SQS buffers the backlog and `maximumConcurrency` caps parallel consumers.
- **Service decoupling**: services pass messages through a queue instead of synchronous HTTP calls so downstream outages don't fail the caller.
- **Delayed jobs**: SQS queues support delivery delays for retry backoff or scheduled follow-ups.

## When NOT to use

- **Fan-out to multiple consumers**: consumers sharing one queue compete for messages. When multiple services need every message, publish to an [SNS topic](/resources/triggers/sns-events) or [EventBridge event bus](/resources/triggers/event-bus-events) and subscribe separate queues.
- **High-throughput ordered streams**: for per-shard ordering and continuous stream processing, use [Kinesis streams](/resources/triggers/kinesis-events).
- **Request-response calls**: SQS is asynchronous. If the caller waits for a response, use an [HTTP trigger](/resources/triggers/http-triggers).

## Basic example

This stack creates an SQS queue and a Lambda function that processes up to 5 messages per invocation:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsQueue,
  SqsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderQueue = new SqsQueue({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-orders.ts'
    }),
    events: [
      new SqsIntegration({
        sqsQueueName: 'orderQueue',
        batchSize: 5
      })
    ]
  });

  return {
    resources: { orderQueue, orderProcessor }
  };
});
```


`sqsQueueName` matches the resource key in `resources` (`orderQueue`). Stacktape creates the `AWS::Lambda::EventSourceMapping` and grants the function's IAM role `sqs:ReceiveMessage`, `sqs:ChangeMessageVisibility`, `sqs:GetQueueUrl`, `sqs:DeleteMessage`, and `sqs:GetQueueAttributes` on the queue.

`batchSize` defaults to 10 messages per invocation.

## Batching and throughput

Lambda invokes your function as soon as one of these conditions is met:

- The batch reaches `batchSize` messages
- `maxBatchWindowSeconds` expires
- The batch hits the **6 MB** payload limit

| Property | Default | Maximum | Effect |
|---|---|---|---|
| `batchSize` | 10 | 10,000 (standard), 10 (FIFO) | Maximum messages per invocation |
| `maxBatchWindowSeconds` | *(immediate)* | 300 s (standard only) | Wait time to accumulate a larger batch |

On standard queues, set `maxBatchWindowSeconds` to at least 1 second for a `batchSize` over 10. A longer window lets Lambda gather fuller batches at the cost of extra latency. For FIFO queues, omit the window. See [Lambda's SQS mapping options](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-parameters.html).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsQueue,
  SqsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const eventQueue = new SqsQueue({});

  const batchProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/batch-processor.ts'
    }),
    events: [
      new SqsIntegration({
        sqsQueueName: 'eventQueue',
        batchSize: 100,
        maxBatchWindowSeconds: 30
      })
    ]
  });

  return {
    resources: { eventQueue, batchProcessor }
  };
});
```


Here Lambda waits up to 30 seconds to gather 100 messages. If 100 messages arrive in 5 seconds, it invokes immediately without waiting the remaining 25 seconds.

### Limiting concurrency

Set `maximumConcurrency` (2 to 1000) to cap how many copies of the function the queue runs at once, for example to protect a database or a rate-limited API. Messages wait in the queue while the cap is reached. Without it, Lambda scales the function up to its own concurrency limit. For batch jobs, the cap applies to the Lambda function that starts jobs. It doesn't limit how many jobs can run at once.

```typescript
new SqsIntegration({ sqsQueueName: 'orderQueue', maximumConcurrency: 5 })
```

## Using an external queue

To consume from an SQS queue managed outside this stack, pass `sqsQueueArn` instead of `sqsQueueName`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    events: [
      new SqsIntegration({
        sqsQueueArn: 'arn:aws:sqs:eu-west-1:123456789012:external-queue',
        batchSize: 10
      })
    ]
  });

  return {
    resources: { processor }
  };
});
```


Specify exactly one of `sqsQueueName` or `sqsQueueArn`. The queue and function must be in the [same AWS region](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html). Stacktape still adds the SQS read/delete permissions to your function's IAM role for `sqsQueueArn`, but for cross-account queues the queue's own resource policy must also allow your account to consume from it.

## Handling failures

Unlike [Kinesis](/resources/triggers/kinesis-events) and [DynamoDB stream](/resources/triggers/dynamodb-streams) triggers, `SqsIntegration` does not configure retry counts or dead-letter targets on the integration itself. Set `redrivePolicy` for dead-letter routing and `visibilityTimeoutSeconds` separately on the [SQS queue](/resources/messaging/sqs-queue).

By default, if your handler throws an error, AWS returns the entire batch to the queue once the visibility timeout expires, including messages that already succeeded. Make handlers idempotent (using `record.messageId` or an application key for deduplication), even if you enable partial batch failure reporting.

### Retrying only the failed messages

Set `reportBatchItemFailures: true` when the handler reports which messages it could not process. The handler returns the IDs of those messages, and only they return to the queue; the rest of the batch is deleted. For a batch job, Lambda reports success when it starts the job's state machine. A later job failure can't return individual messages to SQS.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, SqsQueue, SqsIntegration, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const orderQueue = new SqsQueue({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-orders.ts' }),
    events: [new SqsIntegration({ sqsQueueName: 'orderQueue', reportBatchItemFailures: true })]
  });

  return { resources: { orderQueue, orderProcessor } };
});
```


```typescript
export default async (event: { Records: Array<{ messageId: string; body: string }> }) => {
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];
  for (const record of event.Records) {
    try {
      await saveOrder(JSON.parse(record.body));
    } catch {
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
```

Turn it on only for handlers that return this shape. With the setting on, a handler that returns nothing tells Lambda that every message succeeded, so a failure it swallowed is lost.

## Processing SQS messages

Your handler receives the AWS Lambda SQS event with a `Records` array. Each record has `body` as a string plus metadata such as `messageId` and `attributes`:

```typescript
export default async (event: { Records: Array<{ messageId: string; body: string }> }) => {
  for (const record of event.Records) {
    const order = JSON.parse(record.body);
    console.info(`Processing order ${record.messageId}:`, order);
    await saveOrder(order);
  }
};
```

Parse `record.body` if the producer sends JSON, or read it directly for plain text. `event.Records.length` is at most `batchSize` and can be smaller when `maxBatchWindowSeconds` expires or the 6 MB limit hits first. See the [AWS Lambda with SQS documentation](https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html) for the full payload reference.

## API reference


### Definition: `SqsIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `SqsIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `batchSize` | no | `number` | `10` |
| `maxBatchWindowSeconds` | no | `number` | - |
| `maximumConcurrency` | no | `number` | - |
| `reportBatchItemFailures` | no | `boolean` | `false` |
| `sqsQueueArn` | no | `string` | - |
| `sqsQueueName` | no | `string` | - |


## FAQ

### Can I attach multiple Lambda functions to the same SQS queue?

Yes, but the functions compete for messages. If every function needs a copy, publish to [SNS](/resources/triggers/sns-events) or [EventBridge](/resources/triggers/event-bus-events) and subscribe one queue per consumer.

### What happens when my Lambda function fails to process a message?

If your handler throws, [the whole batch fails](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html). With `reportBatchItemFailures: true`, catch errors and return the failed message IDs to retry just those messages. Failed messages become visible again after the queue's visibility timeout. Configure max receive counts and a dead-letter queue on the [SQS queue](/resources/messaging/sqs-queue) resource.

### How do FIFO queues work with Lambda triggers?

Attach them the same way with `sqsQueueName` or `sqsQueueArn`. Ordering and deduplication are configured on the [SQS queue](/resources/messaging/sqs-queue) itself.

### How much does SQS cost?

AWS bills SQS per million requests, with standard queues cheaper than FIFO queues and a free tier included. See [AWS SQS pricing](https://aws.amazon.com/sqs/pricing/) for current rates.

### When should I use SQS instead of SNS or EventBridge?

Use SQS for a durable work queue with one consumer. Use [SNS](/resources/triggers/sns-events) to fan out one message to multiple subscribers. Use [EventBridge](/resources/triggers/event-bus-events) for content-based routing on event fields. When you need both fan-out and durable queues, put SNS or EventBridge in front of separate SQS queues.

### What is the maximum message size for SQS?

[SQS accepts up to 1 MiB](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html). A queue can set a lower limit with `maxMessageSizeBytes`. For larger payloads, write the object to an [S3 bucket](/resources/storage/s3-bucket) and send the bucket and object key in the SQS message.

### How do I tell whether my queue is falling behind?

Watch the CloudWatch metrics `ApproximateNumberOfMessagesVisible` (queue depth) and `ApproximateAgeOfOldestMessage` (lag). If either climbs steadily, raise `batchSize`, raise `maximumConcurrency`, or check handler errors with [`stacktape logs`](/cli/logs). Add [alarms](/observability/alarms) on those metrics to get alerted before the backlog grows.
