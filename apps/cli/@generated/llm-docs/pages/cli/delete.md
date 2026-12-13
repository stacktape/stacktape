# delete

`stacktape delete` permanently removes a deployed stack. Back up any data you need first. Stacktape empties deployment artifacts and deletes the CloudFormation stack. For new stacks, it also removes the deployment bucket and ECR repository it created outside the stack. For older stacks, CloudFormation removes them with the stack.

## Usage

```bash
stacktape delete --stage production --region eu-west-1
```

Only `--region` is required, though you should pass `--stage`, `--project`, or `--config` when needed to identify the exact stack. The command holds the stack lock so it cannot overlap a deploy or rollback; if another delete of the same stack is already running, it waits until the stack is gone. It also refuses while a [database resize](/cli/database-resize) is unfinished.

AWS can finish removing resources that cost nothing in the background. Network interfaces for Lambda functions in a VPC can take up to 20 minutes. The next deploy waits for cleanup. Stacktape lists shared resources it kept and prints commands to check and delete any Lambda@Edge functions it couldn't confirm were gone.

## Important flags

- **`--yes`:** skips the confirmation prompt. Required in CI/CD, `--agent`, and any non-interactive environment (without it, the command exits with `CONFIRMATION_REQUIRED` and deletes nothing).
- **`--config`:** path to the Stacktape config that defines your [lifecycle hooks](/configuration/hooks-and-scripts). Omit it to use the config in the working directory.


## CLI Options: `stacktape delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Lifecycle hooks

When Stacktape loads a config, it runs eligible `beforeDelete` hooks before deleting artifacts and the CloudFormation stack. Use them to export data or notify other systems. Hooks marked `skipOnCI` or `skipOnLocal` are skipped in those environments. Without a loaded config, no hooks run.

## Termination protection

Deletion fails before removing anything if the CloudFormation stack has `EnableTerminationProtection` enabled. Set `deploymentConfig.terminationProtection` to `false`, [deploy](/cli/deploy) the change, then run `delete` again.

## Deletion protection

Deletion also stops, before anything is deleted, when a resource of the stack has deletion protection on, such as a [relational database](/resources/databases/relational-database) or [Aurora DSQL database](/resources/databases/dsql) with `deletionProtection: true`. The error names the protected resources. For an RDS database or Aurora cluster, it prints the AWS command that turns the protection off; run it, then run the delete command again. This also works when an earlier delete failed with `DELETE_FAILED` and the stack can no longer be deployed. For other resources, deploy with `deletionProtection: false` first. To keep previews and other non-production stages deletable, set `deletionProtection: production` on the database: it protects production stages only.

## Examples

Delete a staging stack:

```bash
stacktape delete --stage staging --region eu-west-1
```

Delete without prompting (for CI/CD pipelines):

```bash
stacktape delete --stage staging --region eu-west-1 --yes
```

Delete with an explicit config file (running `beforeDelete` hooks):

```bash
stacktape delete --stage production --region eu-west-1 --config ./stacktape.ts
```

Delete using a local AWS profile (when signed in to the Console, that account must be connected to your organization):

```bash
stacktape delete --stage dev-john --region us-east-1 --profile my-aws-profile
```

Enable debug logging:

```bash
stacktape delete --stage staging --region eu-west-1 --debug
```

## Related commands

- [`deploy`](/cli/deploy): create or update a stack.
- [`rollback`](/cli/rollback): revert to a previous deployment version instead of deleting.
- [`stack list`](/cli/info-stacks): list deployed stacks in a region.

## FAQ

### What happens to my data when I delete a stack?

`delete` empties deployment artifacts and deletes the CloudFormation stack, removing its databases, buckets, and other managed resources according to CloudFormation's deletion policy. Export or back up any data you need first.

### Can I delete a stack without a configuration file?

Yes. Identify the stack with `--project`, `--stage`, and `--region` directly. Without a loaded config file, `beforeDelete` [lifecycle hooks](/configuration/hooks-and-scripts) do not run.

### How do I delete a stack in a CI/CD pipeline?

Pass `--yes`, for example `stacktape delete --stage staging --region eu-west-1 --yes`. Without `--yes`, any non-interactive run (CI, `--agent`, or machine-readable output) fails with `CONFIRMATION_REQUIRED` and deletes nothing. `--agent` switches output to JSONL; it does not confirm deletion.

### How do I delete a stack with termination protection?

Set `deploymentConfig.terminationProtection` to `false` and [deploy](/cli/deploy) the change before running `stacktape delete` again.

### What is the difference between delete and rollback?

[`rollback`](/cli/rollback) deploys an earlier release of the stack. `delete` removes the stack and can permanently delete its data.
