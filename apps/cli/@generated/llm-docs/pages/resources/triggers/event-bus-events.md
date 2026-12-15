# Event Bus Events

`EventBusIntegration` creates an Amazon EventBridge rule that routes matching JSON events to a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), [batch job](/resources/compute/batch-job), or [SQS queue](/resources/messaging/sqs-queue).

## When to use

- **Decoupled domain events:** publish events like `OrderPlaced` or `PaymentFailed` once and let consumers subscribe by pattern.
- **AWS service events:** set `useDefaultBus: true` to react to AWS state changes without creating a custom bus.
- **Cross-account or cross-stack routing:** subscribe to an external bus via `eventBusArn`.

## When NOT to use

| Scenario | Better alternative |
|---|---|
| Point-to-point queues with batching and retries | [SQS queue trigger](/resources/triggers/sqs-events) |
| Fan-out where every subscriber gets every message | [SNS trigger](/resources/triggers/sns-events) |
| High-throughput ordered streaming with replay | [Kinesis trigger](/resources/triggers/kinesis-events) |
| Payloads exceeding EventBridge's size limit | Store data in [S3](/resources/storage/s3-bucket) and pass the key in `detail` |

## Basic example

Triggers `orderProcessor` whenever an `OrderPlaced` event arrives from `my-app.orders` on `orderBus`:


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
        eventBusName: orderBus,
        eventPattern: {
          source: ['my-app.orders'],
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


`eventPattern` is required on every `EventBusIntegration`. For [SQS queues](/resources/messaging/sqs-queue), add a `SqsQueueEventBusIntegration` to the queue's `events` array. For [batch jobs](/resources/compute/batch-job), Stacktape routes the event through a trigger Lambda that starts the job.

## Testing rules in the Console

Open any custom event bus in your stage in the Stacktape Console and click **Send event**. Enter a **Source**, **Detail type**, and JSON **Detail**. The Console tests your payload against every enabled rule live before sending, shows which targets match, and links straight to their **Logs** once sent.


## Choosing the event source

Set exactly one of `eventBusName`, `eventBusArn`, or `useDefaultBus`:

| Property | Use when |
|---|---|
| `eventBusName` | The [event bus](/resources/messaging/event-bus) lives in the same Stacktape stack |
| `eventBusArn` | The bus is in another stack, another AWS account, or created manually |
| `useDefaultBus` | You want to react to AWS service events on the account's default event bus |

### Using the default AWS event bus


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
    resources: {
      ec2Monitor
    }
  };
});
```


### Using an external event bus

For a bus in another AWS account, the bus policy must allow your deployment role to create the rule and add targets:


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
    resources: {
      crossAccountHandler
    }
  };
});
```


## Event patterns

Every specified field in `eventPattern` must match (**AND** across fields), any listed value in an array matches (**OR** within a field), and omitted fields match anything.

### Pattern fields

| Field | Purpose | Example |
|---|---|---|
| `source` | App or AWS service that emitted the event | `['my-app.orders']`, `['aws.ec2']` |
| `detail-type` | Event name or category | `['OrderPlaced', 'OrderCancelled']` |
| `detail` | Nested payload fields (`prefix`, `suffix`, `numeric`, `anything-but`, `exists`) | `{ status: ['ACTIVE'] }` |
| `account` | Originating AWS account ID | `['123456789012']` |
| `region` | Originating AWS region | `['eu-west-1']` |
| `resources` | Related AWS resource ARNs | `['arn:aws:ec2:...']` |
| `version` | Event schema version | `['0']` |
| `replay-name` | Present only on replayed events | `['my-replay']` |

### Content-based filtering with detail

Match nested fields in `detail` using EventBridge operators (see [AWS event patterns](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html)):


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
        eventBusName: orderBus,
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
    resources: {
      orderBus,
      highValueHandler
    }
  };
});
```


## Payload transformation

By default, EventBridge forwards the entire event envelope (`source`, `account`, `time`, `region`, `detail`). Set at most one of these to reshape what the target receives (combining them fails validation):

| Property | What it delivers | Example |
|---|---|---|
| `input` | A static JSON object or string regardless of the incoming event | `{ task: 'processOrders', priority: 'high' }` |
| `inputPath` | The JSONPath slice matched from the event | `'$.detail'` (strips the EventBridge envelope) |
| `inputTransformer` | Custom JSON template (`inputTemplate`) filled with JSONPath extractions (`inputPathsMap`) | See below |

### Input transformer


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
        eventBusName: orderBus,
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
    resources: {
      orderBus,
      notifier
    }
  };
});
```


For `detail.orderId = 12345` and `detail.customerName = "Jane"`, the function receives `{"message":"Order 12345 placed by Jane."}`.

## Delivery failure handling

Route undelivered events to a [standard SQS queue](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-dlq.html) in the same region with `onDeliveryFailure` (set either `sqsQueueName` for a same-stack queue or `sqsQueueArn` for an existing queue whose policy allows `events.amazonaws.com` to call `sqs:SendMessage`):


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
        eventBusName: orderBus,
        eventPattern: {
          'detail-type': ['OrderPlaced']
        },
        onDeliveryFailure: {
          sqsQueueName: dlq
        }
      })
    ]
  });

  return {
    resources: {
      orderBus,
      dlq,
      orderProcessor
    }
  };
});
```


`onDeliveryFailure` catches EventBridge delivery failures only; once Lambda accepts an event and the handler throws, [Lambda handles async retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html).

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

AWS EventBridge bills per custom event published to a bus; rules and pattern matching carry no separate fee. Check [AWS EventBridge pricing](https://aws.amazon.com/eventbridge/pricing/) for current rates.

### When should I use EventBridge vs SQS or SNS?

Use EventBridge when different consumers need different subsets of events matched by pattern. Use [SQS](/resources/triggers/sqs-events) for queued jobs with batching and visibility timeouts, and [SNS](/resources/triggers/sns-events) when every subscriber should receive every message.

### How do I handle large payloads with EventBridge?

EventBridge enforces a per-event size limit (see [AWS EventBridge quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)). Store large data in an [S3 bucket](/resources/storage/s3-bucket) and put the object key in `detail` for consumers to fetch.

### Can I receive events from another AWS account?

Yes. Pass the external bus ARN in `eventBusArn` and grant your deployment role permission in the source bus policy.
