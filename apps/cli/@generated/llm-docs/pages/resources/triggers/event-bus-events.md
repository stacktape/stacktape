# Event Bus Events

`EventBusIntegration` creates an Amazon EventBridge rule that routes matching JSON events to a target. Supported targets are [Lambda functions](/resources/compute/lambda-function), [durable workflows](/resources/compute/durable-workflow), [batch jobs](/resources/compute/batch-job), and [SQS queues](/resources/messaging/sqs-queue).

## When to use

Use an event bus trigger when you need **content-based routing**, so producers publish domain events once and patterns decide which targets run:

- **Decoupled services:** emit events like `OrderPlaced` or `PaymentFailed` and let consumers subscribe by pattern.
- **AWS service events:** bind to the default AWS event bus (`useDefaultBus: true`) to react to AWS state changes without creating a custom bus.
- **Cross-account or cross-stack routing:** subscribe to an external bus with `eventBusArn`.

## When NOT to use

| Scenario | Better alternative |
|---|---|
| Point-to-point messaging with batching and retries | [SQS queue trigger](/resources/triggers/sqs-events) (configurable batch sizes and batch windows) |
| Fan-out where every subscriber gets every message | [SNS trigger](/resources/triggers/sns-events) (simpler pub/sub without pattern syntax) |
| High-throughput ordered streaming with replay | [Kinesis trigger](/resources/triggers/kinesis-events) (per-shard ordering and replay) |
| Payloads exceeding the EventBridge size limit | Store data in [S3](/resources/storage/s3-bucket) and pass a key in the event |

## Basic example

This config creates a custom [event bus](/resources/messaging/event-bus) and triggers a [Lambda function](/resources/compute/lambda-function) whenever an `OrderPlaced` event arrives from `my-app.orders`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBus,
  EventBusIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/order-processor.ts'
    }),
    events: [
      new EventBusIntegration({
        eventBusName: 'orderBus',
        eventPattern: {
          source: ['my-app.orders'],
          'detail-type': ['OrderPlaced']
        }
      })
    ]
  });

  return {
    resources: { orderBus, orderProcessor }
  };
});
```


`eventPattern` is required on every `EventBusIntegration`. EventBridge delivers only events where every specified field matches; omitted fields match anything.

For [SQS queues](/resources/messaging/sqs-queue), use `type: 'event-bus'` in the queue's `events` array. For [batch jobs](/resources/compute/batch-job), Stacktape routes the event through a Lambda function that starts the job.

## Choosing the event source

Set exactly one of `eventBusName`, `eventBusArn`, or `useDefaultBus`:

| Property | Use when |
|---|---|
| `eventBusName` | The [event bus](/resources/messaging/event-bus) is defined in the same Stacktape stack. |
| `eventBusArn` | The event bus lives outside your stack (another Stacktape stack, another AWS account, or a manually created bus). |
| `useDefaultBus` | You want to subscribe to the account's default AWS event bus, which receives AWS service events automatically. |

### Using the default AWS event bus

Set `useDefaultBus: true` to react to events published by AWS services to the default bus. This example runs a function when an EC2 instance enters `stopped`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBusIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const ec2Monitor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/ec2-monitor.ts'
    }),
    events: [
      new EventBusIntegration({
        useDefaultBus: true,
        eventPattern: {
          source: ['aws.ec2'],
          'detail-type': ['EC2 Instance State-change Notification'],
          detail: {
            state: ['stopped']
          }
        }
      })
    ]
  });

  return {
    resources: { ec2Monitor }
  };
});
```


### Using an external event bus

When the event bus lives outside your stack (another Stacktape project, another AWS account, or created manually), pass its full ARN in `eventBusArn`. For a bus in another account, the bus policy must allow your deployment role to create the rule and add its targets:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBusIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const crossAccountHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/cross-account-handler.ts'
    }),
    events: [
      new EventBusIntegration({
        eventBusArn: 'arn:aws:events:eu-west-1:123456789012:event-bus/shared-bus',
        eventPattern: {
          source: ['partner-service'],
          'detail-type': ['InvoiceCreated']
        }
      })
    ]
  });

  return {
    resources: { crossAccountHandler }
  };
});
```


## Event patterns

`eventPattern` filters events on the bus. Every specified field must match (AND across fields), and within an array field any listed value matches (OR within a field). Omitted fields act as wildcards.

### Pattern fields

| Field | Purpose | Example value |
|---|---|---|
| `source` | Application or AWS service that produced the event | `['my-app.orders']`, `['aws.ec2']` |
| `detail-type` | Event category or type (primary routing field for custom events) | `['OrderPlaced', 'OrderCancelled']` |
| `detail` | Nested payload content (supports `prefix`, `suffix`, `numeric`, `anything-but`, and `exists`) | `{ status: ['ACTIVE'] }` |
| `account` | Originating AWS account ID | `['123456789012']` |
| `region` | Originating AWS region | `['eu-west-1']` |
| `resources` | Related AWS resource ARNs | `['arn:aws:ec2:...']` |
| `version` | Event schema version | `['0']` |
| `replay-name` | Present only on replayed events | `['my-replay']` |

### Content-based filtering with detail

Match nested fields in `detail` with comparison operators such as `numeric`, `prefix`, `suffix`, `anything-but`, and `exists`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBus,
  EventBusIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const highValueHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/high-value-handler.ts'
    }),
    events: [
      new EventBusIntegration({
        eventBusName: 'orderBus',
        eventPattern: {
          'detail-type': ['OrderPlaced'],
          detail: {
            amount: [{ numeric: ['>', 1000] }],
            region: ['US', 'EU']
          }
        }
      })
    ]
  });

  return {
    resources: { orderBus, highValueHandler }
  };
});
```


