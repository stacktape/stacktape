# stack recover

`stacktape stack recover` triggers CloudFormation's native rollback to recover a stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`. It restores the stack to its last known good CloudFormation state rather than deploying an older release; to revert to a previous deployment version, use [`rollback`](/cli/rollback).

## Usage

```bash
stacktape stack recover --region eu-west-1
```

Only `--region` is required. Pass `--stage`, `--project`, or `--config` when defaults or local config discovery do not identify the target stack:

```bash
stacktape stack recover --region eu-west-1 --stage production --project my-api
```

## Arguments reference


## CLI Options: `stacktape stack recover`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--resources-to-skip` | no | `array` | Resources to Skip — A list of logical resource IDs to skip during rollback. Use this when a rollback fails because certain resources cannot be restored to their previous state. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## What it does

- **`UPDATE_FAILED`:** an update failed partway through and kept what it changed. Deploying again continues the update; `stack recover` instead tells CloudFormation to roll back to the last known good state.
- **`CREATE_FAILED`:** a first deploy failed and kept what it created. Deploying again continues it. Because there is no earlier good state, use [`delete`](/cli/delete) to remove it instead (`stack recover` deletes its resources but leaves an empty stack behind).
- **`UPDATE_ROLLBACK_FAILED`:** a previous rollback itself failed. `stack recover` retries the rollback and lets you pass logical resource IDs in `--resources-to-skip` for resources that cannot be restored.

If a [database resize](/cli/database-resize) is unfinished, Stacktape stops before starting the rollback. Otherwise it restores resources changed by features such as sleep or spend protection, then asks CloudFormation to roll back. After a successful rollback, it cleans up artifacts from the failed deployment.

## stack recover vs rollback

| Scenario | Command |
|----------|---------|
| Update failed (`UPDATE_FAILED`) and you want to undo it rather than continue it | `stack recover` |
| Stack stuck in `UPDATE_ROLLBACK_FAILED` | `stack recover` |
| Revert to a specific previous deployment version | [`rollback`](/cli/rollback) |
| Stack is healthy and you want to undo the last deploy | [`rollback`](/cli/rollback) |

## Important flags

### --resources-to-skip

When a stack is in `UPDATE_ROLLBACK_FAILED`, specific resources may block rollback (for example, a resource deleted manually outside CloudFormation). Pass their CloudFormation logical resource IDs to skip them during the retry:

```bash
stacktape stack recover --region eu-west-1 --stage production --resources-to-skip MyCustomResource AnotherBrokenResource
```


> **Warning:** Use `--resources-to-skip` only for logical IDs blocking rollback. Check each skipped resource against your template before deploying again.


### --stage

Targets a specific stage when not resolved from configured defaults.

### --profile

Selects a local AWS profile when managing stacks across multiple AWS accounts.

## Examples

Recover a stuck stack in `eu-west-1`:

```bash
stacktape stack recover --region eu-west-1 --stage production --project my-api
```

Retry a failed rollback while skipping a resource that cannot be restored:

```bash
stacktape stack recover --region us-east-1 --stage staging --resources-to-skip BrokenLambdaPermission
```

Enable debug logging to inspect rollback progress:

```bash
stacktape stack recover --region eu-west-1 --stage production --debug
```

## Related commands

- [`rollback`](/cli/rollback): deploy a specific previous version of the stack.
- [`deploy`](/cli/deploy): redeploy once the stack has recovered.
- [`diff`](/cli/diff): preview what a deployment would change before running it.

## FAQ

### When should I use stack recover instead of rollback?

Use `stack recover` to undo an `UPDATE_FAILED` stack instead of fixing and redeploying, or to get a stack out of `UPDATE_ROLLBACK_FAILED` so it can accept updates again. Use [`rollback`](/cli/rollback) to deploy an earlier release (which also works over `UPDATE_FAILED`).

### What's the difference between UPDATE_FAILED and UPDATE_ROLLBACK_FAILED?

`UPDATE_FAILED` means an update stopped partway through and kept what it changed: either deploy again to continue, or run `stack recover` to roll back. `UPDATE_ROLLBACK_FAILED` means a rollback itself failed and CloudFormation will not accept new updates until the rollback succeeds. Fix the cause and retry. Use `--resources-to-skip` only if a resource still blocks recovery.

### My rollback keeps failing on a specific resource. What do I do?

Pass that resource's CloudFormation logical ID to `--resources-to-skip` so CloudFormation bypasses it during retry, then inspect the skipped resource in AWS before your next deploy.
