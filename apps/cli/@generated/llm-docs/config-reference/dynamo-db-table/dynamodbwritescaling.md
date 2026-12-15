# DynamoDbWriteScaling API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
type DynamoDbWriteScaling = {
  /** Target utilization percentage (e.g., 70). Scales up when usage exceeds this, down when it drops. */
  keepUtilizationUnder: number;
  /** Maximum write units. Capacity never scales above this. */
  maxUnits: number;
  /** Minimum write units. Capacity never scales below this. */
  minUnits: number;
};
```

## Property: `keepUtilizationUnder`

- Required: yes
- Type: `number`

Target utilization percentage (e.g., 70). Scales up when usage exceeds this, down when it drops.

## Property: `maxUnits`

- Required: yes
- Type: `number`

Maximum write units. Capacity never scales above this.

## Property: `minUnits`

- Required: yes
- Type: `number`

Minimum write units. Capacity never scales below this.
