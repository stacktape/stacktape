# DynamoDB Streams

A `dynamo-db-stream` trigger invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) in batches whenever items are inserted, updated, or deleted in a [DynamoDB table](/resources/databases/dynamodb). Stacktape creates the event-source mapping and grants read permissions on the stream (plus publish permissions for `onFailure` when configured).


## When to use

- **Audit trails:** record inserts, updates, and deletes with before/after item images.
- **Materialized views:** sync a search index, cache, or secondary table on writes.
- **Downstream notifications:** trigger emails, webhooks, or analytics without coupling writers to consumers.
- **Data synchronization:** replicate mutations to another store with low latency.

## When NOT to use

- **Many concurrent readers or >24h retention:** [AWS recommends](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html) at most two readers per shard on single-region tables and one on global tables; use a [Kinesis stream](/resources/triggers/kinesis-events) for more consumers or longer retention.
- **Request-response APIs:** stream triggers are asynchronous; use an [HTTP trigger](/resources/triggers/http-triggers) when callers wait for a response.
- **Content-based routing across many consumers:** use an [EventBridge event bus](/resources/triggers/event-bus-events).

## Enabling streams on the table

Set `streamType` on the [DynamoDB table](/resources/databases/dynamodb) before attaching a trigger (`NEW_AND_OLD_IMAGES` for diffs, `NEW_IMAGE` for current state, or `KEYS_ONLY` for minimal records). Pass the stream ARN to `DynamoDbIntegration.streamArn`, using `$ResourceParam('tableName', 'streamArn')` for a table in the same stack.

## Same-stack table stream to Lambda example


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  DynamoDbIntegration,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const ordersTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'id', type: 'string' }
    },
    streamType: 'NEW_AND_OLD_IMAGES'
  });

  const streamProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-stream.ts'
    }),
    events: [
      new DynamoDbIntegration({
        streamArn: $ResourceParam('ordersTable', 'streamArn')
      })
    ]
  });

  return {
    resources: { ordersTable, streamProcessor }
  };
});
```


`startingPosition` defaults to `TRIM_HORIZON` (reads all records still in the 24-hour stream). Set `LATEST` to process only writes arriving after Lambda starts polling.

## Dev mode

In [dev mode](/local-development/dev-mode-overview), DynamoDB tables normally run locally in DynamoDB Local, which has no stream Lambda can poll. When a deployed function subscribes to a table's stream, `stacktape dev` deploys that table to the dev stack automatically so local writes fire the trigger. Skipping the function with `--skip-resources` disables the trigger without deleting the deployed table or its data.

## Batching and throughput

Lambda invokes your handler as soon as the batch fills, the batching window expires, or the [payload hits 6 MB](https://docs.aws.amazon.com/lambda/latest/dg/with-ddb.html).

| Property | Default | Maximum | Effect |
|---|---|---|---|
| `batchSize` | 100 | 10,000 | Max records per invocation |
| `maxBatchWindowSeconds` | 0 s | 300 s | Wait time to accumulate records before invoking |

If you explicitly set `batchSize` above 10, [set `maxBatchWindowSeconds` to at least 1](https://docs.aws.amazon.com/lambda/latest/api/API_CreateEventSourceMapping.html).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  DynamoDbIntegration,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const eventsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'id', type: 'string' }
    },
    streamType: 'NEW_IMAGE'
  });

  const batchProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/batch-handler.ts'
    }),
    events: [
      new DynamoDbIntegration({
        streamArn: $ResourceParam('eventsTable', 'streamArn'),
        batchSize: 500,
        maxBatchWindowSeconds: 30
      })
    ]
  });

  return {
    resources: { eventsTable, batchProcessor }
  };
});
```


### Parallelization

Increasing `parallelizationFactor` above `1` raises throughput by processing multiple batches from the same shard concurrently (records with different partition keys can run in parallel, while write order per item is preserved). Only raise it when your handler is idempotent and does not require strict shard-wide ordering.

## Retry and failure handling

By default, throwing an error retries the whole batch. Configure these options to avoid a single bad record stalling a shard:

