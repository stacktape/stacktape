# Debugging Containers

Debug deployed ECS containers by opening a browser terminal on the resource's **Shell** tab in the Stacktape Console, or from your terminal with [`stacktape container shell`](/cli/container-session) (interactive) and [`stacktape container exec`](/cli/container-exec) (one-off JSON output). All three connect over AWS ECS Exec and Systems Manager (SSM) with no SSH keys or open inbound ports.

Both Console and CLI container shells require `enableRemoteSessions: true` on the workload in `stacktape.ts` and at least one running task.

## Supported resources

Works on any deployed ECS service (`AWS::ECS::Service` or `Stacktape::ECSBlueGreenV1::Service`):

- [Web service](/resources/compute/web-service)
- [Private service](/resources/compute/private-service)
- [Worker service](/resources/compute/worker-service)
- [Multi-container workload](/resources/compute/multi-container-workload)

One-off ECS tasks (such as release commands) are ignored. For Lambda functions, see [Debugging Lambda Functions](/local-development/debugging-lambda-functions). For containers running locally in [dev mode](/local-development/dev-mode-overview), use your IDE debugger or `docker exec`.

## Interactive shell in the Console

1. Open **Projects → `<project>` → `<stage>` → `<resource>` → Shell**.
2. Choose a **Task** and **Container**, then click **Connect** (requires Developer, Admin, or Owner role; each session is recorded in **Audit log**).
3. Click **Disconnect** when finished.

To read application output without opening a shell, use the resource's **Logs** tab. If no tasks are running, check the **Tasks** tab to see why they aren't starting.


## Interactive shell and one-off commands in the CLI


## Feature Comparison

| Feature | container shell | container exec |
| --- | --- | --- |
| Interactive shell | yes | no |
| Captures output as JSON | no | yes |
| Scriptable / CI-friendly | no | yes |
| Custom command | Optional (--command) | Required (second argument) |
| Task selection | Prompted if multiple | Via --task-arn flag |
| Execution mode | Persistent (stays open) | One-shot (exits after command) |


Both commands work without a local config file. If a [sleeping stage](/managing-costs/sleeping-stages) stopped the service (not listed in `sleep.keepAwake`), the CLI offers to wake it in a terminal; in scripts, run `stacktape stage wake` first.

### Interactive shell (`container shell`)

Starts `/bin/sh` by default (prompts to pick a task if multiple are running):

```bash
stacktape container shell apiServer --stage production --region eu-west-1
```

Pass `--command` for a different shell or binary:

```bash
stacktape container shell apiServer --stage production --region eu-west-1 --command "/bin/bash"
```


> **Warning:** Minimal or distroless images without `/bin/sh` disconnect immediately when `--command` is omitted. Pass an available binary with `--command` or use a base image with a shell.


### One-off commands (`container exec`)

Runs one command (great for scripts, CI checks, and coding agents) and prints JSON with `resourceName`, `containerName`, `taskArn`, `command`, `output`, and `exitCode`:

```bash
stacktape container exec apiServer "ls -la /app" --stage production --region eu-west-1
```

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

`exitCode` is the AWS Session Manager plugin's exit code, not the inner command's exit status. Without `--task-arn`, `container exec` picks the first running task; pass a full ARN or task ID suffix to target a specific one:

```bash
stacktape container exec apiServer "env" --stage production --region eu-west-1 --task-arn abc123def
```

```bash
stacktape container exec worker "cat /app/version.txt" --stage staging --region eu-west-1
```

```bash
stacktape container exec apiServer "env | grep DATABASE" --stage staging --region eu-west-1
```

### Multi-container workloads

Pass `--container` when a task runs multiple containers (omitting it prints the valid container names):

```bash
stacktape container shell apiServer --stage production --region eu-west-1 --container nginx
```

```bash
stacktape container exec apiServer "node -e 'console.log(process.env.PORT)'" --stage production --region eu-west-1 --container app
```

To read logs from the CLI instead of opening a shell, run:

```bash
stacktape logs apiServer --stage production --region eu-west-1
```

## Troubleshooting

- **"Container sessions are not enabled" / "Remote sessions are off":** add `enableRemoteSessions: true` to the container workload in `stacktape.ts` and redeploy.
- **"Resource `<name>` is not a deployed container workload":** check case-sensitive resource name, `--stage`, and `--region`.
- **"Resource `<name>` does not have a deployed ECS service":** the stage has no ECS service (for example, a dev-mode stack where containers run in local Docker).
- **"No running task was found for resource `<name>`":** the service is scaled to zero, rolling out, or crash-looping. Check the **Tasks** and **Logs** tabs or [`stacktape logs`](/cli/logs).
- **Session disconnects immediately:** the image likely lacks `/bin/sh` (pass `--command "/bin/bash"`), or the container exited from a failed health check or OOM kill.

## FAQ

### Can I debug containers in dev mode?

No. Dev mode runs containers locally in Docker instead of AWS ECS. Use your IDE debugger or `docker exec` for dev-mode containers.

### Do these commands use SSH, and do I need to open any ports?

No. Both the Console **Shell** tab and the CLI connect through AWS ECS Exec and Systems Manager, so you don't need SSH, keys, or open inbound ports.

### Can I run destructive commands like rm or kill?

Yes. Commands run directly inside the live container, so use caution in production stages.
