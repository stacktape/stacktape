# SQS Queue

A Stacktape SQS queue creates an Amazon SQS message queue. Producers enqueue work and consumers pull and process it at their own pace, absorbing traffic spikes without overloading downstream services.

SQS bills per request with no monthly minimum (the first 1 million requests per month are in the AWS Free Tier). Standard queues cost less per request than FIFO queues, each 64 KB chunk of a message counts as one request, and long polling lowers cost by cutting empty `ReceiveMessage` calls.

## When to use

Use an SQS queue to decouple a producer from a consumer:

- **Background jobs**: an API accepts a request, pushes a message, and returns immediately while a [Lambda function](/resources/compute/lambda-function) or worker handles the slow work.
- **Task queues**: distribute image resizing, email sending, or report generation across consumers working at their own pace.
- **Load buffering**: absorb traffic bursts so a downstream database or third-party API is not overwhelmed.
- **Retries with dead-letter handling**: failed messages become visible again for retry and move to a dead-letter queue after `maxReceiveCount` attempts.

## When NOT to use

- **Fan-out to multiple consumers**: SQS is for one logical consumer per message. Use an [SNS topic](/resources/messaging/sns-topic) or an [EventBridge event bus](/resources/messaging/event-bus) when several services each need their own copy.
- **Ordered, replayable streams**: Consumers delete messages after processing them. For replayable streams read by multiple consumers, use a [Kinesis stream](/resources/messaging/kinesis-stream).
- **Multi-step jobs**: a queue retries the whole message. When a job has several steps and a failure should not repeat finished steps, or it waits for hours or an approval, use a [durable workflow](/resources/compute/durable-workflow). A workflow can also read from a queue when its `runTimeout` is 1,800 seconds or less.
- **Request-response**: SQS is one-way. If the caller needs an immediate response, call the service directly or use an [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Strict sub-second delivery**: standard queues are at-least-once and best-effort ordered. For real-time messaging, use direct invocation or a [WebSocket API Gateway](/resources/networking/websocket-api-gateway).

## Basic example

An SQS queue requires no properties. Omitting them creates a standard queue with AWS defaults: 1 MiB max message size, 4-day retention (345,600 seconds), 30-second visibility timeout, and short polling (`longPollingSeconds: 0`).


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({});

  return {
    resources: { taskQueue }
  };
});
```


## Standard vs FIFO queues

SQS queues run in **standard** mode by default, or **FIFO** mode when `fifoEnabled: true`:

| | Standard | FIFO |
|---|---|---|
| **Ordering** | Best-effort | Strict within each message group |
| **Delivery** | At least once (duplicates possible) | Duplicate sends suppressed for five minutes, retries still possible |
| **Throughput** | Nearly unlimited | 300 requests per second per action per partition by default, up to 3,000 messages with batching |
| **Use cases** | Background jobs, notifications, buffering | Financial transactions, sequential workflows, event sourcing |

Start with a standard queue unless you need ordering within a message group or deduplication of repeated sends.

### FIFO queue

Set `fifoEnabled: true` to create a FIFO queue. Every message needs a `MessageGroupId` and deduplication: either enable `contentBasedDeduplication` (SQS hashes the message body with SHA-256 over a 5-minute window) or pass a `MessageDeduplicationId` on each send.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const orderQueue = new SqsQueue({
    fifoEnabled: true,
    contentBasedDeduplication: true
  });

  return {
    resources: { orderQueue }
  };
});
```


### High-throughput FIFO

For higher throughput, set both `fifoEnabled: true` and `fifoHighThroughput: true`. Distribute messages across distinct `MessageGroupId` values. SQS preserves order within each group. [High-throughput quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html) vary by region and reach 70,000 requests per second per action in some regions.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const highThroughputQueue = new SqsQueue({
    fifoEnabled: true,
    fifoHighThroughput: true,
    contentBasedDeduplication: true
  });

  return {
    resources: { highThroughputQueue }
  };
});
```


## Dead-letter queues

Without a dead-letter queue (DLQ), a message that always throws keeps becoming visible and being retried until its retention period expires. With `redrivePolicy`, SQS moves a message to a separate queue after `maxReceiveCount` failed receives so you can inspect and replay it.

Set `targetSqsQueueName` for a queue in the same stack or `targetSqsQueueArn` for an external queue. A `maxReceiveCount` of 3 to 5 is a common starting point. Allow more attempts for transient errors. The DLQ must match the source queue's type: a FIFO source queue requires a FIFO DLQ.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const deadLetterQueue = new SqsQueue({});

  const taskQueue = new SqsQueue({
    redrivePolicy: {
      targetSqsQueueName: 'deadLetterQueue',
      maxReceiveCount: 3
    }
  });

  return {
    resources: { taskQueue, deadLetterQueue }
  };
});
```


## Polling and visibility

Two settings control how consumers read and lock messages:

