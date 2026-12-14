# RdsEngineStorage API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type RdsEngineStorage = {
  /** Initial storage in GB. Auto-scales up when free space is low. */
  initialSize?: number;
  /** Max storage in GB. The database won't auto-scale beyond this. */
  maxSize?: number;
};
```

## Property: `initialSize`

- Required: no
- Type: `number`
- Default: `20`

Initial storage in GB. Auto-scales up when free space is low.

## Property: `maxSize`

- Required: no
- Type: `number`
- Default: `200`

Max storage in GB. The database won't auto-scale beyond this.
