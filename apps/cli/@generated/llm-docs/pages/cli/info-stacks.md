# stack list

Lists non-deleted CloudFormation stacks in an AWS region and flags which ones Stacktape manages. Shows each stack's name, stage, status, timestamps, and monthly spend when AWS Budgets data is available.

To view your Stacktape-managed projects and stages across regions in the Console, open **Projects**.

## Usage

```bash
stacktape stack list --region eu-west-1
```

## API reference


## CLI Options: `stacktape stack list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## What it does

`stack list` excludes stacks in `DELETE_COMPLETE`. The terminal table lists Stacktape-managed stacks first, sorted alphabetically within each group, and includes:

- **Stack name** and stack ID
- **Status** (such as `CREATE_COMPLETE`, `UPDATE_COMPLETE`, `UPDATE_ROLLBACK_COMPLETE`)
- **Creation time** and **last update time**
- **Stacktape-managed flag** (`isStacktapeStack`, derived from the CloudFormation template description)
- **Actual and forecasted spend** (when AWS Budgets data is available)

## Important flags

`--region` is required. Use `--aws-account` to select a connected AWS account when your organization has more than one (or `--profile` when running [without a Stacktape account](/without-an-account/overview)).

`--stage` and `--project` are accepted by the parser but ignored: the command always lists every non-deleted stack in the selected region and account.

With `--agent`, read the stack array from `data.result` in the final NDJSON `result` record (in CloudFormation's order).

## Examples

List all stacks in `us-east-1`:

```bash
stacktape stack list --region us-east-1
```

List stacks in a specific connected AWS account:

```bash
stacktape stack list --region eu-west-1 --aws-account my-production-account
```

Get JSON output for scripts or coding agents:

```bash
stacktape stack list --region eu-west-1 --agent
```

## Related commands

- [`status`](/cli/info-stack): inspect outputs and resources of one deployed stack.
- [`stack history`](/cli/info-operations): view recent deployment operations and their status.
- [`delete`](/cli/delete): delete a deployed stack from AWS.
