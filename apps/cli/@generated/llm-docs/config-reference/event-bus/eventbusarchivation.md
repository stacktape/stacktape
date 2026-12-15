# EventBusArchivation API Reference

Resource type: `event-bus`

## TypeScript definition

```typescript
type EventBusArchivation = {
  /** Enable event archiving. Disabling deletes the archive. */
  enabled: boolean;
  /** Days to keep archived events. Omit to keep indefinitely. */
  retentionDays?: number;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`
- Default: `false`

Enable event archiving. Disabling deletes the archive.

## Property: `retentionDays`

- Required: no
- Type: `number`

Days to keep archived events. Omit to keep indefinitely.