This function runs only for `OrderPlaced` events where `detail.amount` is greater than `1000` and `detail.region` is `'US'` or `'EU'`. See the [AWS EventBridge event pattern docs](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html) for the full operator list.

## Payload transformation

By default, EventBridge delivers the full event envelope (`source`, `account`, `time`, `region`, and `detail`). To customize what the target receives, set at most one of `input`, `inputPath`, or `inputTransformer` (setting more than one fails validation).

### Fixed input

`input` replaces the event with a static object or string containing valid JSON regardless of the incoming event (useful for handlers that only need to know the rule matched). For example, `input: { task: 'processOrders', priority: 'high' }` always delivers `{"task":"processOrders","priority":"high"}`.

### JSONPath extraction

`inputPath` forwards only the slice matched by a JSONPath expression. Setting `inputPath: '$.detail'` strips the EventBridge metadata envelope and passes only your `detail` payload.

### Input transformer

`inputTransformer` extracts multiple values and builds a custom JSON payload:

- **`inputPathsMap`:** maps placeholder names to JSONPath expressions.
- **`inputTemplate`:** an object or string containing valid JSON referencing those placeholders in angle brackets (`<orderId>`).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBus,
  EventBusIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});

  const notifier = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/notifier.ts'
    }),
    events: [
      new EventBusIntegration({
        eventBusName: 'orderBus',
        eventPattern: {
          'detail-type': ['OrderPlaced']
        },
        inputTransformer: {
          inputPathsMap: {
            orderId: '$.detail.orderId',
            customer: '$.detail.customerName'
          },
          inputTemplate: {
            message: 'Order <orderId> placed by <customer>.'
          }
        }
      })
    ]
  });

  return {
    resources: { orderBus, notifier }
  };
});
```


For an incoming event whose `detail.orderId` is `12345` and `detail.customerName` is `Jane`, the function receives `{"message":"Order 12345 placed by Jane."}` instead of the full EventBridge event envelope. Placeholders in angle brackets (`<orderId>`, `<customer>`) are replaced with the values extracted by `inputPathsMap`.

## Delivery failure handling

Use `onDeliveryFailure` to send undelivered events to a [standard SQS queue](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-dlq.html) in the rule's region. Set exactly one of `sqsQueueName` (same stack) or `sqsQueueArn` (existing queue). For an existing queue, allow `events.amazonaws.com` to call `sqs:SendMessage` for this rule in the queue policy.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EventBus,
  EventBusIntegration,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderBus = new EventBus({});
  const dlq = new SqsQueue({});

  const orderProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/order-processor.ts'
    }),
    events: [
      new EventBusIntegration({
        eventBusName: 'orderBus',
        eventPattern: {
          'detail-type': ['OrderPlaced']
        },
        onDeliveryFailure: {
          sqsQueueName: 'dlq'
        }
      })
    ]
  });

  return {
    resources: { orderBus, dlq, orderProcessor }
  };
});
```


This queue catches delivery failures. If Lambda accepts an event and the handler later throws, [Lambda handles the retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html).

## API reference


### Definition: `EventBusIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `EventBusIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `eventPattern` | yes | `EventBusIntegrationPattern` | - |
| `eventBusArn` | no | `string` | - |
| `eventBusName` | no | `string` | - |
| `input` | no | `unknown` | - |
| `inputPath` | no | `string` | - |
| `inputTransformer` | no | `EventInputTransformer` | - |
| `onDeliveryFailure` | no | `EventBusOnDeliveryFailure` | - |
| `useDefaultBus` | no | `boolean` | - |


## FAQ

### How much does EventBridge cost?

AWS EventBridge charges per custom event published to a bus; rules and pattern matching have no separate fee. See the [AWS EventBridge pricing page](https://aws.amazon.com/eventbridge/pricing/) for current rates.

### How do I filter events by nested payload fields?

Use `detail` inside `eventPattern`. For example, `detail: { status: ['ACTIVE'], amount: [{ numeric: ['>=', 100] }] }` matches events where `detail.status` is `"ACTIVE"` and `detail.amount` is at least `100`. See the [AWS event pattern docs](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html) for all supported operators.

### What happens if event delivery fails?

Set `onDeliveryFailure` with `sqsQueueName` or `sqsQueueArn` to route failed deliveries to an [SQS queue](/resources/messaging/sqs-queue) for inspection or reprocessing.

### Can I transform the event before it reaches my function?

Yes. Set one of `input` (static JSON payload), `inputPath` (JSONPath slice, most commonly `'$.detail'`), or `inputTransformer` (extract multiple fields into a custom JSON template).

### When should I use EventBridge vs SQS or SNS?

Use EventBridge when different consumers need different subsets of events matched by pattern. Use [SQS](/resources/triggers/sqs-events) for point-to-point queues with batching, visibility timeouts, and per-message retries. Use [SNS](/resources/triggers/sns-events) for straightforward fan-out where every subscriber receives every message.

### How do I handle large payloads with EventBridge?

EventBridge enforces a per-event size limit (see [AWS EventBridge quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)). For larger payloads, store the data in an [S3 bucket](/resources/storage/s3-bucket) and put the S3 key in `detail`, then fetch the object in your consumer.

### Can I receive events from another AWS account?

Yes. Pass the external bus ARN in `eventBusArn` and ensure the source account grants the required EventBridge permissions. See [Using an external event bus](#using-an-external-event-bus).
