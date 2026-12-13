# Kinesis Events

A `kinesis-stream` trigger invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) in batches whenever records arrive in a [Kinesis Data Stream](/resources/messaging/kinesis-stream). Stacktape creates the event-source mapping and grants the execution role the required Kinesis read (and optional `onFailure`) IAM permissions.

## When to use

Use a Kinesis trigger when you need **ordered, replayable, high-throughput stream processing** with multiple independent consumers:

- **Clickstream and analytics:** aggregate user events as they arrive for dashboards or ML pipelines.
- **Log and metric ingestion:** funnel events from many producers into one stream and fan out to storage, alerts, or indexing.
- **IoT telemetry:** process thousands of records per second with per-shard ordering.
- **Event sourcing:** replay retained records from a known position after a bug fix or to rebuild state.

Unlike SQS (where a consumed message is deleted), Kinesis retains records for the configured retention period so multiple independent consumers can read the same stream.

## When NOT to use

- **Task queues without ordering:** an [SQS trigger](/resources/triggers/sqs-events) is simpler and needs no shard management.
- **Per-event fan-out to multiple handlers:** an [SNS trigger](/resources/triggers/sns-events) or [EventBridge event bus trigger](/resources/triggers/event-bus-events) is simpler when each event triggers separate handlers.
- **Low-volume, irregular traffic:** below a few hundred events per second, SQS (per-message) or EventBridge (per-event) is usually cheaper than running Kinesis shards.

## Basic example

This config creates a [Kinesis stream](/resources/messaging/kinesis-stream) and a [Lambda function](/resources/compute/lambda-function) that consumes records from it:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  KinesisIntegration,
  KinesisStream,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const clickStream = new KinesisStream({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-records.ts'
    }),
    events: [
      new KinesisIntegration({
        kinesisStreamName: 'clickStream',
        startingPosition: 'LATEST'
      })
    ]
  });

  return {
    resources: { clickStream, processor }
  };
});
```


Set exactly one of `kinesisStreamName` (for a stream in the same stack) or `streamArn` (for an external stream ARN). Setting both or neither fails config validation.

### Handler code

Each invocation receives a batch in `event.Records`. Record payloads in `record.kinesis.data` are **base64-encoded**, so decode them before parsing:

```typescript
export default async (event: any) => {
  for (const record of event.Records) {
    const data = Buffer.from(record.kinesis.data, 'base64').toString('utf-8');
    const payload = JSON.parse(data);
    console.info(`Key: ${record.kinesis.partitionKey}`, payload);
  }
};
```

## Consumption modes

Kinesis supports two consumption modes: direct polling (default, shared shard throughput, no extra cost) and enhanced fan-out (dedicated connection per consumer for lower latency and isolated throughput, billed extra). Control the mode with `autoCreateConsumer` or `consumerArn`.


## Feature Comparison

| Feature | Direct polling | Enhanced fan-out |
| --- | --- | --- |
| How it works | Polls each shard periodically | Dedicated connection per shard |
| Throughput | Shared across all consumers of the shard | Dedicated per consumer |
| Latency | Standard | Lower |
| Additional AWS cost | None | Per consumer-shard-hour + per GB |
| Best for | Single consumer, cost-sensitive | Multiple consumers, latency-sensitive |


### Direct polling

Omit both `autoCreateConsumer` and `consumerArn` to use direct polling. Shard read throughput is shared across all consumers, with no extra AWS cost beyond the stream itself. Keep this default for single-consumer streams unless you hit throughput contention or need lower latency.

### Enhanced fan-out

Set `autoCreateConsumer: true` to have Stacktape create a dedicated `AWS::Kinesis::StreamConsumer` for this trigger. Each consumer gets its own dedicated read connection per shard, avoiding contention with other consumers. See the [AWS stream consumers docs](https://docs.aws.amazon.com/streams/latest/dev/amazon-kinesis-consumers.html) for details.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  KinesisIntegration,
  KinesisStream,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const telemetry = new KinesisStream({});

  const aggregator = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/aggregate.ts'
    }),
    events: [
      new KinesisIntegration({
        kinesisStreamName: 'telemetry',
        autoCreateConsumer: true,
        batchSize: 500,
        maxBatchWindowSeconds: 30
      })
    ]
  });

  return {
    resources: { telemetry, aggregator }
  };
});
```


Use enhanced fan-out when multiple consumers read the same stream or you need lower latency. AWS bills per consumer-shard-hour and per GB retrieved on top of base Kinesis pricing.

To attach an externally managed consumer instead, pass its ARN in `consumerArn`. You cannot set both `autoCreateConsumer` and `consumerArn`.

## Batching

