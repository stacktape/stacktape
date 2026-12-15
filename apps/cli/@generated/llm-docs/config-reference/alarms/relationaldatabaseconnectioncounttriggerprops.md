# RelationalDatabaseConnectionCountTriggerProps API Reference

## TypeScript definition

```typescript
type RelationalDatabaseConnectionCountTriggerProps = {
  /** Fires when the number of active database connections exceeds this value. */
  thresholdCount: number;
  /** How to compare the metric value against the threshold. */
  comparisonOperator?: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold";
  /** How to aggregate metric values within each period: `avg`, `sum`, `min`, `max`, `p90`, `p95`, `p99`. */
  statistic?: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum";
};
```

## Property: `thresholdCount`

- Required: yes
- Type: `number`

Fires when the number of active database connections exceeds this value.

## Property: `comparisonOperator`

- Required: no
- Type: `string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`
- Default: `GreaterThanThreshold`

How to compare the metric value against the threshold.

## Property: `statistic`

- Required: no
- Type: `string: "avg" | "max" | "min" | "p90" | "p95" | "p99" | "sum"`
- Default: `avg`

How to aggregate metric values within each period: `avg`, `sum`, `min`, `max`, `p90`, `p95`, `p99`.
