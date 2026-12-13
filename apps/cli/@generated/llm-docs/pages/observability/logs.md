# Logs

Stacktape gives you two ways to view application logs: the [Stacktape Console](/stacktape-console/console-overview) and the [`stacktape logs`](/cli/logs) CLI command. Both read from AWS CloudWatch Logs, where AWS collects output from your [Lambda functions](/resources/compute/lambda-function), container workloads ([web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload)), and [batch jobs](/resources/compute/batch-job).

## How logging works

With logging enabled, AWS sends your application's stdout and stderr to CloudWatch Logs. `stacktape logs` resolves the log group from the resource name (plus `--container` for [multi-container workloads](/resources/compute/multi-container-workload)). For a web resource such as `nextjs-web` with a server function, pass the parent name to see that function's logs or name a nested function directly (for example `web.serverFunction`). Other resources, such as databases, can have separate AWS logging settings.

For CloudWatch Logs ingestion and storage costs, see [Managing Costs](/managing-costs/overview).

## Lower-cost ingestion for infrequently inspected logs

New log groups can opt into CloudWatch Logs Infrequent Access from the resource's existing logging block:

```yaml
resources:
  archiveWorker:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/archive.ts
      logging:
        logClass: infrequent-access
```

This lowers CloudWatch **ingestion** cost; storage and Logs Insights query pricing are unchanged. Standard remains the default because Infrequent Access does not support live tail, filter and subscription filters, embedded metrics, or Stacktape Issues and log forwarding. AWS fixes the class when a log group is created, so Stacktape blocks attempts to change an existing group and explains that the setting is for a new resource or stage.

The simple viewing workflow remains available. `stacktape logs` and the Console detect Infrequent Access and use a bounded Logs Insights snapshot automatically. The CLI's `--filter` flag uses an incompatible CloudWatch filter language, so use `--query` for filtered IA reads; the Console's IA viewer offers a literal **Message contains** filter.

## Viewing logs in the Console

The [Stacktape Console](/stacktape-console/console-overview) provides a paginated log viewer for resources whose CloudWatch log group it can resolve. Events appear with timestamps, and clicking any line expands its full content.

### Time range filtering

Two tabs above the log output control the time window:

- **Relative time filter:** 14 presets relative to now: 1m, 5m, 15m, 30m (default), 1h, 2h, 4h, 6h, 12h, 1d, 3d, 7d, 14d, or 30d.
- **Time range filter:** a date-time range picker for exact start and end boundaries during incident investigations.

### Filter patterns

For Standard log groups, enter a [CloudWatch filter pattern](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html) in **Filter pattern** (for example `ERROR` or `{ $.level = "error" }`). For Infrequent Access groups, the input is labeled **Message contains** and runs a Logs Insights snapshot. Results refresh automatically after you stop typing.

### Pagination and display

The viewer loads up to 200 events per page in a virtualized scrollable list. Click **Show more** at the bottom to load the next page.

## Viewing logs with the CLI

[`stacktape logs`](/cli/logs) reads logs in your terminal. It supports standard log fetching (including live tailing) and [CloudWatch Logs Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/AnalyzingLogData.html) queries via `--query`.

### Basic usage

Fetch recent logs for a resource and follow new lines as they arrive:

```bash
stacktape logs myApi --stage prod --region eu-west-1
```

This loads up to 100 of the most recent log events from the last hour. In an interactive terminal, `stacktape logs` follows new lines from Standard log groups until you press Ctrl+C. Pass `--follow=false` to print once and exit.

In CI, in agent mode, or when output is piped or redirected, the CLI prints once unless you pass `--follow`. For a single JSON snapshot, use `--raw` without `--follow`. Infrequent Access log groups only support snapshots.

### Time ranges

Control the time window with `--since` and `--until`.

Last 30 minutes:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 30m
```

Last 3 hours:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 3h
```

Last 2 days:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --since 2d
```

Specific time window (used with Logs Insights queries):

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since "2025-05-14T08:00:00Z" --until "2025-05-14T09:00:00Z" \
  --query "fields @timestamp, @message | sort @timestamp desc | limit 50"
```

The `--since` flag accepts two formats:

| Format | Example | Meaning |
|---|---|---|
| Relative shorthand | `1h`, `30m`, `2d`, `10s` | Hours, minutes, days, or seconds before `--until` |
| Absolute date | `2025-05-14T08:00:00Z` | Any value accepted by the JavaScript `Date` constructor |

If `--since` is omitted, it defaults to 1 hour before `--until`. If `--until` is omitted, it defaults to now and standard one-shot reads stay open-ended so clock skew cannot hide the newest lines. When `--until` is passed, it bounds both standard reads and Logs Insights queries (and bounds the initial backlog before following).

### Limiting results

`--limit` sets the number of recent events to fetch (default `100`). It only limits the initial batch when following. With `--query`, use `limit` in the query itself. For example, to fetch the last 500 events:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --limit 500
```

Events arrive from CloudWatch oldest first, and the CLI keeps the most recent `limit` entries. Increase `--limit` on high-traffic resources when you need more context around an incident.

### Filter patterns

Use `--filter` to apply a [CloudWatch filter pattern](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html) server-side before events are returned.

Filter to only errors:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --filter "ERROR"
```

