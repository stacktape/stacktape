# ApplicationLoadBalancerErrorRateTriggerProps API Reference

## TypeScript definition

```typescript
type ApplicationLoadBalancerErrorRateTriggerProps = {
  /** Fires when 4xx/5xx error rate exceeds this percentage. */
  thresholdPercent: number;
  /** How to compare the metric value against the threshold. */
  comparisonOperator?: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold";
};
```

## Property: `thresholdPercent`

- Required: yes
- Type: `number`

Fires when 4xx/5xx error rate exceeds this percentage.

Example: `5` fires the alarm if more than 5% of requests return errors.

## Property: `comparisonOperator`

- Required: no
- Type: `string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`
- Default: `GreaterThanThreshold`

How to compare the metric value against the threshold.
