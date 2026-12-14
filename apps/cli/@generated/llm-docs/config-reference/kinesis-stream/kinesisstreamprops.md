# KinesisStreamProps API Reference

Resource type: `kinesis-stream`

## TypeScript definition

```typescript
import type { KinesisStreamEncryption } from 'stacktape';

type KinesisStreamProps = {
  /** How the stream scales. */
  capacityMode?: "ON_DEMAND" | "PROVISIONED";
  /** Deprecated: has no effect. Set `autoCreateConsumer: true` on a function's trigger instead. */
  enableEnhancedFanOut?: boolean;
  /** Encrypt data at rest using a KMS key. */
  encryption?: KinesisStreamEncryption;
  /** How long records stay in the stream (hours). Range: 24–8,760 (365 days). Beyond 24h costs extra. */
  retentionPeriodHours?: number;
  /** Number of shards. Only used when `capacityMode` is `PROVISIONED`. */
  shardCount?: number;
};
```

## Property: `capacityMode`

- Required: no
- Type: `string: "ON_DEMAND" | "PROVISIONED"`
- Default: `ON_DEMAND`

How the stream scales.

**`ON_DEMAND`**: Auto-scales, pay per GB. Recommended for most use cases.
**`PROVISIONED`**: You choose a fixed number of shards (1 MB/s write, 2 MB/s read each). More predictable costs.

## Property: `enableEnhancedFanOut`

- Required: no
- Type: `boolean`
- Default: `false`

Deprecated: has no effect. Set `autoCreateConsumer: true` on a function's trigger instead.

This property never changed the deployed stream and is ignored; Stacktape prints a deprecation warning when it is
set. To give a function its own enhanced fan-out consumer with dedicated 2 MB/s read throughput per shard, set
`autoCreateConsumer: true` (or `consumerArn`) on its `kinesis-stream` trigger, as in the examples below.

## Property: `encryption`

- Required: no
- Type: `KinesisStreamEncryption`

Encrypt data at rest using a KMS key.

## Property: `retentionPeriodHours`

- Required: no
- Type: `number`
- Default: `24`

How long records stay in the stream (hours). Range: 24–8,760 (365 days). Beyond 24h costs extra.

## Property: `shardCount`

- Required: no
- Type: `number`
- Default: `1`

Number of shards. Only used when `capacityMode` is `PROVISIONED`.

Each shard: 1 MB/s write (1,000 records/s), 2 MB/s read (shared across consumers).
