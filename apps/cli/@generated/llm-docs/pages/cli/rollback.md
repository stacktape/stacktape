# rollback

`stacktape rollback` reverts a deployed stack to an earlier release without rebuilding your code. It downloads the stored CloudFormation template for that release, copies its Lambda zips and retags its container images under a new release number, and deploys it through CloudFormation. Every deployment that changed something is a release, including fast deployments that skipped CloudFormation.

You can also roll back from the Console: open the stage's **Activity** tab and click **Roll back to this** on an earlier deploy.

## When to use

Use `rollback` when a deployment succeeded but introduced a bug, regression, or broken config.


> **Warning:** Rollback restores the previous CloudFormation template, stored Lambda zips and container images, and attempts a manifest-based restore for bucket-synced static files. It does not run or reverse `releaseCommand` migrations or undo database schema or data changes. The older code must still work with the current schema.


- If a deploy failed and left the stack in `UPDATE_ROLLBACK_FAILED`, run [`stack recover`](/cli/cf-rollback) instead (a stack in `UPDATE_FAILED` works with either command).
- Rollback stops before updating if a relational database resize is still running.
- If the target release enables `sleep` or runs any service solely on Spot, Stacktape must be able to identify the stage as non-production.

## Usage

Pass `--stage` unless you have a default stage, and `--region` unless your config or defaults set it. Pass `--project` if it isn't in your config or defaults.

```bash
# Roll back one release (default)
stacktape rollback --region eu-west-1 --stage production

# List available releases before deciding
stacktape rollback --region eu-west-1 --stage production --list-versions

# Roll back to a specific release or step back N releases
stacktape rollback --region eu-west-1 --stage production --target-version v000003
stacktape rollback --region eu-west-1 --stage production --rollback-steps 3
```

## Important flags

- **`--target-version`**: Exact release to roll back to (for example `v000003`). Targeting the current release re-applies it, which fixes a fast deployment that failed partway.
- **`--rollback-steps`**: How many stored releases to step back from the current one (default `1`). Releases pruned by `deploymentConfig.previousVersionsToKeep` are skipped.
- **`--list-versions`**: Prints stored releases (marking the current one) and exits without rolling back.
- **`--config`**: Optional. When a local config is present or passed here, Stacktape reads it for organization guardrails, stage-type checks (Spot and `sleep`), and `releaseCommand` warnings.

## How rollback works

Stacktape keeps CloudFormation templates and Lambda zips in the stack's S3 deployment bucket, and Stacktape-built container images in the stack's ECR repository.


## Flow
1. **Version resolution**: Picks --target-version, or steps back --rollback-steps among older releases still stored.
2. **Capacity and artifact checks**: Checks Spot, sleep, and Fargate capacity transitions, then verifies the target release's artifacts. Asks to confirm if rollback would remove or replace a workflow with active runs.
3. **Safety check**: Reads rollback safety metadata and warns about local/external directives, TypeScript transforms, custom directives, or afterDeploy hooks.
4. **Template preparation**: Downloads the old template as a new release, copies its function zips, and retags its Stacktape-built container images so CloudFormation updates every workload.
5. **Deployment**: CloudFormation deploys the rollback template without rebuilding code. Container services can still redeploy even if their code did not change.
6. **Bucket restoration**: For stacks with bucket-synced static content, restores files from the target release's version manifest.


Each rollback creates a new release number (rolling back from `v000008` to `v000005` creates `v000009`), so you can roll forward again while `v000008` is still stored.

## Safety warnings

Before deploying, `rollback` reads rollback safety metadata from the deployed stack and warns when a template-only rollback may differ from the original deploy:

- **Local or external directives** (such as `$File`): reported by name; the template keeps the values baked in at the original deploy time.
- **TypeScript transforms**: not captured in the stored template.
- **`afterDeploy` hooks** (reported as `after:deploy`): do not re-run during rollback. Run needed post-deploy tasks manually with [`script run`](/cli/script-run).
- **Custom directives**: outputs were baked in at deploy time and are not re-evaluated.

Older stacks deployed before rollback safety metadata existed still roll back with a general warning covering all four cases. If a local config defines `releaseCommand`, rollback also warns that release commands are neither run nor reversed.

**Shared-layer fast deployments:** CloudFormation restores Lambda code and shared layers separately. If you roll back across an edit that added an export used by the new handler, restoring the old layer first can briefly fail invocations until the old handler is restored (and rolling back across several releases can cross incompatible chunk generations). The final state is consistent, and the forward deploy warns when it detects this incompatibility.

## Version availability and bucket-synced files

Run `--list-versions` to see which releases remain in your deployment bucket. Older releases may have been pruned by `deploymentConfig.previousVersionsToKeep`; a listed release can still warn if an ECS image is missing (new tasks that need to pull it won't start).

For static hosting with bucket-synced files, Stacktape restores bucket contents from the target release's version manifest and prints a warning if the restore fails so you know to redeploy from Git.

## Arguments reference


## CLI Options: `stacktape rollback`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--list-versions` | no | `boolean` | List Versions — Lists available deployment versions that can be rolled back to, then exits without performing a rollback. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--rollback-steps` | no | `number` | Rollback Steps — Number of versions to rollback. Defaults to `1` (previous version). For example, `--rollback-steps 2` rolls back two versions. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--target-version` | no | `string` | Rollback Version — The target deployment version to rollback to (e.g., `v000003`). Use `--list-versions` to see available versions. | - |


## Examples

### Inspect stored releases, then roll back

```bash
stacktape rollback --region eu-west-1 --stage production --list-versions
stacktape rollback --region eu-west-1 --stage production --target-version v000005
```

### Roll back in CI/CD

Pass `--agent` for JSONL/NDJSON output with no interactive UI:

```bash
stacktape rollback --region eu-west-1 --stage production --rollback-steps 1 --agent
```

## FAQ

### What is the difference between `rollback` and `stack recover`?

`rollback` deploys an earlier stored release when a deploy succeeded but broke your app. [`stack recover`](/cli/cf-rollback) triggers CloudFormation's native recovery when a failed deploy leaves a stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`.

### Does rollback affect my database?

CloudFormation applies whatever database settings were in the older template, but rollback never reverses schema migrations or restores data. Make sure the older code still works with the current schema.

### Can I roll forward after a rollback?

Yes. Rolling back from `v000008` to `v000005` creates release `v000009`, so you can run [`deploy`](/cli/deploy) normally or run `rollback --target-version v000008` to return to `v000008`.

## Related commands

- [`stack recover`](/cli/cf-rollback): recover a stack stuck in a failed CloudFormation update state
- [`deploy`](/cli/deploy): deploy your stack to AWS
- [`diff`](/cli/diff): preview what a deployment would change before applying it
- [`stack history`](/cli/info-operations): view recent deployment operations and their status
