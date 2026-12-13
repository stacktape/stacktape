# rollback

`stacktape rollback` reverts a deployed stack to an earlier release. It downloads the CloudFormation template stored for that release, copies its workload artifacts under a new release number, and deploys it through CloudFormation. Every deployment that changed something is a release, including fast deployments that updated code without CloudFormation. Lambda zips and container images are reused without rebuilding.

## When to use

Use `rollback` when a deployment succeeded but introduced a bug, performance regression, or broken configuration. Stacktape skips code builds and packaging, prepares the stored template as a new release, and asks CloudFormation to deploy it.


> **Warning:** Rollback restores the previous CloudFormation template and stored workload artifacts (Lambda zips and container images), and attempts a manifest-based restore for bucket-synced static content. It does not run or reverse `releaseCommand` migrations, and it does not undo database schema changes or application-written data. If a deployment ran a migration, the rolled-back code must still work with the current schema.


If a deploy failed and left your stack in `UPDATE_ROLLBACK_FAILED`, use [`stack recover`](/cli/cf-rollback) instead to trigger CloudFormation's native recovery. A stack in `UPDATE_FAILED` can be recovered with either command.

Rollback stops before updating the stack if a relational database resize is unfinished. If the target release enables `sleep` or lets even one service run entirely on Spot, Stacktape must be able to identify the stage as non-production.

## Usage

`--region` is required unless resolved from your config, `AWS_DEFAULT_REGION`, `defaults set`, or your AWS profile. Pass `--stage` unless you have a default stage. Use `--project` if the config and defaults don't specify the project.

Roll back one release (the default):

```bash
stacktape rollback --region eu-west-1 --stage production
```

Roll back to a specific release:

```bash
stacktape rollback --region eu-west-1 --stage production --target-version v000003
```

Roll back multiple steps:

```bash
stacktape rollback --region eu-west-1 --stage production --rollback-steps 3
```

List available releases before deciding:

```bash
stacktape rollback --region eu-west-1 --stage production --list-versions
```

## Important flags

### `--target-version`

The exact release to roll back to, such as `v000003`. Use `--list-versions` to see which releases are still stored in your deployment bucket.

### `--rollback-steps`

How many stored releases to step back from the current one. Defaults to `1` (the newest older release still in the bucket). For example, if the current release is `v000008` and all older releases are still stored, `--rollback-steps 3` targets `v000005`. Releases removed by `previousVersionsToKeep` are skipped.

Targeting the current release with `--target-version` re-applies it. Use that if a fast deployment failed partway and left some functions or services on other code.

### `--list-versions`

Lists stored releases and marks the current one if it's in the list. If the bucket has no releases, the command reports that none were found. It exits without rolling back.

### `--config`

A local configuration file is optional for `rollback`. When one is present in the working directory or passed via `--config`, Stacktape reads it for organization guardrails, stage-type checks (Spot and `sleep`), and `releaseCommand` warnings.

## How rollback works

Stacktape stores CloudFormation templates and Lambda zip files in the stack's S3 deployment bucket. It keeps the container images it builds in the stack's ECR repository.


## Flow
1. **Version resolution**: Picks --target-version, or steps back --rollback-steps among the older releases still stored.
2. **Capacity and artifact checks**: Checks Spot, sleep and Fargate capacity transitions, then verifies the target release's artifacts. If the release would remove or replace a workflow with active runs, Stacktape asks for confirmation.
3. **Safety check**: Reads rollback safety metadata from the deployed stack and warns about directives with local/external state, TypeScript transforms, custom directives, or afterDeploy hooks.
4. **Template preparation**: Downloads the old CloudFormation template and stores it as a new release. Copies its function zips and retags its Stacktape-built container images for the new release so CloudFormation updates every function and container service, including those changed by a fast deployment.
5. **Deployment**: CloudFormation deploys the rollback template. Lambda zips and container images are reused, not rebuilt. Container services can redeploy even if their code did not change.
6. **Bucket content restoration**: For stacks with bucket-synced static content, attempts to restore the bucket from the target release's version manifest.


Each rollback creates a new release number. Rolling back from `v000008` to `v000005` deploys `v000009`, so you can roll forward again while `v000008` is still stored.

## Safety warnings

