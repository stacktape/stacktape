# SQS Queue

Creates an Amazon SQS message queue. Producers enqueue work and consumers pull it at their own pace, absorbing traffic spikes without overloading downstream services.

SQS bills per request with no monthly minimum (first 1 million requests/month are in the AWS Free Tier). Each 64 KB chunk counts as one request, standard queues cost less than FIFO, and long polling cuts billable empty polls.

## When to use

- **Background jobs**: accept an API request, enqueue work, and return immediately while a [Lambda function](/resources/compute/lambda-function) or worker finishes the job.
- **Load buffering**: smooth out traffic bursts before a database or rate-limited third-party API.
- **Reliable retries**: failed messages become visible again and move to a dead-letter queue after `maxReceiveCount` attempts.

## When NOT to use

- **One-to-many fan-out**: consumers of one queue compete for messages. Use an [SNS topic](/resources/messaging/sns-topic) or [EventBridge event bus](/resources/messaging/event-bus) when several services need their own copy.
- **Replayable streams**: messages are deleted after processing. Use a [Kinesis stream](/resources/messaging/kinesis-stream) for replay.
- **Multi-step workflows**: a queue retries the entire message. Use a [durable workflow](/resources/compute/durable-workflow) when finished steps shouldn't repeat or when jobs pause for hours or approvals.
- **Synchronous or real-time calls**: use direct calls, an [HTTP API Gateway](/resources/networking/http-api-gateway), or a [WebSocket API Gateway](/resources/networking/websocket-api-gateway).

## Queue, topic, bus or stream

Stacktape has four resources that pass messages between services. What differs is who gets each message and how long it stays:


> Picture: Use an SQS queue when one service does the work in each message. Use a Kinesis stream when several services read the same records in order, or read them again later. Use an event bus when rules on the content of each event decide who gets it. Otherwise use an SNS topic, which sends every subscriber a copy.


## Basic example

No properties are required. Defaults create a standard queue with 1 MiB max message size, 4-day retention (345,600s), 30-second visibility timeout, and short polling (`longPollingSeconds: 0`).


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({});

  return {
    resources: {
      taskQueue
    }
  };
});
```


## Standard vs FIFO queues

Start with a standard queue unless you need ordering per message group or duplicate-send suppression.

| | Standard (default) | FIFO (`fifoEnabled: true`) |
|---|---|---|
| **Ordering** | Best-effort | Strict within each message group |
| **Delivery** | At least once (duplicates possible) | Duplicate sends suppressed for 5 min (retries still possible) |
| **Throughput** | Nearly unlimited | 300 req/s per action per partition (up to 3,000 msg/s batched) |
| **Best for** | Background jobs, buffering | Financial transactions, sequential jobs |

### FIFO queue

Every message on a FIFO queue needs a `MessageGroupId` and deduplication: either set `contentBasedDeduplication: true` (5-minute SHA-256 body hash) or pass `MessageDeduplicationId` per send.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const orderQueue = new SqsQueue({
    fifoEnabled: true,
    contentBasedDeduplication: true
  });

  return {
    resources: {
      orderQueue
    }
  };
});
```


### High-throughput FIFO

Set both `fifoEnabled: true` and `fifoHighThroughput: true`, and spread messages across distinct `MessageGroupId` values. [High-throughput quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html) reach up to 70,000 req/s per action depending on region.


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
    resources: {
      highThroughputQueue
    }
  };
});
```


## Dead-letter queues

Without a dead-letter queue (DLQ), a message that always fails keeps retrying until its retention expires. Set `redrivePolicy` with `targetSqsQueueName` (same stack) or `targetSqsQueueArn` (external) to move messages to a DLQ after `maxReceiveCount` attempts (3–5 is a common starting point). A FIFO source queue requires a FIFO DLQ.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const deadLetterQueue = new SqsQueue({});

  const taskQueue = new SqsQueue({
    redrivePolicy: {
      targetSqsQueueName: deadLetterQueue,
      maxReceiveCount: 3
    }
  });

  return {
    resources: {
      taskQueue,
      deadLetterQueue
    }
  };
});
```


## Polling and visibility