Filter JSON structured logs by field value:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --filter '{ $.level = "error" }'
```

Common patterns:

- `"ERROR"`: match any event containing `ERROR`
- `"ERROR" - "DeprecationWarning"`: match `ERROR` and exclude `DeprecationWarning`
- `{ $.level = "error" }`: match JSON logs where `level` equals `"error"`
- `{ $.statusCode >= 500 }`: match JSON logs with status code 500 or above

`--filter` is not supported on Infrequent Access log groups; use `--query` instead.

### CloudWatch Logs Insights queries

Use `--query` for aggregations, counts, grouping, and sorting via CloudWatch Logs Insights.

Find the 20 most recent errors with timestamps:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --query "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 20"
```

Count errors per hour over the last 24 hours:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since 24h \
  --query "filter @message like /ERROR/ | stats count(*) as errorCount by bin(1h)"
```

Find slowest Lambda invocations:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --query "filter @type = 'REPORT' | stats max(@duration) as maxDuration, avg(@duration) as avgDuration by bin(5m)"
```

With `--query`, the CLI runs the query once over the `--since` to `--until` window. It prints the result count and each row’s timestamp and message when available. For rows without `@message`, such as counts by hour, it prints the row as JSON. Use agent mode for structured JSON results.

### Container-specific logs

For [multi-container workloads](/resources/compute/multi-container-workload), use `--container` to specify which container's logs to fetch:

```bash
stacktape logs myWorkload --stage prod --region eu-west-1 --container nginx
```

The `--container` flag is used when resolving the log group for the resource. For single-container resources ([web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service)), the log group is resolved automatically and `--container` is not needed.

### Raw JSON output

For log events fetched without `--query`, use `--raw` to get structured JSON output:

```bash
stacktape logs myApi --stage prod --region eu-west-1 --raw
```

This outputs a JSON object containing the log group name and an array of events, each with `timestamp`, `message`, and `logStream` fields. Raw output is useful for piping into `jq`, storing for later analysis, or consuming in scripts.

The `logGroup` value is the resolved CloudWatch Logs log group name for your Stacktape resource.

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


> **Info:** When the CLI runs in agent mode (used by AI coding assistants via the [MCP server](/using-with-ai/mcp-server-setup)), it automatically outputs structured JSON regardless of the `--raw` flag.


## CLI vs Console comparison

Both surfaces access the same underlying CloudWatch Logs data. Choose based on your workflow:


## Feature Comparison

| Feature | CLI (logs) | Console |
| --- | --- | --- |
| Historical log search | yes | yes |
| Live tail (Standard log groups) | Default in terminal (--follow) | Paginated viewer |
| Filter patterns | yes | yes |
| CloudWatch Logs Insights queries | yes | Filter patterns only |
| Structured JSON output | yes | no |
| Time range controls | Relative shorthand + absolute | 14 presets + date-time range picker |
| Formatted output | Timestamps + level-based coloring | Expandable log lines with timestamps |
| Scriptable / CI-friendly | yes | no |


Both surfaces read one log group at a time: [`stacktape logs`](/cli/logs) targets one resource per invocation, and the Console viewer shows one selected resource at a time.

## Structured logging

Writing logs as structured JSON makes them easier to filter and query. Both the CLI's `--filter` flag and Logs Insights queries can match on individual JSON fields, which is not possible with plain-text logs.

A minimal structured log entry looks like:

```json
{ "level": "error", "message": "Payment failed", "userId": "u-123", "statusCode": 502 }
```

Filter to errors for a specific user:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --filter '{ $.userId = "u-123" && $.level = "error" }'
```

Aggregate error counts by status code over the last 6 hours:

```bash
stacktape logs myApi --stage prod --region eu-west-1 \
  --since 6h \
  --query "filter level = 'error' | stats count(*) by statusCode"
```

Winston, Pino, Python's `structlog`, and Go's `slog` all support JSON output. If you are starting a new service, use JSON logs from day one so you can filter by fields like `userId` or `statusCode` when debugging production.

## Log forwarding

To ship logs to Datadog, Highlight.io, or a custom HTTPS endpoint, see [log forwarding](/observability/log-forwarding).

## FAQ

### How much does CloudWatch Logs cost?

AWS CloudWatch Logs bills your AWS account for ingestion, storage, and Logs Insights data scanned, with rates varying by region. See the [AWS CloudWatch pricing page](https://aws.amazon.com/cloudwatch/pricing/) and [Managing Costs](/managing-costs/overview).

### Can I search logs across multiple resources at once?

No. [`stacktape logs`](/cli/logs) targets one resource per invocation, and the Console viewer opens one log group at a time. Run separate `stacktape logs` commands for each resource, or use [log forwarding](/observability/log-forwarding) to send logs to a central platform.

### What is the difference between filter patterns and Logs Insights queries?

Filter patterns match text or JSON fields at fetch time and return matching lines. CloudWatch Logs Insights is a query language supporting aggregations (`stats count(*)`), grouping (`by bin(1h)`), sorting, and field extraction. The CLI supports both (`--filter` and `--query`); the Console supports CloudWatch filter patterns on Standard log groups (and literal **Message contains** on Infrequent Access groups).

### When should I use CloudWatch Logs vs an external logging service?

You can read logs in CloudWatch without paying for log forwarding. Add an external service via [log forwarding](/observability/log-forwarding) when you need cross-service correlation, log-pattern alerting, or one dashboard covering AWS and non-AWS systems.

### How do I set up alerts based on log patterns?

Stacktape [alarms](/observability/alarms) watch CloudWatch metrics, not log patterns. To alert on log patterns, create an AWS CloudWatch metric filter to publish a custom metric from matching log lines and attach an alarm to it. For alert delivery, see [alert channels](/observability/alert-channels) and [notifications](/observability/notifications).