- **Long polling** (`longPollingSeconds`, range 0–20, default `0`): how long `ReceiveMessage` waits for messages before returning empty. Setting `20` cuts empty polling requests and reduces SQS cost.
- **Visibility timeout** (`visibilityTimeoutSeconds`, range 0–43,200, default `30`): how long a received message stays hidden from other consumers. If the consumer does not delete the message before this timeout expires, SQS makes it visible again and another consumer can process it a second time. Allow enough time for processing. For Lambda, [AWS recommends](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html) at least six times the function timeout plus the batch window.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    longPollingSeconds: 20,
    visibilityTimeoutSeconds: 300
  });

  return {
    resources: { taskQueue }
  };
});
```


## Triggering a Lambda function

Attach an [SQS trigger](/resources/triggers/sqs-events) to a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) (`runTimeout` of 1,800 seconds or less). You configure the trigger on the consumer, not on the queue.

Lambda invokes your function with a batch of messages. Keep the handler idempotent because Lambda can retry a batch. For batch jobs, `maximumConcurrency` limits the Lambda invocations that start jobs. Jobs can keep running after those invocations finish, and a later job failure cannot return individual messages to SQS.

- `batchSize`: max messages per invocation (default `10`; up to `10,000` on standard queues, `10` on FIFO queues).
- `maxBatchWindowSeconds`: how long Lambda waits to fill a batch on a standard queue (up to 300 seconds). Set it to at least 1 second when `batchSize` exceeds 10.
- `reportBatchItemFailures`: when `true`, your handler can return `{ batchItemFailures: [{ itemIdentifier }] }` with the failed messages' IDs as `itemIdentifier` values so only those messages return to the queue instead of retrying the whole batch.
- `maximumConcurrency`: caps concurrent Lambda invocations from the queue (between `2` and `1,000`), useful for protecting a database or rate-limited API.


> **Warning:** Consumers of the same queue compete for messages. For fan-out, publish to an [SNS topic](/resources/messaging/sns-topic) or [event bus](/resources/messaging/event-bus) and give each consumer its own target.


Example (TypeScript):

```typescript
import {
  defineConfig,
  SqsQueue,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    longPollingSeconds: 20
  });

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/worker.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [
      {
        type: 'sqs',
        properties: {
          sqsQueueName: 'taskQueue',
          batchSize: 10,
          maxBatchWindowSeconds: 5
        }
      }
    ]
  });

  return {
    resources: { taskQueue, worker }
  };
});
```


The Lambda handler receives messages in the `Records` array:

```typescript
export const handler = async (event: { Records: Array<{ body: string; messageId: string }> }) => {
  for (const record of event.Records) {
    const message = JSON.parse(record.body);
    // Process each message idempotently
    console.info(`Processing message ${record.messageId}:`, message);
  }
};
```

## Connecting to other resources

Add an SQS queue to `connectTo` on a compute resource ([Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), [batch job](/resources/compute/batch-job), and others) to grant SQS send, receive, delete, visibility, purge, and attribute permissions and inject its environment variables.

For a queue named `taskQueue`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_TASK_QUEUE_ARN` | Queue ARN |
| `STP_TASK_QUEUE_NAME` | Physical queue name |
| `STP_TASK_QUEUE_URL` | Queue URL to pass as `QueueUrl` in the AWS SDK |

See [Connecting resources](/configuration/connecting-resources) for details.


Example (TypeScript):

```typescript
import {
  defineConfig,
  SqsQueue,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    connectTo: [taskQueue],
    memory: 512,
    timeout: 30
  });

  return {
    resources: { taskQueue, api }
  };
});
```


Sending a message from the connected Lambda function:

```typescript
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';

const sqs = new SQSClient({});

export const handler = async (event: any) => {
  await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.STP_TASK_QUEUE_URL,
    MessageBody: JSON.stringify({ task: 'resize-image', imageId: '123' })
  }));

  return { statusCode: 200, body: 'Task queued' };
};
```

## Queue policies

For workloads in the same stack, use `connectTo` instead of a manual queue policy. Use `policyStatements` when you need cross-account access or want an AWS service principal (such as SNS) to send messages to the queue. Stacktape merges your statements with the queue policy statements it generates. See the [API Reference](#api-reference) for the statement schema.

## EventBridge integration

Add an `event-bus` entry to the queue's `events` list to route matching EventBridge events straight into the queue without a producer Lambda. Pass exactly one bus source: `eventBusName` (same stack), `eventBusArn` (external bus), or `useDefaultBus: true` (default AWS bus).

The trigger also accepts `onDeliveryFailure` and one of `input`, `inputPath`, or `inputTransformer`. See the [API Reference](#api-reference) for their fields.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue, EventBus } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderQueue = new SqsQueue({
    events: [
      {
        type: 'event-bus',
        properties: {
          eventBusName: 'orderBus',
          eventPattern: {
            source: ['order-service'],
            'detail-type': ['OrderPlaced']
          }
        }
      }
    ]
  });

  return {
    resources: { orderBus, orderQueue }
  };
});
```


### FIFO queues with EventBridge

When routing EventBridge events into a FIFO queue, enable `contentBasedDeduplication` on the queue and set `messageGroupId` on the integration. Messages in the same group stay in strict order. Different groups can run in parallel.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue, EventBus } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderQueue = new SqsQueue({
    fifoEnabled: true,
    contentBasedDeduplication: true,
    events: [
      {
        type: 'event-bus',
        properties: {
          eventBusName: 'orderBus',
          eventPattern: {
            source: ['order-service'],
            'detail-type': ['OrderPlaced']
          },
          messageGroupId: 'orders'
        }
      }
    ]
  });

  return {
    resources: { orderBus, orderQueue }
  };
});
```


