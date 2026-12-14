# Self-Hosted GitHub Actions Runners

Stacktape runs GitHub Actions jobs for private repositories on your project's EC2 runner in your AWS account. The runner comes with pre-installed build tools, keeps Docker and package caches on EBS between runs, and stops automatically when idle.

GitHub Actions jobs share the project's EC2 runner with Console deployments in the same AWS account and region. See [Build runners](/ci-cd-and-gitops/build-runners) for shared runner architecture, cache limits, and cost details.

## When to use

- **Slow builds on hosted runners:** pick EC2 instances up to 32 vCPU with persistent EBS Docker and dependency caches between runs. Check [slot resource limits](#hibernation-and-lifecycle) when sizing.
- **High-volume workflows:** per-second EC2 billing while active can cost less than GitHub-hosted runner minutes, and the runner stops after 15 minutes idle by default.

## When NOT to use

Skip self-hosted runners when:

- Your repository is public (only private, unarchived GitHub repositories are supported).
- Your workflows finish in under 5 minutes on `ubuntu-latest` and hosted minutes aren't a bottleneck.
- You only want push-to-deploy and PR previews: [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) needs no workflow file at all.

## How it works

When a GitHub Actions job is queued with the `stacktape` label, the Stacktape GitHub App receives a `workflow_job` webhook (duplicate deliveries are deduplicated):

1. **Verifies trust rules:** matches the repository to the single linked Stacktape project with GitHub Actions enabled. Public repos, archived repos, fork workflows, and `pull_request_target` events are rejected, and Stacktape asks GitHub to cancel the workflow run.
2. **Prepares the EC2 runner:** starts or wakes the project's EC2 instance in its configured AWS account and region and reserves one of its two background slots.
3. **Registers a single-use JIT runner:** requests a Just-In-Time runner configuration from GitHub with labels `self-hosted`, `linux`, `x64`, and `stacktape`.
4. **Dispatches over SSM:** launches the ephemeral runner agent inside an isolated Linux user with its own rootless Docker daemon and a job-scoped Stacktape token so Stacktape CLI commands authenticate automatically.


## Flow
1. **Workflow queued**: GitHub sends a workflow_job webhook with the 'stacktape' label to the Stacktape GitHub App.
2. **Trust verified**: Stacktape checks the private repository, workflow event, and source. Exactly one linked project must have the runner enabled.
3. **Runner prepared**: Stacktape wakes or launches the project's EC2 runner and allocates a background execution slot.
4. **JIT runner dispatched**: A single-use GitHub JIT runner starts via SSM in an isolated user slot and runs your job steps.
5. **Idle stop**: After 15 minutes idle (configurable), the instance hibernates or stops while keeping its EBS cache.


## Setting up

### Prerequisites

1. **A private, unarchived GitHub repository** with the Stacktape GitHub App connected under **Configuration → Git connections**.
2. **A Stacktape project** linked to that repository. If multiple projects link to the same repository, enable the runner on only one of them.

### Configuring the runner

In the Console sidebar, open **Configuration → Runners**, select the project's runner for the AWS account and region you want jobs to run in, and open its **Settings** tab:

1. Under **GitHub Actions**, turn on **Run jobs on this runner** (if jobs already run on another location, click **Use this runner instead**).
2. Under **Machine**, adjust **Instance size** (default **Automatic**), **When idle** (default 15 minutes; presets from 5 minutes to 24 hours or **Keep running**), and **Build cache limit** (50 to 2,000 GiB, default 200 GiB), then click **Save changes**.


### Using the runner in a workflow

Set `runs-on: [self-hosted, stacktape]` on the jobs you want Stacktape to run:

```yaml
name: Deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - name: Deploy to production
        run: npx stacktape deploy --stage production --region us-east-1
```

Jobs without the `stacktape` label route normally to GitHub-hosted or other runners.

Each job automatically receives `STACKTAPE_GITHUB_ACTIONS_TOKEN`, which the CLI exchanges for credentials scoped to the project and connected AWS account. No `STACKTAPE_API_KEY` or AWS keys are needed in GitHub Secrets for Stacktape commands. Because the job runs as an unprivileged user without access to the EC2 instance role, steps that call `aws` directly must still configure AWS credentials.

## Instance types

**Automatic** picks the regional default `c7a.2xlarge` or `c6i.2xlarge` (8 vCPU, 16 GiB RAM). Six explicit sizes are available:

| Instance | vCPU | RAM | Best for |
|----------|------|-----|----------|
| `m6a.large` | 2 | 8 GiB | Light workflows, simple deploys |
| `m6a.xlarge` | 4 | 16 GiB | Medium builds with moderate dependencies |
| `c7a.xlarge` | 4 | 8 GiB | CPU-bound builds (Go, Rust compilation) |
| `c7a.2xlarge` | 8 | 16 GiB | Docker builds and large Node.js projects |
| `c7a.4xlarge` | 16 | 32 GiB | Large monorepos, parallel tests, multi-stage Docker builds |
| `c7a.8xlarge` | 32 | 64 GiB | Heavy compilations and container packaging |

## Pre-installed tools

| Tool | Notes |
|------|-------|
| **Node.js** | Pre-installed with npm |
| **Bun** | Pre-installed |
| **Go** | Pre-installed |
| **Java** | Amazon Corretto 11, 17, and 21 (21 default) |
| **Python 3** | Pre-installed with pip |
| **Docker** | Rootless Docker daemon per execution slot |
| **AWS CLI** | Pre-installed |
| **Git** | Pre-installed |

Install any additional tools in your workflow steps. Setup commands configured on the **Runners** page apply only to Console deployments, not GitHub Actions jobs.

## Hibernation and lifecycle

- **Concurrency and limits:** one deployment can run alongside two background jobs (GitHub Actions jobs or AI incident runs), or two deployments when no background jobs are running. Each slot runs under a separate Linux user and rootless Docker daemon. On the default 16 GiB instance, each background job gets up to 3.5 GiB of memory and is capped at one CPU core while a deployment is running.
- **Idle stop:** after 15 minutes with no active work (configurable from 5 minutes to 24 hours, or **Keep running**), Stacktape hibernates the instance where EC2 supports it, or stops it normally.
- **Wake:** the next `stacktape`-labeled job wakes the existing instance (preserving EBS caches, plus RAM after hibernation) or launches a new one.

## Cost

You pay AWS directly for per-second EC2 compute while running plus EBS storage while the runner exists: about **$8.80/month in Ireland** (`eu-west-1`) for the default 50 GiB root + 50 GiB gp3 cache disks (cache auto-expands up to 200 GiB by default, configurable 50–2,000 GiB). Check **Configuration → Runners** for regional estimates.

## Self-hosted runners vs other CI/CD options


## Feature Comparison

| Feature | Self-hosted runners | GitOps with Console | Custom CI/CD |
| --- | --- | --- | --- |
| Pipeline customization | Full GitHub Actions (private repos) | None: git event triggers deploy | Full: any CI system |
| Pre-deploy testing | yes | no | yes |
| Setup effort | Enable in Console + workflow YAML | Configure in Console only | Write workflow file |
| Compute options | Up to 32 vCPU | Same EC2 runner (up to 32 vCPU) | Varies by CI provider |
| Cost model | EC2 per-second + EBS | EC2 per-second + EBS | CI provider minutes |


## Example workflows

### Deploy on push to main

```yaml
name: Deploy production
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: bun install
      - run: bun run test
      - run: npx stacktape deploy --stage prod --region us-east-1
```

### PR preview stages

```yaml
name: PR Preview
on:
  pull_request:
    types: [opened, synchronize]
jobs:
  preview:
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: bun install
      - run: bun run test
      - run: npx stacktape deploy --stage "pr-${{ github.event.pull_request.number }}" --region us-east-1
```

Pair with a cleanup workflow on PR close (`--yes` avoids `CONFIRMATION_REQUIRED` in CI):

```yaml
name: Cleanup PR Preview
on:
  pull_request:
    types: [closed]
jobs:
  cleanup:
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: npx stacktape delete --stage "pr-${{ github.event.pull_request.number }}" --region us-east-1 --yes
```

See [Stacks per Git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for naming and cleanup details.

### Running tests before deploy

```yaml
name: Test and Deploy
on:
  push:
    branches: [main]
jobs:
  test:
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: bun install
      - run: bun run typecheck
      - run: bun run lint
      - run: bun run test
  deploy:
    needs: test
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: npx stacktape deploy --stage prod --region us-east-1
```

## Mixing with hosted runners

Run light checks on `ubuntu-latest` and reserve the Stacktape runner for heavy builds or deploys:

```yaml
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm run lint

  deploy:
    needs: lint
    runs-on: [self-hosted, stacktape]
    steps:
      - uses: actions/checkout@v4
      - run: npx stacktape deploy --stage prod --region us-east-1
```

## Disabling the runner

Open **Configuration → Runners**, select the runner, open **Settings**, and turn off **Run jobs on this runner** under **GitHub Actions**.

Switch your workflow's `runs-on` back to a hosted runner (such as `ubuntu-latest`) first: once disabled, Stacktape rejects new jobs requesting the `stacktape` label and asks GitHub to cancel the workflow run.

## FAQ

### Do I need to store AWS credentials or a Stacktape API key in GitHub Secrets?

Not for Stacktape CLI commands: the runner injects a scoped job token automatically. Steps that call the `aws` CLI directly still need AWS credentials because workflow jobs cannot access the EC2 instance role.

### How fast does the runner start, and why does my job still wait?

Even on a running instance, Stacktape registers a single-use JIT runner with GitHub and dispatches it via SSM, adding a short startup delay. Waking a stopped or hibernated instance takes longer, and a third concurrent background job waits until one of the two background slots opens.

### How do I troubleshoot a failed or cancelled runner job?

Check the GitHub Actions job log for step errors. If GitHub cancelled the workflow before it started, check that the repo is private and unarchived, the event isn't a fork or `pull_request_target`, **Run jobs on this runner** is enabled on exactly one project linked to that repo, and the runner's AWS account connection is active with a valid region.
