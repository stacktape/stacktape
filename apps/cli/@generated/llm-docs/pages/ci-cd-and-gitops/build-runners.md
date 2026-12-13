# Build Runners

Stacktape Console runs GitOps deployments on EC2 in your connected AWS account. Deployments for the same project, account and region share one runner. Deploying that project to another region or account through GitOps uses a separate runner.

The runner keeps dependency and build caches on a separate persistent EBS volume between runs. By default, it stops after 15 minutes without active work (hibernating where EC2 supports it) so compute charges stop while idle. The next job wakes the instance and reuses its caches.

## When the runner is used

The EC2 runner executes work started by Stacktape Console:

- deployments triggered by Git pushes or pull requests
- deployments and stage deletions started from the Console
- self-hosted GitHub Actions jobs when enabled for the project
- hosted [AI incident runs](/observability/incident-ai) you start in the Console

By default, [`stacktape deploy`](/cli/deploy) builds on the machine or [CI worker](/ci-cd-and-gitops/custom-ci-cd) that invokes it. With `--runner ec2`, the runner builds the current Git commit. Uncommitted changes stay local.

## Runner configuration

Open **Runners** in the Stacktape Console, select a runner, and open its **Settings** tab to configure the instance size, build cache growth limit, idle policy, and project setup commands. Changes to size, cache limit, and idle policy apply across all of the project's runner locations.

### Instance types

| Instance type | vCPU | Memory |
| --- | --- | --- |
| `m6a.large` | 2 | 8 GiB |
| `m6a.xlarge` | 4 | 16 GiB |
| `c7a.xlarge` | 4 | 8 GiB |
| `c7a.2xlarge` | 8 | 16 GiB |
| `c7a.4xlarge` | 16 | 32 GiB |
| `c7a.8xlarge` | 32 | 64 GiB |

With **Instance size** set to **Automatic**, the regional default is `c7a.2xlarge` or `c6i.2xlarge` (8 vCPU, 16 GiB of memory). The table lists the six sizes you can select explicitly.

- **`c7a`** instances give more CPU per GiB of memory for compiling code and building container images.
- **`m6a`** instances give more memory per vCPU for memory-heavy builds.

Changing the instance type replaces the EC2 instance once active work finishes and keeps the separate cache volume.

### Runner region

Each runner launches in the AWS account and region of the Git deployment rule (or GitHub Actions runner setting) that uses it.

### Setup commands

Setup commands are shell commands that each deployment on a runner runs before `stacktape deploy`, in a fresh checkout
of your code. Use them to install tools your build needs, point a package manager at a private registry, or export
environment variables for the build (`export NAME=value`).

- **Every project:** owners and admins edit them with the **Setup commands** button at the top of the **Runners** page.
- **One project:** edit them on the **Settings** tab of the project's runner. They run after the commands for every
  project.

The commands run in order in Bash as a user without root, so install tools into the home directory (for example
`pip install --user` or `npm install -g`). If a command fails, the deployment stops and its log shows the output.
Deletes, rollbacks and GitHub Actions jobs do not run setup commands. A line starting with `#` names the commands under
it, and a blank line starts a new group. Keep the commands deterministic, pin tool versions and do not print secrets.

## Lifecycle and cost

When you add the project's first Git deployment in an AWS account and region, Stacktape prepares the runner in the background. It stops the instance after setup unless a job is waiting or you've chosen to keep it running. The next job wakes the runner.

By default, Stacktape stops the instance after 15 minutes without active work, using EC2 hibernation where the instance type supports it and falling back to an ordinary stop otherwise. On the runner's **Settings** tab, you can change the idle timeout (presets from 5 minutes to 24 hours) or set it to stay running.

You pay AWS directly for the runner in your account:

- EC2 compute while the instance is running (including brief preparation on setup)
- EBS storage while the runner exists, including while stopped or hibernated: the default 50 GiB gp3 root disk and 50 GiB gp3 cache disk cost about **$8.80/month in Ireland** (`eu-west-1`)
- ordinary AWS data transfer and CloudWatch logging charges

The **Runners** page shows regional EC2 and EBS estimates. For current rates, use the [AWS Pricing Calculator](https://calculator.aws/). Deleting the project removes the runner, its cache disk and its IAM role. Removing the last Git deployment in that account and region also schedules cleanup once work finishes, unless GitHub Actions still uses that runner.

## Build caches

The runner keeps package-manager, BuildKit, and Docker image caches on an encrypted gp3 cache volume separate from the root toolchain disk. It starts at 50 GiB and expands automatically in steps up to 200 GiB by default; you can adjust the cap between 50 GiB and 2000 GiB on the runner's **Settings** tab. Because EBS volumes cannot shrink in place, lowering the cap limits future growth but leaves allocated storage unchanged.

Each slot has its own work directory, rootless Docker daemon and cache quota. Slots share the host's network and kernel. For builds on your own machine or CI worker, `--no-cache` forces Stacktape to rebuild compute artifacts. `--runner ec2` ignores `--no-cache`, so the runner keeps its caches.

## FAQ

### Do I need a Console runner for custom CI/CD?

No. GitHub Actions, GitLab CI, CircleCI, and other custom pipelines can run the Stacktape CLI on their own workers. The Console runner is for GitOps deployments, Console-started operations, `deploy --runner ec2`, and optional [self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners).

### What instance type should I choose?

Start with **Automatic**. Drop to `m6a.large` or `c7a.xlarge` for lightweight builds, move up in `c7a` when compilation or container builds are CPU-bound, or pick `m6a` when builds run short on memory.

### What happens when the runner is idle?

By default, Stacktape stops (and hibernates, where supported) the EC2 instance after 15 minutes with no active jobs. Compute billing stops while the root and cache EBS volumes stay billed so caches survive. You can change the timeout (5 minutes to 24 hours) or keep the runner running on the **Settings** tab.

### Can deployment and GitHub Actions jobs run at the same time?

Yes. Each runner has four isolated execution slots: two for deployments and two for background work (such as GitHub Actions jobs). One deployment and two background jobs, or two deployments when no background jobs are running, can run together. Deployments reserve memory and get CPU priority; additional work waits for a free slot, and deployments to the same stage run one at a time.
