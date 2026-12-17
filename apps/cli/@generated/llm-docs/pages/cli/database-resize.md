# database resize

`stacktape database resize` resizes a deployed relational database to the `instanceSize` in your config with a pause of seconds instead of minutes, without deploying anything else. It also resumes a resize left unfinished by a deploy or earlier run. See [Changing the instance size](/resources/databases/relational-database#changing-the-instance-size) for measured pauses and behavior details.

## Usage

```bash
stacktape database resize [<database>] --stage <stage> --region <region>
stacktape database resize [<database>] --stage <stage> --region <region> --status
stacktape database resize [<database>] --stage <stage> --region <region> --finish
```

Omit `<database>` to check every relational database in the config. When the deployed size differs from your config:

- **Aurora:** adds a temporary instance to serve writes while the original resizes (two write pauses of a few seconds).
- **RDS (PostgreSQL, MySQL, MariaDB):** builds a copy on the new size and switches over with one pause of a few seconds, keeping the previous instance for 24 hours.

If a short-pause resize isn't possible, the command explains why without making changes. Use `stacktape deploy --database-resize plain` for a standard ~2-minute resize instead. Because `database resize` reads sizes directly from your config, configs with database [overrides](/configuration/overrides-and-escape-hatches) or a final transform must resize via `deploy`.

The command acquires the stack lock (never overlapping a deploy) and asks for confirmation on production or unknown stages (`--yes` skips confirmation and is required there with `--agent`). After resizing, the CloudFormation template still references the old size until the next `stacktape deploy` records the new one without touching the database.

## Stopping and continuing

You can stop the command anytime and re-run it: it reads current state from AWS and resumes from where it stopped (with fresh switchover retries). To cancel an unfinished resize, revert `instanceSize` in your config and run `database resize` again.

## `--status`

Prints any resize in progress and when a kept previous RDS instance expires, without changing anything.

## `--finish`

- Resumes an interrupted resize toward its original target size without reading your config (or clears the resize record if the database no longer exists in AWS).
- Deletes the kept previous RDS instance and the CloudWatch log groups created for it and its resize copy (asking first if fewer than 24 hours have passed). Without `--finish`, the old instance bills until the first deploy after 24 hours deletes it.
- Automated backups of the deleted instance stay for `automatedBackupRetentionDays` (unless you delete the whole stage).

## Permissions

With your connected Stacktape AWS account, nothing extra needs to be configured. If you run with restricted local AWS credentials, add these actions beyond normal deploy permissions:

- **Aurora:** `rds:CreateDBInstance`, `rds:ModifyDBInstance`, `rds:ModifyDBCluster`, `rds:FailoverDBCluster`, `rds:DeleteDBInstance`, `rds:AddTagsToResource`.
- **RDS:** `rds:CreateBlueGreenDeployment`, `rds:CreateDBInstanceReadReplica`, `rds:SwitchoverBlueGreenDeployment`, `rds:PromoteReadReplica`, `rds:DeleteBlueGreenDeployment`, `rds:ModifyDBInstance`, `rds:DeleteDBInstance`, `rds:AddTagsToResource`, plus `logs:DescribeLogGroups` and `logs:DeleteLogGroup` (without those two, old log groups remain and the command says so).
- **Both:** `rds:Describe*` (including `rds:DescribeDBProxies` and `rds:DescribeDBProxyTargets`) and `cloudwatch:GetMetricData`.

If an action is denied, the command stops before creating anything and names the missing action.

## Flags reference


## CLI Options: `stacktape database resize`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `--finish` | no | `boolean` | Finish — Finishes a resize that stopped before its end, to the sizes it was started for (or removes its record when the database no longer exists in AWS), and deletes the instance a database ran on before its resize, which is kept after an RDS resize. Its automated backups stay. Before 24 hours have passed since the resize, the command asks first. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--resource-name (positional 1)` | no | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--status` | no | `boolean` | Status — Shows which resize is in progress and which previous instance is kept until when. Changes nothing. | - |


## Examples

```bash
stacktape database resize mainDatabase --stage production --region eu-west-1
stacktape database resize --stage production --region eu-west-1 --status
stacktape database resize mainDatabase --stage production --region eu-west-1 --finish --yes
```

## Related commands

- [`deploy`](/cli/deploy): resizes the same way with `--database-resize short-pause`.
- [Relational database](/resources/databases/relational-database): resource configuration reference.
