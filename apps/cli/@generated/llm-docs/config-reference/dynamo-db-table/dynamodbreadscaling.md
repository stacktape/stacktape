# DynamoDbReadScaling API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
type DynamoDbReadScaling = {
  /** Target utilization percentage (e.g., 70). Scales up when usage exceeds this, down when it drops. */
  keepUtilizationUnder: number;
  /** Maximum read units. Capacity never scales above this. */
  maxUnits: number;
  /** Minimum read units. Capacity never scales below this. */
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

Maximum read units. Capacity never scales above this.

## Property: `minUnits`

- Required: yes
- Type: `number`

Minimum read units. Capacity never scales below this.
