# UpstashRedisProps API Reference

Resource type: `upstash-redis`

## TypeScript definition

```typescript
type UpstashRedisProps = {
  /** Auto-remove old keys when memory is full. Prioritizes keys with TTL set. Enable for cache use cases. */
  enableEviction?: boolean;
};
```

## Property: `enableEviction`

- Required: no
- Type: `boolean`
- Default: `false`

Auto-remove old keys when memory is full. Prioritizes keys with TTL set. Enable for cache use cases.

Without eviction, writes fail once the memory limit is reached. Enable this for caching workloads.
