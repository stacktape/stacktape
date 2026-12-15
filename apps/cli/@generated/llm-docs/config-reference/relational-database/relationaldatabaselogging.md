# RelationalDatabaseLogging API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
import type { DatadogLogForwarding, HighlightLogForwarding, HttpEndpointLogForwarding, MysqlLoggingOptions, PostgresLoggingOptions } from 'stacktape';

type RelationalDatabaseLogging = {
  /** Disable CloudWatch logging entirely. */
  disabled?: boolean;
  /** Fine-grained logging settings (PostgreSQL: slow queries, statements; MySQL: audit events). */
  engineSpecificOptions?: RelationalDatabaseLoggingEngineSpecificOptions;
  /** Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.

`infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription
filters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is
created, so use this for new resources or stages. */
  logClass?: "infrequent-access" | "standard";
  /** Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint). */
  logForwarding?: RelationalDatabaseLoggingLogForwarding;
  /** Which log types to export. Depends on engine:

**PostgreSQL**: `postgresql`
**MySQL/MariaDB**: `audit`, `error`, `general`, `slowquery`
**Oracle**: `alert`, `audit`, `listener`, `trace`
**SQL Server**: `agent`, `error` */
  logTypes?: Array<string>;
  /** How many days to keep logs. */
  retentionDays?: 1 | 120 | 14 | 150 | 180 | 1827 | 3 | 30 | 365 | 3653 | 400 | 5 | 545 | 60 | 7 | 731 | 90;
};

/** Union choices used by the properties above. */
type RelationalDatabaseLoggingEngineSpecificOptions =
  | PostgresLoggingOptions
  | MysqlLoggingOptions;

type RelationalDatabaseLoggingLogForwarding =
  | HttpEndpointLogForwarding
  | HighlightLogForwarding
  | DatadogLogForwarding;
```

## Property: `disabled`

- Required: no
- Type: `boolean`
- Default: `false`

Disable CloudWatch logging entirely.

## Property: `engineSpecificOptions`

- Required: no
- Type: `PostgresLoggingOptions | MysqlLoggingOptions`

Fine-grained logging settings (PostgreSQL: slow queries, statements; MySQL: audit events).

Choices:
- `PostgresLoggingOptions` (`PostgresLoggingOptions`). Properties: `log_connections?: boolean`, `log_disconnections?: boolean`, `log_lock_waits?: boolean`, `log_min_duration_statement?: number`, `log_statement?: string: "all" | "ddl" | "mod" | "none"`.
- `MysqlLoggingOptions` (`MysqlLoggingOptions`). Properties: `server_audit_events?: Array<string: "CONNECT" | "QUERY" | "QUERY_DCL" | "QUERY_DDL" | "QUERY_DML" | "QUERY_DML_NO_SELECT">`, `long_query_time?: number`.

## Property: `logClass`

- Required: no
- Type: `string: "infrequent-access" | "standard"`
- Default: `standard`

Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.

`infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription
filters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is
created, so use this for new resources or stages.

## Property: `logForwarding`

- Required: no
- Type: `http-endpoint | highlight | datadog`

Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint).

Uses Kinesis Data Firehose (~$0.03/GB). Failed deliveries go to a backup S3 bucket.

Choices:
- `http-endpoint` (`HttpEndpointLogForwarding`) — Forward logs to your own HTTPS endpoint.. Properties: `endpointUrl: string`, `gzipEncodingEnabled?: boolean`, `parameters?: unknown`, `retryDuration?: number`, `accessKey?: string`.
- `highlight` (`HighlightLogForwarding`) — Forward logs to Highlight.io.. Properties: `projectId: string`, `endpointUrl?: string`.
- `datadog` (`DatadogLogForwarding`) — Forward logs to Datadog.. Properties: `apiKey: string`, `endpointUrl?: string`.

## Property: `logTypes`

- Required: no
- Type: `Array<string>`

Which log types to export. Depends on engine:

**PostgreSQL**: `postgresql`
**MySQL/MariaDB**: `audit`, `error`, `general`, `slowquery`
**Oracle**: `alert`, `audit`, `listener`, `trace`
**SQL Server**: `agent`, `error`

## Property: `retentionDays`

- Required: no
- Type: `number: 1 | 120 | 14 | 150 | 180 | 1827 | 3 | 30 | 365 | 3653 | 400 | 5 | 545 | 60 | 7 | 731 | 90`
- Default: `90`

How many days to keep logs.
