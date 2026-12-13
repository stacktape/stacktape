# SNS Topic

A Stacktape SNS topic creates an Amazon SNS pub/sub topic. You publish a message once and a standard topic sends a copy to each matching subscriber, including [Lambda functions](/resources/compute/lambda-function), [SQS queues](/resources/messaging/sqs-queue), email addresses, SMS numbers, or HTTP endpoints.

[SNS pricing](https://aws.amazon.com/sns/pricing/) depends on the topic type and delivery protocol. There's no monthly base fee. SMS and email deliveries carry separate charges.

## When to use

Use an SNS topic when one event should trigger multiple independent consumers:

- **Fan-out to multiple consumers**: an `order-placed` message triggers email confirmation, inventory update, and analytics independently.
- **Decoupled notifications**: add or remove subscribers ([Lambda functions](/resources/compute/lambda-function), [batch jobs](/resources/compute/batch-job), [durable workflows](/resources/compute/durable-workflow), or [SQS queues](/resources/messaging/sqs-queue)) without changing the publisher.
- **Operational and user alerts**: send messages to email, SMS, or HTTP webhooks.

## When NOT to use

- **Single consumer**: if only one service processes each message, send directly to an [SQS queue](/resources/messaging/sqs-queue).
- **Retention and replay**: standard SNS topics don't keep a replayable history. For a stream you can read again, use a [Kinesis stream](/resources/messaging/kinesis-stream).
- **Rich content routing**: if you need pattern matching on nested JSON payload fields rather than message attributes, use an [EventBridge event bus](/resources/messaging/event-bus).
- **Request-response**: SNS is one-way. For a synchronous reply, invoke the service directly or put it behind an [HTTP API Gateway](/resources/networking/http-api-gateway).

## Basic example

An SNS topic has no required properties. Because `fifoEnabled` defaults to `false`, an empty config creates a standard topic.

In Stacktape, [Lambda functions](/resources/compute/lambda-function), [batch jobs](/resources/compute/batch-job), and [durable workflows](/resources/compute/durable-workflow) subscribe through an [SNS trigger](/resources/triggers/sns-events) (`type: 'sns'`). For other subscription protocols (SQS, email, SMS, HTTP), add an `AWS::SNS::Subscription` under [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources).


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const notifications = new SnsTopic({});

  return {
    resources: { notifications }
  };
});
```


## Standard vs FIFO topics

SNS topics run in **standard** mode by default, or **FIFO** mode when `fifoEnabled: true`:

| | Standard | FIFO |
|---|---|---|
| **Ordering** | Best-effort | Strict within each message group when delivered to a FIFO queue |
| **Delivery** | At least once | Deduplication with FIFO queues, at least once with standard queues |
| **Subscriber types** | Lambda, SQS, email, SMS, HTTP | Standard or FIFO SQS queues |
| **Throughput** | Varies by region and account quota | Up to [300 messages per second per message group](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-grouping.html) |
| **Use cases** | Notifications, alerts, general fan-out | Financial transactions, sequential workflows |

Use a FIFO topic and a FIFO queue together when the consumer needs messages in order. A [standard SQS subscriber](https://docs.aws.amazon.com/sns/latest/dg/fifo-message-delivery.html) can receive duplicates or out-of-order messages.

### FIFO topic

Set `fifoEnabled: true` to create a FIFO topic. Every published message needs a `MessageGroupId` (which defines the ordering scope) and deduplication: either turn on `contentBasedDeduplication` (SNS hashes the body with SHA-256 over a 5-minute window) or pass a `MessageDeduplicationId` on each publish call.


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const orderEvents = new SnsTopic({
    fifoEnabled: true,
    contentBasedDeduplication: true
  });

  return {
    resources: { orderEvents }
  };
});
```


> **Warning:** FIFO topics can't deliver directly to Lambda, email, SMS, or HTTP endpoints. Stacktape rejects an `sns` trigger that names a FIFO topic in the same stack. To invoke Lambda, subscribe an SQS queue and attach an [SQS trigger](/resources/triggers/sqs-events) to the function.


### SMS display name

