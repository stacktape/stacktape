# Self-Hosted GitHub Actions Runners

Stacktape runs GitHub Actions jobs for private repositories on your project's EC2 runner in your connected AWS account. The runner comes with build tools and keeps caches on EBS between jobs.

GitHub Actions jobs share the EC2 runner with Console deployments in the same project, account and region. See [Build runners](/ci-cd-and-gitops/build-runners) for runner sizing, cache limits, and cost details.

## When to use

- **Slow builds on hosted runners:** the Console offers instances with up to 32 vCPU. Docker layers and package caches persist on EBS between runs. Check [how much CPU and memory each job gets](#hibernation-and-lifecycle) when sizing your runner.
- **High-volume workflows:** EC2 per-second billing while the runner is active can cost less than GitHub-hosted runner minutes at high volume, and the instance stops automatically when idle (15 minutes by default).

## When NOT to use

Skip self-hosted runners if:

- Your repository is public (Stacktape self-hosted runners support private GitHub repositories only).
- Your workflows finish in under 5 minutes on `ubuntu-latest` and hosted minutes are not a cost issue.
- You only need deploy-on-push and PR previews: [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) needs no workflow file at all.

## How it works

The Stacktape GitHub App listens for `workflow_job` webhooks from your repository. When a job is queued with the `stacktape` label:

1. **Verifies the project and trust rules:** matches the repository to the single Stacktape project with an enabled GitHub Actions runner configuration. Public repositories, archived repositories, workflows from forks, and `pull_request_target` events are rejected. Stacktape asks GitHub to cancel the whole workflow run.
2. **Prepares the EC2 runner:** starts or resumes the project's EC2 instance in its configured AWS account and region, and allocates one of the runner's two background execution slots.
3. **Registers a single-use JIT runner:** requests a Just-In-Time runner configuration from GitHub with labels `self-hosted`, `linux`, `x64`, and `stacktape`.
4. **Dispatches the job over SSM:** starts the ephemeral GitHub Actions runner agent inside an isolated Linux user and rootless Docker daemon, passing a job-scoped Stacktape token so Stacktape CLI commands authenticate automatically.

Duplicate webhook deliveries from GitHub are deduplicated so a job is not started twice. After the idle timeout (15 minutes by default, configurable in the Console), Stacktape hibernates the instance where EC2 supports it, or stops it normally otherwise.


## Flow
1. **Workflow queued**: GitHub sends a workflow_job webhook with the 'stacktape' label to the Stacktape GitHub App.
2. **Trust verified**: Stacktape checks the private repository, the workflow event and the source of the code. Exactly one linked project must have the runner enabled.
3. **Runner prepared**: Stacktape wakes or launches the project's EC2 runner and allocates a background execution slot.
4. **JIT runner dispatched**: A single-use GitHub JIT runner starts via SSM in an isolated user slot and runs your job steps.
5. **Idle stop**: After 15 minutes idle (configurable), the instance hibernates or stops while keeping its EBS cache.


## Setting up

### Prerequisites

1. **A private, unarchived GitHub repository** with the Stacktape GitHub App installed. If you already use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console), the app is installed.
2. **An active connected AWS account** in the Stacktape Console. See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).
3. **A Stacktape project** linked to that GitHub repository. If several projects link to the same repository, enable the runner on exactly one of them.

### Configuring the runner

Open **Runners** in the Stacktape Console, select the project's runner for the AWS account and region you want jobs to run in, and open its **Settings** tab:

- Under **GitHub Actions**, turn on **Run jobs on this runner**. If jobs already run in another location, click **Use this runner instead** on the location you want GitHub Actions jobs to target.
- Choose the project's **Instance size** (default **Automatic**), **When idle** policy (15 minutes by default, presets from 5 minutes to 24 hours, or **Keep running**) and **Build cache limit** (50 to 2000 GiB, default 200 GiB).

### Using the runner in a workflow

Add the `self-hosted` and `stacktape` labels to your workflow's `runs-on` key:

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

Stacktape handles only jobs whose `runs-on` labels include `stacktape`. Jobs without that label route normally to GitHub-hosted or other runners.

Each job receives a token (`STACKTAPE_GITHUB_ACTIONS_TOKEN`) that the CLI exchanges for credentials scoped to the project and connected AWS account. You don't need `STACKTAPE_API_KEY` or AWS keys in GitHub Secrets for `stacktape deploy` or `stacktape delete`. The job runs as an unprivileged user without access to the EC2 instance role, so configure AWS credentials separately for steps that call AWS directly.

## Instance types

**Automatic** uses the regional default, `c7a.2xlarge` or `c6i.2xlarge` (8 vCPU and 16 GiB of memory). The Console also offers six explicit sizes:

