# LambdaErrorRateTriggerProps API Reference

## TypeScript definition

```typescript
type LambdaErrorRateTriggerProps = {
  /** Fires when the percentage of failed Lambda invocations exceeds this value. */
  thresholdPercent: number;
  /** How to compare the metric value against the threshold. */
  comparisonOperator?: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold";
};
```

## Property: `thresholdPercent`

- Required: yes
- Type: `number`

Fires when the percentage of failed Lambda invocations exceeds this value.

## Property: `comparisonOperator`

- Required: no
- Type: `string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`
- Default: `GreaterThanThreshold`

How to compare the metric value against the threshold.
