# ApplicationLoadBalancerUnhealthyTargetsTriggerProps API Reference

## TypeScript definition

```typescript
type ApplicationLoadBalancerUnhealthyTargetsTriggerProps = {
  /** Fires when the percentage of unhealthy targets exceeds this value. */
  thresholdPercent: number;
  /** How to compare the metric value against the threshold. */
  comparisonOperator?: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold";
  /** Only monitor health of these target container services. If omitted, monitors all targets. */
  onlyIncludeTargets?: Array<string>;
};
```

## Property: `thresholdPercent`

- Required: yes
- Type: `number`

Fires when the percentage of unhealthy targets exceeds this value.

If the load balancer has multiple target groups, the alarm fires if *any* group breaches the threshold.

## Property: `comparisonOperator`

- Required: no
- Type: `string: "GreaterThanOrEqualToThreshold" | "GreaterThanThreshold" | "LessThanOrEqualToThreshold" | "LessThanThreshold"`
- Default: `GreaterThanThreshold`

How to compare the metric value against the threshold.

## Property: `onlyIncludeTargets`

- Required: no
- Type: `Array<string>`

Only monitor health of these target container services. If omitted, monitors all targets.

Only services actually targeted by the load balancer can be listed.
