# container shell

`stacktape container shell` opens an interactive terminal inside a running ECS container over AWS ECS Exec and SSM Session Manager, with no SSH keys or open inbound ports.

## Usage

```bash
stacktape container shell myService --stage production --region eu-west-1
```

The target must be a deployed ECS workload ([web service](/resources/compute/web-service), [private service](/resources/compute/private-service), [worker service](/resources/compute/worker-service), or [multi-container workload](/resources/compute/multi-container-workload)) with at least one running task.

No local Stacktape config file is required. Pass `--project`, `--aws-account`, or `--profile` when your configured defaults do not identify the stack or AWS account.

## Important flags

**`--command`** sets the shell command to launch inside the container (defaults to `/bin/sh`). For a single non-interactive command with JSON output, use [`container exec`](/cli/container-exec) instead.

```bash
stacktape container shell myService --stage production --region eu-west-1 --command /bin/bash
```

**`--container`** picks a container by name. If the task definition has several containers and you omit the flag, or if the name doesn't match, Stacktape lists the available names.

```bash
stacktape container shell myWorkload --stage production --region eu-west-1 --container nginx
```

## Multiple running instances

When more than one ECS task is running for the resource, the CLI prompts you to pick one, showing each task ID and its start time.

## Arguments reference


## CLI Options: `stacktape container shell`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--command` | no | `string` | Command — This argument has different meanings depending on the command: • With `stacktape help`, it specifies a command to show detailed help for. • With `stacktape container shell`, it specifies a command to run inside the container to start the interactive session. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--container` | no | `string` | Container Name — The name of the container as defined in your container compute resource configuration. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Common errors

- **Resource cannot be resolved:** the name does not match a deployed ECS workload in the target stage and region.
- **Multiple containers without `--container`:** re-run with `--container` set to one of the names listed in the error.
- **No running tasks (`CONTAINER_TASK_NOT_RUNNING`):** check that the service finished deploying and hasn't scaled to zero.
- **Service stopped by stage sleep (`STAGE_ASLEEP`):** accept the CLI's offer to wake the stage or run [`stage wake`](/cli/stage-wake) and retry.

## Examples

Inspect a running web service:

```bash
stacktape container shell apiServer --stage dev --region us-east-1
```

Connect to a specific container in a multi-container workload:

```bash
stacktape container shell myWorkload --stage production --region eu-west-1 --container sidecar
```

Start a Bash shell:

```bash
stacktape container shell backend --stage staging --region us-west-2 --command /bin/bash
```

## Related commands

- [`container exec`](/cli/container-exec): run a single non-interactive command inside a container and print JSON output.
- [`bastion shell`](/cli/bastion-session): open an interactive shell on a [bastion host](/resources/security/bastion-host).
- [`logs`](/cli/logs): fetch and filter logs from deployed resources.
