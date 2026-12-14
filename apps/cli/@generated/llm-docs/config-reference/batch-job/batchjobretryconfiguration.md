# BatchJobRetryConfiguration API Reference

Resource type: `batch-job`

## TypeScript definition

```typescript
type BatchJobRetryConfiguration = {
  /** Max retry attempts before the job is marked as failed. */
  attempts?: number;
  /** Multiply wait time by this factor after each retry (exponential backoff). */
  retryIntervalMultiplier?: number;
  /** Seconds to wait between retries. */
  retryIntervalSeconds?: number;
};
```

## Property: `attempts`

- Required: no
- Type: `number`
- Default: `1`

Max retry attempts before the job is marked as failed.

## Property: `retryIntervalMultiplier`

- Required: no
- Type: `number`
- Default: `1`

Multiply wait time by this factor after each retry (exponential backoff).

E.g., with `retryIntervalSeconds: 5` and `retryIntervalMultiplier: 2`, waits are 5s, 10s, 20s, etc.

## Property: `retryIntervalSeconds`

- Required: no
- Type: `number`
- Default: `0`

Seconds to wait between retries.
