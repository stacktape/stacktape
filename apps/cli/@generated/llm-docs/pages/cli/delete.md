# delete

To delete a stage in the Console, open its **Settings** tab and click **Delete stage** (shown when the project is linked to a Git repository). Use `stacktape delete` to permanently remove a deployed stack from your terminal or CI/CD.

Back up any data you need first. Stacktape empties deployment artifacts, deletes the CloudFormation stack, and removes the external deployment bucket and ECR repository created for new stacks (on older stacks, CloudFormation removes them with the stack).

## Usage

```bash
stacktape delete --stage production --region eu-west-1
```

Only `--region` is required; pass `--stage`, `--project`, or `--config` when needed to identify the stack. The command acquires the stack lock so it never overlaps a deploy or rollback (if another delete is already running, it waits until the stack is gone) and refuses while a [database resize](/cli/database-resize) is unfinished.

AWS finishes removing some zero-cost resources in the background. Lambda VPC network interfaces can take up to 20 minutes, and a subsequent deploy waits for cleanup. Stacktape lists any kept shared resources and prints cleanup commands for any Lambda@Edge functions it couldn't confirm were deleted.

## Important flags

- **`--yes`:** skips confirmation. Required in CI/CD, `--agent`, and any non-interactive run (without it, the command fails with `CONFIRMATION_REQUIRED` and deletes nothing).
- **`--config`:** path to the Stacktape config defining [lifecycle hooks](/configuration/hooks-and-scripts) (defaults to the config in the current directory).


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

When a config file is loaded, Stacktape runs eligible `beforeDelete` hooks before deleting artifacts and the CloudFormation stack (skipping hooks marked `skipOnCI` or `skipOnLocal` in those environments). Without a config file, no hooks run.

## Termination protection

Deletion stops before removing anything if CloudFormation stack termination protection is enabled. Set `deploymentConfig.terminationProtection: false`, [`deploy`](/cli/deploy) the change, and run `delete` again.

## Deletion protection

Deletion also stops before removing anything if a resource has `deletionProtection: true` (such as a [relational database](/resources/databases/relational-database) or [Aurora DSQL database](/resources/databases/dsql)). The error names the protected resources:

- **RDS / Aurora:** run the AWS CLI command printed in the error to turn off deletion protection, then run `stacktape delete` again (works even after a failed `DELETE_FAILED` stack can no longer be deployed).
- **Other resources:** deploy with `deletionProtection: false` first.

Set `deletionProtection: production` on databases so production stays protected while preview and dev stages remain deletable.

## Examples

Delete a staging stack:

```bash
stacktape delete --stage staging --region eu-west-1
```

Delete without prompting (CI/CD):

```bash
stacktape delete --stage staging --region eu-west-1 --yes
```

Delete with an explicit config file (runs `beforeDelete` hooks):

```bash
stacktape delete --stage production --region eu-west-1 --config ./stacktape.ts
```

Delete using a local AWS profile (when signed in, that account must be connected to your organization):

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

Stacktape empties deployment artifacts and deletes the CloudFormation stack, removing its databases, buckets, and managed resources according to CloudFormation's deletion policies. Back up any data you need first.

### Can I delete a stack without a configuration file?

Yes. Pass `--project`, `--stage`, and `--region` directly. Without a loaded config file, `beforeDelete` [lifecycle hooks](/configuration/hooks-and-scripts) do not run.

### What is the difference between delete and rollback?

Rolling back (via **Activity → Roll back to this** in the Console or [`stacktape rollback`](/cli/rollback)) deploys an earlier release of the stack, while `delete` removes the entire stack and can permanently delete its data.
