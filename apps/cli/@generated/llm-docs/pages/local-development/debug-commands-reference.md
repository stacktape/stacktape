# Debug Commands Reference

Stacktape includes CLI commands for inspecting deployed stacks from your terminal. This page covers `logs` and `metrics` in detail and links to the dedicated CLI reference for each remaining debug command.

`container exec`, `container shell`, and `bastion shell` run commands on live infrastructure and are not read-only; use them carefully in production stages.

## Command overview

| Command | Purpose |
|---------|---------|
| [`logs`](/cli/logs) | Fetch or tail CloudWatch log events |
| [`metrics`](/cli/metrics) | Fetch CloudWatch metric data |
| [`alarm list`](/cli/alarms) | Inspect CloudWatch alarm states |
| [`query sql`](/cli/query-sql) | Run read-only SQL queries against a relational database |
| [`query dynamodb`](/cli/query-dynamodb) | Inspect DynamoDB tables (read-only) |
| [`query redis`](/cli/query-redis) | Inspect Redis keys and server info (read-only) |
| [`query opensearch`](/cli/query-opensearch) | Query OpenSearch domains |
| [`aws call`](/cli/aws-call) | Run reviewed read-only AWS SDK v3 calls using the stack's debug role |
| [`container exec`](/cli/container-exec) | Execute a one-off command in a running container |
| [`container shell`](/cli/container-session) | Open an interactive shell in a running container |
| [`bastion tunnel`](/cli/bastion-tunnel) | Forward a local port through a bastion host |
| [`bastion shell`](/cli/bastion-session) | Open an SSM shell on a bastion instance |

## Stack targeting

Debug commands target a deployed stack with `--project`, `--stage`, and `--region` (falling back to your config and saved defaults where supported). For `logs` and `metrics`, pass the resource name positionally or via `--resource-name`. `metrics` also takes the metric name as a second positional argument (or via `--metric`). See each command's CLI reference page (for example [`logs`](/cli/logs)) for its exact flags.

## Viewing logs

[`stacktape logs`](/cli/logs) fetches CloudWatch Logs for a deployed resource. For Standard log groups in an interactive terminal, it prints recent events and follows new lines until you press `Ctrl+C`; pass `--follow=false` for a one-shot snapshot. Piped, redirected, CI, and agent runs return a snapshot unless you pass `--follow`.

### Basic usage

Fetch the last hour of logs for a resource:

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1
```

### Time range

Use `--since` with relative notation (`1h`, `30m`, `1d`, `5s`) or an ISO timestamp. The default lookback is 1 hour.

Fetch the last 30 minutes:

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --since 30m
```

`--until` sets the upper time bound for both one-shot log reads and `--query` Logs Insights queries, and anchors a relative `--since`. When following, it only bounds the initial batch.

### Filtering

Use `--filter` to pass a CloudWatch Logs filter pattern.

Filter for lines containing "ERROR":

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --filter "ERROR"
```

Filter JSON structured logs by a field:

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --filter '{ $.level = "error" }'
```

Infrequent Access log groups do not support `--filter` or live tail; `logs` falls back to a Logs Insights snapshot and rejects `--filter` with a hint to use `--query`.

### CloudWatch Logs Insights queries

Use `--query` to run a CloudWatch Logs Insights query against the resource's log group, with aggregations, sorting, field extraction, and explicit bounds via `--since` and `--until`.

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --query "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 20"
```

Fetch Logs Insights results between two absolute timestamps:

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --query "fields @timestamp, @message | sort @timestamp desc" --since "2025-01-15T10:00:00Z" --until "2025-01-15T11:00:00Z"
```

### Output format

- `--raw`: prints a standard snapshot as JSON. It can't be combined with `--follow` and has no effect on `--query`.
- `--limit`: maximum events in a snapshot or the initial batch when following (default `100`). For `--query`, put the limit in the query.
- `--container`: selects a specific container for multi-container workloads
- `--follow` / `--follow=false`: turns live tailing on or off explicitly

### Agent mode

In agent mode, `logs` writes JSON Lines. Parse the `message` field of a `log` record as JSON to read the payload. A standard snapshot looks like this.

```json
{
  "logGroup": "/aws/lambda/myStack-api",
  "events": [
    {
      "timestamp": "2025-01-15T10:30:00.000Z",
      "message": "Processing request",
      "logStream": "2025/01/15/[$LATEST]abc123"
    }
  ]
}
```

Logs Insights queries (`--query`) return `{ logGroup, query, results }`.

Coding agents can call these debug commands through the [Stacktape MCP server](/using-with-ai/mcp-server-setup).

## Viewing metrics

[`stacktape metrics`](/cli/metrics) fetches CloudWatch metric data for a deployed resource and draws a chart in your terminal (or returns JSON in agent mode).

### Supported resource types and metrics