On a standard topic, `smsDisplayName` sets a [prefix for SMS messages](https://docs.aws.amazon.com/sns/latest/dg/sms_sending-overview.html). For example, `MyApp` prefixes the message with `MYAPP>` and a space. SMS charges vary by destination country. In the SMS sandbox, you must verify each destination number before sending.


Example (TypeScript):

```typescript
import { defineConfig, SnsTopic } from 'stacktape';
export default defineConfig(() => {
  const alerts = new SnsTopic({
    smsDisplayName: 'MyApp'
  });

  return {
    resources: { alerts }
  };
});
```


## Fan-out pattern

Attach an [SNS trigger](/resources/triggers/sns-events) to each consuming [Lambda function](/resources/compute/lambda-function) to fan out one published message to multiple independent handlers. In this example, publishing to `orderEvents` invokes both `emailNotifier` and `analyticsProcessor`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  SnsTopic,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderEvents = new SnsTopic({});

  const emailNotifier = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/email-notifier.ts'
    }),
    memory: 256,
    timeout: 30,
    events: [
      {
        type: 'sns',
        properties: {
          snsTopicName: 'orderEvents'
        }
      }
    ]
  });

  const analyticsProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/analytics-processor.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [
      {
        type: 'sns',
        properties: {
          snsTopicName: 'orderEvents'
        }
      }
    ]
  });

  return {
    resources: { orderEvents, emailNotifier, analyticsProcessor }
  };
});
```


For buffering and independent retries, give each consumer its own [SQS queue](/resources/messaging/sqs-queue). Add an `AWS::SNS::Subscription` for each queue under [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources). Each queue's policy must allow `sns.amazonaws.com` to call `sqs:SendMessage` from your topic. See the [AWS SNS-to-SQS guide](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html).

## Subscribing a Lambda function

Configure the [SNS trigger](/resources/triggers/sns-events) on the [Lambda function](/resources/compute/lambda-function), not on the topic:

- `snsTopicName` or `snsTopicArn`: specify exactly one (`snsTopicName` for a topic in the same stack, `snsTopicArn` for an external topic).
- `filterPolicy`: SNS subscription filter policy to deliver only messages with matching attributes.
- `onDeliveryFailure`: sends undeliverable messages to an SQS queue (`sqsQueueName` for the same stack, or `sqsQueueArn` for an external queue).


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

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: 512,
    timeout: 30,
    events: [
      {
        type: 'sns',
        properties: {
          snsTopicName: 'notifications'
        }
      }
    ]
  });

  return {
    resources: { notifications, handler }
  };
});
```


The Lambda handler receives the message in the `Records` array. Each record wraps the original message inside `Sns.Message`:

```typescript
export const handler = async (event: { Records: Array<{ Sns: { Message: string; MessageId: string } }> }) => {
  for (const record of event.Records) {
    const message = JSON.parse(record.Sns.Message);
    console.info(`Processing message ${record.Sns.MessageId}:`, message);
  }
};
```

## Connecting to other resources

Add an SNS topic to `connectTo` on a workload (such as a [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [multi-container workload](/resources/compute/multi-container-workload)) to grant IAM publish and subscribe permissions (`Publish`, `Subscribe`, `Unsubscribe`, `ConfirmSubscription`, `GetTopicAttributes`, `ListSubscriptionsByTopic`) and inject its environment variables.

For a topic named `notifications`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_NOTIFICATIONS_ARN` | Topic ARN to pass as `TopicArn` in the AWS SDK |
| `STP_NOTIFICATIONS_NAME` | Physical topic name |

See [Connecting resources](/configuration/connecting-resources) for details.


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
    resources: { notifications, api }
  };
});
```


Publishing a message from the connected Lambda function:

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

SNS topic parameters can be referenced in your config using [`$ResourceParam`](/configuration/referenceable-parameters). For a topic named `notifications`:

| Parameter | Example usage | Description |
|---|---|---|
| `arn` | `$ResourceParam('notifications', 'arn')` | The topic's Amazon Resource Name |
| `name` | `$ResourceParam('notifications', 'name')` | The topic name |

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

Use an SNS topic when multiple subscribers should each get a copy of every message. Use an [SQS queue](/resources/messaging/sqs-queue) when one consumer processes messages at its own pace with visibility timeouts and dead-letter handling. Combine both (SNS fanning out into per-consumer SQS queues) when multiple consumers each need buffering and independent retries.

### How does Amazon SNS pricing work?

Standard topics bill by API request and delivery protocol. Each 64 KB of payload counts as one request. The first million standard requests each month are free. SNS charges no delivery fee for standard topic deliveries to Lambda or SQS. FIFO topics bill by published and subscribed messages and payload size. See [Amazon SNS pricing](https://aws.amazon.com/sns/pricing/).

### What is the maximum message size for SNS?

Stacktape uses the [SNS default of 256 KiB](https://docs.aws.amazon.com/sns/latest/api/API_Publish.html) for the message body and attributes combined. For larger payloads, write the data to an [S3 bucket](/resources/storage/s3-bucket) and send the object key in the message body.

### How do I filter messages so subscribers only receive relevant ones?

Set `filterPolicy` on the [SNS trigger](/resources/triggers/sns-events) to filter by message attributes before the function is invoked. If you need pattern matching on nested JSON payload fields, use an [EventBridge event bus](/resources/messaging/event-bus) instead.

### Can I use SNS with container services?

Yes. Add the topic to `connectTo` on a [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [multi-container workload](/resources/compute/multi-container-workload) to publish with the AWS SDK using the injected ARN. To receive messages in a container, subscribe an [SQS queue](/resources/messaging/sqs-queue) to the topic and poll that queue from the container.

### What happens if a subscriber is offline when a message is published?

SNS retries delivery according to the subscriber protocol's retry policy. After retries run out, SNS drops the message unless you configured a dead-letter queue. On Lambda `sns` triggers, set `onDeliveryFailure` to send failed deliveries to an [SQS queue](/resources/messaging/sqs-queue). If you need durable buffering or replay, route through SQS or use a [Kinesis stream](/resources/messaging/kinesis-stream).
