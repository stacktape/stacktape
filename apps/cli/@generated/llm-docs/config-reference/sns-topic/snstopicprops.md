# SnsTopicProps API Reference

Resource type: `sns-topic`

## TypeScript definition

```typescript
type SnsTopicProps = {
  /** Automatically deduplicates messages based on content (SHA-256 hash) within a 5-minute window. */
  contentBasedDeduplication?: boolean;
  /** Guarantees message order and exactly-once delivery. Use for financial transactions, sequential workflows. */
  fifoEnabled?: boolean;
  /** Sender name shown on SMS messages sent to subscribers (e.g., "MyApp"). Max 11 characters. */
  smsDisplayName?: string;
};
```

## Property: `contentBasedDeduplication`

- Required: no
- Type: `boolean`
- Default: `false`

Automatically deduplicates messages based on content (SHA-256 hash) within a 5-minute window.

Saves you from generating a unique deduplication ID for each message. Requires `fifoEnabled: true`.

## Property: `fifoEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Guarantees message order and exactly-once delivery. Use for financial transactions, sequential workflows.

FIFO topics can only deliver to FIFO SQS queues (not email, SMS, or HTTP).
Requires either `contentBasedDeduplication: true` or a unique `MessageDeduplicationId` per message.

## Property: `smsDisplayName`

- Required: no
- Type: `string`

Sender name shown on SMS messages sent to subscribers (e.g., "MyApp"). Max 11 characters.
