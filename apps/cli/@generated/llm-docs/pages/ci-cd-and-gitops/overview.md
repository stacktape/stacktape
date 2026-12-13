# CI/CD and GitOps Overview

Stacktape supports three ways to automate deployments: **GitOps in the Stacktape Console**, **custom CI/CD pipelines** calling the Stacktape CLI, and [**self-hosted GitHub Actions runners**](/ci-cd-and-gitops/self-hosted-github-actions-runners). Choose GitOps when you want Stacktape to own the trigger and build runner; choose custom CI/CD or self-hosted runners when your pipeline needs tests, approvals, or custom steps before deploying.

## Automation options at a glance


## Feature Comparison

| Feature | GitOps (Console) | Custom CI/CD | Self-hosted GitHub Actions runners |
| --- | --- | --- | --- |
| Setup effort | Configure in Console (no pipeline files) | Write a workflow or pipeline file | Enable in Console + write a GitHub Actions workflow |
| Where the build runs | Dedicated EC2 runner in your AWS account | Your CI provider's runners | EC2 runner in your AWS account (private GitHub repos) |
| Pipeline customization | Maps git events directly to deployments | Full control: tests, lint, approval gates, multi-step builds | Full GitHub Actions flexibility |
| Maintenance | Managed by Stacktape | You own the pipeline definition | You own the workflow |
| PR previews | Built in: pr-<number>, redeployed on push, optional delete on close | Manual setup with dynamic stage names | Manual setup with dynamic stage names |


## GitOps with Console

[GitOps with Console](/ci-cd-and-gitops/gitops-with-console) works with repositories on GitHub, GitLab, and Bitbucket. Connect your Git provider in the Console, link the project to its repository, and add one or more **Git deployments**:

- **Deployment trigger:** **Push to branch** deploys a fixed stage on every push; **Pull request opened** deploys a `pr-<number>` preview for each pull request (merge request on GitLab)
- **Branch:** the branch pushed to, or the target branch pull requests merge into
- **Stage:** the Stacktape stage to deploy (previews always use `pr-<number>`)
- **AWS account and region:** where the stage deploys

A typical project uses several Git deployments: `main` → `production`, `develop` → `staging`, and a pull request rule for previews. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for provider setup and event rules.

## When to use GitOps

Use GitOps when you want automated branch deploys and PR previews without writing or maintaining CI workflow files.

## When NOT to use GitOps

A Git deployment starts from a Git event without a separate CI test or approval step. If you need those steps before deploying, use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd), or require CI checks via branch protection so only tested code merges to the deploying branch. You can also combine both: GitOps for staging and PR previews, custom CI/CD for production.

## Custom CI/CD

[Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) runs Stacktape CLI commands such as [`deploy`](/cli/deploy) and [`delete`](/cli/delete) inside GitHub Actions, GitLab CI, CircleCI, Bitbucket Pipelines, Jenkins, or any shell runner.

A minimal GitHub Actions workflow using the Console:

```yaml
name: Deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - name: Deploy to production
        env:
          STACKTAPE_API_KEY: ${{ secrets.STACKTAPE_API_KEY }}
        run: npx stacktape deploy --stage production --region us-east-1 --yes
```

Set `STACKTAPE_API_KEY` from [API keys](/stacktape-console/api-keys) in your CI secrets. Without a Stacktape account, give the job AWS credentials instead and omit `STACKTAPE_API_KEY`. `--yes` approves changes such as replacing a database. Without it, a command that needs confirmation fails with `CONFIRMATION_REQUIRED` in CI. See the [custom CI/CD guide](/ci-cd-and-gitops/custom-ci-cd) for full authentication and provider examples.

## When to use custom CI/CD

Use custom CI/CD when you need pre-deploy tests, type checks, lint, manual approval gates, notifications, or non-git triggers.

## When NOT to use custom CI/CD

If you only want push-to-deploy and have no other pipeline steps, [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) is faster to set up and leaves no workflow files to maintain.

## Self-hosted GitHub Actions runners

[Self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners) run GitHub Actions jobs for private repositories on your project's EC2 runner in your AWS account (sizes up to 32 vCPU in the Console, persistent build caches, idle stop by default).

