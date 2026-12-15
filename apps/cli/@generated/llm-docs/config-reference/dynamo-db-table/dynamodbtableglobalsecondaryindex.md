# DynamoDbTableGlobalSecondaryIndex API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
import type { DynamoDbAttribute } from 'stacktape';

type DynamoDbTableGlobalSecondaryIndex = {
  /** Name of the index (used when querying). */
  name: string;
  /** Partition key for this index — the attribute you'll query by. */
  partitionKey: DynamoDbAttribute;
  /** Extra attributes to copy into the index. Only projected attributes are available when querying. */
  projections?: Array<string>;
  /** Optional sort key for range queries within a partition. */
  sortKey?: DynamoDbAttribute;
};
```

## Property: `name`

- Required: yes
- Type: `string`

Name of the index (used when querying).

## Property: `partitionKey`

- Required: yes
- Type: `DynamoDbAttribute`

Partition key for this index — the attribute you'll query by.

## Property: `projections`

- Required: no
- Type: `Array<string>`

Extra attributes to copy into the index. Only projected attributes are available when querying.

The table's primary key is always projected. List additional attributes you need in query results.

## Property: `sortKey`

- Required: no
- Type: `DynamoDbAttribute`

Optional sort key for range queries within a partition.
