# DynamoDbTablePrimaryKey API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
import type { DynamoDbAttribute } from 'stacktape';

type DynamoDbTablePrimaryKey = {
  /** The main key attribute (e.g., `userId`, `orderId`). Must be unique if no sort key is used. */
  partitionKey: DynamoDbAttribute;
  /** Optional second key for composite keys. Enables range queries and multiple items per partition key. */
  sortKey?: DynamoDbAttribute;
};
```

## Property: `partitionKey`

- Required: yes
- Type: `DynamoDbAttribute`

The main key attribute (e.g., `userId`, `orderId`). Must be unique if no sort key is used.

## Property: `sortKey`

- Required: no
- Type: `DynamoDbAttribute`

Optional second key for composite keys. Enables range queries and multiple items per partition key.

E.g., partition key `userId` + sort key `createdAt` lets you query all items for a user sorted by date.
