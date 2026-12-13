# Kinesis Stream

A Stacktape Kinesis stream creates an Amazon Kinesis Data Stream for ordered, replayable, real-time data ingestion. Producers write records continuously (logs, clickstreams, IoT telemetry, change events), and consumers read them in order per partition key.

With On-demand Standard, AWS charges per stream-hour and per GB written and read. For provisioned streams, AWS charges per shard-hour and per 25 KB unit written. Retention beyond 24 hours and enhanced fan-out can add [AWS charges](https://aws.amazon.com/kinesis/data-streams/pricing/).

## When to use

Use a Kinesis stream when you need ordered, replayable streaming across one or more consumers:

- **Log and event aggregation**: stream logs, metrics, or application events from many producers into a [Lambda function](/resources/compute/lambda-function) or analytics pipeline.
- **Clickstream and real-time analytics**: capture user events for dashboards, anomaly detection, or feeds where sub-second delivery matters.
- **IoT telemetry**: ingest data from devices and process each device's records in order by using the device ID as the partition key.
- **Change data capture (CDC)**: publish database or domain changes so several independent consumers can read the same stream at their own pace.

## When NOT to use

- **Point-to-point task queues**: if each message should be processed once by one consumer (background jobs, emails), use an [SQS queue](/resources/messaging/sqs-queue).
- **Pub/sub fan-out**: if every subscriber needs a copy of each event without stream replay, use an [SNS topic](/resources/messaging/sns-topic) or an [EventBridge event bus](/resources/messaging/event-bus).
- **Request-response**: A write to Kinesis doesn't wait for a consumer's response. If the caller needs a response, invoke the downstream service directly or use an [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Low-volume, infrequent events**: On-demand Standard and provisioned streams incur hourly charges even when idle. For sporadic events, an [EventBridge event bus](/resources/messaging/event-bus) or [SQS queue](/resources/messaging/sqs-queue) is cheaper.

## Basic example

All properties on `KinesisStream` are optional. Omitting them creates an `ON_DEMAND` stream with 24-hour record retention and server-side encryption disabled.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({});

  return {
    resources: { eventStream }
  };
});
```


## Examples

### Analytics pipeline with Lambda consumer

A provisioned Kinesis stream feeding a Lambda function that processes clickstream records in batches. The trigger uses `bisectBatchOnFunctionError` to isolate poison records, `maximumRetryAttempts` to cap retries, and `parallelizationFactor` to process multiple batches per shard concurrently.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const clickStream = new KinesisStream({
    capacityMode: 'PROVISIONED',
    shardCount: 2,
    retentionPeriodHours: 168
  });

  const analyticsProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/analytics-processor.ts'
    }),
    memory: 1024,
    timeout: 60,
    events: [
      {
        type: 'kinesis-stream',
        properties: {
          kinesisStreamName: 'clickStream',
          batchSize: 500,
          startingPosition: 'LATEST',
          maxBatchWindowSeconds: 15,
          bisectBatchOnFunctionError: true,
          maximumRetryAttempts: 3,
          parallelizationFactor: 2
        }
      }
    ]
  });

  return {
    resources: { clickStream, analyticsProcessor }
  };
});
```


### Event ingestion API with producer Lambda

A Lambda function behind an [HTTP API Gateway](/resources/networking/http-api-gateway) that writes records to an encrypted Kinesis stream. Adding `eventStream` to `connectTo` grants write/read IAM permissions and injects `STP_EVENT_STREAM_NAME` and `STP_EVENT_STREAM_ARN`; this example also maps the stream name to a custom `STREAM_NAME` variable with `$ResourceParam()`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    encryption: { enabled: true },
    retentionPeriodHours: 48
  });

  const gateway = new HttpApiGateway({});

  const ingestApi = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/ingest.ts'
    }),
    connectTo: [eventStream],
    environment: {
      STREAM_NAME: "$ResourceParam('eventStream', 'name')"
    },
    memory: 256,
    timeout: 10,
    events: [
      {
        type: 'http-api-gateway',
        properties: {
          httpApiGatewayName: 'gateway',
          method: 'POST',
          path: '/events'
        }
      }
    ]
  });

  return {
    resources: { eventStream, gateway, ingestApi }
  };
});
```


## Capacity modes

Kinesis streams run in either `ON_DEMAND` (default) or `PROVISIONED` mode:

| | On-demand | Provisioned |
|---|---|---|
| **Scaling** | Automatic | Fixed `shardCount` |
| **Write throughput** | Auto-scaled | 1 MB/s per shard (1,000 records/s) |
| **Read throughput** | Auto-scaled | 2 MB/s per shard (shared across consumers) |
| **Cost model** | Per stream-hour and per GB written and read (On-demand Standard) | Per shard-hour and per 25 KB PUT payload unit |
| **Best for** | Variable or unpredictable traffic | Steady, predictable workloads |

Start with `ON_DEMAND` unless your traffic is steady enough to size shards accurately. Each provisioned shard bills every hour whether it is busy or idle.

### Provisioned mode

Set `capacityMode: 'PROVISIONED'` and `shardCount` (default `1`). Each shard gives you 1 MB/s write (1,000 records/s) and 2 MB/s shared read throughput; capacity scales linearly with shard count.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    capacityMode: 'PROVISIONED',
    shardCount: 4
  });

  return {
    resources: { eventStream }
  };
});
```


