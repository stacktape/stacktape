# Kinesis Stream

Creates an Amazon Kinesis Data Stream for ordered, replayable, real-time data ingestion. Producers write records continuously and consumers read them in order per partition key.

On-demand Standard bills per stream-hour plus GB written and read; provisioned streams bill per shard-hour plus 25 KB PUT payload units. Retention beyond 24 hours and enhanced fan-out add extra [AWS charges](https://aws.amazon.com/kinesis/data-streams/pricing/).

## When to use

- **Log and event pipelines**: stream logs, metrics, or app events from many producers into [Lambda functions](/resources/compute/lambda-function) or analytics jobs.
- **Real-time analytics**: capture clickstreams for dashboards or anomaly detection with sub-second delivery.
- **Ordered IoT telemetry**: process each device's records in order by setting the device ID as the partition key.
- **Change data capture (CDC)**: let multiple independent consumers read the same change stream at their own pace.

## When NOT to use

- **Task queues**: use an [SQS queue](/resources/messaging/sqs-queue) when each message should be handled once by one consumer.
- **Simple fan-out without replay**: use an [SNS topic](/resources/messaging/sns-topic) or [EventBridge event bus](/resources/messaging/event-bus).
- **Request-response**: writes don't wait for consumers. Call the service directly or use an [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Sporadic low-volume events**: Kinesis bills hourly even when idle; [EventBridge](/resources/messaging/event-bus) or [SQS](/resources/messaging/sqs-queue) costs less.

[Queue, topic, bus or stream](/resources/messaging/sqs-queue#queue-topic-bus-or-stream) compares the four.

## Basic example

All properties are optional. An empty config creates an `ON_DEMAND` stream with 24-hour retention and server-side encryption off.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({});

  return {
    resources: {
      eventStream
    }
  };
});
```


## Examples

### Analytics pipeline with Lambda consumer

A provisioned stream feeding a Lambda consumer with batch bisection, retry caps, and concurrent per-shard processing:


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KinesisIntegration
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
      new KinesisIntegration({
        kinesisStreamName: clickStream,
        batchSize: 500,
        startingPosition: 'LATEST',
        maxBatchWindowSeconds: 15,
        bisectBatchOnFunctionError: true,
        maximumRetryAttempts: 3,
        parallelizationFactor: 2
      })
    ]
  });

  return {
    resources: {
      clickStream,
      analyticsProcessor
    }
  };
});
```


### Event ingestion API with producer Lambda

An [HTTP API Gateway](/resources/networking/http-api-gateway) Lambda writing to an encrypted stream via `connectTo`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging,
  HttpApiIntegration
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
      STREAM_NAME: eventStream.name
    },
    memory: 256,
    timeout: 10,
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: gateway,
        method: 'POST',
        path: '/events'
      })
    ]
  });

  return {
    resources: {
      eventStream,
      gateway,
      ingestApi
    }
  };
});
```


## Capacity modes

Start with `ON_DEMAND` (default) unless traffic is steady enough to size shards accurately. Provisioned shards bill every hour even when idle.

| | On-demand (`ON_DEMAND`) | Provisioned (`PROVISIONED`) |
|---|---|---|
| **Scaling** | Automatic | Fixed `shardCount` (default `1`) |
| **Write throughput** | Auto-scaled | 1 MB/s per shard (1,000 records/s) |
| **Read throughput** | Auto-scaled | 2 MB/s per shard (shared across consumers) |
| **Cost model** | Per stream-hour + GB written/read | Per shard-hour + 25 KB PUT payload units |
| **Best for** | Variable or unpredictable traffic | Steady, predictable workloads |

### Provisioned mode


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    capacityMode: 'PROVISIONED',
    shardCount: 4
  });

  return {
    resources: {
      eventStream
    }
  };
});
```


## Data retention

Records stay in the stream for 24 hours by default, up to 8,760 hours (365 days) via `retentionPeriodHours`. Storage beyond 24 hours costs extra; 168 hours (7 days) covers most incident-recovery windows.


Example (TypeScript):

```typescript
import { defineConfig, KinesisStream } from 'stacktape';
export default defineConfig(() => {
  const eventStream = new KinesisStream({
    retentionPeriodHours: 168
  });

  return {
    resources: {
      eventStream
    }
  };
});
```


## Enhanced fan-out

By default, Lambda polls each shard about once per second and shares the shard's 2 MB/s read throughput with other consumers. Enhanced fan-out pushes records over a dedicated connection with up to 2 MB/s per shard.

Configure it on the consumer's [Kinesis trigger](/resources/triggers/kinesis-events) with `autoCreateConsumer: true` (or an existing `consumerArn`). The deprecated `enableEnhancedFanOut` property on `KinesisStream` has no effect. Skip enhanced fan-out unless you need lower latency or dedicated read throughput: on provisioned streams, AWS bills per consumer-shard-hour and per GB retrieved.

