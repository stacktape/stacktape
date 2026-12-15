# LogForwardingBase API Reference

## TypeScript definition

```typescript
import type { DatadogLogForwarding, HighlightLogForwarding, HttpEndpointLogForwarding } from 'stacktape';

type LogForwardingBase = {
  /** Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.

`infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription
filters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is
created, so use this for new resources or stages. */
  logClass?: "infrequent-access" | "standard";
  /** Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint). */
  logForwarding?: LogForwardingBaseLogForwarding;
};

/** Union choices used by the properties above. */
type LogForwardingBaseLogForwarding =
  | HttpEndpointLogForwarding
  | HighlightLogForwarding
  | DatadogLogForwarding;
```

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
