# AuroraEngineInstance API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type AuroraEngineInstance = {
  /** Instance size (e.g., `db.t4g.medium`, `db.r6g.large`). */
  instanceSize: string;
};
```

## Property: `instanceSize`

- Required: yes
- Type: `string`

Instance size (e.g., `db.t4g.medium`, `db.r6g.large`).

`t` family = burstable (dev/low-traffic). `r` family = memory-optimized (production).