## Data retention

Records stay in the stream for 24 hours by default. Set `retentionPeriodHours` up to 8,760 hours (365 days) if consumers need to replay older data after a bug or outage. Keeping records past 24 hours costs extra; 168 hours (7 days) is enough for most incident-recovery windows without paying for month-long storage.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    retentionPeriodHours: 168
  });

  return {
    resources: { eventStream }
  };
});
```


## Enhanced fan-out

By default, Lambda polls each shard about once per second and shares the shard's 2 MB/s read throughput with other consumers. With enhanced fan-out, Kinesis pushes records to the consumer over a dedicated connection with up to 2 MB/s per shard.

Enhanced fan-out is configured on the consumer's [Kinesis trigger](/resources/triggers/kinesis-events), not on the stream itself: set `autoCreateConsumer: true` (or pass an existing `consumerArn`) on the [Lambda function](/resources/compute/lambda-function). The older `enableEnhancedFanOut` property on `KinesisStream` is deprecated and has no effect.

If polling meets your latency and throughput needs, skip enhanced fan-out. On provisioned streams, AWS charges per consumer-shard-hour and per GB retrieved.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({});

  const analytics = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/analytics.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [
      {
        type: 'kinesis-stream',
        properties: {
          kinesisStreamName: 'eventStream',
          autoCreateConsumer: true,
          batchSize: 100,
          startingPosition: 'LATEST'
        }
      }
    ]
  });

  return {
    resources: { eventStream, analytics }
  };
});
```


## Encryption

Set `encryption.enabled: true` to encrypt records at rest with AWS KMS. When `kmsKeyArn` is omitted, Stacktape uses the AWS-managed `alias/aws/kinesis` key at no extra KMS key cost. Pass `kmsKeyArn` when compliance or key-policy control requires a customer-managed key.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    encryption: {
      enabled: true
    }
  });

  return {
    resources: { eventStream }
  };
});
```


## Triggering a Lambda function

Attach a [Kinesis trigger](/resources/triggers/kinesis-events) to a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) (`runTimeout` of 1,800 seconds or less). You configure the trigger on the consumer, not on the stream. Pass exactly one of `kinesisStreamName` (a stream in your stack) or `streamArn` (an external stream).

Lambda delivers records in batches. The trigger controls how many records the handler receives and where it starts reading.

- `batchSize`: maximum records per invocation (up to 10,000). [Lambda defaults to 100](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-parameters.html) when you omit it.
- `startingPosition`: `TRIM_HORIZON` (default, read all retained records) or `LATEST` (new records only).
- `maxBatchWindowSeconds`: max wait time before invoking with a partial batch (up to 300 seconds).
- `autoCreateConsumer`: creates a dedicated enhanced fan-out consumer for this trigger (cannot be combined with `consumerArn`).
- `parallelizationFactor`: number of batches processed concurrently from the same shard.
- `reportBatchItemFailures`: lets the handler return `{ batchItemFailures: [{ itemIdentifier }] }` with each failed record's sequence number as `itemIdentifier`. Lambda retries from the lowest reported sequence number.


> **Warning:** Without `reportBatchItemFailures: true`, an error retries the entire batch, including records that already succeeded. Keep your handler idempotent, and set `bisectBatchOnFunctionError: true` if you want Lambda to split failing batches in half to isolate bad records.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    memory: 512,
    timeout: 60,
    events: [
      {
        type: 'kinesis-stream',
        properties: {
          kinesisStreamName: 'eventStream',
          batchSize: 100,
          startingPosition: 'LATEST',
          maxBatchWindowSeconds: 10,
          bisectBatchOnFunctionError: true,
          maximumRetryAttempts: 3
        }
      }
    ]
  });

  return {
    resources: { eventStream, processor }
  };
});
```


The Lambda handler receives records in `event.Records`. Each record's `kinesis.data` is base64-encoded:

```typescript
export const handler = async (event: {
  Records: Array<{ kinesis: { data: string; partitionKey: string }; eventID: string }>;
}) => {
  for (const record of event.Records) {
    const payload = Buffer.from(record.kinesis.data, 'base64').toString('utf-8');
    const data = JSON.parse(payload);
    console.info(`Processing record ${record.eventID}:`, data);
  }
};
```

## Connecting to other resources

