# Stacks per Git Branch Pattern

The stacks-per-branch pattern maps git branches and pull requests to Stacktape stages so each line of development gets its own deployed infrastructure. Deriving `--stage` from a branch or PR number gives you isolated environments for production, staging, PR reviews, and feature work, automated through [GitOps](/ci-cd-and-gitops/gitops-with-console) or [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).

## How the pattern works

A Stacktape deployment is identified by project name, stage name, AWS account, and AWS region. Within the same project, account, and region, the stage name (such as `prod`, `staging`, or `pr-42`) separates one deployed stack from another.

| Shape | Git event | Stage name | Lifecycle |
|-------|-----------|-----------|-----------|
| **Long-lived branches** | Push to `main`, `develop` | Fixed name (`prod`, `staging`) | Permanent; updated on every push |
| **PR previews** | PR opened against `main` | `pr-{number}` (e.g. `pr-42`) | Ephemeral; optional cleanup on PR close |
| **Feature branches** | Push to `feat/auth` | Short name (`auth`) | Medium-lived; delete manually or in CI after merge |

All three shapes deploy with a derived `--stage` value. They differ only in how you name the stage, how long it lives, and how it is cleaned up.

## Long-lived branch stages

Long-lived stages map permanent branches to permanent environments updated on every push:

| Branch | Stage | Purpose |
|--------|-------|---------|
| `main` | `prod` | Production, updated on merge |
| `develop` | `staging` | Pre-production integration and QA |
| `release-v2` | `release` | Release candidate testing |

The stage name does not need to match the branch name. Most teams pick short names (`prod`, `staging`) and configure them via [Git deployments in the Console](/ci-cd-and-gitops/gitops-with-console) or [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd). A Git deployment watches one exact branch name; for wildcard matching such as `release-*`, use custom CI/CD.

### Setting up with GitOps

Git deployments work with repositories on GitHub, GitLab and Bitbucket. Open the project, choose **Configure Git deployments** from the gear menu and click **New Git deployment**. Pick the **Push to branch** trigger, the branch, the stage, and the AWS account and region. Every push to that branch then deploys the stage. Tag pushes and branch deletions do not deploy anything. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for connecting your Git provider and the full walkthrough.

### Setting up with custom CI/CD

In your pipeline file, derive the stage name from the branch or use a static mapping. For most pipelines, the branch name is available as an environment variable.

GitHub Actions example deploying `main` to `prod` (see [`deploy` CLI reference](/cli/deploy) for full syntax):

```bash
npx stacktape deploy --stage prod --region eu-west-1
```

Or dynamically from the branch:

```bash
npx stacktape deploy --stage "${GITHUB_REF_NAME}" --region eu-west-1
```

This command runs on your pipeline's worker. Console-managed GitOps deployments instead run on the project's [EC2 build runner](/ci-cd-and-gitops/build-runners).


> **Warning:** Sanitize branch names before passing them as `--stage`. Stage names must use lowercase letters, numbers, and dashes only, with at least 2 characters, and `{projectName}-{stage}` can be at most 128 characters. Convert uppercase letters to lowercase and replace slashes and underscores with dashes.


## PR preview environments

PR previews give every pull request its own deployed stage so reviewers can test changes against real AWS resources without colliding on a shared staging environment.

### How PR previews work with GitOps

Create a Git deployment with the **Pull request opened** trigger and choose the target branch, such as `main`. This works the same way on GitHub, GitLab (merge requests), and Bitbucket:

1. **Pull request opened:** Stacktape deploys `pr-<number>` (for example `pr-42`) and posts a comment on the pull request. It updates that comment with the result.
2. **New commits pushed:** Stacktape redeploys `pr-<number>` with the latest commit.
3. **Pull request merged or closed:** if **Delete the preview when the pull request closes** is turned on, Stacktape starts deleting the preview stack and comments on the pull request. Otherwise the stage keeps running.

Pull requests from forks never get a preview, so code from outside the repository does not run with your project's credentials. GitHub pull requests that Stacktape opens from `stacktape/fix-` branches also skip previews.

