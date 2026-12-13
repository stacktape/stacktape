# alarm list

`stacktape alarm list` shows the current state of CloudWatch alarms belonging to a deployed stack: which alarms are firing, which are healthy, and when each last changed state.

## Usage

```bash
stacktape alarm list --stage prod --region eu-west-1
```

The table shows the Stacktape resource (or the alarm name if there’s no match), state, metric, threshold, comparison operator and last state change. For firing alarms, the CLI also prints the reason when CloudWatch provides one.

## Filtering

### Filter by resource

Pass `--resource-name` with a resource key from your Stacktape config to show alarms for that resource only:

```bash
stacktape alarm list --stage prod --region eu-west-1 --resource-name myApi
```

### Filter by state

Pass `--state` with `OK`, `ALARM`, or `INSUFFICIENT_DATA`.

Show only firing alarms:

```bash
stacktape alarm list --stage prod --region eu-west-1 --state ALARM
```

Show only healthy alarms:

```bash
stacktape alarm list --stage prod --region eu-west-1 --state OK
```

Combine both filters to check one resource for firing alarms:

```bash
stacktape alarm list --stage prod --region eu-west-1 --resource-name myApi --state ALARM
```

## Agent mode

With `--agent`, the CLI writes JSON Lines. Parse the `message` field of the `info` log record as JSON to get the `alarms` array. Each entry includes `name`, `resource` (when matched), `state`, `metric`, `threshold`, `comparison`, `lastUpdated` and, for firing alarms, `reason` when available.

```bash
stacktape alarm list --stage prod --region eu-west-1 --agent
```

## Flags reference


## CLI Options: `stacktape alarm list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--resource-name` | no | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--state` | no | `string` | Alarm State Filter — Filter alarms by state: OK, ALARM, or INSUFFICIENT_DATA. | - |


## Related commands

- [`stacktape logs`](/cli/logs): fetch and search logs from a deployed resource.
- [`stacktape metrics`](/cli/metrics): fetch CloudWatch metrics for a deployed resource.
- [`stacktape error list`](/cli/errors-list): list detected runtime errors across deployed functions and containers.

## FAQ

### What alarms does this command show?

`alarm list` looks up names starting with the stack name and a dash, then keeps only `AWS::CloudWatch::Alarm` resources owned by that CloudFormation stack. Alarms from other stages (even those sharing a stack name prefix) and alarms created outside the stack are excluded. See [Alarms](/observability/alarms) for configuring alarm rules.

### What do the alarm states mean?

- `OK`: the metric is within its threshold.
- `ALARM`: the metric breached the threshold for the required number of evaluation periods.
- `INSUFFICIENT_DATA`: CloudWatch does not have enough data points to evaluate the alarm, common for newly created alarms or idle resources.

### How do I check from a script whether any alarms are firing?

Combine `--state ALARM` with [`--agent`](#agent-mode). An empty `alarms` array means no matching alarms are firing.

### How is this different from `stacktape metrics`?

[`metrics`](/cli/metrics) returns raw CloudWatch metric data points (such as Lambda invocations or RDS connections) to inspect trends. `alarm list` shows the evaluated state of your configured alarm rules.
