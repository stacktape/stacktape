# Debug Commands Reference

For interactive browsing in the browser, use the Stacktape Console (**Observability → Logs**, **Observability → Metrics**, **Alerting → Alarms**, and each resource's **Logs**, **Metrics**, **Shell**, and **Invoke** tabs). This page is the CLI reference for inspecting deployed stacks from your terminal, scripts, or coding agents.


> **Warning:** `container exec`, `container shell`, and `bastion shell` run commands on live infrastructure and are not read-only. Use caution in production stages.


## Command overview

| Command | Purpose |
|---|---|
| [`logs`](/cli/logs) | Fetch or tail CloudWatch log events |
| [`metrics`](/cli/metrics) | Fetch CloudWatch metric data |
| [`alarm list`](/cli/alarms) | Inspect CloudWatch alarm states (`OK`, `ALARM`, `INSUFFICIENT_DATA`) |
| [`query sql`](/cli/query-sql) | Run read-only SQL (`SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`) against a relational database (supports `--bastion-resource`) |
| [`query dynamodb`](/cli/query-dynamodb) | Inspect DynamoDB tables (`scan`, `query`, `get`, `schema`, `sample`) |
| [`query redis`](/cli/query-redis) | Inspect Redis keys and server info (`keys`, `get`, `ttl`, `info`, `type`) |
| [`query opensearch`](/cli/query-opensearch) | Query deployed OpenSearch domains |
| [`aws call`](/cli/aws-call) | Run allowlisted read-only AWS SDK v3 calls using the stack's debug role |
| [`container exec`](/cli/container-exec) | Run a one-off command in a running container and return JSON ([guide](/local-development/debugging-containers)) |
| [`container shell`](/cli/container-session) | Open an interactive ECS Exec shell in a running container ([guide](/local-development/debugging-containers)) |
| [`bastion tunnel`](/cli/bastion-tunnel) | Forward a local port through a [bastion host](/resources/security/bastion-host) to reach VPC-only resources |
| [`bastion shell`](/cli/bastion-session) | Open an interactive SSM shell on a bastion EC2 instance |

Target a deployed stack with `--project`, `--stage`, and `--region` (falling back to your config and saved defaults where supported). Coding agents can invoke these commands through the [Stacktape MCP server](/using-with-ai/mcp-server-setup).

## Viewing logs

[`stacktape logs`](/cli/logs) fetches CloudWatch Logs for a resource (passed positionally or via `--resource-name`). For Standard log groups in a terminal, it prints recent events and follows new lines until `Ctrl+C`; pass `--follow=false` for a snapshot. Piped, redirected, CI, and agent runs take a snapshot unless you pass `--follow`.

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1
```

### Time range and filtering

`--since` accepts relative durations (`1h`, `30m`, `1d`, `5s`; default `1h`) or an ISO timestamp. `--until` sets the upper bound for snapshots and `--query` runs (and bounds only the initial batch when following).

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --since 30m
```

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --filter "ERROR"
```

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --filter '{ $.level = "error" }'
```

Infrequent Access log groups do not support `--filter` or live tail; use `--query` instead.

### CloudWatch Logs Insights (`--query`)

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --query "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 20"
```

```bash
stacktape logs api --project my-project --stage prod --region eu-west-1 --query "fields @timestamp, @message | sort @timestamp desc" --since "2025-01-15T10:00:00Z" --until "2025-01-15T11:00:00Z"
```

### Key flags

- `--raw`: prints a standard snapshot as a single JSON object (incompatible with `--follow`; ignored by `--query`).
- `--limit`: maximum events in a snapshot or initial follow batch (default `100`; for `--query`, put `limit` in the query).
- `--container`: selects a container in a multi-container workload.
- `--follow` / `--follow=false`: turns live tailing on or off explicitly.

### Agent mode output

In `--agent` mode, `logs` writes JSON Lines; parse a `log` record's `message` field as JSON. A standard snapshot returns:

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

## Viewing metrics

[`stacktape metrics`](/cli/metrics) fetches CloudWatch metrics for a resource and draws an ASCII chart in interactive mode (or JSON with `resource`, `metric`, `period`, `stat`, `unit`, and `datapoints` in `--agent` mode).

| Resource type | CloudWatch namespace | Available metrics |
|---|---|---|
| `function` (and nested functions of composite web resources) | `AWS/Lambda` | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| `web-service`, `private-service`, `worker-service`, `multi-container-workload` | `AWS/ECS` | `CPUUtilization`, `MemoryUtilization` |
| `relational-database` | `AWS/RDS` | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| `http-api-gateway` | `AWS/ApiGateway` | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency` |

Passing a composite web resource (such as an SSR frontend `web`) targets its server Lambda automatically, or target nested functions directly (`web.serverFunction`). For metrics outside this table, use [`stacktape aws call`](/cli/aws-call) with CloudWatch `GetMetricData` or `ListMetrics`.

```bash
stacktape metrics api Invocations --project my-project --stage prod --region eu-west-1
```

```bash
stacktape metrics mainDb CPUUtilization --project my-project --stage prod --region eu-west-1 --since 1d --period 3600
```

In a terminal, the result is a small chart with the smallest, largest and average value:

```text
$ stacktape metrics api Errors --stage production --region eu-west-1 --stat Sum
╭ Errors — api ───────────────────╮
│ Sum, 300s period, 12 datapoints │
│                                 │
│ ▁▁▁▁▂▁▁▂▅█▇█                    │
│ 1:00:00 PM 1:55:00 PM           │
│                                 │
│ Min 0  Max 15  Avg 4.75  Sum 57 │
╰─────────────────────────────────╯
```

Options: `--period` (seconds, default `300`), `--stat` (`Average`, `Sum`, `Minimum`, `Maximum`, `SampleCount`; default `Average`), `--since` (default `1h`), `--until` (default now).

## Credentials and config requirements

`logs` requires a local project config file even when you pass `--project`. `metrics` can run without a local config. Check each command's CLI reference page for its exact IAM permissions.

## FAQ

### Can I use debug commands with dev mode stacks?

Yes, for resources deployed in the AWS dev stack (such as Lambda functions): pass the dev stack's `--project`, `--stage`, and `--region`. Containers and databases running locally in Docker do not have CloudWatch logs or ECS tasks.

### How do I debug a VPC-only database?

Add a [bastion host](/resources/security/bastion-host) and use [`query sql`](/cli/query-sql) with `--bastion-resource` for quick queries or [`bastion tunnel`](/cli/bastion-tunnel) for a persistent local port. You can also connect from a running VPC container using [`container shell`](/cli/container-session) or [`container exec`](/cli/container-exec).

### What's the difference between container exec and container shell?

[`container exec`](/cli/container-exec) runs one command, returns JSON with `output` and the Session Manager plugin's `exitCode`, and exits (suited for scripts and agents). [`container shell`](/cli/container-session) opens an interactive terminal for manual debugging.

### How much do debug commands cost?

Stacktape adds no charge. Standard AWS charges apply to CloudWatch API calls, and CloudWatch Logs Insights queries (`--query`) are billed by AWS per GB of log data scanned.
