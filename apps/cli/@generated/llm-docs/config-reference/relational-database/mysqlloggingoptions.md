# MysqlLoggingOptions API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type MysqlLoggingOptions = {
  /** Queries slower than this (seconds) are logged as "slow queries". `-1` to disable. */
  long_query_time?: number;
  /** What to record in the audit log: connections, all queries, DDL only, DML only, etc. */
  server_audit_events?: Array<"CONNECT" | "QUERY" | "QUERY_DCL" | "QUERY_DDL" | "QUERY_DML" | "QUERY_DML_NO_SELECT">;
};
```

## Property: `long_query_time`

- Required: no
- Type: `number`
- Default: `10`

Queries slower than this (seconds) are logged as "slow queries". `-1` to disable.

## Property: `server_audit_events`

- Required: no
- Type: `Array<string: "CONNECT" | "QUERY" | "QUERY_DCL" | "QUERY_DDL" | "QUERY_DML" | "QUERY_DML_NO_SELECT">`
- Default: `["QUERY_DDL"]`

What to record in the audit log: connections, all queries, DDL only, DML only, etc.