Adding a Kinesis stream to `connectTo` lets the workload read and write records. The IAM policy lists `PutRecord`, `PutRecords`, `GetRecords`, `GetShardIterator`, `DescribeStream`, `DescribeStreamSummary`, `ListShards`, and `ListStreams` against the stream ARN.

For a stream named `eventStream`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_EVENT_STREAM_ARN` | Stream ARN |
| `STP_EVENT_STREAM_NAME` | Physical AWS stream name |

If you prefer your own environment variable name (such as `STREAM_NAME` below), pass `$ResourceParam('eventStream', 'name')` in `environment`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({});

  const producer = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/producer.ts'
    }),
    connectTo: [eventStream],
    environment: {
      STREAM_NAME: "$ResourceParam('eventStream', 'name')"
    },
    memory: 256,
    timeout: 30
  });

  return {
    resources: { eventStream, producer }
  };
});
```


Sending a record from the connected Lambda function:

```typescript
import { KinesisClient, PutRecordCommand } from '@aws-sdk/client-kinesis';

const kinesis = new KinesisClient({});

export const handler = async (event: any) => {
  await kinesis.send(new PutRecordCommand({
    StreamName: process.env.STREAM_NAME,
    Data: Buffer.from(JSON.stringify({ userId: '42', action: 'page-view', page: '/pricing' })),
    PartitionKey: '42'
  }));

  return { statusCode: 200, body: 'Record sent' };
};
```

For more details on `connectTo`, see [Connecting resources](/configuration/connecting-resources).

## Referenceable parameters

A Kinesis stream exposes the following parameters via the [`$ResourceParam` directive](/configuration/directives). See [Referenceable parameters](/configuration/referenceable-parameters) for details.

| Parameter | Description | Usage |
|---|---|---|
| `arn` | ARN of the Kinesis stream. | `$ResourceParam('<<resource-name>>', 'arn')` |
| `name` | AWS (physical) name of the Kinesis stream. | `$ResourceParam('<<resource-name>>', 'name')` |

## API Reference


### Definition: `KinesisStreamProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/kinesis-stream` with definition name `KinesisStreamProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `capacityMode` | no | `string: "ON_DEMAND" \| "PROVISIONED"` | `ON_DEMAND` |
| `enableEnhancedFanOut` | no | `boolean` | `false` |
| `encryption` | no | `KinesisStreamEncryption` | - |
| `retentionPeriodHours` | no | `number` | `24` |
| `shardCount` | no | `number` | `1` |


## FAQ

### When should I use a Kinesis stream vs an SQS queue?

Use a Kinesis stream when you need ordered, replayable records read by one or more independent consumers (analytics pipelines, real-time dashboards, log aggregation). Use an [SQS queue](/resources/messaging/sqs-queue) when each message should be handled once by one consumer with visibility timeouts and dead-letter queues.

### How much does Amazon Kinesis Data Streams cost?

On-demand Standard charges per stream-hour and per GB ingested and retrieved. Provisioned mode charges per shard-hour plus one PUT payload unit for each 25 KB of a record, rounded up. Compare the [AWS rates](https://aws.amazon.com/kinesis/data-streams/pricing/) for your traffic, retention period, and number of enhanced fan-out consumers.

### Can I replay data from a Kinesis stream?

Yes. Records stay in the stream for 24 hours by default, or up to 365 days with `retentionPeriodHours`. A consumer configured with `startingPosition: 'TRIM_HORIZON'` reads from the oldest retained record, while `'LATEST'` reads only new records.

### What is enhanced fan-out and when should I use it?

By default, all consumers share 2 MB/s of read throughput per shard over polling. Setting `autoCreateConsumer: true` on a [Kinesis trigger](/resources/triggers/kinesis-events) gives that consumer up to 2 MB/s of dedicated throughput per shard with lower read latency. Use it when multiple consumers read the same stream and latency matters.

### How do I handle failed records in a Kinesis Lambda consumer?

Set `maximumRetryAttempts` on the [Kinesis trigger](/resources/triggers/kinesis-events) to cap retries. With `onFailure`, Lambda sends [metadata about the failed batch](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) to SQS or SNS. Use the shard ID and sequence numbers to read the records before they expire. Enable `reportBatchItemFailures` to retry from the first reported failure or `bisectBatchOnFunctionError` to split failing batches in half. Keep the handler idempotent.

### Why do my consumers keep falling behind the stream?

Check the `GetRecords.IteratorAgeMilliseconds` CloudWatch metric: a growing iterator age means consumers are slower than writes. To catch up, increase `shardCount` (in provisioned mode), raise `parallelizationFactor` on the [Kinesis trigger](/resources/triggers/kinesis-events) to process multiple batches per shard concurrently, or set `autoCreateConsumer: true` for dedicated read throughput. Stacktape does not include a built-in Kinesis alarm trigger, so add CloudWatch alarms on this metric via [overrides](/configuration/overrides-and-escape-hatches).
