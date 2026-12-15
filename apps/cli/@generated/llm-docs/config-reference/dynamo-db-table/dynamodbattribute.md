# DynamoDbAttribute API Reference

Resource type: `dynamo-db-table`

## TypeScript definition

```typescript
type DynamoDbAttribute = {
  /** Attribute name (e.g., `userId`, `email`, `createdAt`). */
  name: string;
  /** Attribute data type: `string`, `number`, or `binary`. */
  type: "binary" | "number" | "string";
};
```

## Property: `name`

- Required: yes
- Type: `string`

Attribute name (e.g., `userId`, `email`, `createdAt`).

## Property: `type`

- Required: yes
- Type: `string: "binary" | "number" | "string"`

Attribute data type: `string`, `number`, or `binary`.