Lambda dispatches a batch when it reaches the record limit, the batching window expires, or the [payload reaches 6 MB](https://docs.aws.amazon.com/lambda/latest/dg/with-kinesis.html).

- **`batchSize`:** maximum records per invocation (up to 10,000). [AWS Lambda defaults to 100](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-parameters.html) when omitted.
- **`maxBatchWindowSeconds`:** maximum time to wait for records, from 0 to 300 seconds. If you explicitly set `batchSize` above 10, [specify at least 1 second](https://docs.aws.amazon.com/lambda/latest/api/API_CreateEventSourceMapping.html).

### Parallelization

`parallelizationFactor` sets how many batches from the same shard Lambda processes concurrently. Values above `1` raise throughput, but batches from the same shard can then finish out of order. Only increase it when your handler is idempotent and does not depend on strict shard-wide ordering.

## Starting position

`startingPosition` decides where a new event-source mapping starts reading. It defaults to `TRIM_HORIZON`.

| Value | Behavior | Use when |
|---|---|---|
| `TRIM_HORIZON` (default) | Reads from the oldest retained record in the stream | Backfilling or ensuring no existing records are skipped |
| `LATEST` | Reads new records from the point Lambda starts polling. [Writes during setup can be missed](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-create.html). | Real-time processing where historical records do not matter |

## Error handling

By default, Lambda retries the entire batch if your handler throws, even when `reportBatchItemFailures` is enabled. Keep the handler idempotent so processing a record twice causes no duplicate writes or side effects.

### Limiting retries

Set `maximumRetryAttempts` to cap retries on a failing batch. Without a finite limit, a persistently failing batch retries until its records expire, stalling the entire shard because Kinesis preserves order.

### Bisecting failed batches

Set `bisectBatchOnFunctionError: true` to split a failing batch in half before retrying, isolating a single bad record from the rest of the batch.

### Reporting the failed record

Set `reportBatchItemFailures: true` when the handler returns `{ batchItemFailures: [{ itemIdentifier }] }` with the sequence number of the first record it could not process. Lambda then retries from that record instead of replaying the whole batch. A handler that returns nothing with this setting on is treated as having processed every record. Batch jobs ignore this option.

### Failure destination

Set `onFailure` with `arn` and `type` (`'sqs'` or `'sns'`) to send [metadata about discarded batches](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) to an [SQS queue](/resources/messaging/sqs-queue) or [SNS topic](/resources/messaging/sns-topic). Stacktape adds the required send/publish IAM permission automatically; use [`$ResourceParam()`](/configuration/directives) for a queue or topic in the same stack.


> **Tip:** Use `maximumRetryAttempts` and `bisectBatchOnFunctionError` to isolate bad records. SQS and SNS receive only metadata. Use the stream ARN, shard ID, and sequence numbers to retrieve the original records before they expire.


## API reference


### Definition: `KinesisIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `KinesisIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `autoCreateConsumer` | no | `boolean` | - |
| `batchSize` | no | `number` | `100` |
| `bisectBatchOnFunctionError` | no | `boolean` | - |
| `consumerArn` | no | `string` | - |
| `kinesisStreamName` | no | `string` | - |
| `maxBatchWindowSeconds` | no | `number` | - |
| `maximumRetryAttempts` | no | `number` | - |
| `onFailure` | no | `DestinationOnFailure` | - |
| `parallelizationFactor` | no | `number` | - |
| `reportBatchItemFailures` | no | `boolean` | `false` |
| `startingPosition` | no | `string: "LATEST" \| "TRIM_HORIZON"` | `TRIM_HORIZON` |
| `streamArn` | no | `string` | - |


## FAQ

### Can I use a Kinesis stream from another AWS account or stack?

Yes. Set `streamArn` instead of `kinesisStreamName` (and `consumerArn` instead of `autoCreateConsumer` if using an external enhanced fan-out consumer). Stacktape adds Kinesis read permissions to the function role; for [cross-account streams](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-create.html), the source account must also grant access through a stream resource policy. Check key permissions separately if the stream is encrypted.

### What happens if my function can't keep up with the stream?

The CloudWatch `IteratorAge` metric rises as processing falls behind writes. To catch up, increase `batchSize`, raise `parallelizationFactor`, increase function memory (which allocates more CPU), add shards, or switch to enhanced fan-out when multiple consumers share the stream.

### How much does a Kinesis Data Stream cost?

Provisioned mode bills per shard-hour plus PUT payload units; on-demand mode bills per GB written and read. Enhanced fan-out adds per-consumer-shard-hour and per-GB-retrieved charges. For low-traffic workloads, [SQS](/resources/messaging/sqs-queue) is usually cheaper.

### When should I use Kinesis vs SQS vs EventBridge?

Use **Kinesis** for ordered, replayable, high-throughput streams read by one or more independent consumers. Use **[SQS](/resources/triggers/sqs-events)** for decoupled job queues where consumers handle retries and duplicate deliveries. Use **[EventBridge](/resources/triggers/event-bus-events)** for content-based routing across different targets.

### Can I use Kinesis triggers with container workloads?

No. `KinesisIntegration` is supported on [Lambda functions](/resources/compute/lambda-function), [durable workflows](/resources/compute/durable-workflow), and [batch jobs](/resources/compute/batch-job). To consume Kinesis from a container, run a consumer such as the AWS Kinesis Client Library in a [worker service](/resources/compute/worker-service) or [multi-container workload](/resources/compute/multi-container-workload) and grant stream access with [`connectTo`](/configuration/connecting-resources).
