# Log Forwarding

Stacktape can forward logs to Datadog, Highlight.io, or an HTTPS endpoint that accepts Amazon Data Firehose requests. Stacktape creates a CloudWatch Logs subscription filter and a Firehose delivery stream for each forwarded log group. The resource's log groups share an S3 bucket for failed deliveries.

## When to use log forwarding

Use log forwarding when your team already searches or alerts on logs in an external observability platform (Datadog, Highlight.io, Grafana Cloud, Splunk, New Relic, or a self-hosted collector) and wants Stacktape logs there too:

- You want logs from Stacktape resources alongside logs from services running outside Stacktape.
- You need log-based alerting rules beyond CloudWatch metric alarms.
- Compliance or audit policies require logs to be stored in a specific external system.
- You already investigate logs alongside APM traces or session replays in another UI.

## When NOT to use log forwarding

If you only need to view and search logs, use Stacktape's built-in [log viewing](/observability/logs) through [`stacktape logs`](/cli/logs) or the Console. Log forwarding adds Firehose ingestion charges (roughly $0.03/GB, varying by region) plus storage for failed deliveries in the backup S3 bucket and any ingestion cost from your destination. See [Managing Costs](/managing-costs/overview) for details.

## Supported destinations

Configure forwarding with the `logForwarding` property inside a resource's `logging` block:

| Destination | Type value | Required property | Auth mechanism |
|---|---|---|---|
| Any HTTPS endpoint | `http-endpoint` | `endpointUrl` | Optional `accessKey` in `X-Amz-Firehose-Access-Key` header |
| Datadog | `datadog` | `apiKey` | Required `apiKey` |
| Highlight.io | `highlight` | `projectId` | Required `projectId` (sent in `x-highlight-project` attribute) |


> **Warning:** CloudWatch Logs Infrequent Access does not support subscription filters, so Stacktape rejects any logging block that combines `logClass: infrequent-access` with `logForwarding`. Keep the default `standard` log class for forwarded logs.


## Forwarding to Datadog

The `datadog` destination needs only your Datadog `apiKey`. Firehose sends GZIP-compressed batches to the US Datadog intake by default. Stacktape sets [buffering hints](https://docs.aws.amazon.com/firehose/latest/APIReference/API_HttpEndpointBufferingHints.html) of 4 MB and 60 seconds and a retry window of 60 seconds.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: {
        type: 'datadog',
        properties: {
          apiKey: '$Secret(datadog-api-key)'
        }
      }
    }
  });

  return { resources: { api } };
});
```


Store the Datadog API key as a [secret](/configuration/secrets) using the `$Secret()` directive so the credential is not committed in plain text.

The default endpoint is `https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input` (US). Override `endpointUrl` when your Datadog account is in another region, such as the EU:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const app = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/app.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    logging: {
      logForwarding: {
        type: 'datadog',
        properties: {
          apiKey: '$Secret(datadog-api-key)',
          endpointUrl: 'https://aws-kinesis-http-intake.logs.datadoghq.eu/v1/input'
        }
      }
    }
  });

  return { resources: { app } };
});
```


## Forwarding to Highlight.io

The `highlight` destination needs only your Highlight `projectId` (from your Highlight.io project settings). Firehose sends GZIP-compressed batches to `https://pub.highlight.io/v1/logs/firehose` by default. Stacktape sets buffering hints of 1 MB and 60 seconds and a retry window of 300 seconds.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: {
        type: 'highlight',
        properties: {
          projectId: '4d7k2qg0'
        }
      }
    }
  });

  return { resources: { api } };
});
```


Override `endpointUrl` for a self-hosted Highlight instance or a regional endpoint:


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new WorkerService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/processor.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    logging: {
      logForwarding: {
        type: 'highlight',
        properties: {
          projectId: '4d7k2qg0',
          endpointUrl: 'https://highlight.internal.example.com/v1/logs/firehose'
        }
      }
    }
  });

  return { resources: { processor } };
});
```


## Forwarding to a custom HTTP endpoint

