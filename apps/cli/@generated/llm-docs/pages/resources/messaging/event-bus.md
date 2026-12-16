# Event Bus

Creates an Amazon EventBridge bus. Producers publish JSON events, and pattern rules route each match to [Lambda functions](/resources/compute/lambda-function), [SQS queues](/resources/messaging/sqs-queue), [batch jobs](/resources/compute/batch-job), or [durable workflows](/resources/compute/durable-workflow). You pay per event published to a custom bus, with no idle fee.


> Picture: The api service publishes one OrderPlaced event to the event bus orderBus. Two rules match OrderPlaced: one invokes the function orderProcessor, the other puts the event in the queue invoices. The rule of the durable workflow refund matches OrderCancelled, so this event does not start it.


## When to use

- **Content-based fan-out**: publish `OrderPlaced`, `OrderShipped`, and `OrderCancelled` to one bus and let separate consumers match the types they care about.
- **Decoupled services**: add new consumers without changing the producer.
- **AWS service events**: react to EC2 state changes, CodePipeline events, and other AWS events on the default bus.
- **SaaS partner events**: receive events from EventBridge partners (Zendesk, Auth0, Datadog) through a partner event source.

## When NOT to use

- **One-to-one job queues**: use an [SQS queue](/resources/messaging/sqs-queue) for visibility timeouts, polling, and dead-letter queues.
- **Simple broadcast**: if every subscriber gets every message, an [SNS topic](/resources/messaging/sns-topic) is simpler.
- **Ordered, replayable streams**: use a [Kinesis stream](/resources/messaging/kinesis-stream) for continuous, ordered ingestion.
- **Synchronous calls**: EventBridge is one-way. Use direct calls or an [HTTP API Gateway](/resources/networking/http-api-gateway) when the caller needs a response.

[Queue, topic, bus or stream](/resources/messaging/sqs-queue#queue-topic-bus-or-stream) compares the four.

## Basic example

No properties are required. Stacktape creates a custom EventBridge bus named for your stack and resource.


Example (TypeScript):

```typescript
import { defineConfig, EventBus } from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  return {
    resources: {
      orderBus
    }
  };
});
```


## Event archiving

Archiving stores events published to the bus so you can replay them later for recovery, debugging, or backfilling a new consumer.

- Off by default (`archivation.enabled: false`).
- Archived events stay indefinitely unless you set `retentionDays`.
- Turning `archivation.enabled` back to `false` deletes the archive.
- Exposes the archive ARN as `orderBus.archiveArn`.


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
    resources: {
      orderBus
    }
  };
});
```


## Partner event sources

Set `eventSourceName` only when connecting a third-party SaaS partner event source (such as Zendesk, Auth0, or Datadog). Stacktape passes it as both `EventSourceName` and the bus name. Omit it for events between your own services.


Example (TypeScript):

```typescript
import { defineConfig, EventBus } from 'stacktape';
export default defineConfig(() => {
  const partnerBus = new EventBus({
    eventSourceName: 'aws.partner/example.com/1234567890/my-integration'
  });

  return {
    resources: {
      partnerBus
    }
  };
});
```


## Subscribing to events

Subscriptions live on the consumer, not on the bus. Four resource types accept an [event bus trigger](/resources/triggers/event-bus-events) in `events`:

- [Lambda functions](/resources/compute/lambda-function): invoked for each matching event.
- [Batch jobs](/resources/compute/batch-job): started for each matching event.
- [SQS queues](/resources/messaging/sqs-queue): matching events arrive as queue messages.
- [Durable workflows](/resources/compute/durable-workflow): starts a new run in the background for each matching event.

On each trigger, choose the bus with one of `eventBusName` (same stack), `eventBusArn` (external bus), or `useDefaultBus: true` (AWS default bus), and filter with `eventPattern`. See the [event bus trigger reference](/resources/triggers/event-bus-events) for the full pattern syntax.


Example (TypeScript):

```typescript
import {
  defineConfig,
  EventBus,
  LambdaFunction,
  JsBundleLambdaPackaging,
  EventBusIntegration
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
      new EventBusIntegration({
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
      orderProcessor
    }
  };
});
```


EventBridge passes the event object to the Lambda handler with your payload in `event.detail`:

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

Rules run independently. If two functions match the same event, both get a copy, so make every handler safe to retry.

### Delivery failures

After EventBridge exhausts its delivery retries, it drops the event unless you set `onDeliveryFailure` on the trigger with `sqsQueueName` (same stack) or `sqsQueueArn` (external queue). You can also reshape payloads before delivery using `input`, `inputPath`, or `inputTransformer` (see the [event bus trigger reference](/resources/triggers/event-bus-events)).

## Connecting to other resources

Add an event bus to `connectTo` on any compute workload ([Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [batch job](/resources/compute/batch-job)) to grant `events:PutEvents` and inject its environment variables.

For a bus named `orderBus`:

| Environment variable | Description |
|---|---|
| `STP_ORDER_BUS_ARN` | Bus ARN to pass as `EventBusName` in the AWS SDK |
| `STP_ORDER_BUS_ARCHIVE_ARN` | Archive ARN (only when `archivation.enabled` is `true`) |

See [Connecting resources](/configuration/connecting-resources) for details.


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
    resources: {
      orderBus,
      api
    }
  };
});
```


Publishing from the connected function:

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

### When should I use an event bus vs SQS or SNS?

Use an event bus when multiple consumers filter events by payload fields. Use [SQS](/resources/messaging/sqs-queue) for a single consumer that needs visibility timeouts and a dead-letter queue, or [SNS](/resources/messaging/sns-topic) for simple fan-out and email/SMS delivery. You can combine EventBridge with per-consumer SQS queues.

### How do I subscribe to events on the default AWS event bus?

Set `useDefaultBus: true` on an [event bus trigger](/resources/triggers/event-bus-events) without declaring an `EventBus` resource. Add an `eventPattern` on `source` and `detail-type` so your handler only runs for the AWS events you want.

### What is the maximum event size for EventBridge?

All entries in one `PutEvents` call must total [less than 1 MiB](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html). For larger payloads, store the data in an [S3 bucket](/resources/storage/s3-bucket) and pass the object key in `detail`.

### Can container services subscribe to event bus events?

Not directly. Route matching events to an [SQS queue](/resources/messaging/sqs-queue) with an event bus trigger on the queue, add that queue to `connectTo` on your container service, and poll it with the AWS SDK.
