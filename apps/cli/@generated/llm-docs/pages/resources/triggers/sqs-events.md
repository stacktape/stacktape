# SQS Events

An SQS event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) when messages arrive in an [SQS queue](/resources/messaging/sqs-queue). Lambda polls the queue and invokes your function when `batchSize` is reached, `maxBatchWindowSeconds` expires, or the 6 MB payload limit is hit.


## When to use

- **Work queues**: offload background work (image processing, emails, reports) from your API.
- **Traffic smoothing**: buffer write bursts and cap parallel consumers with `maximumConcurrency` to protect databases or rate-limited APIs.
- **Service decoupling & delays**: absorb downstream outages and schedule delayed retries or follow-ups.

**When not to use:**

- **Fan-out to multiple consumers**: consumers on one queue compete for messages. Publish to [SNS](/resources/triggers/sns-events) or [EventBridge](/resources/triggers/event-bus-events) and subscribe one queue per consumer.
- **High-throughput ordered streams**: use [Kinesis](/resources/triggers/kinesis-events).
- **Request-response calls**: SQS is asynchronous; use an [HTTP trigger](/resources/triggers/http-triggers) when callers wait for a response.

## Basic example

Create a queue and a Lambda function that processes up to 5 messages per invocation:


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
        sqsQueueName: orderQueue,
        batchSize: 5
      })
    ]
  });

  return {
    resources: {
      orderQueue,
      orderProcessor
    }
  };
});
```


Stacktape creates the `AWS::Lambda::EventSourceMapping` and grants the function `sqs:ReceiveMessage`, `sqs:ChangeMessageVisibility`, `sqs:GetQueueUrl`, `sqs:DeleteMessage`, and `sqs:GetQueueAttributes` on `orderQueue`.

## Batching and throughput

Lambda invokes as soon as any of three limits is hit: `batchSize` messages, `maxBatchWindowSeconds`, or **6 MB** payload size.

| Property | Default | Maximum | Effect |
|---|---|---|---|
| `batchSize` | 10 | 10,000 (standard), 10 (FIFO) | Max messages per invocation |
| `maxBatchWindowSeconds` | *(immediate)* | 300 s (standard only) | Wait time to fill a larger batch |

On standard queues, set `maxBatchWindowSeconds` to at least 1 second whenever `batchSize` is over 10. Omit it on FIFO queues. See [Lambda's SQS mapping options](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-parameters.html).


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
        sqsQueueName: eventQueue,
        batchSize: 100,
        maxBatchWindowSeconds: 30
      })
    ]
  });

  return {
    resources: {
      eventQueue,
      batchProcessor
    }
  };
});
```


### Limiting concurrency

Set `maximumConcurrency` (2 to 1000) to cap parallel executions pulled from this queue while extra messages wait in SQS. For batch jobs, this caps the Lambda that starts jobs, not running jobs themselves.

A lower limit doesn't lose messages, it takes longer to work through them:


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
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-orders.ts' }),
    events: [
      new SqsIntegration({
        sqsQueueName: orderQueue,
        maximumConcurrency: 5
      })
    ]
  });

  return {
    resources: {
      orderQueue,
      orderProcessor
    }
  };
});
```


## Using an external queue

Pass `sqsQueueArn` instead of `sqsQueueName` (specify exactly one) for a queue outside this stack:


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
    resources: {
      processor
    }
  };
});
```


The queue and function must be in the [same AWS region](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html). Stacktape adds IAM permissions on your function's role; for cross-account queues, the queue's resource policy must also allow your account.

## Handling failures

Configure `redrivePolicy` (dead-letter queue) and `visibilityTimeoutSeconds` on the [SQS queue](/resources/messaging/sqs-queue) itself—`SqsIntegration` doesn't set them.

By default, throwing an error returns the entire batch to the queue once the visibility timeout expires, including messages that already succeeded. Keep handlers idempotent (deduplicate on `record.messageId` or an application key), even with partial batch reporting on.

### Retrying only the failed messages

Set `reportBatchItemFailures: true` so your handler returns the failed `messageId`s and only those return to the queue; the rest are deleted. For batch jobs, Lambda succeeds as soon as it starts the job's state machine, so a later job failure can't return individual messages.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, SqsQueue, SqsIntegration, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const orderQueue = new SqsQueue({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-orders.ts' }),
    events: [new SqsIntegration({ sqsQueueName: orderQueue, reportBatchItemFailures: true })]
  });

  return {
    resources: {
      orderQueue,
      orderProcessor
    }
  };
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


> **Warning:** Enable `reportBatchItemFailures` only when the handler returns `{ batchItemFailures }`. If a handler catches errors and returns nothing, Lambda treats every message as succeeded and deletes them.


## Processing SQS messages

The handler receives a `Records` array (at most `batchSize` items), where each record has `body` (string), `messageId`, and `attributes` (see the [AWS Lambda with SQS docs](https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html)):

```typescript
export default async (event: { Records: Array<{ messageId: string; body: string }> }) => {
  for (const record of event.Records) {
    const order = JSON.parse(record.body);
    console.info(`Processing order ${record.messageId}:`, order);
    await saveOrder(order);
  }
};
```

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

Yes, but they compete for messages. If every function needs every message, publish to [SNS](/resources/triggers/sns-events) or [EventBridge](/resources/triggers/event-bus-events) and subscribe one queue per consumer.

### What happens when my Lambda function fails to process a message?

Throwing [fails the whole batch](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html), and messages reappear after the queue's visibility timeout. Set `reportBatchItemFailures: true` to return only failed message IDs, and configure a dead-letter queue on the [SQS queue](/resources/messaging/sqs-queue).

### What is the maximum message size for SQS?

[1 MiB](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html) (or lower via `maxMessageSizeBytes` on the queue). For larger payloads, store the object in an [S3 bucket](/resources/storage/s3-bucket) and send its bucket and key in the SQS message.

### How do I tell whether my queue is falling behind?

Open the queue in the Stacktape Console: its **Metrics** tab charts **Messages waiting** (depth) and **Age of the oldest message** (lag). Add [alarms](/observability/alarms) under **Alarms** (`/alarms`). Check handler errors in **Logs** (`/logs`) or with [`stacktape logs`](/cli/logs), then raise `batchSize` or `maximumConcurrency` if needed.
