# Debugging Containers

Stacktape has two commands for debugging deployed ECS container workloads: [`container shell`](/cli/container-session) opens an interactive shell, and [`container exec`](/cli/container-exec) runs a single command and prints the result as JSON. Both connect over AWS ECS Exec and AWS Systems Manager (SSM), with no SSH keys or open inbound ports.

## Supported resources

Both commands work on deployed resources backed by a running ECS service (`AWS::ECS::Service` or `Stacktape::ECSBlueGreenV1::Service`):

- [Web service](/resources/compute/web-service)
- [Private service](/resources/compute/private-service)
- [Worker service](/resources/compute/worker-service)
- [Multi-container workload](/resources/compute/multi-container-workload)

For [Lambda functions](/resources/compute/lambda-function) and [edge functions](/resources/compute/edge-function), see [Debugging Lambda Functions](/local-development/debugging-lambda-functions). One-off ECS tasks (such as release commands) in the same cluster are ignored; only the service's own running tasks are targets.

## Choosing the right command


## Feature Comparison

| Feature | container shell | container exec |
| --- | --- | --- |
| Interactive shell | yes | no |
| Captures output as JSON | no | yes |
| Scriptable / CI-friendly | no | yes |
| Custom command | Optional (--command) | Required (second argument) |
| Task selection | Prompted if multiple | Via --task-arn flag |
| Execution mode | Persistent (stays open) | One-shot (exits after command) |


Use `container shell` to inspect files, running processes, or network connectivity interactively. Use `container exec` in scripts, CI checks, or coding-agent runs where you want captured output and an exit code.

## Interactive shell sessions

[`container shell`](/cli/container-session) connects to a running task over ECS Exec and starts `/bin/sh` by default.

```bash
stacktape container shell apiServer --stage production --region eu-west-1
```

Pass `--command` to run a different shell or binary, such as `bash`:

```bash
stacktape container shell apiServer --stage production --region eu-west-1 --command "/bin/bash"
```

### Multiple running tasks

If the service has more than one running task, Stacktape prompts you to pick one, showing each task's ID suffix and `startedAt` timestamp.

### Common use cases

- **Inspect the filesystem:** verify config files, environment variables, or mounted volumes.
- **Test connectivity:** run `curl`, `ping`, or `nc` from inside the container to check VPC access to databases or external APIs.
- **Check running processes:** run `ps`, `top`, or runtime diagnostic tools.
- **Run ad-hoc scripts:** run one-off commands that need the container's environment and IAM role.


> **Warning:** When `--command` is omitted, `container shell` runs `/bin/sh`. Minimal or distroless images without `/bin/sh` will disconnect immediately; pass a binary present in the image with `--command` or use a base image that includes a shell.


## Running one-off commands

[`container exec`](/cli/container-exec) runs a single command in a running container and prints JSON containing the resource name, container name, task ARN, command, captured output, and `exitCode`. Pass the resource name and command positionally (or with `--resource-name` and `--command`).

```bash
stacktape container exec apiServer "ls -la /app" --stage production --region eu-west-1
```

Example output:

```json
{
  "resourceName": "apiServer",
  "containerName": "apiServer",
  "taskArn": "arn:aws:ecs:eu-west-1:123456789:task/cluster/abc123",
  "command": "ls -la /app",
  "output": "total 48\ndrwxr-xr-x 1 root root ...",
  "exitCode": 0
}
```

`exitCode` reports the Session Manager plugin's exit status. It doesn't tell you whether the command inside the container succeeded. If the plugin exits with a non-zero code, `container exec` prints the JSON result and exits with an error.

### Targeting a specific task

Without `--task-arn`, `container exec` picks the first running task returned for the service. Pass `--task-arn` (either the full ARN or the task ID suffix) to target a specific task:

```bash
stacktape container exec apiServer "env" --stage production --region eu-west-1 --task-arn abc123def
```

If other tasks are running but the ID doesn't match any of them, the error lists the available task IDs.

### Scripting and automation

Check a version file in staging:

```bash
stacktape container exec worker "cat /app/version.txt" --stage staging --region eu-west-1
```

