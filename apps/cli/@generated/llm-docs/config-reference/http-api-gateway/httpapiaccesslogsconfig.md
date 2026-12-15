# HttpApiAccessLogsConfig API Reference

Resource type: `http-api-gateway`

## TypeScript definition

```typescript
import type { DatadogLogForwarding, HighlightLogForwarding, HttpEndpointLogForwarding } from 'stacktape';

type HttpApiAccessLogsConfig = {
  /** Disable access logging. */
  disabled?: boolean;
  /** Log format. Logs include: requestId, IP, method, status, protocol, responseLength. */
  format?: "CLF" | "CSV" | "JSON" | "XML";
  /** Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.

`infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription
filters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is
created, so use this for new resources or stages. */
  logClass?: "infrequent-access" | "standard";
  /** Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint). */
  logForwarding?: HttpApiAccessLogsConfigLogForwarding;
  /** How many days to keep logs. */
  retentionDays?: 1 | 120 | 14 | 150 | 180 | 1827 | 3 | 30 | 365 | 3653 | 400 | 5 | 545 | 60 | 7 | 731 | 90;
};

/** Union choices used by the properties above. */
type HttpApiAccessLogsConfigLogForwarding =
  | HttpEndpointLogForwarding
  | HighlightLogForwarding
  | DatadogLogForwarding;
```

## Property: `disabled`

- Required: no
- Type: `boolean`
- Default: `false`

Disable access logging.

## Property: `format`

- Required: no
- Type: `string: "CLF" | "CSV" | "JSON" | "XML"`
- Default: `JSON`

Log format. Logs include: requestId, IP, method, status, protocol, responseLength.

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

## Property: `retentionDays`

- Required: no
- Type: `number: 1 | 120 | 14 | 150 | 180 | 1827 | 3 | 30 | 365 | 3653 | 400 | 5 | 545 | 60 | 7 | 731 | 90`
- Default: `30`

How many days to keep logs.
