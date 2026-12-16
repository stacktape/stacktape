# DynamoDbIntegrationProps API Reference

## TypeScript definition

```typescript
import type { DestinationOnFailure } from 'stacktape';

type DynamoDbIntegrationProps = {
  /** The ARN of the DynamoDB table stream. */
  streamArn: string;
  /** The maximum number of records to process in a single batch. */
  batchSize?: number;
  /** Splits a failed batch in two before retrying. */
  bisectBatchOnFunctionError?: boolean;
  /** The maximum time (in seconds) to wait before invoking the function with a batch of records. */
  maxBatchWindowSeconds?: number;
  /** The number of times to retry a failed batch of records. */
  maximumRetryAttempts?: number;
  /** SQS queue or SNS topic that receives metadata about discarded batches. The original records stay in the stream until they expire. */
  onFailure?: DestinationOnFailure;
  /** The number of batches to process concurrently from the same shard. */
  parallelizationFactor?: number;
  /** Retry from the lowest sequence number the function reports as failed. */
  reportBatchItemFailures?: boolean;
  /** The position in the stream from which to start reading records. */
  startingPosition?: string;
};
```

## Property: `streamArn`

- Required: yes
- Type: `string`

The ARN of the DynamoDB table stream.

## Property: `batchSize`

- Required: no
- Type: `number`
- Default: `100`

The maximum number of records to process in a single batch.

The maximum is 10,000. If you explicitly set a size above 10, set `maxBatchWindowSeconds` to at least 1.

## Property: `bisectBatchOnFunctionError`

- Required: no
- Type: `boolean`

Splits a failed batch in two before retrying.

This can be useful if a failure is caused by a batch being too large.

## Property: `maxBatchWindowSeconds`

- Required: no
- Type: `number`

The maximum time (in seconds) to wait before invoking the function with a batch of records.

Maximum is 300 seconds.

## Property: `maximumRetryAttempts`

- Required: no
- Type: `number`

The number of times to retry a failed batch of records.

If the handler throws, the whole batch fails. Keep the handler idempotent because retries can repeat successful work.

## Property: `onFailure`

- Required: no
- Type: `DestinationOnFailure`

SQS queue or SNS topic that receives metadata about discarded batches. The original records stay in the stream until they expire.

## Property: `parallelizationFactor`

- Required: no
- Type: `number`

The number of batches to process concurrently from the same shard.

## Property: `reportBatchItemFailures`

- Required: no
- Type: `boolean`
- Default: `false`

Retry from the lowest sequence number the function reports as failed.

Without it, a batch succeeds or fails as a whole. With it, the function returns
`{ batchItemFailures: [{ itemIdentifier }] }` with the sequence numbers of failed records.
Lambda retries every record from the lowest reported sequence number onward, including later successes.
Returning nothing marks the batch as successful. Throwing an error fails the whole batch.

## Property: `startingPosition`

- Required: no
- Type: `string`
- Default: `TRIM_HORIZON`

The position in the stream from which to start reading records.

`LATEST`: Read only new records.
`TRIM_HORIZON`: Read all available records from the beginning of the stream.
