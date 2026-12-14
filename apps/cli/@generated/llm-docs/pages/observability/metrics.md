# Metrics

View AWS CloudWatch metrics in the Console or with [`stacktape metrics`](/cli/metrics) with no SDK or agent required in your application.

## Viewing metrics in the Console

Open **Observability -> Metrics** in the Console for a fleet-wide view across all deployed projects and stages:


- **Summary tiles:** Four clickable KPI tiles track **Requests**, **Errors**, **API latency**, and **Database CPU**. Clicking a tile narrows the table below to the resources contributing to it.
- **Time range:** Defaults to **Last 24 hours**. Switch between 12 relative presets (`5m` to `30d`) or pick a custom **From** / **To** window; CloudWatch aggregation periods adjust automatically to stay within retention limits.
- **Per-resource charts:** Click any resource row (or open a resource's **Metrics** tab) to see detailed CloudWatch charts. The Console renders charts for 15 AWS service categories: Lambda, ECS, RDS, API Gateway, ALB, DynamoDB, S3, Cognito, CloudFront, SQS, SNS, Step Functions, Redis, EventBridge, and SES (email sending is account-wide and visible to Owners and Admins).

## CLI: stacktape metrics

Use [`stacktape metrics`](/cli/metrics) for terminal sparklines, scripts, or agent workflows. Pass the resource name and CloudWatch metric name (or `--resource-name` and `--metric`), along with `--stage` and `--region`:

```bash
stacktape metrics api Invocations --stage prod --region eu-west-1
```

For composite web resources (such as `nextjs-web`), pass the parent name or the nested function name (for example `web.serverFunction`). Pass `--agent` to output JSON (`resource`, `metric`, `period`, `stat`, `unit`, and timestamped `datapoints`).

### Supported CLI resource types and metrics

The CLI queries seven deployed resource types across four AWS categories (use the Console for the other categories):

| Resource type | Deployed `resourceType` | Available metrics |
|---|---|---|
| [Lambda function](/resources/compute/lambda-function) | `function` | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| Container services ([web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service), [multi-container](/resources/compute/multi-container-workload)) | `web-service`, `private-service`, `worker-service`, `multi-container-workload` | `CPUUtilization`, `MemoryUtilization` |
| [Relational database](/resources/databases/relational-database) | `relational-database` | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `http-api-gateway` | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency` |

### Time range, period, and statistic flags

- `--since` / `--until`: Defaults to the last 1 hour until now. Accepts relative shorthand (`s`, `m`, `h`, `d`) or ISO 8601 timestamps.
- `--period`: Aggregation window in seconds (default `300`).
- `--stat`: CloudWatch statistic (default `Average`). Use `Sum` for counts (`Invocations`, `Errors`, `Throttles`), `Average` or `Maximum` for utilization/latency, `Minimum`, or `p99` where supported.

```bash
stacktape metrics backend CPUUtilization --stage prod --region eu-west-1 --since 30m
```

```bash
stacktape metrics api Errors --stage prod --region eu-west-1 --since "2025-05-16T08:00:00Z" --until "2025-05-16T12:00:00Z"
```

```bash
stacktape metrics api Duration --stage prod --region eu-west-1 --stat Maximum --period 60 --since 1h
```

```bash
stacktape metrics api Throttles --stage prod --region eu-west-1 --stat Sum --since 24h
```

## Console vs CLI


## Feature Comparison

| Feature | Console dashboard | CLI metrics |
| --- | --- | --- |
| Interaction | KPI tiles and detailed charts | Terminal sparkline or JSON |
| Scope | All visible resources or one resource | One resource, one metric per call |
| AWS service categories | 15 (Lambda, ECS, RDS, API GW, ALB, DynamoDB, S3, Cognito, CloudFront, SQS, SNS, Step Functions, Redis, EventBridge, SES) | 4 (Lambda, ECS, RDS, HTTP API Gateway) |
| Time range | 12 presets (default: Last 24 hours) + custom | Relative or ISO timestamps (default: 1h) |
| Custom statistic | no | Any CloudWatch stat (default: Average) |
| Scriptable output | no | JSON with --agent |


## What to watch on key resources

| Resource | Key signals | What a spike usually means |
|---|---|---|
| **Lambda** | `Duration`, `Throttles`, `Errors` | Slower downstream calls, concurrency limit reached, or a bad deploy |
| **Containers (ECS)** | `CPUUtilization`, `MemoryUtilization` | Sustained CPU above 80% needs more CPU or tasks; high memory risks OOM restarts |
| **Relational database** | `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency` / `WriteLatency` | Connection leaks, disk nearing full (0 bytes halts writes), or unindexed queries |
| **HTTP API Gateway** | `4xx`, `5xx`, `Latency` vs `IntegrationLatency` | Gap between `Latency` and `IntegrationLatency` is gateway/authorizer overhead; both rising together points to the backend |

To alert automatically on any metric threshold, attach [alarms](/observability/alarms) to your resources and connect [alert channels](/observability/alert-channels). For cost tracking, see [Managing Costs](/managing-costs/overview).

## FAQ

### How much do CloudWatch metrics cost?

Standard AWS service metrics are included at no extra charge for most services. Detailed monitoring and custom metrics incur per-metric charges; see [Managing Costs](/managing-costs/overview).

### What is the difference between Latency and IntegrationLatency for API Gateway?

`Latency` is the total time from receiving the request to returning the response. `IntegrationLatency` is only the time spent waiting on your backend (Lambda or container); the difference is gateway overhead such as routing and authorizers.

### How far back can I view metrics?

CloudWatch retains 1-minute datapoints for 15 days, 5-minute datapoints for 63 days, and 1-hour datapoints for 455 days (about 15 months). In the Console, aggregation periods widen automatically; in the CLI, pass `--period 3600` for data older than 63 days.

### Can I create custom application metrics?

[`stacktape metrics`](/cli/metrics) queries built-in AWS service metrics only. To publish custom application metrics, call CloudWatch `PutMetricData` from the AWS SDK in your application code.
