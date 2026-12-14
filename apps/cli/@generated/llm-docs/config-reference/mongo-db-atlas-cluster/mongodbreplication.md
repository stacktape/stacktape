# MongoDbReplication API Reference

Resource type: `mongo-db-atlas-cluster`

## TypeScript definition

```typescript
type MongoDbReplication = {
  /** Read-only nodes for long-running analytics queries. Prevents impact on primary workload performance. */
  numAnalyticsNodes?: number;
  /** Nodes that can become primary. More = better redundancy. Must be odd. */
  numElectableNodes?: 3 | 5 | 7;
  /** Read-only replica nodes for scaling read throughput. */
  numReadOnlyNodes?: number;
};
```

## Property: `numAnalyticsNodes`

- Required: no
- Type: `number`

Read-only nodes for long-running analytics queries. Prevents impact on primary workload performance.

## Property: `numElectableNodes`

- Required: no
- Type: `number: 3 | 5 | 7`
- Default: `3`

Nodes that can become primary. More = better redundancy. Must be odd.

## Property: `numReadOnlyNodes`

- Required: no
- Type: `number`

Read-only replica nodes for scaling read throughput.
