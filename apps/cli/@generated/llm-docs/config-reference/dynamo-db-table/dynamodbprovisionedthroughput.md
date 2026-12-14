# DynamoDbProvisionedThroughput API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
import type { DynamoDbReadScaling, DynamoDbWriteScaling } from 'stacktape';

type DynamoDbProvisionedThroughput = {
  /** Read capacity units per second. 1 unit = one 4 KB strongly consistent read (or two eventually consistent). */
  readUnits: number;
  /** Write capacity units per second. 1 unit = one 1 KB write. */
  writeUnits: number;
  /** Auto-scale read capacity based on actual usage. Scales up/down between min and max units. */
  readScaling?: DynamoDbReadScaling;
  /** Auto-scale write capacity based on actual usage. Scales up/down between min and max units. */
  writeScaling?: DynamoDbWriteScaling;
};
```

## Property: `readUnits`

- Required: yes
- Type: `number`

Read capacity units per second. 1 unit = one 4 KB strongly consistent read (or two eventually consistent).

Requests exceeding this limit get throttled. Use `readScaling` to auto-adjust.

## Property: `writeUnits`

- Required: yes
- Type: `number`

Write capacity units per second. 1 unit = one 1 KB write.

Requests exceeding this limit get throttled. Use `writeScaling` to auto-adjust.

## Property: `readScaling`

- Required: no
- Type: `DynamoDbReadScaling`

Auto-scale read capacity based on actual usage. Scales up/down between min and max units.

## Property: `writeScaling`

- Required: no
- Type: `DynamoDbWriteScaling`

Auto-scale write capacity based on actual usage. Scales up/down between min and max units.