### How PR previews work with custom CI/CD

In custom pipelines, derive the stage name from your CI system's pull request number variable.

Deploy on PR open (GitHub Actions, see [`deploy`](/cli/deploy)):

```bash
npx stacktape deploy --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1
```

Deploy on merge request open (GitLab CI):

```bash
npx stacktape deploy --stage "pr-${CI_MERGE_REQUEST_IID}" --region eu-west-1
```

Delete on PR close (GitHub Actions, in a job triggered on PR close; see [`delete`](/cli/delete)):

```bash
npx stacktape delete --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1 --yes
```

Delete on merge request close (GitLab CI):

```bash
npx stacktape delete --stage "pr-${CI_MERGE_REQUEST_IID}" --region eu-west-1 --yes
```

For GitHub Actions, you can run this workflow on GitHub-hosted compute or enable Stacktape's [self-hosted EC2 runner](/ci-cd-and-gitops/self-hosted-github-actions-runners).

### Sleep and Spot for previews

A deploy marked as a preview gets two cost defaults, wherever the config leaves them out:

- `stackConfig.sleep.whenIdle`: the stage sleeps after 30 minutes without use and wakes when someone opens its address or work arrives in a worker's queue. See [When nobody uses it](/managing-costs/sleeping-stages#when-nobody-uses-it).
- `resources.useSpotInstances: true` on web services, worker services, private services and multi-container workloads: they run on [Fargate Spot](/resources/compute/web-service#spot-instances).

Git deployments in the Console mark their pull request deploys as previews. In custom CI/CD, pass `--preview` to `deploy`, or set `STACKTAPE_PREVIEW=true`:

```bash
npx stacktape deploy --stage "pr-${{ github.event.pull_request.number }}" --region eu-west-1 --preview
```

The stage name alone never makes a deploy a preview: `stacktape deploy --stage pr-42` without the flag deploys the config as it is. A later deploy of the stage without the flag removes the defaults again. `stacktape diff --preview` shows what a preview deploy would change.

The deploy says in one line what it turned on and what it left out. The config wins: `sleep: false` keeps the stage awake, `useSpotInstances: false` keeps a service on normal capacity, and a `whenIdle` of its own keeps its own wait. A stage that counts as production gets neither default, even with the flag. The rule is the same as for [which stages may sleep](/managing-costs/sleeping-stages#which-stages-may-sleep): `pr-42` counts as non-production, a name like `main` does not. Stacktape also leaves out:

- sleep, when nothing in the stage stops while it sleeps, when a visit cannot wake a service (one behind a network load balancer), or in `me-south-1`;
- Spot, for a service on EC2 instances (`instanceTypes`) or with gradual deployments (`deployment`).

A sleeping service has no running containers. A container that keeps data only on its own disk, such as a database run as a container without a volume, loses that data each time the preview sleeps. A worker that runs its own schedule (a cron inside the container) misses the runs that fall while the preview sleeps. To keep such a service running, list it in [`sleep.keepAwake`](/managing-costs/sleeping-stages#work-that-runs-at-night), or set `sleep: false` to keep the whole preview awake.

A preview whose services run on Spot can wake slowly while AWS has no Spot capacity in the region: see [Fargate Spot](/managing-costs/sleeping-stages#fargate-spot). `--preview` does not work together with `--runner ec2`.

### Auto-delete on PR close

Turn on **Delete the preview when the pull request closes** in the Git deployment, or add a delete step to your custom CI pipeline, so preview stages don't keep running databases, load balancers or containers after the pull request closes.

A database with `deletionProtection: true` blocks the cleanup of a preview, and AWS charges continue. `stacktape init` writes `deletionProtection: production`, which protects production stages only, so preview stages such as `pr-12` stay deletable. Configs written by older versions of init have `true`: change it to `production`. A preview that is already deployed with protection on is released by the AWS command that the failed delete prints (`aws rds modify-db-instance ... --no-deletion-protection`); then delete it again from the Stacktape Console or with [`stacktape delete`](/cli/delete).

Keep previews after merge only when you have a specific reason, such as:

- Post-merge QA validation that runs against the deployed preview
- Debugging a deployment issue after the PR was merged
- Compliance workflows that require a frozen snapshot

You can also remove a preview stage manually with [`stacktape delete`](/cli/delete), whatever the Git deployment's setting.

### CI variables for custom pipelines

If you implement the pattern in your own pipeline, substitute your CI system's branch and pull request variables in the deploy and delete steps above.

| Provider | PR/MR number variable | Branch name variable |
|----------|----------------------|---------------------|
| GitHub Actions | `${{ github.event.pull_request.number }}` | `${{ github.ref_name }}` |
| GitLab CI | `$CI_MERGE_REQUEST_IID` | `$CI_COMMIT_BRANCH` |
| Bitbucket Pipelines | `$BITBUCKET_PR_ID` | `$BITBUCKET_BRANCH` |

## Feature branch stages

Feature branch stages sit between long-lived stages and PR previews. They're deployed from a named branch (e.g. `feat/payments`) and live until the feature merges or is abandoned.

Feature branch stages are often deployed explicitly when you need a live environment for a long-running feature, but they can also be automated with a **Push to branch** Git deployment for that branch, or a custom CI pipeline triggered on push. Unlike long-lived stages, they're torn down once the feature ships.

Deploy a feature branch stage:

```bash
npx stacktape deploy --stage payments --region eu-west-1
```

Clean up when the feature ships:

```bash
npx stacktape delete --stage payments --region eu-west-1
```

Feature branches are most useful when:

- A feature takes weeks and needs a stable test environment beyond [dev mode](/local-development/dev-mode-overview)
- Multiple team members collaborate on the feature and need a shared environment
- The feature requires integration testing against third-party services that need real endpoints

For short-lived features (a day or two), PR previews are simpler when you enable [automatic cleanup](#auto-delete-on-pr-close).

## Stage naming best practices

Stage names use lowercase letters, numbers, and dashes only (`[a-z0-9-]+`), with at least 2 characters. Combined with the project name they form the CloudFormation stack name (`{projectName}-{stage}`, up to 128 characters). When a generated AWS resource name would exceed its AWS limit, Stacktape shortens it with a hash, so short stage names keep names readable in the AWS console.

### Recommended naming patterns

| Pattern | Convention | Examples |
|---------|-----------|----------|
| Production | `prod` | — |
| Staging | `staging` | — |
| PR previews | `pr-{number}` | `pr-42`, `pr-137` |
| Feature branches | Short feature name | `auth`, `payments` |
| Developer personal | Developer initials or short name | `mc`, `dev-mc` |

Avoid using a raw branch name as `--stage`: strip prefixes like `feat/`, convert to lowercase, and replace `/` or `_` with `-`.

## Cost management

Each deployed stage can incur AWS charges for the resources in its config.

### Strategies to control costs

**Right-size preview resources.** Use [stage-specific configuration](/configuration/stages-and-environments) to give preview stages smaller database instances, lower container counts, or fewer replicas than production.

**Let previews sleep and run on Spot.** Mark preview deploys as previews (Console Git deployments do this automatically) to apply [sleep and Spot defaults where supported](#sleep-and-spot-for-previews).

**Auto-delete PR previews.** Turn on **Delete the preview when the pull request closes** in the preview Git deployment, or add a deletion step in your custom CI pipeline.

**Use serverless resources in previews.** [Lambda functions](/resources/compute/lambda-function) and on-demand [DynamoDB tables](/resources/databases/dynamodb) charge for requests. Running [containers](/resources/compute/web-service) and [database instances](/resources/databases/relational-database) can cost money even without traffic. [Database storage and load balancers keep billing while a stage sleeps](/managing-costs/sleeping-stages#what-keeps-billing).

**Set budget alerts.** Configure [budgets](/managing-costs/budgets) to notify your team when spend exceeds a threshold.

**Audit regularly.** Run [`stacktape stack list`](/cli/info-stacks) to find stale stages that can be deleted.

## Cleanup strategies

A forgotten feature stage with a running database can keep costing money every hour.

| Strategy | How | Best for |
|----------|-----|----------|
| **Git deployment cleanup** | Turn on **Delete the preview when the pull request closes** in the preview Git deployment | PR previews |
| **CI pipeline step** | Add a [`stacktape delete`](/cli/delete) step triggered on PR close or branch deletion | Custom CI/CD setups |
| **Manual cleanup** | Run `stacktape delete --stage {name}` | Feature branches, one-off stages |
| **Periodic audit** | Schedule a script that lists stacks and deletes those older than N days | Teams with many developers |

Back up any data you need before deleting a stage. Deletion can remove its databases and buckets along with the stack.

## Combining patterns

You can combine long-lived stages with PR previews:

| Pattern | Trigger | Stage | Lifecycle |
|---------|---------|-------|-----------|
| Production | Push to `main` | `prod` | Permanent |
| Staging | Push to `develop` | `staging` | Permanent |
| PR previews | PR opened against `main` | `pr-{number}` | Cleaned up on PR close |

Git deployments in the Console support **Push to branch** and **Pull request opened** triggers for GitHub, GitLab, and Bitbucket, so you can configure this entire setup without pipeline files. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for the walkthrough.

## When to use this pattern

Stacks-per-branch fits best when:

- Multiple developers work in parallel and need isolated environments
- Reviewers want to test changes against real AWS resources before merge
- You want a clear promotion path (feature branch → staging → production)
- Your stack includes databases or queues where shared environments cause conflicts

## When NOT to use this pattern

Skip stacks-per-branch (or limit it to long-lived stages) when:

- **Your stack is expensive to provision.** Large RDS instances, many always-on container services, or GPU batch jobs add up per stage. Share a staging environment or use smaller stage-specific sizing instead.
- **Provisioning takes too long.** Very large stacks may deploy slowly enough that a shared staging stage with feature flags is faster for reviews.
- **Data isolation isn't needed.** Stateless services without per-environment databases rarely need a separate stack per PR.
- **You have one or two developers.** `prod` and `staging` (or `prod` plus [dev mode](/local-development/dev-mode-overview)) are usually enough.

## FAQ

### How does a PR preview environment differ from staging?

A PR preview is a temporary stage for one pull request (`pr-42`). You can [delete it automatically on close](#auto-delete-on-pr-close). Staging is a long-lived shared stage updated on every push to a branch like `develop`.

### How much does a PR preview environment cost?

It depends on the resources you deploy for that stage and how long they run. Use [stage-specific configuration](/configuration/stages-and-environments) to reduce database sizes or container counts, and enable [auto-delete](#auto-delete-on-pr-close) to avoid paying for closed PRs.

### What happens to data when a preview stage is deleted?

CloudFormation removes resources according to their deletion policies. [Deletion protection](/cli/delete#deletion-protection) can block cleanup. Treat preview data as disposable, and seed test data on deploy with [deployment scripts](/resources/advanced/deployment-scripts) or [hooks](/configuration/hooks-and-scripts).

### How do I debug a failing PR preview deployment?

For Console Git deployments, start with the status comment Stacktape posts on the pull request, then check the deployment logs in the Stacktape Console. From the CLI, tail resource logs with [`stacktape logs`](/cli/logs) (`--stage pr-{number}`) or inspect deploy history with [`stacktape stack history`](/cli/info-operations).

### GitOps vs custom CI/CD for stacks-per-branch — which should I choose?

Use [Git deployments in the Console](/ci-cd-and-gitops/gitops-with-console) when you want branch deploys, PR previews, status comments, and automatic cleanup with no pipeline file. Use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) when you need pre-deploy tests, approval gates, custom build steps, or a Git host other than GitHub, GitLab, or Bitbucket.
