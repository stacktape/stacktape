# LambdaFunctionDestinations API Reference

Resource type: `function`

## TypeScript definition

```typescript
type LambdaFunctionDestinations = {
  /** ARN to receive error details when the function fails. Useful for dead-letter processing. */
  onFailure?: string;
  /** ARN to receive the result when the function succeeds (SQS, SNS, EventBus, or Lambda ARN). */
  onSuccess?: string;
};
```

## Property: `onFailure`

- Required: no
- Type: `string`

ARN to receive error details when the function fails. Useful for dead-letter processing.

## Property: `onSuccess`

- Required: no
- Type: `string`

ARN to receive the result when the function succeeds (SQS, SNS, EventBus, or Lambda ARN).
