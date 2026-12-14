# SqsQueueRedrivePolicy API Reference

Resource type: `sqs-queue`

## TypeScript definition

```typescript
type SqsQueueRedrivePolicy = {
  /** How many times a message can be received (and fail) before being moved to the dead-letter queue. */
  maxReceiveCount: number;
  /** ARN of an external SQS queue to use as the dead-letter queue. Use when the DLQ is in another stack or account. */
  targetSqsQueueArn?: string;
  /** Name of another `sqs-queue` in your config to use as the dead-letter queue. */
  targetSqsQueueName?: string;
};
```

## Property: `maxReceiveCount`

- Required: yes
- Type: `number`

How many times a message can be received (and fail) before being moved to the dead-letter queue.

A typical starting value is `3`–`5`. Set lower for fast-failing workloads, higher for retryable transient errors.

## Property: `targetSqsQueueArn`

- Required: no
- Type: `string`

ARN of an external SQS queue to use as the dead-letter queue. Use when the DLQ is in another stack or account.

## Property: `targetSqsQueueName`

- Required: no
- Type: `string`

Name of another `sqs-queue` in your config to use as the dead-letter queue.