Before deploying, `rollback` reads rollback safety metadata stored on the deployed stack and warns when a template-only rollback may not reproduce every effect of the original deploy:

- **Directives that embed local or external state:** Directives such as `$File` are reported by name. The rolled-back template keeps the values baked in at the original deploy time, not your current local files.
- **TypeScript transforms:** If the config used TypeScript transforms, Stacktape warns that they are not captured in the stored template.
- **`afterDeploy` hooks:** Reported in warnings as `after:deploy` hooks, these do not re-run during rollback. Run post-deploy tasks such as cache warming or seeding manually with [`script run`](/cli/script-run) if needed.
- **Custom directives:** Custom directive outputs were baked into the template at deploy time and are not re-evaluated during rollback.

On stacks deployed before rollback safety metadata existed, rollback still proceeds and prints a general warning covering those four cases. If a local config defines any `releaseCommand`, rollback also warns that release commands are neither run nor reversed.

Shared-layer fast deployments check that the old handler can run on the new layer before attaching it. They do not require the new handler to run on the old layer. CloudFormation restores code and layers separately during rollback: across an edit that added a used export, restoring the old layer first can briefly fail invocations until the old handler is restored. The forward deployment prints a note when it detects this incompatibility. Rollbacks across several releases can also cross incompatible chunk generations. The final restored code and layers are consistent; rollback does not guarantee uninterrupted invocations during that transition.

## Version availability

Run `--list-versions` to see which releases are still in the deployment bucket. If a target release is missing, Stacktape lists the releases that are still available and notes that older ones may have been removed according to `deploymentConfig.previousVersionsToKeep`.

## Bucket-synced content

For stacks with static hosting and bucket-synced files, Stacktape attempts to restore bucket contents from the version manifest recorded during the original deploy. If the manifest restore fails, Stacktape prints a warning so you know to redeploy from the original Git commit.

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

### Quick rollback after a bad deploy

Revert to the release running before the last deploy (equivalent to `--rollback-steps 1`):

```bash
stacktape rollback --region eu-west-1 --stage production
```

### Inspect available versions first

List the stored releases (the current release is marked `(current)`):

```bash
stacktape rollback --region eu-west-1 --stage production --list-versions
```

Then roll back to the one you want:

```bash
stacktape rollback --region eu-west-1 --stage production --target-version v000005
```

### Rollback in CI/CD

Pass `--agent` for JSONL/NDJSON output with no interactive terminal UI:

```bash
stacktape rollback --region eu-west-1 --stage production --rollback-steps 1 --agent
```

## FAQ

### What is the difference between `rollback` and `stack recover`?

`rollback` deploys a previously stored CloudFormation template as a new release, for when a deploy succeeded but broke the application. [`stack recover`](/cli/cf-rollback) uses CloudFormation's native rollback to recover a stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED` after a failed deploy.

### Does rollback rebuild my code?

No. It reuses the Lambda zips and container images stored from the target release and uploads a rollback CloudFormation template as a new release.

### Does rollback affect my database?

CloudFormation can change database resources when it applies the older template. Rollback doesn't undo schema migrations or restore application data. Check that the older code can use the current schema.

### How far back can I roll back?

As far back as the releases still kept in your deployment bucket under `deploymentConfig.previousVersionsToKeep`. Run `--list-versions` to see which releases are stored. A listed release can still have missing artifacts. If Stacktape warns about a missing ECS image, new tasks that need to pull it won't start.

### Can I roll forward after a rollback?

Yes. Each rollback creates a new release (for example, rolling back from `v000008` to `v000005` creates `v000009`). You can [`deploy`](/cli/deploy) normally or run `rollback --target-version v000008` to go back.

### Will my `after:deploy` hooks run during rollback?

No. `afterDeploy` hooks (reported as `after:deploy` in rollback warnings) do not run during rollback. Run any required post-deploy script manually with [`stacktape script run`](/cli/script-run).

## Related commands

- [`stack recover`](/cli/cf-rollback): recover a stack stuck in a failed CloudFormation update state
- [`deploy`](/cli/deploy): deploy your stack to AWS
- [`diff`](/cli/diff): preview what a deployment would change before applying it
- [`stack history`](/cli/info-operations): view recent deployment operations and their status
