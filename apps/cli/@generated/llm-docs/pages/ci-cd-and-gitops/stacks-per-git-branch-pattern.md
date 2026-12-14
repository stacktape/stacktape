# Stacks per Git Branch Pattern

The stacks-per-branch pattern maps Git branches and pull requests to isolated Stacktape stages. Each branch or PR gets its own deployed compute, databases, and endpoints from the same config file, automated with [GitOps in the Console](/ci-cd-and-gitops/gitops-with-console) or [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).


## How the pattern works

Within a project, AWS account, and region, the stage name (`prod`, `staging`, `pr-42`) separates one deployed stack from another.

| Shape | Git event | Stage name | Lifecycle |
|-------|-----------|-----------|-----------|
| **Long-lived branches** | Push to `main`, `develop` | Fixed name (`prod`, `staging`) | Permanent; updated on every push |
| **PR previews** | PR opened against `main` | `pr-{number}` (e.g. `pr-42`) | Ephemeral; deleted on PR close by default |
| **Feature branches** | Push to `feat/auth` | Short name (`auth`) | Medium-lived; delete after merge |

## Long-lived branch stages

Map permanent branches to permanent stages:

| Branch | Stage | Purpose |
|--------|-------|---------|
| `main` | `prod` | Production, updated on merge |
| `develop` | `staging` | Pre-production integration and QA |
| `release-v2` | `release` | Release candidate testing |

Stage names don't need to match branch names. Console Git deployments watch an exact branch name; for wildcard matching (such as `release-*`), use custom CI/CD.

### Setting up with GitOps

In the Console, open the project, click the gear icon (**Project settings**), choose **Configure Git deployments**, and click **New Git deployment**. Select **Push to a branch**, pick the branch, enter the stage name under **Deploys stage**, confirm the AWS account and region, and click **Create Git deployment**. Tag pushes and branch deletions are ignored. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for the full setup.

### Setting up with custom CI/CD