| Resource type | CloudWatch namespace | Available metrics |
|--------------|---------------------|-------------------|
| `function` (and nested functions of composite web resources) | `AWS/Lambda` | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| `web-service`, `private-service`, `worker-service`, `multi-container-workload` | `AWS/ECS` | `CPUUtilization`, `MemoryUtilization` |
| `relational-database` | `AWS/RDS` | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| `http-api-gateway` | `AWS/ApiGateway` | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency` |

Naming a composite web resource (such as an SSR frontend `web`) charts its server Lambda function automatically; you can also target nested functions directly (for example, `web.serverFunction`). For unsupported resource types, the command returns an error listing the supported types.

### Basic usage

View Lambda invocations over the last hour:

```bash
stacktape metrics api Invocations --project my-project --stage prod --region eu-west-1
```

### Customizing the query

- `--period`: aggregation interval in seconds (default: `300`, 5 minutes)
- `--stat`: CloudWatch statistic (default: `Average`; also `Sum`, `Minimum`, `Maximum`, `SampleCount`)
- `--since`: relative time (`1h`, `6h`, `1d`) or ISO timestamp (default: 1 hour ago)
- `--until`: end of the time window (default: now)

View database CPU over the last 24 hours with 1-hour granularity:

```bash
stacktape metrics mainDb CPUUtilization --project my-project --stage prod --region eu-west-1 --since 1d --period 3600
```

### Terminal output

In interactive mode, `metrics` renders an ASCII chart of the datapoints. In agent mode, a `log` record's `message` contains JSON with `resource`, `metric`, `period`, `stat`, `unit`, and `datapoints`.

## Viewing alarms

[`stacktape alarm list`](/cli/alarms) lists CloudWatch alarm states (`OK`, `ALARM`, `INSUFFICIENT_DATA`) for a deployed stack. See the [CLI reference](/cli/alarms) for filtering flags.

## Querying SQL databases

[`stacktape query sql`](/cli/query-sql) runs read-only SQL queries (`SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`) against a deployed [relational database](/resources/databases/relational-database), with optional `--bastion-resource` tunneling for VPC-only databases. See the [CLI reference](/cli/query-sql).

## Querying DynamoDB

[`stacktape query dynamodb`](/cli/query-dynamodb) runs read-only operations (`scan`, `query`, `get`, `schema`, `sample`) against a [DynamoDB table](/resources/databases/dynamodb). See the [CLI reference](/cli/query-dynamodb).

## Querying Redis

[`stacktape query redis`](/cli/query-redis) runs read-only operations (`keys`, `get`, `ttl`, `info`, `type`) against a deployed [Redis cache](/resources/databases/redis). See the [CLI reference](/cli/query-redis).

## Querying OpenSearch

[`stacktape query opensearch`](/cli/query-opensearch) queries a deployed [OpenSearch domain](/resources/databases/opensearch). See the [CLI reference](/cli/query-opensearch).

## Running AWS SDK commands

[`stacktape aws call`](/cli/aws-call) executes reviewed read-only AWS SDK v3 operations against your stack using the stack's read-only debug role, for resources without a dedicated debug command. See the [CLI reference](/cli/aws-call) for the allowlist and restrictions.

## Executing commands in containers

[`stacktape container exec`](/cli/container-exec) runs a single command inside a running container and returns its output as JSON. See [Debugging Containers](/local-development/debugging-containers) and the [CLI reference](/cli/container-exec).


> **Warning:** `container exec` and `container shell` run arbitrary commands inside live containers. They are not read-only; use caution in production stages.


## Interactive container shell

[`stacktape container shell`](/cli/container-session) opens an interactive shell inside a running container over ECS Exec. See [Debugging Containers](/local-development/debugging-containers) and the [CLI reference](/cli/container-session).

## Bastion tunneling

[`stacktape bastion tunnel`](/cli/bastion-tunnel) forwards a local port through a [bastion host](/resources/security/bastion-host) to reach VPC-only resources. See the [CLI reference](/cli/bastion-tunnel).

## Bastion shell session

[`stacktape bastion shell`](/cli/bastion-session) opens an interactive SSM shell on a [bastion host](/resources/security/bastion-host) EC2 instance. See the [CLI reference](/cli/bastion-session).

## Credentials and permissions

Both commands use your AWS credentials to read CloudWatch. `logs` requires a local project config even when you pass `--project`. `metrics` can run without one. See each command's CLI reference for IAM requirements.

## FAQ

### How do I view real-time logs as they arrive?

For Standard log groups, `stacktape logs` in a terminal shows recent events and follows new lines by default. Use `--follow=false` for a snapshot. Piped, redirected, and agent runs take snapshots unless `--follow` is requested. For active local development, see [dev mode](/local-development/dev-mode-overview).

### Can I use debug commands with dev mode stacks?

Yes, for resources deployed in the dev stack (such as Lambda functions): pass the dev stack's `--project`, `--stage`, and `--region`. Resources running locally in Docker (local containers and emulated databases) do not have AWS CloudWatch logs or ECS tasks.

### How do I debug a VPC-only database without a bastion?

Add a [bastion host](/resources/security/bastion-host) to the stack and use [`query sql`](/cli/query-sql) with `--bastion-resource` for quick queries or [`bastion tunnel`](/cli/bastion-tunnel) for a persistent local port. If you already have a running container in the VPC with database tools installed, you can also connect through [`container shell`](/cli/container-session) or [`container exec`](/cli/container-exec).

### What's the difference between container exec and container shell?

[`container exec`](/cli/container-exec) runs one command, prints JSON with `output` and the Session Manager plugin's `exitCode`, and exits, which fits scripts and coding agents. [`container shell`](/cli/container-session) opens an interactive terminal session for exploratory debugging.

### How do I know which metrics are available for my resource?

Check the metrics table above. Passing an unsupported metric name returns an error listing the valid metrics for that resource type. For metrics outside that list, run [`stacktape aws call`](/cli/aws-call) with CloudWatch `GetMetricData` or `ListMetrics`.

### How much do debug commands cost?

Stacktape adds no charge. Standard AWS charges apply to the underlying CloudWatch API calls, and CloudWatch Logs Insights queries (`--query`) are billed by AWS based on the volume of log data scanned.

### Can I pipe debug command output to other tools?

Pass `--raw` to `stacktape logs` for a single JSON object you can pipe into `jq` or redirect to a file. Piped `logs` without `--raw` outputs plain lines and takes a snapshot unless `--follow` is set. With `--agent`, both commands wrap their JSON payloads in JSON Lines records.
