# Build Runners

Stacktape Console runs GitOps deployments, Console-started operations, and self-hosted GitHub Actions jobs on an EC2 instance in your AWS account. One runner serves a project in a given AWS account and region; deploying that project to another account or region uses a separate runner.

The runner keeps dependency and Docker build caches on a persistent EBS volume and stops after 15 minutes idle by default (hibernating where EC2 supports it) so compute charges pause between runs.

## When the runner is used

The EC2 runner executes work started from Stacktape Console:

- GitOps deployments triggered by pushes or pull requests
- Deployments and stage deletions started in the Console
- [Self-hosted GitHub Actions jobs](/ci-cd-and-gitops/self-hosted-github-actions-runners) when enabled for the project
- Hosted [AI incident runs](/observability/incident-ai) started from the Console

From your terminal or [custom CI](/ci-cd-and-gitops/custom-ci-cd), [`stacktape deploy`](/cli/deploy) builds locally by default. Pass `--runner ec2` to build the current Git commit on the project's EC2 runner instead (uncommitted local changes are not included).

## Runner configuration

In the Console sidebar, open **Configuration → Runners**, select a runner, and open its **Settings** tab. Under **Machine**, configure the instance size, idle policy, and build cache limit, then click **Save changes**. Machine settings apply across all of the project's runner locations.


Owners and Admins can also open the runner's **Terminal** tab for an SSM shell on the machine (new jobs wait until the session ends).

### Instance types

With **Instance size** set to **Automatic**, Stacktape uses the regional default `c7a.2xlarge` or `c6i.2xlarge` (8 vCPU, 16 GiB memory). You can pick any of these six sizes explicitly:

| Instance type | vCPU | Memory | Best for |
| --- | --- | --- | --- |
| `m6a.large` | 2 | 8 GiB | Lightweight builds |
| `m6a.xlarge` | 4 | 16 GiB | Memory-heavy medium builds |
| `c7a.xlarge` | 4 | 8 GiB | Small CPU-bound builds |
| `c7a.2xlarge` | 8 | 16 GiB | General Docker and Node.js builds (default size) |
| `c7a.4xlarge` | 16 | 32 GiB | Large monorepos and multi-stage containers |
| `c7a.8xlarge` | 32 | 64 GiB | Heavy compilation and container packaging |

You pay for the hours the runner runs, so a larger size that finishes sooner doesn't have to cost more:


`c7a` gives more CPU per GiB of memory; `m6a` gives more memory per vCPU. Changing the size replaces the EC2 instance after active work finishes and keeps the cache volume intact.

### Runner region

Each runner launches in the AWS account and region of the Git deployment rule (or GitHub Actions runner setting) that uses it.

### Setup commands

Setup commands run in Bash inside a fresh checkout before `stacktape deploy` on the runner. Use them to install build tools, configure a private package registry, or `export NAME=value` for the build.

- **Every project in the organization:** Owners and Admins edit these from the **Setup commands** button at the top of **Configuration → Runners** (or under **Setup commands → Every project in the organization** on any runner's **Settings** tab).
- **One project:** edit under **Setup commands** on the project runner's **Settings** tab. Project commands run after organization commands.

Key behavior:

- Commands run top to bottom as a non-root user (install tools into the home directory, such as `pip3 install --user` or `npm install -g`), up to 8,000 characters per scope.
- Lines starting with `#` label command groups; blank lines separate groups.
- If any command fails, the deployment stops and logs the output.
- Deletes, rollbacks, and GitHub Actions jobs skip setup commands. Pin tool versions and never print secrets.

## Lifecycle and cost

Adding a project's first Git deployment in an AWS account and region prepares the runner in the background, then stops it until work arrives (unless **When idle** is set to **Keep running**).

By default, Stacktape stops the runner after 15 minutes with no active work (using EC2 hibernation where supported, otherwise a regular stop), so a busy hour costs a little more than its jobs. Under **Settings → Machine → When idle**, choose presets from 5 minutes to 24 hours, or **Keep running**.


> Picture: An example hour on one runner. Two deployments and two GitHub Actions jobs overlap in its four slots between minute 4 and minute 42. AWS bills the instance from its start until minute 57, 15 minutes after the last job ends, and then it stops.


You pay AWS directly:

- **EC2 compute:** billed while running (including brief setup preparation).
- **EBS storage:** billed while the runner exists, including while stopped: about **$8.80/month in Ireland** (`eu-west-1`) for the default 50 GiB gp3 root disk and 50 GiB gp3 cache disk.
- **Transfer and logs:** standard AWS data transfer and CloudWatch logging charges.

**Configuration → Runners** shows regional cost estimates. Deleting the project, or removing the last Git deployment in that account and region when GitHub Actions doesn't use the runner, removes the runner, its disks, and its IAM role once running jobs finish.

## Build caches

Package-manager, BuildKit, and Docker caches live on a separate encrypted gp3 volume. It starts at 50 GiB and auto-expands in steps up to 200 GiB by default (configurable from 50 to 2,000 GiB under **Settings → Machine → Build cache limit**). Files unused for 14 days are removed. Because EBS volumes cannot shrink in place, lowering the limit stops future growth without shrinking already-allocated storage.

Each execution slot has its own work directory, rootless Docker daemon, and cache quota while sharing the host kernel and network. `--no-cache` forces local or custom-CI rebuilds, but `--runner ec2` ignores `--no-cache` so the runner keeps its caches.

## FAQ

### Do I need a Console runner for custom CI/CD?

No. GitHub Actions, GitLab CI, CircleCI, and other pipelines run the Stacktape CLI on their own workers. The EC2 runner is for Console GitOps, Console-started operations, `deploy --runner ec2`, and optional [self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners).

### What instance type should I choose?

Start with **Automatic**. Drop to `m6a.large` or `c7a.xlarge` for light builds, scale up in `c7a` for CPU-bound compilation or Docker builds, or pick `m6a` when builds hit memory limits.

### Can deployment and GitHub Actions jobs run at the same time?

Yes. Each runner has four slots: two for deployments and two for background work (GitHub Actions jobs or AI runs). One deployment plus two background jobs, or two deployments with no background jobs, can run concurrently; deployments get reserved memory and CPU priority, and same-stage deploys always run one at a time.
