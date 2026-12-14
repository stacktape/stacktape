import type { ResourceOverrides } from './shared';
/**
 * #### Real-time data stream for ingesting high-volume events (logs, clickstreams, IoT, analytics).
 *
 * ---
 *
 * Continuously captures data from many producers. Consumers (Lambda functions, etc.) process records in order.
 * Use when you need real-time processing with sub-second latency, not just async messaging (use SQS for that).
 */
export interface KinesisStream {
  type: 'kinesis-stream';
  properties?: KinesisStreamProps;
  overrides?: ResourceOverrides;
}


export interface KinesisStreamProps {
  /**
   * #### How the stream scales.
   *
   * ---
   *
   * - **`ON_DEMAND`**: Auto-scales, pay per GB. Recommended for most use cases.
   * - **`PROVISIONED`**: You choose a fixed number of shards (1 MB/s write, 2 MB/s read each). More predictable costs.
   *
   * @default "ON_DEMAND"
   */
  capacityMode?: 'ON_DEMAND' | 'PROVISIONED';
  /**
   * #### Number of shards. Only used when `capacityMode` is `PROVISIONED`.
   *
   * ---
   *
   * Each shard: 1 MB/s write (1,000 records/s), 2 MB/s read (shared across consumers).
   *
   * @default 1
   */
  shardCount?: number;
  /**
   * #### How long records stay in the stream (hours). Range: 24–8,760 (365 days). Beyond 24h costs extra.
   *
   * @default 24
   */
  retentionPeriodHours?: number;
  /**
   * #### Encrypt data at rest using a KMS key.
   */
  encryption?: KinesisStreamEncryption;
  /**
   * #### Deprecated: has no effect. Set `autoCreateConsumer: true` on a function's trigger instead.
   *
   * ---
   *
   * This property never changed the deployed stream and is ignored; Stacktape prints a deprecation warning when it is
   * set. To give a function its own enhanced fan-out consumer with dedicated 2 MB/s read throughput per shard, set
   * `autoCreateConsumer: true` (or `consumerArn`) on its `kinesis-stream` trigger, as in the examples below.
   *
   * @default false
   * @deprecated Has no effect. Set `autoCreateConsumer: true` on the function's `kinesis-stream` trigger instead.
   */
  enableEnhancedFanOut?: boolean;
}


export interface KinesisStreamEncryption {
  /**
   * #### Enable server-side encryption.
   *
   * @default false
   */
  enabled: boolean;
  /**
   * #### ARN of your own KMS key. If omitted, uses the AWS-managed `alias/aws/kinesis` key (no extra cost).
   */
  kmsKeyArn?: string;
}
