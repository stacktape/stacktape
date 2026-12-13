# Develop and redeploy

To update the URL you shared, redeploy the same stage. For frequent edits, use [dev mode](#start-dev-mode) on a separate stage.

## Redeploy a code change

Edit your application code and run the same deploy command you used the first time:

```bash
npx stacktape deploy --project my-app --stage dev --region eu-west-1 --profile my-dev-account
```

If your config declares `projectName` and `region` and your default AWS credentials are already active, `npx stacktape deploy --stage dev` is enough.

### When code-only deploys skip CloudFormation

For eligible code changes the CLI updates the workload directly. No flag is needed.

- **Lambda functions** and their shared layers can update in seconds.
- **Container services** built by Stacktape roll out a new image through ECS. Eligible Node.js and Python Fargate web services can opt into [in-place code swap](/deployment-and-lifecycle/code-swap).

For a single direct update, look for `Updated 1 workload` and `DEPLOYMENT SUCCESSFUL`. Open the same URL or check the logs to confirm your change.

Infrastructure changes, gradual deployments and some layer changes require CloudFormation. The CLI explains why it switched to a full update. Pass `--full` to force one. See [Fast deployments](/cli/deploy#fast-deployments).

[`npx stacktape diff`](/cli/diff) previews infrastructure changes. It can create missing secrets and parameters when resolving your config.

```bash
npx stacktape diff --project my-app --stage dev --region eu-west-1 --profile my-dev-account
```

## Read logs

Use the resource name from your config to read [CloudWatch logs](/cli/logs).

```bash
npx stacktape logs api --project my-app --stage dev --region eu-west-1 --profile my-dev-account
```

For standard logs in an interactive terminal, the command prints up to 100 events from the last hour and follows new lines until you press `Ctrl+C`.

- `--since 30m` changes how far back to look (supports `s`, `m`, `h`, `d`, or an ISO date).
- `--filter "ERROR"` filters events on CloudWatch before returning them.
- `--follow=false` prints the matching events and exits (piped output exits automatically).
- `--container <name>` selects a container inside a multi-container workload.

For CloudWatch metrics (CPU, errors, latency), use [`npx stacktape metrics`](/cli/metrics).

## Deploy another stage

Each stage is an independent CloudFormation stack named `{projectName}-{stage}` with its own AWS resources and URLs. Deploy a second environment from the same config by changing `--stage`:

```bash
npx stacktape deploy --project my-app --stage staging --region eu-west-1 --profile my-dev-account
```

AWS bills each stage separately for its resources, even when they share a VPC. If this is a disposable test stage, back up any data you need before deleting it.

```bash
npx stacktape delete --project my-app --stage staging --region eu-west-1 --profile my-dev-account
```

## Start dev mode

[Dev mode](/cli/dev) creates its own billable AWS stack, even when you call the stage `local`. Keep `my-app-dev` for deploys and use `my-app-local` for development. Each command refuses to update the other’s stack, even after you stop dev mode.

```bash
npx stacktape dev --project my-app --stage local --region eu-west-1 --profile my-dev-account --resources all --watch
```

On a team, choose a different stage per developer, such as `dev-alice`.

### What runs locally vs in AWS

| Resource type | Where it runs | How code changes apply |
| --- | --- | --- |
| Container services | Docker on your machine | Rebuild and restart on save with `--watch` |
| SSR frontends and hosting buckets with dev settings | Local dev server | The framework reloads your changes |
| Supported [local databases and caches](/local-development/local-databases) | Docker on your machine | Data persists under `.stacktape/dev-data/{stage}/` |
| Lambda functions | AWS | Rebuild locally and update the function on save with `--watch` |
| Batch jobs | AWS | Restart dev mode to update their images |
| API Gateways, buckets and queues | AWS | Restart dev mode for config changes |

Dev mode supplies connection variables such as `STP_DATABASE_CONNECTION_STRING`. Lambda functions can reach local databases through a shared [dev network](/cli/dev-network) with an EC2 instance in your AWS account and region. Docker is needed for local containers and databases, and some Lambda builds also use it.

From Overview, press `Ctrl+R` to rebuild one workload or `Ctrl+A` for all. Use `Tab` to switch between Overview and logs. Restart dev mode after editing `stacktape.ts` or `stacktape.yml`.

### Everyday dev flags

| Flag | What it does |
| --- | --- |
| `--resources all` or `--resources api,database` | Skips the interactive picker and runs all or selected resources |
| `--skip-resources <names>` | Excludes specific resources from startup |
| `--watch` | Rebuilds selected containers and Lambda functions on file save |
| `--fresh-db` | Deletes stored data for the local databases prepared at startup. [Check what gets reset first](/local-development/local-databases#resetting-local-data) |
| `--remote-resources <names>` | Runs a named database or cache in this dev stage in AWS. A new database incurs charges and starts without data from other stages. |
| `--public <names>` | Exposes local web services or frontends on a stable HTTPS URL (for webhooks or mobile testing) |

### Stopping and cleaning up

Press `Ctrl+C` to stop the session. AWS resources stay in place. Delete the dev stack when you no longer need it or its data.

```bash
npx stacktape delete --project my-app --stage local --region eu-west-1 --profile my-dev-account
```

Check [`npx stacktape dev network`](/cli/dev-network) before deleting the shared dev network in case teammates still use it.

## Coding-agent mode

Pass `--agent` to start a background session. Coding agents can inspect logs and trigger rebuilds through a local HTTP API (ports start at 7331).

```bash
npx stacktape dev --project my-app --stage local --region eu-west-1 --profile my-dev-account --resources all --agent
```

Stop a background session with [`npx stacktape dev stop`](/cli/dev-stop). See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) and the [Dev mode overview](/local-development/dev-mode-overview).