| Property | Effect |
|---|---|
| `reportBatchItemFailures` | When `true`, return `{ batchItemFailures: [{ itemIdentifier }] }` with the first failed sequence number to retry only from that record (ignored by batch jobs) |
| `maximumRetryAttempts` | Caps retries on a failing batch before discarding it |
| `bisectBatchOnFunctionError` | Splits a failing batch in half on error to isolate a single poison record |
| `onFailure` | Sends [metadata about discarded batches](https://docs.aws.amazon.com/lambda/latest/dg/services-dynamodb-errors.html) (not the raw items) to an [SQS queue](/resources/messaging/sqs-queue) or [SNS topic](/resources/messaging/sns-topic); requires `arn` and `type` (`'sqs'` or `'sns'`) |


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  DynamoDbIntegration,
  SqsQueue,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const productsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'id', type: 'string' }
    },
    streamType: 'NEW_AND_OLD_IMAGES'
  });

  const dlq = new SqsQueue({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    events: [
      new DynamoDbIntegration({
        streamArn: $ResourceParam('productsTable', 'streamArn'),
        batchSize: 50,
        maxBatchWindowSeconds: 1,
        maximumRetryAttempts: 3,
        bisectBatchOnFunctionError: true,
        onFailure: {
          arn: $ResourceParam('dlq', 'arn'),
          type: 'sqs'
        }
      })
    ]
  });

  return {
    resources: { productsTable, dlq, processor }
  };
});
```


> **Warning:** Even with `reportBatchItemFailures: true`, an uncaught exception retries the whole batch. Return the failed sequence number instead, deduplicate retries by `eventID`, and recover discarded records from the stream before the 24-hour retention expires because `onFailure` only receives metadata.


## Processing stream records

Each invocation receives `event.Records` with `eventName` (`INSERT`, `MODIFY`, `REMOVE`) and `dynamodb` (`Keys`, plus `NewImage` / `OldImage` depending on `streamType`). Use `unmarshall` from `@aws-sdk/util-dynamodb` to convert DynamoDB attribute objects (`{ S: 'hello' }`) into plain JavaScript objects:

```typescript
const handler = async (event: { Records: Array<{
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE';
  dynamodb: {
    Keys: Record<string, { S?: string; N?: string }>;
    NewImage?: Record<string, any>;
    OldImage?: Record<string, any>;
  };
}> }) => {
  for (const record of event.Records) {
    switch (record.eventName) {
      case 'INSERT':
        // New item created — NewImage has the full item
        break;
      case 'MODIFY':
        // Item updated — OldImage and NewImage available with new-and-old-images view
        break;
      case 'REMOVE':
        // Item deleted — OldImage has the item before deletion
        break;
    }
  }
};

export default handler;
```

## Using an external table stream

Pass an external table's stream ARN directly as a string. Stacktape grants your function's role read access; for [cross-account streams](https://docs.aws.amazon.com/lambda/latest/dg/services-dynamodb-eventsourcemapping.html), the source account must also allow that role in the stream's resource policy.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/external-processor.ts'
    }),
    events: [
      new DynamoDbIntegration({
        streamArn:
          'arn:aws:dynamodb:eu-west-1:123456789012:table/ExternalTable/stream/2024-01-15T00:00:00.000'
      })
    ]
  });

  return {
    resources: { processor }
  };
});
```


## API reference


### Definition: `DynamoDbIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `DynamoDbIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `streamArn` | yes | `string` | - |
| `batchSize` | no | `number` | `100` |
| `bisectBatchOnFunctionError` | no | `boolean` | - |
| `maxBatchWindowSeconds` | no | `number` | - |
| `maximumRetryAttempts` | no | `number` | - |
| `onFailure` | no | `DestinationOnFailure` | - |
| `parallelizationFactor` | no | `number` | - |
| `reportBatchItemFailures` | no | `boolean` | `false` |
| `startingPosition` | no | `string` | `TRIM_HORIZON` |


## FAQ

### How long are DynamoDB stream records retained?

24 hours. If errors or throttling prevent processing within that window, records expire permanently. Set `maximumRetryAttempts` and `onFailure` so discarded batches are flagged in time to recover them.

### When should I use a Kinesis stream instead of a DynamoDB stream?

Use a [Kinesis stream](/resources/triggers/kinesis-events) if you need more than 24 hours of retention or more concurrent consumers than DynamoDB Streams supports without throttling. For content-based fan-out, publish to an [EventBridge event bus](/resources/triggers/event-bus-events).

### How much do DynamoDB Streams triggers cost?

Stream read requests from AWS Lambda are free. You pay only for Lambda invocations and duration. Raising `batchSize` and `maxBatchWindowSeconds` reduces invocation count.
