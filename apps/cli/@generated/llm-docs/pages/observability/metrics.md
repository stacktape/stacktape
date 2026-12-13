# Metrics

View AWS CloudWatch metrics in the Stacktape Console or with [`stacktape metrics`](/cli/metrics). Neither requires an SDK or agent in your application. The CLI queries Lambda, ECS, RDS, and HTTP API Gateway metrics.

## Console metrics dashboard

The Console's metrics view renders charts for Lambda, ECS (container workloads), RDS (relational databases), API Gateway, DynamoDB, S3, Cognito (user auth pools), Redis, and CloudFront when the stage has metric entries for those resources.

### Time range presets

Use the toolbar presets to change the time window (default: **7d**). Switching presets recalculates each chart's start time, end time, and aggregation period.

### Filtering by resource

When you view metrics for a single resource, the Console filters the stage’s charts by resource name.

## CLI: stacktape metrics

[`stacktape metrics`](/cli/metrics) fetches one CloudWatch metric for a deployed resource and renders a sparkline chart in your terminal.

### Basic usage

Pass the resource name from your Stacktape config and the CloudWatch metric name (as positional arguments or via `--resource-name` and `--metric`), along with `--stage` and `--region`:

```bash
stacktape metrics api Invocations --stage prod --region eu-west-1
```

If the metric name is invalid for that resource type, the error lists the supported metrics. For a composite web resource with a server function (such as `nextjs-web`), pass the parent name to chart that function or name a nested function directly (for example `web.serverFunction`).

### Supported resource types

The CLI looks up the deployed resource type to choose the available metrics. It supports seven resource types across four AWS metric categories.