Use them when hosted GitHub runners are too slow on large dependencies or Docker builds, or when high CI volume makes per-second EC2 pricing cheaper than hosted runner minutes. See [Self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners) for setup and restrictions.

## Build runners

Console GitOps deployments and self-hosted GitHub Actions jobs run on a dedicated EC2 runner per project, AWS account, and region. The runner keeps build caches on a persistent EBS volume and stops after 15 minutes idle by default. See [Build runners](/ci-cd-and-gitops/build-runners) for sizing, caching, and cost details.

## Stacks per git branch

The [stacks-per-branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) maps branches or pull requests to Stacktape stages, giving each one its own databases, functions, containers, and endpoints.

| Pattern | Stage naming | Example |
|---------|-------------|---------|
| **Long-lived branches** | Fixed stage name | `main` → `prod`, `develop` → `staging` |
| **PR previews** | PR number as stage | PR #42 → `pr-42` |
| **Feature branches** | Shortened branch name | `feat/auth` → `auth` |

Console Git deployments name PR preview stages `pr-<number>` automatically. In custom CI/CD, derive `--stage` from your CI provider's variables:

Deploy a PR stage:

```bash
npx stacktape deploy --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
```

Clean up when the PR closes:

```bash
npx stacktape delete --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
```

Stage names use lowercase letters, numbers, and dashes (`[a-z0-9-]+`), with at least 2 characters. Sanitize branch names that contain uppercase letters, underscores, or slashes, and keep names short because `{projectName}-{stage}` can be at most 128 characters and appears in generated AWS resource names.


> **Warning:** Each stage can incur AWS charges for its resources. Turn on auto-delete in Console Git deployments or add a `stacktape delete` cleanup job in custom CI/CD so closed PRs do not leave running infrastructure behind.


## Choosing the right approach

You can start with **GitOps in the Console** for staging and PR previews, and add **custom CI/CD** when production needs test gates or manual approvals. They can target different stages or regions of the same project:

| Environment | Automation | Why |
|-------------|------------|-----|
| Staging | GitOps | Every push to `develop` deploys automatically with no pipeline to maintain |
| PR previews | GitOps | Isolated `pr-<number>` stage per PR, with auto-delete enabled |
| Production | Custom CI (GitHub Actions) | Run tests and require approval before deploying `main` |

For a step-by-step first setup, see the [Getting Started CI/CD guide](/getting-started/ci-cd).

## FAQ

### Do I need AWS credentials in my CI pipeline?

Only without a Stacktape account: then the CLI deploys using the job's AWS credentials. With the Console, set `STACKTAPE_API_KEY` from [API keys](/stacktape-console/api-keys) as a CI secret instead. See the [custom CI/CD guide](/ci-cd-and-gitops/custom-ci-cd) for both paths.

### What stage does a GitOps PR preview deploy to?

A **Pull request opened** Git deployment deploys pull request #42 to `pr-42`. Each pull request gets its own isolated stack. See [Stacks per Git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for naming and cleanup details.

### Can I run tests before deploying with GitOps?

Git deployments have no separate test or approval step. Run tests in your provider's CI and protect the branch so only tested code merges, or use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for stages that need gates.

### What stage names should I use for branch-derived stages?

Use lowercase letters, numbers, and dashes only, with at least 2 characters (for example `prod`, `staging`, `pr-42`). Sanitize uppercase letters, underscores, and slashes from branch names, and keep names short to stay within the 128-character `{projectName}-{stage}` stack name limit and downstream AWS resource name limits.

### How much do automated deployments cost?

Console-managed deployments run on an EC2 runner in your AWS account. You pay AWS for EC2 compute while the runner is active, persistent EBS storage while it exists (about $8.80/month in Ireland for the default 50 GiB root + 50 GiB cache disks), and standard data transfer and logging. See [Build runners](/ci-cd-and-gitops/build-runners) for details.

### How do I roll back a failed automated deployment?

With GitOps, push a revert commit to trigger a fresh deploy of the previous code. To roll back directly without a Git commit, run [`stacktape rollback`](/cli/rollback). Both work regardless of how the original deployment started.