| Instance | vCPU | RAM | Best for |
|----------|------|-----|----------|
| `m6a.large` | 2 | 8 GiB | Light workflows, simple deploys |
| `m6a.xlarge` | 4 | 16 GiB | Medium builds with moderate dependencies |
| `c7a.xlarge` | 4 | 8 GiB | CPU-bound builds (Go, Rust compilation) |
| `c7a.2xlarge` | 8 | 16 GiB | Docker builds and large Node.js projects |
| `c7a.4xlarge` | 16 | 32 GiB | Large monorepos, parallel test suites, heavy multi-stage Docker builds |
| `c7a.8xlarge` | 32 | 64 GiB | Very large compilations and heavy container packaging |

`c7a` instances are compute-optimized. Choose `m6a` for more memory per vCPU.

## Pre-installed tools

Your workflow steps can use these pre-installed tools without extra setup:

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

If your workflow needs another tool, install it in a workflow step. Project setup commands configured on the **Runners** page run only for Console deployments, not for GitHub Actions jobs.

## Hibernation and lifecycle

- **Active:** one deployment can run alongside two background jobs (GitHub Actions jobs or hosted incident runs). Two deployments can run together when no background jobs are running. Each slot has a separate Linux user and rootless Docker daemon. On the default 16 GiB instance, each background job gets up to 3.5 GiB of memory. During a deployment, each background job is capped at one CPU core.
- **Hibernated / stopped:** after 15 minutes with no active work (configurable between 5 minutes and 24 hours, or keep running), Stacktape hibernates the instance where EC2 supports it, or stops it normally otherwise.
- **Resumed / cold-started:** when a `stacktape`-labeled job arrives, Stacktape wakes the existing instance (preserving RAM after hibernation and EBS caches in all cases) or launches a new one if none exists yet.

## Cost

You pay AWS directly for EC2 per-second compute while the runner is active plus EBS storage while it exists (including while hibernated or stopped). The default 50 GiB gp3 root disk and 50 GiB gp3 cache disk cost about **$8.80/month in Ireland** (`eu-west-1`); the cache disk expands in steps up to 200 GiB by default (configurable 50–2000 GiB). The Console's **Runners** page shows regional cost estimates.

## Self-hosted runners vs other CI/CD options

See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console), [Build runners](/ci-cd-and-gitops/build-runners), and [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for details on each option.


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

Pair this with a cleanup workflow that runs on PR close (`--yes` is required in CI so `delete` does not fail with `CONFIRMATION_REQUIRED`):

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

See [Stacks per Git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for naming conventions and cleanup strategies.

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

Within a single workflow, you can run lightweight checks on hosted runners and reserve the Stacktape runner for heavy builds or deploys:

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

To stop running GitHub Actions jobs on the Stacktape runner, open **Runners** in the Console, select the runner, open **Settings**, and turn off **Run jobs on this runner** under **GitHub Actions**.

If no other matching project has the runner enabled, Stacktape rejects new jobs that request the `stacktape` label and asks GitHub to cancel the workflow run. Switch `runs-on` to a hosted worker such as `ubuntu-latest` before disabling the runner.

## FAQ

### When should I use self-hosted runners vs GitHub-hosted runners?

Use self-hosted runners when builds need larger instances, benefit from persistent Docker and package caches, or run enough minutes that EC2 per-second pricing beats GitHub-hosted minutes. Use hosted runners for public repositories or short, infrequent workflows.

### Do I need to store AWS credentials or a Stacktape API key in GitHub Secrets?

The runner provides a job token for Stacktape deployments. For steps that call `aws` directly, configure AWS credentials separately. The runner's instance role is unavailable to workflow steps.

### How fast does the runner start, and why does my job still wait?

Even when the EC2 instance is already running, Stacktape registers a single-use JIT runner with GitHub and dispatches it via SSM before your steps start, which adds a short startup delay. Waking a hibernated or stopped instance takes longer, and if both background slots are already busy, a new job waits until a slot opens.

### How does Stacktape decide which AWS region the runner uses, and why might it fail?

Enabling **Run jobs on this runner** saves the runner's AWS account and region. If an enabled configuration lacks an account, Stacktape uses the oldest active account connection. Without a saved region, it checks the project's deployment regions, then its default region. If neither gives a region, Stacktape asks GitHub to cancel the workflow run.

### Should I use self-hosted runners or GitOps with Console?

Use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) if you only need deploy-on-push and PR previews with no workflow files. Use self-hosted runners when you need full GitHub Actions workflows (tests, matrix builds, approvals) running on your own EC2 compute in AWS.

### How do I troubleshoot a failed or cancelled runner job?

Check the GitHub Actions job log first for step errors. If the workflow run was cancelled before starting, check these common causes:

- the repository is public or archived, or the run came from a fork or `pull_request_target` event
- **Run jobs on this runner** is disabled, or more than one project linked to the same repository has it enabled
- the connected AWS account is inactive or disconnected, or no runner region could be resolved
