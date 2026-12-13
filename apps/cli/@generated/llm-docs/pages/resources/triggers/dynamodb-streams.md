# DynamoDB Streams

A `dynamo-db-stream` trigger invokes a [Lambda function](/resources/compute/lambda-function), [durable workflow](/resources/compute/durable-workflow), or [batch job](/resources/compute/batch-job) in batches whenever items are created, updated, or deleted in a [DynamoDB table](/resources/databases/dynamodb). Stacktape creates the Lambda event-source mapping and grants the function IAM permissions to read the stream (and publish to `onFailure` if configured).

## When to use

Use a DynamoDB stream trigger when you need to react to table mutations as they happen:

- **Audit trails:** record inserts, updates, and deletes with before/after item images.
- **Materialized views:** keep a search index, cache, or secondary table in sync with table writes.
- **Downstream notifications:** trigger emails, webhooks, or analytics updates without coupling writers to consumers.
- **Data synchronization:** replicate changes to another system with low latency.

## When NOT to use

- **High-throughput multi-consumer fan-out:** [AWS recommends](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html) at most two simultaneous readers per shard on single-region tables and one on global tables to avoid throttling. For more consumers or retention beyond 24 hours, use a [Kinesis stream](/resources/triggers/kinesis-events).
- **Request-response APIs:** stream delivery is asynchronous; use an [HTTP trigger](/resources/triggers/http-triggers) when the caller needs an immediate answer.
- **Content-based routing across many consumers:** use an [EventBridge event bus](/resources/triggers/event-bus-events).

## Enabling streams on the table

Enable streams on the [DynamoDB table](/resources/databases/dynamodb) via `streamType` before attaching the trigger. `streamType` decides what each stream record contains: choose `NEW_AND_OLD_IMAGES` for audit diffs, or `KEYS_ONLY` if your handler reloads the item anyway and you want smaller records.

Pass the table's stream ARN to `DynamoDbIntegration.streamArn`. For a table in the same stack, use `$ResourceParam('tableName', 'streamArn')`; for an external table, pass the ARN string directly.

## Same-stack table stream to Lambda example

This config creates a DynamoDB table with streams enabled and a Lambda function that processes every change:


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


`streamArn` is required. `$ResourceParam('ordersTable', 'streamArn')` resolves the stream ARN of `ordersTable` at deploy time.

`startingPosition` defaults to `TRIM_HORIZON` (reads all records still in the stream, up to 24 hours old). Set `LATEST` to process only new writes from the point Lambda starts polling.

## Dev mode

In [dev mode](/local-development/dev-mode-overview), DynamoDB tables normally run on your machine in DynamoDB Local, which has no stream that Lambda can read. A stream trigger needs the deployed table, so when a deployed function has a stream trigger on a table, `stacktape dev` deploys that table in the dev stack automatically and says so when it starts. Your local containers and functions then read and write the deployed table, with the permissions their `connectTo` grants, and the stream trigger fires on their writes.

A function left out with `--skip-resources` has no triggers in the dev stack, but the table stays deployed, so skipping the function does not delete the table and its data.

## Batching and throughput

