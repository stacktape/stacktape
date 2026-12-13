# Event Bus

A Stacktape event bus creates an Amazon EventBridge bus. Producers publish structured JSON events, and pattern rules route each event to one or more targets: [Lambda functions](/resources/compute/lambda-function), [SQS queues](/resources/messaging/sqs-queue), [batch jobs](/resources/compute/batch-job), or [durable workflows](/resources/compute/durable-workflow). You pay per event published to a custom bus, with no capacity to manage.

## When to use

Use an event bus when multiple independent consumers need to react to events based on their content:

- **Fan-out by event type**: an order service publishes `OrderPlaced`, `OrderShipped`, and `OrderCancelled` events, and separate [Lambda functions](/resources/compute/lambda-function) subscribe to each type without the producer knowing about them.
- **Cross-service decoupling**: add new consumers to existing event patterns without changing the producer.
- **AWS service events**: react to infrastructure events (EC2 state changes, CodePipeline status, and similar) on the default AWS event bus.
- **Third-party SaaS integrations**: receive events from EventBridge partners (such as Zendesk, Auth0, or Datadog) through a partner event source.

## When NOT to use

- **Point-to-point task queues**: for one producer and one consumer working through queued jobs, use an [SQS queue](/resources/messaging/sqs-queue). SQS gives you visibility timeouts, message polling, and dead-letter queues.
- **Simple pub/sub without content filtering**: if every subscriber receives every message, an [SNS topic](/resources/messaging/sns-topic) is a simpler option.
- **High-throughput ordered streams**: for continuous, ordered, replayable data ingestion, use a [Kinesis stream](/resources/messaging/kinesis-stream).
- **Synchronous request-response**: EventBridge is asynchronous. If the caller needs an immediate answer, call the service directly or use an [HTTP API Gateway](/resources/networking/http-api-gateway).

## Basic example

An event bus needs no properties. Stacktape creates a custom EventBridge bus named for your stack and resource.


Example (TypeScript):

```typescript
import { defineConfig, EventBus } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  return {
    resources: { orderBus }
  };
});
```


## Event archiving

Event archiving stores events published to the bus so you can replay them later through your current rules, for incident recovery, debugging, or backfilling a new consumer.

Archiving is off by default (`archivation.enabled: false`). When enabled, archived events stay forever unless you set `retentionDays`. Setting `archivation.enabled` back to `false` deletes the archive. When archiving is on, the archive ARN is exposed as `$ResourceParam('orderBus', 'archiveArn')`.


Example (TypeScript):

```typescript
import { defineConfig, EventBus } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({
    archivation: {
      enabled: true,
      retentionDays: 30
    }
  });

  return {
    resources: { orderBus }
  };
});
```


## Partner event sources

Set `eventSourceName` only when you are connecting a third-party SaaS partner event source (such as Zendesk, Auth0, or Datadog) that gives you a partner source name. Stacktape passes it to EventBridge as both `EventSourceName` and the bus name. For events between your own services, omit `eventSourceName`.


Example (TypeScript):

```typescript
import { defineConfig, EventBus } from 'stacktape';
export default defineConfig(() => {
  const partnerBus = new EventBus({
    eventSourceName: 'aws.partner/example.com/1234567890/my-integration'
  });

  return {
    resources: { partnerBus }
  };
});
```


## Subscribing to events

Subscriptions live on the consumer resource, not on the bus. Four resource types accept an [event bus trigger](/resources/triggers/event-bus-events) in their `events` list:

- [Lambda functions](/resources/compute/lambda-function): invoked for each matching event.
- [Batch jobs](/resources/compute/batch-job): started for each matching event.
- [SQS queues](/resources/messaging/sqs-queue): matching events are delivered as queue messages.
- [Durable workflows](/resources/compute/durable-workflow): a new run starts in the background for each matching event.

On each trigger, pick the bus with exactly one of `eventBusName` (a bus in the same stack), `eventBusArn` (an external bus), or `useDefaultBus: true` (the AWS default bus). Set `eventPattern` to filter by `source`, `detail-type`, `detail`, or other fields. See the [event bus trigger reference](/resources/triggers/event-bus-events) for the full pattern syntax.


Example (TypeScript):

```typescript
import {
  defineConfig,
  EventBus,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/order-processor.ts'
    }),
    memory: 512,
    timeout: 30,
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
    resources: { orderBus, orderProcessor }
  };
});
```


By default, EventBridge passes the event object to the Lambda handler, with your payload in `event.detail`:

```typescript
export const handler = async (event: {
  source: string;
  'detail-type': string;
  detail: { orderId: string; amount: number };
}) => {
  const { orderId, amount } = event.detail;
  console.info(`Processing order ${orderId} for $${amount}`);
  // Process the order...
};
```