- **Long polling** (`longPollingSeconds`, 0–20, default `0`): setting `20` waits for messages instead of returning empty immediately, cutting SQS request cost.
- **Visibility timeout** (`visibilityTimeoutSeconds`, 0–43,200, default `30`): how long a received message stays hidden while being processed. If it expires before deletion, another consumer can run it again. For Lambda, [AWS recommends](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html) at least 6× the function timeout plus the batch window.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    longPollingSeconds: 20,
    visibilityTimeoutSeconds: 300
  });

  return {
    resources: {
      taskQueue
    }
  };
});
```


## Triggering a Lambda function

Attach an [SQS trigger](/resources/triggers/sqs-events) to a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) (`runTimeout` ≤ 1,800 seconds). Multiple consumers on one queue compete for messages, so keep handlers idempotent.

| Option | Behavior |
|---|---|
| `batchSize` | Max messages per invocation (default `10`; up to `10,000` standard, `10` FIFO) |
| `maxBatchWindowSeconds` | Wait time to fill a batch on a standard queue (up to 300s; set ≥ 1 when `batchSize > 10`) |
| `reportBatchItemFailures` | Return `{ batchItemFailures: [{ itemIdentifier }] }` so only failed message IDs retry |
| `maximumConcurrency` | Caps concurrent Lambda invocations from the queue (`2`–`1,000`) |

For batch jobs, `maximumConcurrency` caps only the Lambda invocations that start jobs; a later job failure can't return individual messages to SQS.


Example (TypeScript):

```typescript
import {
  defineConfig,
  SqsQueue,
  LambdaFunction,
  JsBundleLambdaPackaging,
  SqsIntegration
} from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    longPollingSeconds: 20,
    // AWS recommends 6 × the function timeout, plus the batch window
    visibilityTimeoutSeconds: 365
  });

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/worker.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [
      new SqsIntegration({
        sqsQueueName: taskQueue,
        batchSize: 10,
        maxBatchWindowSeconds: 5
      })
    ]
  });

  return {
    resources: {
      taskQueue,
      worker
    }
  };
});
```


Messages arrive in `event.Records`:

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

Add an SQS queue to `connectTo` on any compute workload to grant SQS send, receive, delete, visibility, purge, and attribute permissions and inject:

| Environment variable | Description |
|---|---|
| `STP_TASK_QUEUE_ARN` | Queue ARN |
| `STP_TASK_QUEUE_NAME` | Physical queue name |
| `STP_TASK_QUEUE_URL` | Queue URL to pass as `QueueUrl` in the AWS SDK |

See [Connecting resources](/configuration/connecting-resources).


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
    resources: {
      taskQueue,
      api
    }
  };
});
```


Sending a message from the connected function:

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

Use `connectTo` for workloads in the same stack. Use `policyStatements` for cross-account access or AWS service principals (such as SNS); Stacktape merges them with its generated policy statements.

## EventBridge integration

Add a `SqsQueueEventBusIntegration` to the queue's `events` list to deliver matching EventBridge events straight into the queue without a producer Lambda. Pass one of `eventBusName` (same stack), `eventBusArn` (external), or `useDefaultBus: true` (default AWS bus). Also supports `onDeliveryFailure` and `input` / `inputPath` / `inputTransformer`.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue, EventBus, SqsQueueEventBusIntegration } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderQueue = new SqsQueue({
    events: [
      new SqsQueueEventBusIntegration({
        eventBusName: orderBus,
        eventPattern: {
          source: ['order-service'],
          'detail-type': ['OrderPlaced']
        }
      })
    ]
  });

  return {
    resources: {
      orderBus,
      orderQueue
    }
  };
});
```


### FIFO queues with EventBridge

Enable `contentBasedDeduplication` on the FIFO queue and set `messageGroupId` on the `SqsQueueEventBusIntegration`. Messages in the same group stay strictly ordered while different groups run in parallel.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue, EventBus, SqsQueueEventBusIntegration } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderQueue = new SqsQueue({
    fifoEnabled: true,
    contentBasedDeduplication: true,
    events: [
      new SqsQueueEventBusIntegration({
        eventBusName: orderBus,
        eventPattern: {
          source: ['order-service'],
          'detail-type': ['OrderPlaced']
        },
        messageGroupId: 'orders'
      })
    ]
  });

  return {
    resources: {
      orderBus,
      orderQueue
    }
  };
});
```


## Alarms

SQS supports two alarm trigger types. Define them in config, deploy, and track state and firing history under **Alerting → Alarms** in the Console (with destinations set up under **Alerting → Channels**):

- **`sqs-queue-not-empty`**: breaches when `received + visible + not_visible + sent > 0` (even if processed immediately). Best for dead-letter queues.
- **`sqs-queue-received-messages-count`**: fires when `NumberOfMessagesReceived` crosses `thresholdCount` (defaults to `avg` and `GreaterThanThreshold`).

See [Alarms](/observability/alarms) and [Alert channels](/observability/alert-channels) for details.


Example (TypeScript):

```typescript
import {
  defineConfig,
  SqsQueue,
  SqsQueueNotEmptyTrigger,
  SqsQueueReceivedMessagesCountTrigger
} from 'stacktape';
export default defineConfig(() => {
  const taskQueue = new SqsQueue({
    alarms: [
      {
        trigger: new SqsQueueNotEmptyTrigger()
      },
      {
        trigger: new SqsQueueReceivedMessagesCountTrigger({
          thresholdCount: 1000
        })
      }
    ]
  });

  return {
    resources: {
      taskQueue
    }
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

### What is the maximum message size for SQS?

[1 MiB (1,048,576 bytes)](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-sqs-queue.html#cfn-sqs-queue-maximummessagesize) by default. For larger payloads, store the data in an [S3 bucket](/resources/storage/s3-bucket) and put the object key in the message body. You can lower the cap with `maxMessageSizeBytes` (minimum 1,024 bytes).

### Why does one bad message keep retrying, and how do I stop it?

Without a dead-letter queue, a failing message keeps returning to the queue until retention expires. Set `redrivePolicy` to move messages to a [dead-letter queue](#dead-letter-queues) after `maxReceiveCount` attempts, and attach an `sqs-queue-not-empty` alarm to the DLQ.

### Why is my consumer processing the same message twice?

A message stays hidden only for `visibilityTimeoutSeconds` (default `30`). Raise it above your handler's runtime (AWS recommends 6× Lambda timeout plus batch window) and keep handlers idempotent, since even FIFO queues can redeliver if a message isn't deleted in time.

### Can I delay when new messages become visible?

Yes. Set `delayMessagesSecond` between `0` and `900` (15 minutes) so consumers don't see new messages until the delay passes.
