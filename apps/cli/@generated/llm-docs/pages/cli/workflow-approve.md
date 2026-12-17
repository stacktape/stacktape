# workflow approve

`stacktape workflow approve` answers a run waiting in `waitForCallback` or `createCallback` so it continues with the JSON value passed in `--result`.

You can also approve a waiting run in the Console: open the run under **Observability** → **Workflows** and click **Approve**.

## Usage

```bash
stacktape workflow approve <workflow> <run-id> --stage <stage> --region <region> --result '<json>'
```

- When a run waits on more than one callback, select the step with `--step` (step ID or name, listed by [`workflow show`](/cli/workflow-show)). The CLI never prints callback IDs.
- To reject instead, use [`workflow reject`](/cli/workflow-reject).
- On a production stage, the command asks for confirmation (`--yes` confirms; required with `--agent`).

## Flags reference


## CLI Options: `stacktape workflow approve`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--run-id (positional 2)` | yes | `string` | Run ID — The ID of a durable workflow run, as `workflow start` printed it or `workflow runs` lists it. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--result` | no | `string` | Result — JSON passed to the workflow as the answer, for example `'{"approvedBy":"ana"}'`. Without it, the answer is empty. | - |
| `--step` | no | `string` | Step — The step to answer, by its step ID or name. Needed only when a run waits for more than one answer at a time; `workflow show` lists the waiting steps. | - |


## Examples

```bash
stacktape workflow approve onboarding onboarding-u_1 --stage prod --region eu-west-1 --result '{"approvedBy":"ana"}'
```

## Related commands

- [`workflow start`](/cli/workflow-start) — start a run
- [`workflow runs`](/cli/workflow-runs) — list runs
- [`workflow show`](/cli/workflow-show) — show one run's steps
- [`workflow stop`](/cli/workflow-stop) — stop a run
- [`workflow resume`](/cli/workflow-resume) — continue a paused run
- [`workflow rerun`](/cli/workflow-rerun) — run a run again
- [`workflow reject`](/cli/workflow-reject) — reject a waiting callback
- [Durable workflow](/resources/compute/durable-workflow) — the resource
- [Durable workflows guide](/resources/orchestration/durable-workflows-guide) — starting, retrying and testing runs
