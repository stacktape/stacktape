# SNS Events

An SNS event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) whenever a message is published to an [SNS topic](/resources/messaging/sns-topic). SNS (Simple Notification Service) is AWS's pub/sub service: publishers send to one topic, and each matching subscription gets its own copy.

## When to use

- **Multiple consumers need the same message.** Unlike an [SQS queue](/resources/messaging/sqs-queue), subscribers do not compete for messages. Publishing one order event can fan out to separate billing, inventory, and email functions at once.
- **Push delivery without polling.** SNS invokes your function directly on publish with no batching window to tune.
- **Mixed subscriber types.** One SNS topic can fan out to Lambda functions, SQS queues, HTTP endpoints, and email at the same time. `SnsIntegration` sets up the Lambda subscription.

## When NOT to use

- **You need message retention or replay.** A standard SNS subscription doesn't let you replay earlier messages. `onDeliveryFailure` captures failed deliveries in an SQS queue, but if you want durable retention and controlled retries, use an [SQS trigger](/resources/triggers/sqs-events).
- **You need to filter on message body fields.** `filterPolicy` matches on SNS message **attributes**, not the JSON body. For content-based filtering on the payload, use [EventBridge](/resources/triggers/event-bus-events).
- **You only have one consumer.** An SQS queue is simpler and gives you batching, concurrency limits, and retention.
- **You need strict ordering.** Standard SNS topics do not guarantee order, and AWS does not allow FIFO SNS topics to invoke Lambda directly (Stacktape rejects `snsTopicName` pointing to a `fifoEnabled` topic). Subscribe FIFO SQS queues to the FIFO topic and attach [SQS triggers](/resources/triggers/sqs-events), or use [Kinesis](/resources/triggers/kinesis-events).

## Basic example

Add `SnsIntegration` to `events` with either `snsTopicName` (for a topic in your stack) or `snsTopicArn` (for an existing external topic). Specify exactly one of the two.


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
        snsTopicName: 'notificationTopic'
      })
    ]
  });

  return {
    resources: { notificationTopic, logNotification }
  };
});
```


Stacktape creates the `AWS::SNS::Subscription` and grants SNS permission to invoke `logNotification`. Attach additional functions to `notificationTopic` to fan out the same messages to multiple consumers.

The handler receives an SNS event with a `Records` array wrapping the published message (see the [AWS Lambda with SNS documentation](https://docs.aws.amazon.com/lambda/latest/dg/with-sns.html) for the full schema):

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

`filterPolicy` filters messages at the SNS subscription before Lambda is invoked, so non-matching messages do not run or bill your function.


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
        snsTopicName: 'orderEvents',
        filterPolicy: {
          orderType: ['premium', 'enterprise'],
          amount: [{ numeric: ['>=', 1000] }]
        }
      })
    ]
  });

  return {
    resources: { orderEvents, highValueHandler }
  };
});
```


`filterPolicy` uses [AWS SNS subscription filter policy syntax](https://docs.aws.amazon.com/sns/latest/dg/sns-subscription-filter-policies.html). It matches **message attributes** set by the publisher in the `Publish` call, not fields inside the JSON message body. Here `orderType` and `amount` must be sent as message attributes; matching keys inside `Message` alone will not trigger `highValueHandler`.

If you need to filter on fields inside the payload body, use [EventBridge](/resources/triggers/event-bus-events) instead.

## Using external topics

To subscribe to an existing SNS topic outside this stack (such as a shared or cross-account topic), pass `snsTopicArn` instead of `snsTopicName`:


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
    resources: { handler }
  };
});
```


For cross-account topics, the topic owner must allow your AWS account to subscribe in the topic's access policy.

## Handling delivery failures

`onDeliveryFailure` sends messages to an SQS dead-letter queue when SNS [cannot deliver them](https://docs.aws.amazon.com/sns/latest/dg/sns-dead-letter-queues.html) after any applicable retries. Once Lambda accepts the event, a handler error or timeout won't send it to the subscription's queue.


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
        snsTopicName: 'alerts',
        onDeliveryFailure: {
          sqsQueueName: 'failedDeliveries'
        }
      })
    ]
  });

  return {
    resources: { alerts, failedDeliveries, alertProcessor }
  };
});
```


Pass exactly one of `sqsQueueName` (a queue in your stack) or `sqsQueueArn` (an existing queue ARN). For an external queue, make sure its policy allows SNS to send messages from the topic. Set an [alarm](/observability/alarms) on the dead-letter queue depth so failed deliveries get noticed, and drain or replay them with an [SQS-triggered function](/resources/triggers/sqs-events).

## Throughput and invocation behavior

SNS delivers one message per Lambda invocation and does not support `batchSize` or `maxBatchWindowSeconds`. Set `reservedConcurrency` on the [Lambda function](/resources/compute/lambda-function) to cap parallel executions. Make your handler idempotent because SNS provides at-least-once delivery.

| Property | SNS trigger | SQS trigger | Kinesis trigger |
|---|---|---|---|
| Batching | Not configurable | Up to 10,000 for standard queues, 10 for FIFO | `batchSize` up to 10,000 |
| Delivery model | Push (one message per invocation) | Poll-based batches | Poll-based batches |
| Ordering | Best-effort (standard topics) | FIFO available | Per-shard ordering |

## FIFO topic restriction

[FIFO SNS topics](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-delivery.html) can deliver to standard or FIFO SQS queues, but can't invoke Lambda directly. If you pass a Stacktape FIFO topic (`fifoEnabled: true`) in `snsTopicName`, Stacktape fails validation before deploying.

To preserve ordering within each message group, subscribe one or more FIFO SQS queues to the FIFO SNS topic, then consume each queue with an [SQS trigger](/resources/triggers/sqs-events).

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

Use [SNS](/resources/messaging/sns-topic) for fan-out when multiple independent consumers each need a copy of every message. Use [SQS](/resources/triggers/sqs-events) when one consumer needs durable retention, batching, and controlled concurrency. When you need both fan-out and per-consumer queues, publish to SNS and subscribe separate SQS queues.

### Why doesn't my `filterPolicy` match — the field is in my message?

`filterPolicy` only inspects SNS message **attributes** sent alongside the message in `Publish`, not fields inside the JSON `Message` body. Either attach the field as a message attribute or switch to [EventBridge](/resources/triggers/event-bus-events) to filter on payload body fields.

### Why can't I use a FIFO SNS topic to trigger my Lambda function?

Lambda can't subscribe directly to a FIFO topic. Subscribe a standard or FIFO SQS queue to the topic and attach an [SQS trigger](/resources/triggers/sqs-events) to your function. Choose FIFO if ordering matters.

### Does the SNS trigger support batching?

No. SNS invokes Lambda with one message per call. For batched processing, use an [SQS](/resources/triggers/sqs-events) or [Kinesis](/resources/triggers/kinesis-events) trigger.

### Can I use filter policies with external SNS topics?

Yes. `filterPolicy` works with both `snsTopicName` and `snsTopicArn`. For cross-account topics, the topic's access policy must allow your account to create the subscription.

### How much does AWS SNS cost?

You pay per million publish requests plus delivery charges that vary by protocol (Lambda deliveries carry no separate SNS delivery fee beyond publish requests). The first million SNS requests each month are covered by the AWS Free Tier. See [AWS SNS pricing](https://aws.amazon.com/sns/pricing/) for current rates.