Every consumer you add leaves less for the others, unless each has its own connection:


> Picture: What each consumer can read from one shard. Sharing the shard, one consumer reads up to 2 MB a second, two consumers 1 MB a second each and five consumers 0.4 MB a second each. With enhanced fan-out each consumer has its own connection and reads up to 2 MB a second.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KinesisIntegration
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
      new KinesisIntegration({
        kinesisStreamName: eventStream,
        autoCreateConsumer: true,
        batchSize: 100,
        startingPosition: 'LATEST'
      })
    ]
  });

  return {
    resources: {
      eventStream,
      analytics
    }
  };
});
```


## Encryption

Set `encryption.enabled: true` to encrypt records at rest with AWS KMS. Omitting `kmsKeyArn` uses the AWS-managed `alias/aws/kinesis` key at no extra KMS key fee; pass `kmsKeyArn` when you need a customer-managed key.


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
    resources: {
      eventStream
    }
  };
});
```


## Triggering a Lambda function

Attach a [Kinesis trigger](/resources/triggers/kinesis-events) to a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) (`runTimeout` ≤ 1,800 seconds). Pass either `kinesisStreamName` (same stack) or `streamArn` (external stream).

| Option | Behavior |
|---|---|
| `batchSize` | Max records per invocation (up to 10,000; [Lambda defaults to 100](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-parameters.html)) |
| `startingPosition` | `TRIM_HORIZON` (default, oldest retained record) or `LATEST` (new records only) |
| `maxBatchWindowSeconds` | Max wait to fill a batch before invoking (up to 300s) |
| `autoCreateConsumer` | Dedicated enhanced fan-out consumer (mutually exclusive with `consumerArn`) |
| `parallelizationFactor` | Concurrent batches processed per shard |
| `reportBatchItemFailures` | Return `{ batchItemFailures: [{ itemIdentifier }] }` to retry from the first failed sequence number |
| `bisectBatchOnFunctionError` | Splits a failing batch in half to isolate bad records |

Without `reportBatchItemFailures: true`, an error retries the entire batch, so keep handlers idempotent.


Example (TypeScript):

```typescript
import {
  defineConfig,
  KinesisStream,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KinesisIntegration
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
      new KinesisIntegration({
        kinesisStreamName: eventStream,
        batchSize: 100,
        startingPosition: 'LATEST',
        maxBatchWindowSeconds: 10,
        bisectBatchOnFunctionError: true,
        maximumRetryAttempts: 3
      })
    ]
  });

  return {
    resources: {
      eventStream,
      processor
    }
  };
});
```


Records arrive in `event.Records` with base64-encoded `kinesis.data`:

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

Adding a Kinesis stream to `connectTo` grants read/write IAM permissions (`PutRecord`, `PutRecords`, `GetRecords`, `GetShardIterator`, `DescribeStream`, `DescribeStreamSummary`, `ListShards`, `ListStreams`) and injects:

| Environment variable | Description |
|---|---|
| `STP_EVENT_STREAM_ARN` | Stream ARN |
| `STP_EVENT_STREAM_NAME` | Physical AWS stream name |

Use `eventStream.name` in `environment` if you prefer a custom variable name. See [Connecting resources](/configuration/connecting-resources).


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
      STREAM_NAME: eventStream.name
    },
    memory: 256,
    timeout: 30
  });

  return {
    resources: {
      eventStream,
      producer
    }
  };
});
```


Writing a record from the connected function:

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

## Referenceable parameters

For a stream named `eventStream`, use these [resource parameters](/configuration/referenceable-parameters) in TypeScript.

| Parameter | Description | Usage |
|---|---|---|
| `arn` | Stream ARN | `eventStream.arn` |
| `name` | Physical AWS stream name | `eventStream.name` |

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

Use Kinesis when multiple consumers need ordered, replayable records (analytics, logs, CDC). Use [SQS](/resources/messaging/sqs-queue) when one consumer processes each message once with visibility timeouts and dead-letter queues.

### Can I replay data from a Kinesis stream?

Yes. Records stay in the stream for 24 hours by default, or up to 365 days with `retentionPeriodHours`. Set `startingPosition: 'TRIM_HORIZON'` on a consumer to read from the oldest retained record.

### How do I handle failed records in a Kinesis Lambda consumer?

Cap retries with `maximumRetryAttempts`, enable `reportBatchItemFailures` or `bisectBatchOnFunctionError` to isolate bad records, and set `onFailure` to send [failed batch metadata](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) to SQS or SNS. Use the shard ID and sequence numbers to read those records before they expire.

### Why are my consumers falling behind the stream?

A growing `GetRecords.IteratorAgeMilliseconds` CloudWatch metric means consumers are slower than writes. Catch up by raising `parallelizationFactor`, increasing `shardCount` (provisioned mode), or enabling `autoCreateConsumer: true` for dedicated read throughput.
