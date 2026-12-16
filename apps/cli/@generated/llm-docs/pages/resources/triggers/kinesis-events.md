# Kinesis Events

A `kinesis-stream` trigger invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) in batches whenever records arrive in a [Kinesis Data Stream](/resources/messaging/kinesis-stream). Stacktape creates the event-source mapping and grants Kinesis read (and optional `onFailure`) IAM permissions.

## When to use

Unlike SQS (which deletes consumed messages), Kinesis retains records for the configured retention period so multiple independent consumers can read and replay the same stream:

- **Clickstream and analytics:** aggregate user events for dashboards or ML pipelines.
- **Log and metric ingestion:** funnel events from many producers into one stream and fan out to storage, alerts, or indexing.
- **IoT telemetry:** process thousands of records per second with per-shard ordering.
- **Event sourcing:** replay retained records after a bug fix or to rebuild state.

## When NOT to use

- **Unordered task queues:** an [SQS trigger](/resources/triggers/sqs-events) is simpler with no shard management.
- **Per-event fan-out to different handlers:** [SNS](/resources/triggers/sns-events) or [EventBridge](/resources/triggers/event-bus-events) is simpler.
- **Low-volume traffic:** below a few hundred events/second, SQS or EventBridge usually costs less than Kinesis shards.

## Basic example

Set exactly one of `kinesisStreamName` (same stack) or `streamArn` (external stream). Setting both or neither fails validation.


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
        kinesisStreamName: clickStream,
        startingPosition: 'LATEST'
      })
    ]
  });

  return {
    resources: {
      clickStream,
      processor
    }
  };
});
```


### Handler code

Record payloads in `record.kinesis.data` are **base64-encoded**. Decode them before parsing:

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

Control how Lambda reads shards with `autoCreateConsumer` or `consumerArn` (cannot set both):


## Feature Comparison

| Feature | Direct polling | Enhanced fan-out |
| --- | --- | --- |
| How it works | Polls each shard periodically | Dedicated connection per shard |
| Throughput | Shared across all consumers of the shard | Dedicated per consumer |
| Latency | Standard | Lower |
| Additional AWS cost | None | Per consumer-shard-hour + per GB |
| Best for | Single consumer, cost-sensitive | Multiple consumers, latency-sensitive |


Omit both `autoCreateConsumer` and `consumerArn` for direct polling (default). Set `autoCreateConsumer: true` to have Stacktape create an `AWS::Kinesis::StreamConsumer` for enhanced fan-out, or pass an existing consumer's ARN via `consumerArn`. See [AWS stream consumers](https://docs.aws.amazon.com/streams/latest/dev/amazon-kinesis-consumers.html).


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
        kinesisStreamName: telemetry,
        autoCreateConsumer: true,
        batchSize: 500,
        maxBatchWindowSeconds: 30
      })
    ]
  });

  return {
    resources: {
      telemetry,
      aggregator
    }
  };
});
```


## Batching

Lambda dispatches a batch when it hits `batchSize`, `maxBatchWindowSeconds` expires, or the [payload reaches 6 MB](https://docs.aws.amazon.com/lambda/latest/dg/with-kinesis.html):

| Property | Default | Maximum | Notes |
|---|---|---|---|
| `batchSize` | 100 ([AWS default](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-parameters.html)) | 10,000 | Max records per invocation |
| `maxBatchWindowSeconds` | 0 s | 300 s | [Must be ≥ 1 s](https://docs.aws.amazon.com/lambda/latest/api/API_CreateEventSourceMapping.html) if you explicitly set `batchSize > 10` |

### Parallelization

`parallelizationFactor` (default `1`) sets how many batches from the same shard Lambda processes concurrently. Values above `1` raise throughput, but batches from the same shard can finish out of order, so only increase it when your handler is idempotent and does not depend on strict shard-wide ordering.

## Starting position

`startingPosition` defaults to `TRIM_HORIZON`:

| Value | Behavior | Use when |
|---|---|---|
| `TRIM_HORIZON` (default) | Reads from the oldest retained record in the stream | Backfilling or ensuring no existing records are skipped |
| `LATEST` | Reads new records once polling starts ([writes during setup can be missed](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-create.html)) | Real-time processing where older records don't matter |

## Error handling

Throwing an unhandled error retries the entire batch, even when `reportBatchItemFailures` is enabled, so keep handlers idempotent. While a batch is retried, its shard waits. Without a limit, one record that always fails holds up every later record in that shard until it expires, 24 hours after it was written by default:


> Picture: A record that always fails is written to shard 1 at hour 4. Without a limit on retries, shard 1 repeats it until the record expires at hour 28, and only then handles the records behind it. With maximumRetryAttempts 3, shard 1 gives up after three retries, sends the batch's metadata to the onFailure queue and goes on. Shard 2 is not affected.


| Property | Effect |
|---|---|
| `maximumRetryAttempts` | Caps retries on a failing batch; without a limit, a bad record stalls its shard until expiration |
| `bisectBatchOnFunctionError` | Splits failing batches in half before retrying to isolate a single bad record |
| `reportBatchItemFailures` | Return `{ batchItemFailures: [{ itemIdentifier }] }` with the first failed sequence number to retry from that record (returning nothing marks all records succeeded; ignored by batch jobs) |
| `onFailure` | Sends [metadata about discarded batches](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) (not raw records) to an [SQS queue](/resources/messaging/sqs-queue) or [SNS topic](/resources/messaging/sns-topic); requires `arn` and `type` (`'sqs'` or `'sns'`) |

Because `onFailure` receives metadata only, use its stream ARN, shard ID, and sequence numbers to read original records from Kinesis before they expire.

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

Yes. Set `streamArn` instead of `kinesisStreamName` (and `consumerArn` instead of `autoCreateConsumer` for an external fan-out consumer). For [cross-account streams](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-create.html), the source account must also grant your function's role access in the stream resource policy (and KMS key policy if encrypted).

### What happens if my function can't keep up with the stream?

The CloudWatch `IteratorAge` metric climbs as processing falls behind writes. Increase `batchSize`, raise `parallelizationFactor`, allocate more function memory (more CPU), add shards, or enable enhanced fan-out if multiple consumers share the stream.

### When should I use Kinesis vs SQS vs EventBridge?

Use **Kinesis** for ordered, replayable, high-throughput streams with independent consumers. Use **[SQS](/resources/triggers/sqs-events)** for decoupled job queues, and **[EventBridge](/resources/triggers/event-bus-events)** for content-based routing across targets.