Use `http-endpoint` for any HTTPS endpoint that accepts AWS Kinesis Data Firehose delivery, such as a self-hosted ingestion API or another observability provider. Stacktape sets Firehose buffering hints of 1 MB and 60 seconds.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    logging: {
      logForwarding: {
        type: 'http-endpoint',
        properties: {
          endpointUrl: 'https://logs.example.com/v1/ingest',
          accessKey: '$Secret(log-ingest-api-key)',
          gzipEncodingEnabled: true,
          retryDuration: 120,
          parameters: {
            'x-source': 'stacktape',
            'x-environment': 'production'
          }
        }
      }
    }
  });

  return { resources: { api } };
});
```


### Configuration properties

- **`endpointUrl`** (required): HTTPS URL where Firehose delivers log batches.
- **`accessKey`**: credential sent in the `X-Amz-Firehose-Access-Key` HTTP header. Store it as a [`$Secret()`](/configuration/secrets) instead of plain text.
- **`gzipEncodingEnabled`**: compress the request body with GZIP before delivery. Defaults to `false`. Enable it only if your endpoint supports GZIP-encoded Firehose requests.
- **`retryDuration`**: total seconds Firehose retries failed deliveries before writing batches to the backup S3 bucket. If you omit it or set it to `0`, Stacktape uses `300` (5 minutes).
- **`parameters`**: key-value pairs sent in the `X-Amz-Firehose-Common-Attributes` header. Use them only if your endpoint reads Firehose common attributes, for example to route logs to different indexes.

### When to use each property

Most setups need only `endpointUrl` and `accessKey`. Turn on `gzipEncodingEnabled: true` for high-volume logs to cut transfer size once you confirm the endpoint accepts GZIP. Set `retryDuration` between 1 and 299 seconds if you prefer faster failover to the backup S3 bucket during destination outages.

## How it works

1. **CloudWatch Logs subscription filter:** Stacktape attaches a subscription filter with an empty filter pattern to the resource's log group, forwarding every log record to Firehose.
2. **Kinesis Data Firehose delivery stream:** Firehose batches records and posts them over HTTPS to your destination.
3. **Backup S3 bucket:** If delivery still fails after retries are exhausted, Firehose writes the failed batches to an AES-256-encrypted S3 bucket created for the resource (`FailedDataOnly`).

### Failure handling

For retryable failures, Firehose retries for 60 seconds on `datadog`, 300 seconds on `highlight`, and `retryDuration` seconds (default 300) on `http-endpoint`. Check your destination's ingestion logs and the backup S3 bucket when records are missing. If the endpoint returns [HTTP 413](https://docs.aws.amazon.com/firehose/latest/dev/httpdeliveryrequestresponse.html), Firehose skips both retries and S3 backup for that batch.

### Built-in log viewing

Forwarding leaves the original logs in CloudWatch Logs. For supported compute resources, you can still read them with [`stacktape logs`](/cli/logs) or in the Console.

## Choosing a destination

| Criteria | Datadog | Highlight.io | Custom HTTP endpoint |
|---|---|---|---|
| Setup | `apiKey` (optional `endpointUrl`) | `projectId` (optional `endpointUrl`) | `endpointUrl`, optional `accessKey`, GZIP, retry, parameters |
| Best for | Datadog Logs / APM | Highlight session replay and error tracking | Grafana Cloud, Splunk, New Relic, self-hosted collectors |
| Retry window | Fixed 60s | Fixed 300s | Configurable via `retryDuration` (default 300s) |
| GZIP compression | Always enabled | Always enabled | Opt-in via `gzipEncodingEnabled` (default `false`) |
| Custom metadata | Not configurable | Sends `x-highlight-project` | Configurable via `parameters` |

Use `datadog` or `highlight` when targeting those services, and `http-endpoint` for everything else.

## FAQ

### What happens if my endpoint is down?

Firehose retries delivery for the retry window (60 seconds for `datadog`, 300 seconds for `highlight`, or `retryDuration`, defaulting to 300 seconds, for `http-endpoint`). Any batch that still fails is written to the resource's backup S3 bucket.

### Can I use a custom HTTP endpoint for Grafana Cloud Logs?

Yes, if Grafana Cloud Logs provides an HTTPS Firehose-compatible intake endpoint. Set `endpointUrl` to that URL, pass `accessKey` only if the endpoint expects the `X-Amz-Firehose-Access-Key` header, and enable `gzipEncodingEnabled: true` only if the endpoint accepts GZIP.

### How much does Kinesis Data Firehose cost?

AWS Kinesis Data Firehose charges roughly $0.03 per GB ingested (varying by region), plus S3 storage for any failed batches written to the backup bucket and any ingestion fees from your external provider. See [Managing Costs](/managing-costs/overview).

### Should I use the Datadog type or HTTP endpoint type for Datadog?

Use `datadog`. It sets the default US intake URL, enables GZIP compression, sets a 4 MB buffering hint, and requires only `apiKey`.

### Does log forwarding support filtering which logs are sent?

No. The subscription filter uses an empty pattern, so every record in the selected log group is forwarded. Filter or drop records in your destination's ingestion pipeline (for example, Datadog Log Pipelines).

### Can I forward logs from any resource type?

No. `logForwarding` is supported on `function` resources, durable workflows, SSR web server functions, container workloads (web, private, worker, and multi-container), batch jobs, relational databases, Redis slow query logs, HTTP and WebSocket API Gateway access logs, AppSync APIs, and bastion hosts. Check your resource's API reference for its exact logging configuration.

## API reference


### Definition: `LogForwardingBase`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/log-forwarding` with definition name `LogForwardingBase`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `logClass` | no | `string: "infrequent-access" \| "standard"` | `standard` |
| `logForwarding` | no | `http-endpoint \| highlight \| datadog` | - |
