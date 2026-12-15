# SNS Events

An SNS event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) when a message is published to an [SNS topic](/resources/messaging/sns-topic). Every matching subscriber gets its own copy of the message.

## When to use

- **Fan-out to multiple consumers**: one order event triggers billing, inventory, and email functions independently without competing for messages.
- **Immediate push delivery**: SNS invokes your function on publish with no polling or batch window.
- **Mixed subscribers**: one topic can deliver to Lambda, SQS queues, HTTP endpoints, and email at the same time.

**When not to use:**

- **Single consumer or replayable retention**: use an [SQS trigger](/resources/triggers/sqs-events) for batching, concurrency limits, and durable retries.
- **Filtering on JSON body fields**: `filterPolicy` matches SNS message **attributes**, not the JSON body. Use [EventBridge](/resources/triggers/event-bus-events) for payload filtering.
- **Strict ordering**: standard SNS topics aren't ordered, and AWS blocks FIFO SNS topics from invoking Lambda directly. Subscribe FIFO SQS queues to a FIFO topic and attach [SQS triggers](/resources/triggers/sqs-events), or use [Kinesis](/resources/triggers/kinesis-events).

## Basic example

Add `SnsIntegration` to `events` with **either** `snsTopicName` (topic in your stack) or `snsTopicArn` (external topic):


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SnsTopic,
  SnsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const notificationTopic = new SnsTopic({});

  const logNotification = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/log-notification.ts'
    }),
    memory: 256,
    events: [
      new SnsIntegration({
        snsTopicName: notificationTopic
      })
    ]
  });

  return {
    resources: {
      notificationTopic,
      logNotification
    }
  };
});
```


Stacktape creates the `AWS::SNS::Subscription` and grants SNS permission to invoke `logNotification`. The handler receives a `Records` array wrapping the published message (see the [AWS Lambda with SNS docs](https://docs.aws.amazon.com/lambda/latest/dg/with-sns.html)):

```typescript
type SNSRecord = {
  Sns: { Subject: string; Message: string; MessageId: string; Timestamp: string };
};

const handler = async (event: { Records: SNSRecord[] }) => {
  for (const record of event.Records) {
    const data = JSON.parse(record.Sns.Message);
    // process the message
  }
};

export default handler;
```

## Filtering messages

`filterPolicy` filters messages before Lambda runs, using [AWS SNS subscription filter policy syntax](https://docs.aws.amazon.com/sns/latest/dg/sns-subscription-filter-policies.html). Non-matching messages don't invoke or bill your function.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SnsTopic,
  SnsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderEvents = new SnsTopic({});

  const highValueHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/high-value-orders.ts'
    }),
    events: [
      new SnsIntegration({
        snsTopicName: orderEvents,
        filterPolicy: {
          orderType: ['premium', 'enterprise'],
          amount: [{ numeric: ['>=', 1000] }]
        }
      })
    ]
  });

  return {
    resources: {
      orderEvents,
      highValueHandler
    }
  };
});
```


`filterPolicy` matches **message attributes** passed in the `Publish` call, not keys inside the JSON `Message` body. To filter on payload body fields, use [EventBridge](/resources/triggers/event-bus-events).

## Using external topics

Pass `snsTopicArn` instead of `snsTopicName` to subscribe to a topic managed outside this stack:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SnsIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handle-external.ts'
    }),
    events: [
      new SnsIntegration({
        snsTopicArn: 'arn:aws:sns:us-east-1:123456789012:shared-events'
      })
    ]
  });

  return {
    resources: {
      handler
    }
  };
});
```


For cross-account topics, the topic's access policy must allow your AWS account to subscribe.

## Handling delivery failures

`onDeliveryFailure` routes messages that SNS [cannot deliver](https://docs.aws.amazon.com/sns/latest/dg/sns-dead-letter-queues.html) to an SQS dead-letter queue (`sqsQueueName` or `sqsQueueArn`). Errors or timeouts inside your handler after Lambda accepts the event aren't sent here.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SnsTopic,
  SnsIntegration,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const alerts = new SnsTopic({});
  const failedDeliveries = new SqsQueue({});

  const alertProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-alert.ts'
    }),
    events: [
      new SnsIntegration({
        snsTopicName: alerts,
        onDeliveryFailure: {
          sqsQueueName: failedDeliveries
        }
      })
    ]
  });

  return {
    resources: {
      alerts,
      failedDeliveries,
      alertProcessor
    }
  };
});
```


For an external queue ARN, allow SNS to send messages in the queue's policy. Set an [alarm](/observability/alarms) on the dead-letter queue depth so failed deliveries get noticed.

## Throughput and invocation behavior

SNS invokes Lambda with one message per call (no `batchSize` or `maxBatchWindowSeconds`) and provides at-least-once delivery—keep handlers idempotent and set `reservedConcurrency` on the [Lambda function](/resources/compute/lambda-function) if you need a concurrency cap.

| Property | SNS trigger | SQS trigger | Kinesis trigger |
|---|---|---|---|
| Batching | One message per invocation | Up to 10,000 (standard), 10 (FIFO) | Up to 10,000 |
| Delivery model | Push | Poll-based batches | Poll-based batches |
| Ordering | Best-effort (standard topics) | FIFO available | Per-shard ordering |

## FIFO topic restriction

[FIFO SNS topics](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-delivery.html) can deliver to standard or FIFO SQS queues, not directly to Lambda—Stacktape fails validation if `snsTopicName` points to a `fifoEnabled: true` topic. Subscribe FIFO SQS queues to the FIFO topic and attach [SQS triggers](/resources/triggers/sqs-events) to preserve ordering per message group.

## API Reference


### Definition: `SnsIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `SnsIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `filterPolicy` | no | `unknown` | - |
| `onDeliveryFailure` | no | `SnsOnDeliveryFailure` | - |
| `snsTopicArn` | no | `string` | - |
| `snsTopicName` | no | `string` | - |


## FAQ

### When should I use SNS vs SQS as a trigger?

Use [SNS](/resources/messaging/sns-topic) when multiple independent consumers each need a copy of every message. Use [SQS](/resources/triggers/sqs-events) for one consumer with retention, batching, and concurrency control—or subscribe separate SQS queues to an SNS topic when you need both.

### Why doesn't my `filterPolicy` match a field in my message?

`filterPolicy` only checks SNS message **attributes** passed in `Publish`, not keys inside the JSON `Message` body. Send the field as a message attribute or switch to [EventBridge](/resources/triggers/event-bus-events).

### Why can't I use a FIFO SNS topic to trigger my Lambda function?

AWS does not let Lambda subscribe directly to FIFO SNS topics. Subscribe a FIFO SQS queue to the topic and attach an [SQS trigger](/resources/triggers/sqs-events) to your function instead.

### How much does AWS SNS cost?

You pay per million publish requests; Lambda deliveries have no separate SNS delivery fee, and the AWS Free Tier covers the first million requests per month. See [AWS SNS pricing](https://aws.amazon.com/sns/pricing/) for current rates.
