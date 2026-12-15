# SNS Topic

Creates an Amazon SNS pub/sub topic. Publish a message once and a standard topic delivers a copy to every matching subscriber, including [Lambda functions](/resources/compute/lambda-function), [SQS queues](/resources/messaging/sqs-queue), email, SMS, or HTTP endpoints.


> Picture: The function checkout publishes one message to the SNS topic orderEvents, with the attribute orderType set to standard. The topic sends a copy to the function sendReceipt and a copy to the queue shipments, where a worker service takes it when it is ready. The function vipOrders has a filterPolicy for premium orders, so it gets nothing.


[SNS pricing](https://aws.amazon.com/sns/pricing/) has no monthly base fee; you pay per request and delivery protocol (SMS and email carry separate charges).

## When to use

- **One-to-many fan-out**: publish `order-placed` once to trigger email confirmation, inventory updates, and analytics independently.
- **Decoupled subscribers**: add or remove [Lambda functions](/resources/compute/lambda-function), [batch jobs](/resources/compute/batch-job), [durable workflows](/resources/compute/durable-workflow), or [SQS queues](/resources/messaging/sqs-queue) without touching the publisher.
- **Operational and user notifications**: deliver to email, SMS, or HTTP webhooks.

## When NOT to use

- **Single consumer**: send straight to an [SQS queue](/resources/messaging/sqs-queue).
- **Replayable history**: standard SNS topics don't retain messages. Use a [Kinesis stream](/resources/messaging/kinesis-stream).
- **Nested JSON payload filtering**: use an [EventBridge event bus](/resources/messaging/event-bus) when message-attribute filters aren't enough.
- **Request-response**: SNS is one-way. Call the service directly or use an [HTTP API Gateway](/resources/networking/http-api-gateway).

[Queue, topic, bus or stream](/resources/messaging/sqs-queue#queue-topic-bus-or-stream) compares the four.

## Basic example

No properties are required. Omitting `fifoEnabled` creates a standard topic (`fifoEnabled: false`).

[Lambda functions](/resources/compute/lambda-function), [batch jobs](/resources/compute/batch-job), and [durable workflows](/resources/compute/durable-workflow) subscribe through an [SNS trigger](/resources/triggers/sns-events) (`SnsIntegration`). For SQS, email, SMS, or HTTP subscriptions, add an `AWS::SNS::Subscription` under [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources).


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const notifications = new SnsTopic({});

  return {
    resources: {
      notifications
    }
  };
});
```


## Standard vs FIFO topics

| | Standard (default) | FIFO (`fifoEnabled: true`) |
|---|---|---|
| **Ordering** | Best-effort | Strict per message group with FIFO SQS subscribers |
| **Delivery** | At least once | Deduplicated with FIFO queues; at least once with standard queues |
| **Subscribers** | Lambda, SQS, email, SMS, HTTP | Standard or FIFO SQS queues only |
| **Throughput** | Varies by region/account quota | Up to [300 msg/s per message group](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-grouping.html) |
| **Best for** | Alerts, notifications, general fan-out | Financial events, ordered workflows |

Pair a FIFO topic with a FIFO SQS queue when strict ordering matters; a [standard SQS subscriber](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-delivery.html) can still see duplicates or out-of-order messages.

### FIFO topic

Every message published to a FIFO topic needs a `MessageGroupId` and deduplication: either enable `contentBasedDeduplication` (5-minute SHA-256 body window) or pass `MessageDeduplicationId` per publish.

FIFO topics can't trigger Lambda, email, SMS, or HTTP directly, and Stacktape rejects an `sns` trigger referencing a FIFO topic in the same stack. To invoke Lambda, subscribe an SQS queue and attach an [SQS trigger](/resources/triggers/sqs-events).


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const orderEvents = new SnsTopic({
    fifoEnabled: true,
    contentBasedDeduplication: true
  });

  return {
    resources: {
      orderEvents
    }
  };
});
```


### SMS display name