Verify environment variables:

```bash
stacktape container exec apiServer "env | grep DATABASE" --stage staging --region eu-west-1
```

## Multi-container workloads

When a task definition runs multiple containers (such as sidecars or init containers), specify which one with `--container`:

```bash
stacktape container shell apiServer --stage production --region eu-west-1 --container nginx
```

```bash
stacktape container exec apiServer "node -e 'console.log(process.env.PORT)'" --stage production --region eu-west-1 --container app
```

Omitting `--container` on a multi-container workload returns an error listing the container names in the deployed task definition. For single-container workloads, `--container` is optional.

## Viewing container logs

To read application logs, use [`stacktape logs`](/cli/logs) instead of opening a shell inside the container:

```bash
stacktape logs apiServer --stage production --region eu-west-1
```

See [Logs](/observability/logs) and [`stacktape logs`](/cli/logs) for filtering, time ranges, and Logs Insights queries.

## Deployed stacks only

Both commands work without a local config file and need a running task in a [deployed service](/cli/deploy). If a [sleeping stage](/managing-costs/sleeping-stages) stopped that service, the CLI offers to wake the stage in a terminal. In a script, run `stacktape stage wake` first. Services listed in `sleep.keepAwake` can still run while the stage sleeps.

For containers running locally in [dev mode](/local-development/dev-mode-overview), use your IDE debugger, Docker commands, or the `stacktape dev` terminal output instead.

## Prerequisites

1. **A deployed ECS service with at least one running task.** If no tasks are running, both commands fail with `No running task was found for resource <name>`. Check [`stacktape logs`](/cli/logs) if tasks are crashing on startup.
2. **AWS Systems Manager access.** Both commands tunnel through ECS Exec via the AWS Session Manager plugin, not SSH.

## Troubleshooting

### "Resource is not a valid container based resource"

The error `Resource <name> is not a deployed container workload` means the resource name didn't match any deployed workload with an ECS task definition in that stack. Check that:

- The resource name matches your config exactly (case-sensitive).
- The stack is deployed with that resource.
- `--stage` and `--region` point to the right stack.

### "Does not have a deployed ECS service"

`Resource <name> does not have a deployed ECS service` means the workload exists in stack info, but has no `AWS::ECS::Service` or `Stacktape::ECSBlueGreenV1::Service` (for example, a dev stack where containers run locally instead of on ECS). Deploy a full stack to use these commands.

### "No running tasks found for this resource"

`No running task was found for resource <name>` means the ECS service exists but currently has zero running tasks. Common causes:

- Containers are crash-looping; check [`stacktape logs`](/cli/logs).
- A rollout is replacing tasks and new ones haven't started yet.
- The service scaled to zero.

### Session disconnects immediately

- The container image does not include `/bin/sh` (the default command for `container shell`). Pass `--command "/bin/bash"` or another shell present in the image.
- The container exited during the session due to a failed health check or OOM kill.

### Specifying which container to connect to

The CLI lists valid names if you omit `--container` on a multi-container task or give a name that isn't in the task definition. Pass `--container <name>` with one of the listed names.

## FAQ

### Can I debug containers in dev mode?

No. Dev mode runs containers locally in Docker rather than on AWS ECS. Use local debugging tools or `docker exec` for dev-mode containers.

### Do these commands use SSH, and do I need to open any ports?

No. Both commands connect through AWS ECS Exec and AWS Systems Manager. You don't need SSH installed in the image, SSH keys, or inbound security-group ports.

### My session opens and immediately closes — what's wrong?

Usually the image lacks `/bin/sh`. Pass an explicit shell such as `--command "/bin/bash"`. If it still closes immediately, check [`stacktape logs`](/cli/logs) to see if the task is crashing or failing health checks.

### Can I run destructive commands like rm or kill?

Yes, because both commands execute directly inside the live container. Avoid destructive commands in production unless you know the container state and impact.

### Why do I get an error listing container names?

Either the task has several containers or the name you passed doesn't match the task definition. Use `--container <name>` with one of the listed names. For a single container, you can omit the flag.
