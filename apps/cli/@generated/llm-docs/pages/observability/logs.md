# Logs

View and search AWS CloudWatch Logs from your [Lambda functions](/resources/compute/lambda-function), container workloads ([web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service), [multi-container](/resources/compute/multi-container-workload)), and [batch jobs](/resources/compute/batch-job) in the Console or with [`stacktape logs`](/cli/logs).

With logging enabled, AWS sends stdout and stderr to CloudWatch Logs. Stacktape resolves the log group from your Stacktape resource name (for web resources like `nextjs-web`, use the parent name or a nested function such as `web.serverFunction`). For CloudWatch pricing, see [Managing Costs](/managing-costs/overview).

## Viewing logs in the Console

Open **Observability -> Logs** (or a resource's **Logs** tab). The page opens directly on your last-viewed resource or the stage of an active incident, and the top picker searches across resources by name, project, stage, type, region, or AWS account.


- **History and Live tail:** Switch between **History** and **Live tail** in the toolbar. Live tail streams new lines for Standard log groups (it pauses after 2 minutes in a hidden tab to avoid CloudWatch live-tail charges and stops after 20 minutes of inactivity).
- **Time range:** Choose from 12 relative presets (`5m`, `15m`, `30m` default, `1h`, `3h`, `6h`, `12h`, `1d`, `3d`, `7d`, `14d`, `30d`), pick a custom **From** / **To** window on the calendar, or click a bar in the timeline histogram to zoom in.
- **Search and level filters:** Enter a [CloudWatch filter pattern](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html) such as `ERROR` or `{ $.level = "error" }` on Standard log groups, or a literal substring in **Message contains** on Infrequent Access groups. Filter loaded lines by level (All, Errors, Warnings), click any row to expand it, toggle line wrap, or download the loaded lines.
- **Loading older lines:** The viewer loads 500 events per page (automatically fetching up to 3 pages). Click **Load earlier lines** to fetch further back in the window.

## Viewing logs with the CLI

Use [`stacktape logs`](/cli/logs) for terminal debugging, live tailing, scripting, and CloudWatch Logs Insights queries. In agent mode (including via the [MCP server](/using-with-ai/mcp-server-setup)), the CLI automatically outputs structured JSON.

### Basic usage and live tail

Fetch up to 100 recent events from the last hour and follow new lines until Ctrl+C:

```bash
stacktape logs myApi --stage prod --region eu-west-1
```

Pass `--follow=false` to print once and exit. In CI, in agent mode, or when output is piped, the CLI prints once unless you pass `--follow`. Infrequent Access log groups support snapshots only.

### Time ranges and limits

Control the window with `--since` (relative shorthand like `10s`, `30m`, `3h`, `2d` or an ISO 8601 timestamp; default `1h` before `--until`) and `--until` (default: now). Use `--limit` (default `100`) to set how many recent events to fetch:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 30m
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 3h
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 2d
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 --limit 500
```

Specific window with a Logs Insights query:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since "2025-05-14T08:00:00Z" --until "2025-05-14T09:00:00Z" \
  --query "fields @timestamp, @message | sort @timestamp desc | limit 50"
```

### Filter patterns

Use `--filter` to apply a [CloudWatch filter pattern](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html) server-side (Standard log groups only; use `--query` for Infrequent Access):

```bash
stacktape logs myApi --stage prod --region eu-west-1 --filter "ERROR"
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --filter '{ $.level = "error" }'
```

Common patterns: `"ERROR"` (contains term), `"ERROR" - "DeprecationWarning"` (exclude term), `{ $.statusCode >= 500 }` (JSON field match).

### CloudWatch Logs Insights queries

Use `--query` for aggregations, grouping, sorting, and Infrequent Access filtering:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --query "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 20"
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since 24h \
  --query "filter @message like /ERROR/ | stats count(*) as errorCount by bin(1h)"
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --query "filter @type = 'REPORT' | stats max(@duration) as maxDuration, avg(@duration) as avgDuration by bin(5m)"
```

### Containers and raw JSON output

For [multi-container workloads](/resources/compute/multi-container-workload), pass `--container`:

```bash
stacktape logs myWorkload --stage prod --region eu-west-1 --container nginx
```

For scripts or `jq` (without `--query`), pass `--raw` to print JSON with `logGroup` and `events`:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --raw
```

```json
{
  "logGroup": "<resolved CloudWatch log group name>",
  "events": [
    {
      "timestamp": "2025-05-14T08:32:01.000Z",
      "message": "{\"level\":\"info\",\"message\":\"Request processed\",\"duration\":42}",
      "logStream": "2025/05/14/[$LATEST]abc123"
    }
  ]
}
```

## Console vs CLI comparison

Both read the same CloudWatch Logs data, one resource (log group) at a time:


## Feature Comparison

| Feature | Console | CLI (logs) |
| --- | --- | --- |
| Historical log search | yes | yes |
| Live tail (Standard log groups) | Live tail tab | Default in terminal (--follow) |
| Filter patterns | yes | yes |
| CloudWatch Logs Insights queries | no | yes |
| Time range controls | 12 presets, calendar, histogram | Relative shorthand + ISO dates |
| Download / JSON output | Download file | Structured JSON (--raw / --agent) |
| Scriptable / CI-friendly | no | yes |


## Lower-cost ingestion for infrequently inspected logs

For high-volume, rarely read log groups, set `logClass: infrequent-access` on a new resource's logging block to reduce CloudWatch ingestion cost (storage and Logs Insights query pricing stay the same):


Example (TypeScript):

```typescript
import { defineConfig, JsBundleLambdaPackaging, LambdaFunction } from 'stacktape';

export default defineConfig(() => {
  const archiveWorker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/archive.ts'
    }),
    logging: {
      logClass: 'infrequent-access'
    }
  });

  return {
    resources: {
      archiveWorker
    }
  };
});
```


Tradeoffs to know before enabling it:

- **No live tail, subscription filters, embedded metrics, [error tracking](/observability/error-tracking), or [log forwarding](/observability/log-forwarding).**
- **Immutable once created:** AWS fixes a log group's class at creation time, so Stacktape blocks changing `logClass` on an existing log group.
- **Snapshot viewing:** Both the Console (**Message contains**) and `stacktape logs` (`--query`) automatically use bounded Logs Insights snapshots instead of `--filter` or live tail.

## Structured logging

Emit JSON logs (for example with Pino, Winston, Python's `structlog`, or Go's `slog`) so you can filter and aggregate on fields like `userId` or `statusCode`:

```json
{ "level": "error", "message": "Payment failed", "userId": "u-123", "statusCode": 502 }
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --filter '{ $.userId = "u-123" && $.level = "error" }'
```

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since 6h \
  --query "filter level = 'error' | stats count(*) by statusCode"
```

To ship logs to Datadog, Highlight.io, or a custom HTTPS collector, see [log forwarding](/observability/log-forwarding).

## FAQ

### How much does CloudWatch Logs cost?

AWS CloudWatch Logs bills your AWS account for ingestion, storage, Logs Insights data scanned, and live tail minutes, with rates varying by region. See the [AWS CloudWatch pricing page](https://aws.amazon.com/cloudwatch/pricing/) and [Managing Costs](/managing-costs/overview).

Most of the bill is writing the logs, so logging less saves more than a shorter `logging.retentionDays`:


### Can I search logs across multiple resources at once?

No. Both the Console and [`stacktape logs`](/cli/logs) read one log group at a time. For cross-service log search, forward logs to an external platform with [log forwarding](/observability/log-forwarding).

### How do I set up alerts based on log patterns?

Stacktape [alarms](/observability/alarms) watch CloudWatch metrics, not log patterns. Create an AWS CloudWatch metric filter to publish a custom metric from matching log lines and attach an alarm to it.
