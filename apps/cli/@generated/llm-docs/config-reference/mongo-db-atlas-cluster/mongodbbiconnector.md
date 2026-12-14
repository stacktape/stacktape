# MongoDbBiConnector API Reference

Resource type: `mongo-db-atlas-cluster`

## TypeScript definition

```typescript
type MongoDbBiConnector = {
  /** Enable the BI Connector for SQL-based access. */
  enabled: boolean;
  /** Which node type the BI Connector reads from. Use `analytics` to avoid impacting production queries. */
  readPreference?: "analytics" | "primary" | "secondary";
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`
- Default: `false`

Enable the BI Connector for SQL-based access.

## Property: `readPreference`

- Required: no
- Type: `string: "analytics" | "primary" | "secondary"`

Which node type the BI Connector reads from. Use `analytics` to avoid impacting production queries.
