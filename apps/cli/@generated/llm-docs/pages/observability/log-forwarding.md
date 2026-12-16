# Log Forwarding

Forward CloudWatch logs from your Stacktape resources to **Datadog**, **Highlight.io**, or any **Firehose-compatible HTTPS endpoint** (such as Grafana Cloud, Splunk, New Relic, or a self-hosted collector). Stacktape creates a CloudWatch Logs subscription filter and an Amazon Data Firehose delivery stream per forwarded log group, backed by a shared AES-256-encrypted S3 bucket for failed deliveries.

If you only need to inspect logs, use the Console's **Logs** viewer or [`stacktape logs`](/observability/logs) instead of paying Firehose ingestion and external vendor fees. Original logs stay in CloudWatch Logs either way.


> **Warning:** CloudWatch Logs Infrequent Access does not support subscription filters, so Stacktape rejects combining `logClass: infrequent-access` with `logForwarding`. Keep the default `standard` log class for forwarded logs.


## Supported destinations

Configure `logForwarding` inside a resource's `logging` block:

| Destination | `type` | Required | GZIP | Buffering | Retry window |
|---|---|---|---|---|---|
| Datadog | `datadog` | `apiKey` | Always on | 4 MB / 60s | 60s |
| Highlight.io | `highlight` | `projectId` | Always on | 1 MB / 60s | 300s |
| Custom HTTPS | `http-endpoint` | `endpointUrl` | Opt-in (`false` default) | 1 MB / 60s | Configurable (default 300s) |

## Forwarding to Datadog

Store your Datadog API key as a [secret](/configuration/secrets) and reference it with `$Secret()`. By default, Firehose posts to the US intake (`https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input`):


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  DatadogLogForwarding,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: new DatadogLogForwarding({
        apiKey: $Secret('datadog-api-key')
      })
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


Override `endpointUrl` for other Datadog regions (such as EU):


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  DatadogLogForwarding,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const app = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/app.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    logging: {
      logForwarding: new DatadogLogForwarding({
        apiKey: $Secret('datadog-api-key'),
        endpointUrl: 'https://aws-kinesis-http-intake.logs.datadoghq.eu/v1/input'
      })
    }
  });

  return {
    resources: {
      app
    }
  };
});
```


## Forwarding to Highlight.io

Pass your Highlight `projectId` (sent in the `x-highlight-project` Firehose attribute). By default, Firehose posts to `https://pub.highlight.io/v1/logs/firehose`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  HighlightLogForwarding
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: new HighlightLogForwarding({
        projectId: '4d7k2qg0'
      })
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


Override `endpointUrl` for a self-hosted Highlight instance or regional intake:


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  JsBundleImagePackaging,
  HighlightLogForwarding
} from 'stacktape';

export default defineConfig(() => {
  const processor = new WorkerService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/processor.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    logging: {
      logForwarding: new HighlightLogForwarding({
        projectId: '4d7k2qg0',
        endpointUrl: 'https://highlight.internal.example.com/v1/logs/firehose'
      })
    }
  });

  return {
    resources: {
      processor
    }
  };
});
```


## Forwarding to a custom HTTP endpoint

Use `http-endpoint` for any HTTPS endpoint that accepts AWS Firehose delivery requests:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  HttpEndpointLogForwarding,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: new HttpEndpointLogForwarding({
        endpointUrl: 'https://logs.example.com/v1/ingest',
        accessKey: $Secret('log-ingest-api-key'),
        gzipEncodingEnabled: true,
        retryDuration: 120,
        parameters: {
          'x-source': 'stacktape',
          'x-environment': 'production'
        }
      })
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


- **`endpointUrl`** (required): HTTPS intake URL.
- **`accessKey`**: Sent in the `X-Amz-Firehose-Access-Key` header. Store as a [`$Secret()`](/configuration/secrets).
- **`gzipEncodingEnabled`**: GZIP-compress request bodies (`false` by default; enable only if your endpoint accepts GZIP).
- **`retryDuration`**: Seconds Firehose retries before writing to the backup S3 bucket (omitted or `0` defaults to `300`).
- **`parameters`**: Key-value pairs sent in `X-Amz-Firehose-Common-Attributes` (useful for routing logs to specific indexes).

## How delivery and retries work

1. Stacktape attaches a CloudWatch Logs subscription filter with an empty filter pattern, forwarding every record in the log group.
2. Firehose batches records and posts them over HTTPS using the destination's buffering hints and retry window.
3. Any batch still failing after the retry window is written to the resource's AES-256-encrypted S3 backup bucket (`FailedDataOnly`). Note that if an endpoint responds with [HTTP 413](https://docs.aws.amazon.com/firehose/latest/dev/httpdeliveryrequestresponse.html), Firehose skips both retries and S3 backup for that batch.

## FAQ

### What happens if my endpoint is down?

Firehose retries delivery for the destination's retry window (60s for `datadog`, 300s for `highlight`, or `retryDuration` defaulting to 300s for `http-endpoint`). Exhausted batches are written to the resource's backup S3 bucket.

### How much does Kinesis Data Firehose cost?

Amazon Data Firehose charges roughly $0.03 per GB ingested (varying by region), plus S3 storage for failed batches written to the backup bucket and any fees charged by your external provider. See [Managing Costs](/managing-costs/overview).

### Does log forwarding support filtering which logs are sent?

No. The subscription filter uses an empty pattern, so every record in the log group is forwarded. Filter or drop records in your destination's ingestion pipeline (for example, Datadog Log Pipelines).

### Can I forward logs from any resource type?

`logForwarding` is supported on `function` resources, durable workflows, SSR web server functions, container workloads (web, private, worker, multi-container), batch jobs, relational databases, Redis slow query logs, HTTP and WebSocket API Gateway access logs, AppSync APIs, and bastion hosts.

## API reference


### Definition: `LogForwardingBase`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/log-forwarding` with definition name `LogForwardingBase`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `logClass` | no | `string: "infrequent-access" \| "standard"` | `standard` |
| `logForwarding` | no | `http-endpoint \| highlight \| datadog` | - |