Pass a fixed stage name or derive it from your CI branch variable (runs on your CI worker instead of the project's EC2 runner):

```bash
npx stacktape deploy --stage prod --region eu-west-1
```

Or dynamically from the branch:

```bash
npx stacktape deploy --stage "${GITHUB_REF_NAME}" --region eu-west-1
```


> **Warning:** Sanitize raw branch names before passing them to `--stage`: lowercase letters, numbers, and dashes only (`[a-z0-9-]+`), at least 2 characters, with `{projectName}-{stage}` at most 128 characters. Convert uppercase letters to lowercase and replace `/` and `_` with `-`.


## PR preview environments

PR previews give every pull request its own live stage so reviewers test against real AWS resources instead of colliding on shared staging.

### How PR previews work with GitOps

In the project's **Git deployments** page, create a rule with **Pull request opened** and select the target branch (such as `main`). Works identically on GitHub, GitLab (merge requests), and Bitbucket:

1. **Pull request opened:** Stacktape deploys `pr-<number>` (such as `pr-42`) and posts a status comment on the PR.
2. **New commits pushed:** Stacktape redeploys `pr-<number>` with the latest commit.
3. **Pull request merged or closed:** when **Delete preview stage when the pull request closes** is checked (on by default), Stacktape deletes the preview stack and updates the PR comment.

Pull requests from forks never get previews, so external code cannot run with your project's credentials. GitHub PRs opened by Stacktape from `stacktape/fix-` branches also skip previews.

### How PR previews work with custom CI/CD

Derive `--stage` from your CI provider's pull request number variable:

Deploy on PR open (GitHub Actions):

```bash
npx stacktape deploy --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1
```

Deploy on merge request open (GitLab CI):

```bash
npx stacktape deploy --stage "pr-${CI_MERGE_REQUEST_IID}" --region eu-west-1
```

Delete on PR close (GitHub Actions):

```bash
npx stacktape delete --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1 --yes
```

Delete on merge request close (GitLab CI):

```bash
npx stacktape delete --stage "pr-${CI_MERGE_REQUEST_IID}" --region eu-west-1 --yes
```

### Sleep and Spot for previews

A deploy marked as a preview automatically applies two cost-saving defaults wherever your config doesn't set them:

- **`stackConfig.sleep.whenIdle`:** puts the stage to sleep after 30 minutes of inactivity and wakes it on the next HTTP visit or queued worker job ([When nobody uses it](/managing-costs/sleeping-stages#when-nobody-uses-it)).
- **`resources.useSpotInstances: true`:** runs web services, worker services, private services, and multi-container workloads on [Fargate Spot](/resources/compute/web-service#spot-instances).

Console Git deployments mark PR deploys as previews automatically. In custom CI/CD, pass `--preview` (or set `STACKTAPE_PREVIEW=true`):

```bash
npx stacktape deploy --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1 --preview
```

Key rules and caveats:

- **Explicit opt-in:** naming a stage `pr-42` without `--preview` deploys the config as-is; redeploying later without `--preview` removes the defaults. Use `stacktape diff --preview` to inspect what preview defaults change.
- **Config always wins:** `sleep: false` keeps the stage awake, `useSpotInstances: false` keeps standard Fargate capacity, and a custom `whenIdle` keeps your timeout. Production stage names (such as `prod` or `main`) never receive preview defaults, even with `--preview` (see [which stages may sleep](/managing-costs/sleeping-stages#which-stages-may-sleep)).
- **Unsupported cases skipped automatically:** sleep is skipped when nothing in the stage can stop, when a service sits behind a network load balancer, or in `me-south-1`. Spot is skipped for EC2-backed services (`instanceTypes`) or services with gradual deployments (`deployment`).
- **Sleeping container state:** sleeping stops containers, so container-local disk data (such as a containerized database without a volume) is lost on sleep and in-container cron jobs miss scheduled runs. List stateful or scheduled services in [`sleep.keepAwake`](/managing-costs/sleeping-stages#work-that-runs-at-night) or set `sleep: false`.
- **Limits:** Spot services can wake slower during regional AWS Spot shortages ([Fargate Spot](/managing-costs/sleeping-stages#fargate-spot)). `--preview` cannot be combined with `--runner ec2`.

### Auto-delete on PR close

Keep **Delete preview stage when the pull request closes** checked in your Console Git deployment (or add a `stacktape delete` cleanup job in custom CI) so closed PRs don't keep billing AWS.

A database with `deletionProtection: true` blocks preview cleanup and leaves AWS billing running. `stacktape init` writes `deletionProtection: production` so only production stages are protected; if an older config has `true`, change it to `production`. For an already-deployed protected preview, run the `aws rds modify-db-instance ... --no-deletion-protection` command printed by the failed delete, then delete the stage from its **Settings** tab in the Console or with [`stacktape delete`](/cli/delete).

Keep previews after merge only when needed (such as post-merge QA or compliance snapshots). You can always delete any preview manually from the Console (**Settings → Delete stage**) or with `stacktape delete`.

### CI variables for custom pipelines

| Provider | PR/MR number variable | Branch name variable |
|----------|----------------------|---------------------|
| GitHub Actions | `${{ github.event.pull_request.number }}` | `${{ github.ref_name }}` |
| GitLab CI | `$CI_MERGE_REQUEST_IID` | `$CI_COMMIT_BRANCH` |
| Bitbucket Pipelines | `$BITBUCKET_PR_ID` | `$BITBUCKET_BRANCH` |

## Feature branch stages

Feature branch stages live longer than a PR preview (for multi-week features, shared team testing, or third-party webhook testing beyond [dev mode](/local-development/dev-mode-overview)) and are torn down after merge. Automate them with a **Push to a branch** Git deployment or deploy manually:

```bash
npx stacktape deploy --stage payments --region eu-west-1
```

Delete from the stage's **Settings** tab in the Console (**Delete stage**) or via CLI once the feature ships:

```bash
npx stacktape delete --stage payments --region eu-west-1
```

## Stage naming best practices

Stage names must match `[a-z0-9-]+` (at least 2 characters), and `{projectName}-{stage}` cannot exceed 128 characters. Shorter stage names keep generated AWS resource names readable instead of hash-shortened.

### Recommended naming patterns

| Pattern | Convention | Examples |
|---------|-----------|----------|
| Production | `prod` | — |
| Staging | `staging` | — |
| PR previews | `pr-{number}` | `pr-42`, `pr-137` |
| Feature branches | Short feature name | `auth`, `payments` |
| Developer personal | Initials or short name | `mc`, `dev-mc` |

Strip prefixes like `feat/`, lowercase everything, and replace `/` or `_` with `-`.

## Cost management

Each deployed stage bills AWS for its running resources. Keep preview and branch costs low with these practices:

- **Enable preview defaults:** Console GitOps turns on [sleep and Spot defaults](#sleep-and-spot-for-previews) automatically for PR previews; pass `--preview` in custom CI.
- **Auto-delete on close:** keep preview cleanup enabled so merged or closed PRs don't linger.
- **Right-size non-production stages:** use [stage-specific configuration](/configuration/stages-and-environments) for smaller databases and fewer replicas outside production.
- **Prefer pay-per-request resources:** [Lambda functions](/resources/compute/lambda-function) and on-demand [DynamoDB](/resources/databases/dynamodb) bill only when used; [load balancers and database storage still bill while sleeping](/managing-costs/sleeping-stages#what-keeps-billing).
- **Watch spend:** set [budgets](/managing-costs/budgets) in **Costs → Budgets**, and check **Projects** in the Console (or [`stacktape stack list`](/cli/info-stacks)) to spot stale stages.

## Cleanup strategies

Back up any data you need before deleting a stage. Deletion removes its databases and buckets according to their deletion policies.

| Strategy | How | Best for |
|----------|-----|----------|
| **Git deployment cleanup** | Keep **Delete preview stage when the pull request closes** checked | PR previews in Console GitOps |
| **CI pipeline step** | Run [`stacktape delete`](/cli/delete) on PR close or branch delete | Custom CI/CD |
| **Manual cleanup** | Open the stage's **Settings** tab in the Console and click **Delete stage** (or run `stacktape delete --stage <name>`) | Feature branches and one-off stages |
| **Periodic audit** | Review stages on **Projects** in the Console or script [`stacktape stack list`](/cli/info-stacks) | Larger teams |

## Combining patterns

Most teams combine long-lived stages with PR previews in Console Git deployments:

| Pattern | Trigger | Stage | Lifecycle |
|---------|---------|-------|-----------|
| Production | Push to `main` | `prod` | Permanent |
| Staging | Push to `develop` | `staging` | Permanent |
| PR previews | PR opened against `main` | `pr-{number}` | Deleted on PR close |

## When to use this pattern

- Multiple developers work in parallel and need isolated environments.
- Reviewers test changes against real AWS resources before merge.
- Your stack has databases or queues where shared environments cause conflicts.

## When NOT to use this pattern

- **Expensive per-stage resources:** large RDS instances, many always-on containers, or GPU batch jobs add up per stage. Share staging or downsize previews.
- **Slow provisioning:** very large stacks may take too long per PR; shared staging with feature flags can be faster.
- **Small teams:** for one or two developers, `prod`, `staging`, and [dev mode](/local-development/dev-mode-overview) are usually enough.

## FAQ

### How does a PR preview environment differ from staging?

A PR preview (`pr-42`) is an isolated, temporary stage tied to one pull request and deleted when it closes. Staging is a permanent shared stage updated on pushes to a branch like `develop`.

### What happens to data when a preview stage is deleted?

CloudFormation removes resources according to their deletion policies, and [deletion protection](/cli/delete#deletion-protection) blocks cleanup if left on. Treat preview data as disposable and seed test data on deploy with [deployment scripts](/resources/advanced/deployment-scripts) or [hooks](/configuration/hooks-and-scripts).

### How do I debug a failing PR preview deployment?

Open the deployment link in Stacktape's pull request comment (or the stage's **Activity** tab in the Console) to inspect live deploy logs. From the CLI, check resource logs with [`stacktape logs`](/cli/logs) (`--stage pr-{number}`) or deploy history with [`stacktape stack history`](/cli/info-operations).