## Alarms

Stacktape supports two alarm triggers for SQS queues:

- **`sqs-queue-not-empty`**: a period breaches the threshold when `received + visible + not_visible + sent > 0`. Even a message that was immediately processed counts. Use this on queues that should normally stay empty, such as a dead-letter queue.
- **`sqs-queue-received-messages-count`**: fires when `NumberOfMessagesReceived` crosses `thresholdCount`. Defaults to comparing the `avg` per period with `GreaterThanThreshold`; customize with `statistic` and `comparisonOperator`.

Define alarms in config and deploy to apply them. [Export legacy Console rules](/observability/alarms#migrating-legacy-console-alarm-rules) into config; `disabledGlobalAlarms` excludes named legacy rules during migration. See [Alarms](/observability/alarms) and [Alert channels](/observability/alert-channels) for notification setup.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    alarms: [
      {
        trigger: {
          type: 'sqs-queue-not-empty'
        }
      },
      {
        trigger: {
          type: 'sqs-queue-received-messages-count',
          properties: {
            thresholdCount: 1000
          }
        }
      }
    ]
  });

  return {
    resources: { taskQueue }
  };
});
```


## Referenceable parameters


## Referenceable Parameters: `sqs-queue`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |


## API Reference


### Definition: `SqsQueueProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/sqs-queue` with definition name `SqsQueueProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `alarms` | no | `Array<SqsQueueAlarm>` | - |
| `contentBasedDeduplication` | no | `boolean` | - |
| `delayMessagesSecond` | no | `number` | `0` |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `events` | no | `Array<SqsQueueEventBusIntegration>` | - |
| `fifoEnabled` | no | `boolean` | `false` |
| `fifoHighThroughput` | no | `boolean` | - |
| `longPollingSeconds` | no | `number` | `0` |
| `maxMessageSizeBytes` | no | `number` | `1048576` |
| `messageRetentionPeriodSeconds` | no | `number` | `345600` |
| `policyStatements` | no | `Array<SqsQueuePolicyStatement>` | - |
| `redrivePolicy` | no | `SqsQueueRedrivePolicy` | - |
| `visibilityTimeoutSeconds` | no | `number` | `30` |


## FAQ

### When should I use an SQS queue vs an SNS topic?

Use an SQS queue when one consumer works through messages at its own pace. Use an [SNS topic](/resources/messaging/sns-topic) when multiple subscribers each need a copy of every message. Combine both (SNS fanning out to per-consumer SQS queues) when multiple consumers each need their own buffer.

### How does Amazon SQS pricing work?

SQS bills per request with no monthly minimum, and the first 1 million requests per month are in the AWS Free Tier. Standard queues cost less per request than FIFO queues. Each 64 KB chunk of a message counts as one request, and enabling long polling (`longPollingSeconds: 20`) cuts billable empty polls.

### What is the maximum message size for SQS?

[AWS defaults to 1 MiB (1,048,576 bytes)](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-sqs-queue.html#cfn-sqs-queue-maximummessagesize) for new queues. For larger payloads, write the data to an [S3 bucket](/resources/storage/s3-bucket) and put the object key in the message body. You can lower the limit with `maxMessageSizeBytes` (minimum 1,024 bytes).

### Why does one bad message block my whole queue, and how do I stop it?

Without a dead-letter queue, a message that always fails keeps becoming visible and being retried until its retention expires. Set `redrivePolicy` on the queue so failed messages move to a [dead-letter queue](#dead-letter-queues) after `maxReceiveCount` attempts, and attach an `sqs-queue-not-empty` alarm to the DLQ so you know when messages land there.

### Can I use SQS with a container service instead of Lambda?

Yes. Add the queue to `connectTo` on a [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [multi-container workload](/resources/compute/multi-container-workload) to get IAM permissions and `STP_<NAME>_URL`, then poll the queue from your container with the AWS SDK.

### My consumer keeps processing the same message twice — why?

A message stays hidden from other consumers only for `visibilityTimeoutSeconds` (default `30`). If your handler takes longer than that before the message is deleted, SQS makes it visible again for another consumer. Set `visibilityTimeoutSeconds` comfortably above your handler's runtime. Keep handlers idempotent even on FIFO queues. Deduplication prevents repeated sends, but a consumer can still receive a message again if it wasn't deleted.

### Can I delay when messages become available to consumers?

Yes. Set `delayMessagesSecond` to a value between `0` and `900` (15 minutes). New messages stay invisible until that delay passes, which helps when related writes need a few seconds to settle before processing.