| Resource type | Deployed `resourceType` | Available metrics |
|---|---|---|
| [Lambda function](/resources/compute/lambda-function) | `function` | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| Container services ([web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service), [multi-container](/resources/compute/multi-container-workload)) | `web-service`, `private-service`, `worker-service`, `multi-container-workload` | `CPUUtilization`, `MemoryUtilization` |
| [Relational database](/resources/databases/relational-database) | `relational-database` | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `http-api-gateway` | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency` |

For DynamoDB, S3, CloudFront, Cognito, and Redis metrics, use the Console dashboard.

### Time range

By default, the CLI fetches the last 1 hour of data. Use `--since` to set the start of the time window and `--until` to set the end.

`--since` accepts either a relative duration or an absolute ISO 8601 timestamp. Relative durations use a number followed by a unit: `s` (seconds), `m` (minutes), `h` (hours), or `d` (days).

Fetch the last 30 minutes of CPU data for an ECS workload:

```bash
stacktape metrics backend CPUUtilization --stage prod --region eu-west-1 --since 30m
```

Fetch metrics from a specific absolute time window:

```bash
stacktape metrics api Errors --stage prod --region eu-west-1 --since "2025-05-16T08:00:00Z" --until "2025-05-16T12:00:00Z"
```

`--until` takes an absolute timestamp and defaults to now. A relative `--since` counts back from that time.

### Aggregation and statistics

The `--period` flag sets the aggregation window in seconds (default: `300`, or 5 minutes). Smaller periods return more datapoints only if CloudWatch retains them at that granularity.

The `--stat` flag sets the CloudWatch statistic (default: `Average`). The CLI passes the statistic to CloudWatch. Use `Sum` for counts (`Invocations`, `Errors`, `Throttles`), `Average` or `Maximum` for utilization and latency, and `p99` for tail latency when the metric supports percentiles. `Minimum` is also available.

Fetch maximum Lambda duration with 60-second granularity over the last hour:

```bash
stacktape metrics api Duration --stage prod --region eu-west-1 --stat Maximum --period 60 --since 1h
```

### Output formats

Outside agent mode, the command renders a terminal chart. With `--agent`, it outputs JSON with `resource`, `metric`, `period`, `stat`, `unit` (from the CloudWatch result label), and timestamped `datapoints`.

## Console vs CLI

Use the Console for stage-wide monitoring across all nine service categories, and the CLI for targeted or scripted queries on one metric at a time:


## Feature Comparison

| Feature | Console dashboard | CLI metrics |
| --- | --- | --- |
| Interaction | Visual charts | Terminal sparkline or JSON |
| Scope | All supported metric categories at once | One resource, one metric per invocation |
| Metric categories | 9 (Lambda, ECS, RDS, API Gateway, DynamoDB, S3, CloudFront, Cognito, Redis) | 4 (Lambda, ECS, RDS, HTTP API Gateway) |
| Time range | Presets (default: 7d) | Relative or absolute start, absolute end |
| Custom statistic | no | CloudWatch statistic (default: Average) |
| Scriptable output | no | JSON in agent mode |
| Best for | Daily monitoring, team visibility | Debugging, CI scripts, quick checks |


## Understanding key metrics

### Lambda function metrics

[Lambda functions](/resources/compute/lambda-function) expose `Invocations`, `Errors`, `Duration` (in milliseconds), `Throttles` (invocations rejected by concurrency limits), and `ConcurrentExecutions` (instances running at the same time). If `Duration` rises, check for slower downstream calls or a recent code change. If throttles increase, check execution time and concurrency limits.

Check for throttled invocations over the last 24 hours:

```bash
stacktape metrics api Throttles --stage prod --region eu-west-1 --stat Sum --since 24h
```

### Container workload metrics

ECS container services (`web-service`, `private-service`, `worker-service`, and `multi-container-workload`) expose `CPUUtilization` and `MemoryUtilization` as percentages of allocated resources. Sustained CPU above 80% can indicate a need for more CPU or more tasks. If memory usage approaches the container limit, check [logs](/observability/logs) for out-of-memory errors and restarts.

### Database metrics

[Relational databases](/resources/databases/relational-database) expose `CPUUtilization`, `DatabaseConnections` (spikes often point to a connection leak), `FreeStorageSpace` (in bytes; hitting zero halts writes), and `ReadLatency` / `WriteLatency` (in seconds). If read or write latency stays high, check query patterns and instance capacity.

### API Gateway metrics

[HTTP API Gateway](/resources/networking/http-api-gateway) exposes `Count` (total requests), `4xx` (client errors), `5xx` (server errors), `Latency` (end-to-end time including gateway overhead), and `IntegrationLatency` (time spent calling the backend). If `Latency` is much higher than `IntegrationLatency`, check gateway settings and authorizers. If both rise together, investigate the backend.

## Using metrics with alarms

To alert automatically when a metric crosses a threshold (for example, Lambda error rate or database CPU), define [alarms](/observability/alarms) on the resource and connect [alert channels](/observability/alert-channels).

For cost monitoring, see [Managing Costs](/managing-costs/overview).

## FAQ

### How much do CloudWatch metrics cost?

AWS CloudWatch includes standard service metrics at no extra charge for most services. Detailed monitoring and custom metrics incur per-metric charges. See [Managing Costs](/managing-costs/overview).

### Why does the Console support more resource types than the CLI?

The Console renders charts for nine AWS service categories (Lambda, ECS, RDS, API Gateway, DynamoDB, S3, CloudFront, Cognito, and Redis). [`stacktape metrics`](/cli/metrics) queries Lambda, ECS, RDS, and HTTP API Gateway.

### What is the difference between Latency and IntegrationLatency for API Gateway?

`Latency` is total time from when API Gateway receives a request until it returns the response. `IntegrationLatency` is only the time spent waiting on the backend (Lambda or container). The gap between them is gateway overhead (routing, authorization, mapping).

### How far back can I view metrics?

AWS CloudWatch retains 1-minute datapoints for 15 days, 5-minute datapoints for 63 days, and 1-hour datapoints for 455 days (about 15 months). The Console uses presets (default `7d`). The CLI accepts a relative start (such as `--since 60d`) or ISO 8601 timestamps. For data older than 63 days, use `--period 3600` to match [CloudWatch retention](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_GetMetricData.html).

### Can I create custom application metrics?

[`stacktape metrics`](/cli/metrics) queries only the built-in AWS service metrics listed above. To publish custom application metrics, call CloudWatch `PutMetricData` from the AWS SDK in your application code.

### When should I use metrics vs logs for debugging?

Metrics show *what* changed (error counts, latency, memory) and *when*. [Logs](/observability/logs) show *why* (stack traces, failing requests, slow queries). Use metrics to pinpoint the affected resource and time window, then run [`stacktape logs`](/cli/logs) for that window.
