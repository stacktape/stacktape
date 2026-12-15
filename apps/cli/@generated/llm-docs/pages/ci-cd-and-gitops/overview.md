# CI/CD and GitOps Overview

Stacktape gives you three ways to automate deployments: **GitOps in the Console**, **custom CI/CD pipelines** calling the Stacktape CLI, and [**self-hosted GitHub Actions runners**](/ci-cd-and-gitops/self-hosted-github-actions-runners). Use Console GitOps when you want branch deploys and PR previews with no pipeline files. Use custom CI/CD or self-hosted runners when you need tests, approvals, or custom steps before deploying.


> Picture: If every push should deploy with no steps before it, use GitOps with Console. If you want your own GitHub workflow on a faster machine in your AWS account, use a self-hosted GitHub Actions runner. Otherwise call the Stacktape CLI from your own pipeline.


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

[GitOps with Console](/ci-cd-and-gitops/gitops-with-console) works with GitHub, GitLab, and Bitbucket. Connect your Git provider under **Configuration → Git connections**, link the project to its repository, and add **Git deployments**:

- **Push to a branch:** deploys a fixed stage (such as `production` or `staging`) on every push to an exact branch name.
- **Pull request opened:** deploys an isolated `pr-<number>` preview stage for each pull request (merge request on GitLab), redeploys on new commits, and deletes it when the pull request closes by default.

Each rule specifies the target branch, stage (for branch pushes), connected AWS account, and region.

## When to use GitOps

Use GitOps for automated branch deploys and PR previews without writing or maintaining CI workflow files.

## When NOT to use GitOps

A Git deployment runs directly from a Git event with no built-in test or approval step. If you need pre-deploy checks, either require CI status checks via branch protection so only tested code merges, or use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd). You can also mix both: GitOps for staging and PR previews, custom CI/CD for production.

## Custom CI/CD

[Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) runs CLI commands like [`deploy`](/cli/deploy) and [`delete`](/cli/delete) in GitHub Actions, GitLab CI, CircleCI, Bitbucket Pipelines, Jenkins, or any shell runner.

Create an API key under **Organization → API keys** in the Console, store it as `STACKTAPE_API_KEY` in your CI secrets, and call `npx stacktape deploy`:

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

Pass `--yes` so prompts (such as confirming a destructive update) don't fail with `CONFIRMATION_REQUIRED` in a non-interactive terminal. If you deploy without a Stacktape account, pass AWS credentials to the job instead (see [Without a Stacktape account](/without-an-account/overview)).

## When to use custom CI/CD

Use custom CI/CD when you need pre-deploy tests, type checks, lint, manual approval gates, custom notifications, or non-git triggers.

## When NOT to use custom CI/CD

If you only want push-to-deploy and PR previews, [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) is faster to set up and has no workflow files to maintain.

## Self-hosted GitHub Actions runners

[Self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners) run GitHub Actions jobs for private repositories on your project's EC2 runner in your AWS account (up to 32 vCPU, persistent EBS caches, automatic idle stop).

Use them when hosted GitHub runners are too slow on Docker builds or large dependencies, or when per-second EC2 pricing beats hosted runner minutes.

## Build runners

Console GitOps deployments and self-hosted GitHub Actions jobs share one dedicated EC2 runner per project, AWS account, and region. The runner keeps build caches on a persistent EBS volume and stops after 15 minutes idle by default. See [Build runners](/ci-cd-and-gitops/build-runners) for sizing, caches, and costs.

## Stacks per git branch

The [stacks-per-branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) maps branches or pull requests to isolated stages, each with its own databases, compute, and endpoints.

| Pattern | Stage naming | Example |
|---------|-------------|---------|
| **Long-lived branches** | Fixed stage name | `main` → `prod`, `develop` → `staging` |
| **PR previews** | PR number as stage | PR #42 → `pr-42` |
| **Feature branches** | Shortened branch name | `feat/auth` → `auth` |

Console Git deployments name PR previews `pr-<number>` automatically. In custom CI/CD, derive `--stage` from your CI provider's variables:

Deploy a PR stage:

```bash
npx stacktape deploy --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
```

Clean up when the PR closes:

```bash
npx stacktape delete --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
```

Stage names must use lowercase letters, numbers, and dashes (`[a-z0-9-]+`), at least 2 characters, and `{projectName}-{stage}` cannot exceed 128 characters.


> **Warning:** Each deployed stage bills AWS for its running resources. Keep **Delete preview stage when the pull request closes** enabled in Console Git deployments, or add a `stacktape delete` cleanup job in custom CI/CD.


## Choosing the right approach

Start with **GitOps in the Console** for staging and PR previews, then add **custom CI/CD** for production when they need test or approval gates:

| Environment | Automation | Why |
|-------------|------------|-----|
| Staging | GitOps | Every push to `develop` deploys automatically with no pipeline to maintain |
| PR previews | GitOps | Isolated `pr-<number>` stage per PR, deleted on close |
| Production | Custom CI (GitHub Actions) | Runs tests and requires approval before deploying `main` |

For a step-by-step first setup, see the [Getting Started CI/CD guide](/getting-started/ci-cd).

## FAQ

### Can I run tests before deploying with GitOps?

Git deployments don't run a separate test step. Run tests in your provider's CI and require them to pass via branch protection before merging, or use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for stages that need gates.

### How much do automated deployments cost?

Console GitOps and self-hosted GitHub Actions run on an EC2 runner in your AWS account. You pay AWS for EC2 compute while running and persistent EBS storage while the runner exists (about $8.80/month in Ireland for the default 50 GiB root + 50 GiB cache disks). See [Build runners](/ci-cd-and-gitops/build-runners) for details.

### How do I roll back a failed automated deployment?

Open the stage's **Activity** tab in the Console and click **Roll back to this** on a previous successful deploy. You can also push a revert commit with GitOps or run [`stacktape rollback`](/cli/rollback) from the CLI.
