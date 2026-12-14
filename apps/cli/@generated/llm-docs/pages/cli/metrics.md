# metrics

Fetches CloudWatch metrics for a deployed resource and renders time-series data as a terminal chart. Without a local config file, pass `--project` to identify the project.

You can also inspect resource charts in the Console under **Observability → Metrics**.

## Usage

```bash
stacktape metrics myApi Invocations --stage prod --region eu-west-1
```

Calls CloudWatch `GetMetricData` with the chosen statistic and period. With `--agent`, the CLI writes the metric data as JSON text in the `message` of an NDJSON `log` record. The payload includes `resource`, `metric`, `period`, `stat`, `unit`, and `datapoints` with `timestamp` and `value`. The final `result` record has `data.result` set to `null`.

## Supported resource types and metrics

Each supported resource type exposes a fixed set of CloudWatch metrics. For a composite resource without its own metrics, the CLI looks for a nested Lambda function.

| Resource type | Metrics |
|---|---|
| Lambda function (`function`) | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| Web, private and worker services, multi-container workloads | `CPUUtilization`, `MemoryUtilization` |
| Relational database (`relational-database`) | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| HTTP API Gateway (`http-api-gateway`) | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency` |

A web framework resource (`nextjs-web`, `astro-web`, `nuxt-web`, `sveltekit-web`, `solidstart-web`, `tanstack-web` or `remix-web`) shows the Lambda metrics of its server function. Name a nested function as `<resource>.<function>`, for example `web.serverFunction` or, for `nextjs-web`, `web.imageFunction`. The name Stacktape uses in AWS, such as `webServerFunction`, works too.

```bash
stacktape metrics web Invocations --stage prod --region eu-west-1 --stat Sum
```

For a supported resource type, passing an invalid metric name returns an error with a remediation line such as `Available metrics: ...` listing the valid metric names. For an unsupported resource type, the error lists the supported resource-type keys instead.

## Important flags

- **`<resource-name>`** (required, first positional argument): the resource name from your Stacktape config. Looked up in the deployed stack to determine its type and CloudWatch dimension.
- **`<metric>`** (required, second positional argument): the CloudWatch metric name for that resource type (for example, `Invocations`, `CPUUtilization`, `DatabaseConnections`).
- **`--period`**: aggregation period in seconds. Defaults to `300` (5 minutes). Use shorter periods like `60` during active debugging, or `3600` for broader trends.
- **`--stat`**: statistic computed per period. Defaults to `Average`. Supports `Sum`, `Average`, `Maximum`, `Minimum`, and percentiles like `p99`. Use `Sum` for counts (`Invocations`, `Errors`), `Average` or `Maximum` for utilization, and `p99` for tail latency.
- **`--since`**: start of the time range. Accepts relative shorthand (`1h`, `30m`, `1d`, `30s`) counting back from `--until` (or now), or any string the JavaScript `Date` constructor parses (e.g. `2025-01-15T10:00:00Z`). Defaults to one hour before the end of the range.
- **`--until`**: end of the time range (defaults to now).

## Examples

Check the invocation count for a Lambda function over the last hour, aggregated in 5-minute windows.

```bash
stacktape metrics myApi Invocations --stage prod --region eu-west-1 --stat Sum
```

Check error count for the last 24 hours with 1-hour aggregation.

```bash
stacktape metrics myApi Errors --stage prod --region eu-west-1 --stat Sum --since 1d --period 3600
```

Check CPU utilization for a multi-container workload.

```bash
stacktape metrics myBackend CPUUtilization --stage prod --region eu-west-1 --stat Average
```

Check tail latency (p99) for an HTTP API Gateway over the last 30 minutes.

```bash
stacktape metrics myGateway Latency --stage prod --region eu-west-1 --stat p99 --since 30m
```

Check database connections on a relational database.

```bash
stacktape metrics mainDatabase DatabaseConnections --stage prod --region eu-west-1 --stat Maximum --since 6h
```

Get machine-readable output for use in scripts or AI agents.

```bash
stacktape metrics myApi Duration --stage prod --region eu-west-1 --agent
```

## Flags reference


## CLI Options: `stacktape metrics`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--metric (positional 2)` | yes | `string` | Metric Name — CloudWatch metric name (e.g., Invocations, Errors, CPUUtilization). | - |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--until` | no | `number \| string` | End Time — The query end time; accepts JavaScript `Date` inputs and defaults to now. Relative `--since` counts back from it. Metrics, logs and Logs Insights enforce it. When following logs, it bounds the initial backlog, and following then continues beyond it. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--period` | no | `number` | Metric Period — Aggregation period in seconds (default: 300). | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--since` | no | `number \| string` | Start Time — The query start time: a relative duration such as `30m`, an ISO timestamp or a supported numeric date value. Relative durations count back from `--until` (now by default). | - |
| `--stat` | no | `string` | Metric Statistic — Statistic to retrieve: Sum, Average, Maximum, Minimum, p99 (default: Average). | - |


## Related commands

- [`stacktape logs`](/cli/logs): fetch and filter log events from a deployed resource.
- [`stacktape alarm list`](/cli/alarms): view CloudWatch alarm states for stack resources.
- [`stacktape container exec`](/cli/container-exec): run a command inside a deployed container to inspect runtime state.

## FAQ

### Which `--stat` should I use for a given metric?

Use `--stat Sum` for counts (`Invocations`, `Errors`, `Throttles`), because the default `Average` distorts totals. Use `Average` or `Maximum` for utilization (`CPUUtilization`, `MemoryUtilization`), and `p99` for tail latency (`Duration`, `Latency`).

### Can I fetch metrics for resources in a private VPC?

Yes. `metrics` queries AWS CloudWatch directly without connecting to the resource, so no [bastion tunnel](/cli/bastion-tunnel) is needed.

### How do I see all available metrics for my resource?

Passing an unknown metric for a supported resource fails with `METRICS_METRIC_UNSUPPORTED` and lists valid metric names. Passing an unsupported resource fails with `METRICS_RESOURCE_TYPE_UNSUPPORTED` and lists supported resource types.
