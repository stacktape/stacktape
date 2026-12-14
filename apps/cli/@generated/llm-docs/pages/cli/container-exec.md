# container exec

`stacktape container exec` runs a single non-interactive command inside a deployed ECS container and prints the result as JSON. It works with [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), and [multi-container workloads](/resources/compute/multi-container-workload).

Use `container exec` for scripts, checks, and coding agents. For an interactive shell, open the resource's **Shell** tab in the Console or run [`container shell`](/cli/container-session); for application logs, use [`stacktape logs`](/cli/logs).

## Usage

Pass `<resource-name>` and `<command>` positionally along with `--stage` and `--region` (no local config file needed):

```bash
stacktape container exec myService "ls -la /app" --stage prod --region eu-west-1
```

Pass `--project` (or set [defaults](/cli/defaults-configure)) and `--aws-account` or `--profile` when needed to identify the stack.

Output is a JSON object:

```json
{
  "resourceName": "myService",
  "containerName": "myService",
  "taskArn": "arn:aws:ecs:eu-west-1:123456789:task/cluster/abc123",
  "command": "ls -la /app",
  "output": "total 24\ndrwxr-xr-x 1 root root 4096 ...",
  "exitCode": 0
}
```

`exitCode` is the exit status of the local AWS Session Manager plugin, not the command inside the container. When the plugin returns non-zero, Stacktape prints the JSON object and reports `CONTAINER_EXEC_FAILED`.

## Important flags

- **`<resource-name>`** (required, 1st positional): container workload key from your Stacktape config.
- **`<command>`** (required, 2nd positional): shell command to run inside the container (quote multi-word commands).
- **`--container`**: container name to target. Required for [multi-container workloads](/resources/compute/multi-container-workload) with multiple containers (omitting it fails and lists available names).
- **`--task-arn`**: full ECS task ARN or complete task ID after the last `/` (partial IDs don't match). Defaults to the first running task.
- **`--agent`**: emits JSONL records; the JSON payload above sits in the `message` field of the `info` log record.

## Command reference


## CLI Options: `stacktape container exec`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--command (positional 2)` | yes | `string` | Command — This argument has different meanings depending on the command: • With `stacktape help`, it specifies a command to show detailed help for. • With `stacktape container shell`, it specifies a command to run inside the container to start the interactive session. | - |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--container` | no | `string` | Container Name — The name of the container as defined in your container compute resource configuration. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--task-arn` | no | `string` | Task ARN — Specific ECS task ARN to connect to. | - |


## Examples

### Inspect a configuration file

```bash
stacktape container exec apiService "cat /app/config.json" --stage prod --region eu-west-1
```

### Check environment variables

```bash
stacktape container exec apiService "env" --stage prod --region eu-west-1
```

### Target a specific task in a scaled-out service

```bash
stacktape container exec apiService "ps aux" --stage prod --region eu-west-1 --task-arn abc123def
```

### Target a specific container in a multi-container workload

```bash
stacktape container exec myWorkload "cat /var/log/sidecar.log" --stage prod --region eu-west-1 --container sidecar
```

### Use in scripts or CI pipelines

```bash
stacktape container exec apiService "cat /app/version.txt" --stage prod --region eu-west-1 --agent | jq -r 'select(.type == "log" and .level == "info") | .message | fromjson? | .output // empty'
```

## Common errors

- **Resource is not a container workload:** only ECS workloads (`web-service`, `private-service`, `worker-service`, `multi-container-workload`) are supported, not Lambda functions.
- **Multiple containers require `--container`:** re-run with `--container <name>` using one of the names printed in the error.
- **No running tasks (`CONTAINER_TASK_NOT_RUNNING`):** check that the service deployed and isn't scaled to zero. If stage sleep stopped it, accept the interactive wake prompt or run [`stage wake`](/cli/stage-wake) on `STAGE_ASLEEP`.
- **Task not found (`CONTAINER_TASK_NOT_FOUND`):** pass a full ARN or exact task ID from the list printed in the error.

## Related commands

| Command | Purpose |
|---------|---------|
| [`container shell`](/cli/container-session) | Open an interactive shell inside a running container |
| [`logs`](/cli/logs) | Fetch and filter logs from a deployed resource |
| [`metrics`](/cli/metrics) | View CloudWatch metrics for a deployed resource |
| [`bastion tunnel`](/cli/bastion-tunnel) | Forward local ports to a VPC resource through a bastion host |

## FAQ

### Does `container exec` modify the running container?

Yes. Commands run inside the live task: local container disk writes disappear when the task is replaced, while writes to a mounted EFS volume persist.

### How does `container exec` connect to the container?

Over AWS ECS Exec and Systems Manager Session Manager using the AWS Session Manager plugin (downloaded and managed automatically by Stacktape), with no SSH keys or open inbound ports.