> **Warning:** Rules run independently. If two Lambda functions match the same event, both receive a copy. Make each handler safe to retry.


### Delivery failures

If EventBridge exhausts its delivery retries, it drops the event unless you set `onDeliveryFailure` on the trigger to route it to an [SQS queue](/resources/messaging/sqs-queue). Pass exactly one of `sqsQueueName` (a queue in the same stack) or `sqsQueueArn` (an external queue).

You can also reshape the event before delivery with one of `input`, `inputPath`, or `inputTransformer`. See the [event bus trigger reference](/resources/triggers/event-bus-events) for details.

## Connecting to other resources

Add an event bus to `connectTo` on a workload (such as a [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [batch job](/resources/compute/batch-job)) to grant `events:PutEvents` on that bus and inject its environment variables.

For a bus named `orderBus`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_ORDER_BUS_ARN` | Event bus ARN to pass as `EventBusName` in the AWS SDK |
| `STP_ORDER_BUS_ARCHIVE_ARN` | Event archive ARN (only injected when `archivation.enabled` is `true`) |

See [Connecting resources](/configuration/connecting-resources) for how `connectTo` works across resource types.


Example (TypeScript):

```typescript
import {
  defineConfig,
  EventBus,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    connectTo: [orderBus],
    memory: 512,
    timeout: 30
  });

  return {
    resources: { orderBus, api }
  };
});
```


Publishing an event from the connected Lambda function:

```typescript
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';

const client = new EventBridgeClient({});

export const handler = async () => {
  await client.send(new PutEventsCommand({
    Entries: [{
      EventBusName: process.env.STP_ORDER_BUS_ARN,
      Source: 'order-service',
      DetailType: 'OrderPlaced',
      Detail: JSON.stringify({ orderId: '12345', amount: 99.99 })
    }]
  }));

  return { statusCode: 200, body: 'Event published' };
};
```

## Referenceable parameters


## Referenceable Parameters: `event-bus`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the event bus | `$ResourceParam("<<resource-name>>", "arn")` |
| `archiveArn` | Arn of the event bus archive (available only if the archivation is enabled) | `$ResourceParam("<<resource-name>>", "archiveArn")` |


## API Reference


### Definition: `EventBusProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/event-bus` with definition name `EventBusProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `archivation` | no | `EventBusArchivation` | - |
| `eventSourceName` | no | `string` | - |


## FAQ

### When should I use an event bus vs an SQS queue?

Use an event bus when multiple consumers need different subsets of events based on content. Use an [SQS queue](/resources/messaging/sqs-queue) when one consumer processes queued jobs and needs visibility timeouts, retries, and a dead-letter queue. You can combine both by routing EventBridge rules into per-consumer SQS queues.

### When should I use an event bus vs an SNS topic?

Use an event bus when you need pattern matching on source, event type, and nested payload fields. Use an [SNS topic](/resources/messaging/sns-topic) when every subscriber gets every message, attribute filtering is enough, or you need email/SMS delivery.

### How does Amazon EventBridge pricing work?

You pay per event published to a custom bus, with no baseline hourly charge. Enabling [event archiving](#event-archiving) adds storage and replay charges, so set `retentionDays` to bound archive growth. For sustained high-throughput streams, a [Kinesis stream](/resources/messaging/kinesis-stream) can cost less.

### What is the maximum event size for EventBridge?

The entries in one `PutEvents` request must total [less than 1 MiB](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html), even when you batch several events. For larger payloads, write the data to an [S3 bucket](/resources/storage/s3-bucket) and put the object key in `detail`.

### How do I subscribe to events on the default AWS event bus?

Set `useDefaultBus: true` on an [event bus trigger](/resources/triggers/event-bus-events) instead of `eventBusName`. You do not need an `EventBus` resource in your stack. Pair it with an `eventPattern` on `source`, `detail-type`, and `detail` so your handler only runs for the AWS events you want.

### What happens if an event fails to reach a target?

EventBridge drops it after its delivery retries fail. Set `onDeliveryFailure` on the [event bus trigger](/resources/triggers/event-bus-events) with `sqsQueueName` or `sqsQueueArn` to capture failed events in an [SQS queue](/resources/messaging/sqs-queue) for inspection and retry.

### Can container services subscribe to event bus events?

Not directly. Route matching events from the bus to an [SQS queue](/resources/messaging/sqs-queue) with an event bus trigger on the queue, connect the container service ([web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service)) to that queue with `connectTo`, and poll the queue with the AWS SDK.