On a standard topic, `smsDisplayName` adds an [SMS prefix](https://docs.aws.amazon.com/sns/latest/dg/sms_sending-overview.html) (for example, `MyApp` prefixes messages with `MYAPP> `). SMS bills by destination country, and the SMS sandbox requires verified recipient numbers.


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const alerts = new SnsTopic({
    smsDisplayName: 'MyApp'
  });

  return {
    resources: {
      alerts
    }
  };
});
```


## Fan-out pattern

Attach an [SNS trigger](/resources/triggers/sns-events) to each consuming [Lambda function](/resources/compute/lambda-function) so one publish invokes all of them in parallel:


Example (TypeScript):

```typescript
import {
  defineConfig,
  SnsTopic,
  LambdaFunction,
  JsBundleLambdaPackaging,
  SnsIntegration
} from 'stacktape';
export default defineConfig(() => {
  const orderEvents = new SnsTopic({});

  const emailNotifier = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/email-notifier.ts'
    }),
    memory: 256,
    timeout: 30,
    events: [new SnsIntegration({ snsTopicName: orderEvents })]
  });

  const analyticsProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/analytics-processor.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [new SnsIntegration({ snsTopicName: orderEvents })]
  });

  return {
    resources: {
      orderEvents,
      emailNotifier,
      analyticsProcessor
    }
  };
});
```


For buffering and independent retries, give each consumer an [SQS queue](/resources/messaging/sqs-queue) subscribed via `AWS::SNS::Subscription` under [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources) and allow `sns.amazonaws.com` to call `sqs:SendMessage` on each queue (see the [AWS SNS-to-SQS guide](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html)).

## Subscribing a Lambda function

Configure the [SNS trigger](/resources/triggers/sns-events) on the consumer:

- `snsTopicName` or `snsTopicArn`: pass one (`snsTopicName` for the same stack, `snsTopicArn` for an external topic).
- `filterPolicy`: filter deliveries by message attributes before invoking the function.
- `onDeliveryFailure`: send undeliverable messages to an SQS queue (`sqsQueueName` or `sqsQueueArn`).


Example (TypeScript):

```typescript
import {
  defineConfig,
  SnsTopic,
  LambdaFunction,
  JsBundleLambdaPackaging,
  SnsIntegration
} from 'stacktape';
export default defineConfig(() => {
  const notifications = new SnsTopic({});

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: 512,
    timeout: 30,
    events: [new SnsIntegration({ snsTopicName: notifications })]
  });

  return {
    resources: {
      notifications,
      handler
    }
  };
});
```


Messages arrive in `event.Records` with the body inside `Sns.Message`:

```typescript
export const handler = async (event: { Records: Array<{ Sns: { Message: string; MessageId: string } }> }) => {
  for (const record of event.Records) {
    const message = JSON.parse(record.Sns.Message);
    console.info(`Processing message ${record.Sns.MessageId}:`, message);
  }
};
```

## Connecting to other resources

Add an SNS topic to `connectTo` on a workload to grant `Publish`, `Subscribe`, `Unsubscribe`, `ConfirmSubscription`, `GetTopicAttributes`, and `ListSubscriptionsByTopic` and inject:

| Environment variable | Description |
|---|---|
| `STP_NOTIFICATIONS_ARN` | Topic ARN to pass as `TopicArn` in the AWS SDK |
| `STP_NOTIFICATIONS_NAME` | Physical topic name |

See [Connecting resources](/configuration/connecting-resources).


Example (TypeScript):

```typescript
import {
  defineConfig,
  SnsTopic,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const notifications = new SnsTopic({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    connectTo: [notifications],
    memory: 512,
    timeout: 30
  });

  return {
    resources: {
      notifications,
      api
    }
  };
});
```


Publishing from the connected function:

```typescript
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

const sns = new SNSClient({});

export const handler = async (event: any) => {
  await sns.send(new PublishCommand({
    TopicArn: process.env.STP_NOTIFICATIONS_ARN,
    Message: JSON.stringify({ type: 'order-placed', orderId: '456' }),
    Subject: 'New Order'
  }));

  return { statusCode: 200, body: 'Notification sent' };
};
```

## Referenceable parameters

For a topic named `notifications`, use these [resource parameters](/configuration/referenceable-parameters) in TypeScript.

| Parameter | Example usage | Description |
|---|---|---|
| `arn` | `notifications.arn` | Topic ARN |
| `name` | `notifications.name` | Physical topic name |

## API Reference


### Definition: `SnsTopicProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/sns-topic` with definition name `SnsTopicProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `contentBasedDeduplication` | no | `boolean` | `false` |
| `fifoEnabled` | no | `boolean` | `false` |
| `smsDisplayName` | no | `string` | - |


## FAQ

### When should I use an SNS topic vs an SQS queue?

Use SNS when multiple subscribers each need a copy of every message, and [SQS](/resources/messaging/sqs-queue) when one consumer processes messages with visibility timeouts and dead-letter handling. Combine SNS with per-consumer SQS queues when multiple consumers need buffering and independent retries.

### What is the maximum message size for SNS?

[256 KiB](https://docs.aws.amazon.com/sns/latest/api/API_Publish.html) for body and attributes combined. For larger payloads, store the data in an [S3 bucket](/resources/storage/s3-bucket) and publish the object key.

### How do I filter messages per subscriber?

Set `filterPolicy` on the [SNS trigger](/resources/triggers/sns-events) to match message attributes before invoking the function. If you need to match nested JSON payload fields, use an [EventBridge event bus](/resources/messaging/event-bus).

### What happens if a subscriber is down when a message is published?

SNS retries according to the protocol's retry policy, then drops the message unless a dead-letter queue is configured. On Lambda `sns` triggers, set `onDeliveryFailure` to send failed deliveries to an [SQS queue](/resources/messaging/sqs-queue).
