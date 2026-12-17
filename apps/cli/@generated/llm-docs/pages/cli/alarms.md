# alarm list

To view and filter alarms in the Console, open **Alerting → Alarms**. Use `stacktape alarm list` to check the current state of a deployed stack's CloudWatch alarms from your terminal or scripts.

## Usage

```bash
stacktape alarm list --stage prod --region eu-west-1
```

Prints each alarm's Stacktape resource (or alarm name when unmatched), state, metric, threshold, comparison operator, and last state change, plus CloudWatch's state reason for firing alarms when available.

## Filtering

### Filter by resource

Show alarms for one resource from your Stacktape config:

```bash
stacktape alarm list --stage prod --region eu-west-1 --resource-name myApi
```

### Filter by state

Filter by `OK`, `ALARM`, or `INSUFFICIENT_DATA`:

```bash
stacktape alarm list --stage prod --region eu-west-1 --state ALARM
```

```bash
stacktape alarm list --stage prod --region eu-west-1 --state OK
```

Combine both filters to check one resource for firing alarms:

```bash
stacktape alarm list --stage prod --region eu-west-1 --resource-name myApi --state ALARM
```

## Agent mode

With `--agent`, the CLI outputs JSON Lines. Parse the `message` field of the `info` log record as JSON for the `alarms` array (`name`, `resource`, `state`, `metric`, `threshold`, `comparison`, `lastUpdated`, and `reason` for firing alarms):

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

Only `AWS::CloudWatch::Alarm` resources owned by that CloudFormation stack whose names start with `<stackName>-`. Alarms from other stages or created outside the stack are excluded. See [Alarms](/observability/alarms) for configuring alarm rules.

### What do the alarm states mean?

- `OK`: the metric is within its threshold.
- `ALARM`: the metric breached the threshold for the required evaluation periods.
- `INSUFFICIENT_DATA`: CloudWatch doesn't have enough data points yet (common on new alarms or idle resources).

### How is this different from `stacktape metrics`?

[`metrics`](/cli/metrics) returns raw CloudWatch metric data points to inspect trends, while `alarm list` shows the evaluated state of your configured alarm rules.