Lambda invokes the handler when the batch fills, the batching window expires, or the [payload reaches 6 MB](https://docs.aws.amazon.com/lambda/latest/dg/with-ddb.html).

| Property | Default | Maximum | Effect |
|---|---|---|---|
| `batchSize` | 100 | 10,000 | Maximum records per invocation |
| `maxBatchWindowSeconds` | 0 s | 300 s | Wait time to accumulate a larger batch before invoking |

By default, Lambda invokes the function as soon as it polls records. If you explicitly set `batchSize` above 10, [set `maxBatchWindowSeconds` to at least 1](https://docs.aws.amazon.com/lambda/latest/api/API_CreateEventSourceMapping.html).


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


This example waits up to 30 seconds for 500 records. Lambda invokes the handler sooner if it reaches the record or payload limit.

### Parallelization

By default, each shard is processed one batch at a time (`parallelizationFactor: 1`). Increasing `parallelizationFactor` processes multiple batches from the same shard concurrently, raising throughput while allowing records within the same shard to run out of order. Use it only when your handler is idempotent and does not depend on strict ordering across the shard.

## Retry and failure handling

By default, Lambda retries the whole batch when a handler throws, including records that already succeeded. To retry starting from the first failed record instead, set `reportBatchItemFailures: true` and return `{ batchItemFailures: [{ itemIdentifier }] }` with that record's sequence number (batch jobs ignore `reportBatchItemFailures`).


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


| Property | Effect |
|---|---|
| `maximumRetryAttempts` | Number of times to retry a failed batch before giving up. |
| `bisectBatchOnFunctionError` | Splits a failed batch in half and retries each half separately. Helps isolate a single "poison" record without blocking the entire batch. |
| `onFailure` | Sends [metadata about discarded batches](https://docs.aws.amazon.com/lambda/latest/dg/services-dynamodb-errors.html) to an [SQS queue](/resources/messaging/sqs-queue) or [SNS topic](/resources/messaging/sns-topic) for later investigation. Requires both `arn` and `type` (`'sqs'` or `'sns'`). |


> **Warning:** Even with `reportBatchItemFailures`, throwing an exception fails the whole batch. Return the failed sequence number to report partial success, and use each record's `eventID` to deduplicate retries.


> **Tip:** Pair `maximumRetryAttempts` with `onFailure`. If you need the original records, read them from the stream before the 24-hour retention period ends. SQS and SNS receive only metadata.


## Processing stream records

Your Lambda handler receives an event with a `Records` array. Each record includes `eventName` (`INSERT`, `MODIFY`, or `REMOVE`) and a `dynamodb` object containing the key attributes and item images. Which images are present depends on the stream view type you configured on the table.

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

Item images use DynamoDB's attribute value format (e.g., `{ S: 'hello' }` for strings, `{ N: '42' }` for numbers). Use the `@aws-sdk/util-dynamodb` package's `unmarshall` function to convert to plain JavaScript objects, or write a lightweight converter for the attribute types you use.

## Using an external table stream

To consume changes from a DynamoDB table not managed by your Stacktape stack, pass the stream ARN directly as a string.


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


> **Warning:** Stacktape grants the function's role read access to `streamArn`. For [cross-account streams](https://docs.aws.amazon.com/lambda/latest/dg/services-dynamodb-eventsourcemapping.html), the source account must also grant that role access in the stream's resource policy. For tables in the same stack, use `$ResourceParam` to reference the stream ARN.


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

### What is the retention period for DynamoDB stream records?

24 hours. If your handler cannot process records within that window because of errors or throttling, the records expire and are lost. Configure `maximumRetryAttempts` and `onFailure` to identify discarded batches. The destination receives metadata, so recover any records you need before they expire.

### What is the difference between LATEST and TRIM_HORIZON?

`LATEST` processes only new changes from the point Lambda starts polling. `TRIM_HORIZON` (the default) starts from the oldest record still in the stream (up to 24 hours back), which helps for backfills or reprocessing.

### When should I use a Kinesis stream instead of a DynamoDB stream?

Use a [Kinesis stream](/resources/triggers/kinesis-events) if you need more than 24 hours of retention or more readers than DynamoDB Streams can serve without throttling. For routing changes to multiple consumers by content, publish events to an [EventBridge event bus](/resources/triggers/event-bus-events).

### Why must my stream handler be idempotent?

Lambda can retry records your handler has already processed. Deduplicate by `eventID` so you can still process successive updates to the same item. Use `bisectBatchOnFunctionError`, `maximumRetryAttempts`, and `onFailure` to isolate bad records and limit how long they block the shard.

### Does the stream trigger process records in order?

DynamoDB Streams preserves write order for each item (partition key and sort key, if present). With `parallelizationFactor` above 1, Lambda can process records with different partition keys from the same shard concurrently.

### How much does DynamoDB Streams cost?

DynamoDB Streams read requests from AWS Lambda are free. You pay only for the Lambda invocations and execution time. Increasing `batchSize` and setting `maxBatchWindowSeconds` can reduce invocation count and cost.
