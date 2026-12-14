# Develop and redeploy

Redeploy the same stage to update your live URL, or run [dev mode](#start-dev-mode) on a separate stage for fast local iteration. Commands below assume `projectName` and `region` are declared in `stacktape.ts`.

## Redeploy a code change

Edit your code and redeploy the same stage:

```bash cli-check=defaults:region
npx stacktape deploy --stage dev
```

For eligible code-only changes, Stacktape skips CloudFormation and updates the workload directly — no flag needed:

- **Lambda functions** and their shared layers update directly in seconds.
- **Container services** built by Stacktape roll out a new image through ECS. Eligible Node.js and Python Fargate web services can opt into [in-place code swap](/deployment-and-lifecycle/code-swap).


Look for `Updated 1 workload` and `DEPLOYMENT SUCCESSFUL`. Infrastructure changes, gradual deployments, and some layer changes trigger a full CloudFormation update (pass `--full` to force one). See [Fast deployments](/cli/deploy#fast-deployments).

Preview infrastructure changes before deploying with [`npx stacktape diff`](/cli/diff) (it checks `$Secret()` and `$SsmParam()` references first and can prompt to create missing values):

```bash cli-check=defaults:region
npx stacktape diff --stage dev
```

## Read logs and metrics

**In the Console:** click a resource on your stage's **Overview** and open its **Logs** tab (or use **Observability → Logs**) to filter and search its CloudWatch logs. Open **Observability → Metrics** for CPU, errors, and latency charts.


**In the CLI:** pass a resource name from your config to tail [CloudWatch logs](/cli/logs) (prints up to 100 events from the last hour and follows new lines until `Ctrl+C`):

```bash cli-check=defaults:region
npx stacktape logs api --stage dev
```

- `--since 30m` — change the lookback window (`s`, `m`, `h`, `d`, or ISO date)
- `--filter "ERROR"` — filter events in CloudWatch before returning them
- `--follow=false` — print matching events and exit (piped output exits automatically)
- `--container <name>` — select a container inside a multi-container workload

For CloudWatch metrics in the terminal, run [`npx stacktape metrics`](/cli/metrics).

## Deploy another stage

Each stage is an independent CloudFormation stack named `{projectName}-{stage}` with its own AWS resources and URLs. Change `--stage` to spin up another environment from the same config:

```bash cli-check=defaults:region
npx stacktape deploy --stage staging
```

AWS bills each stage separately, even when they share a VPC. When you no longer need a test stage, back up any data you want to keep, then delete it from the stage's **Settings** tab in the Console (**Delete stage**) or from the CLI:

```bash cli-check=defaults:region
npx stacktape delete --stage staging
```

## Start dev mode

[Dev mode](/cli/dev) creates its own billable AWS stack, even when named `local`. Keep `dev` for regular deploys and use a separate stage like `local` (or `dev-alice` on a team) for development — `dev` and `deploy` refuse to update each other's stacks.

```bash cli-check=defaults:region
npx stacktape dev --stage local --watch
```


### What runs locally vs in AWS

| Resource type | Where it runs | How code changes apply |
| --- | --- | --- |
| Container services | Docker on your machine | Rebuild and restart on save with `--watch` |
| SSR frontends and hosting buckets with dev settings | Local dev server | Framework hot-reloads changes |
| Supported [local databases and caches](/local-development/local-databases) | Docker on your machine | Data persists under `.stacktape/dev-data/{stage}/` |
| Lambda functions | AWS | Rebuild locally and update function on save with `--watch` |
| Batch jobs | AWS | Restart dev mode to update images |
| API Gateways, buckets, and queues | AWS | Restart dev mode for config changes |

Dev mode injects connection variables such as `STP_DATABASE_CONNECTION_STRING`. Lambda functions reach local databases through a shared [dev network](/cli/dev-network) EC2 instance in your AWS account and region. Docker is required for local containers and databases (and some Lambda builds).

In the terminal UI, press `Ctrl+R` to rebuild one workload, `Ctrl+A` for all, and `Tab` to switch between Overview and logs. Restart dev mode after editing `stacktape.ts`.

### Everyday dev flags

| Flag | What it does |
| --- | --- |
| `--resources all` or `--resources api,database` | Skips the interactive picker and runs all or selected resources |
| `--skip-resources <names>` | Excludes specific resources from startup |
| `--watch` | Rebuilds selected containers and Lambda functions on save |
| `--fresh-db` | Deletes stored data for local databases at startup ([check what resets](/local-development/local-databases#resetting-local-data)) |
| `--remote-resources <names>` | Runs a named database or cache in AWS instead of Docker (incurs AWS charges, starts empty) |
| `--public <names>` | Exposes local web services or frontends on a stable HTTPS URL (for webhooks or mobile testing) |

### Stopping and cleaning up

Press `Ctrl+C` to stop the session. AWS resources stay in place until you delete the dev stack:

```bash cli-check=defaults:region
npx stacktape delete --stage local
```

Check [`npx stacktape dev network`](/cli/dev-network) before deleting the shared dev network in case teammates still use it.

## Coding-agent mode

Pass `--agent` to run dev mode in the background so coding agents can inspect logs and trigger rebuilds over a local HTTP API (ports start at 7331):

```bash cli-check=defaults:region
npx stacktape dev --stage local --resources all --agent
```

Stop a background session with [`npx stacktape dev stop`](/cli/dev-stop). See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) and [Dev mode overview](/local-development/dev-mode-overview).
