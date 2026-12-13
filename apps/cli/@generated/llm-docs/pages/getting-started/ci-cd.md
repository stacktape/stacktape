# Deploy from Git and CI

Connect your repository in the Console for push-to-deploy and pull request previews without workflow files. If you already have CI or want to deploy without a Stacktape account, [run the CLI in your pipeline](#option-2-your-own-ci-pipeline).

## Option 1: Git deployments in the Stacktape Console

Git deployments watch GitHub (via the Stacktape GitHub App), GitLab (`gitlab.com` groups), or Bitbucket Cloud and run deploys on an EC2 runner inside your own AWS account.

You need a Stacktape organization with your AWS account connected (`npx stacktape connect`). The Console is free up to $200 a month of managed AWS spend.

After a signed-in deploy of a new stage in an interactive terminal, the CLI can offer to set up deploys from your current branch. You can also configure rules at any time in the Console under project settings → **Configure Git deployments**. Each rule uses one of two triggers:

- **Push to branch** deploys a fixed stage (such as `staging` or `production`) on every push to an exact branch name.
- **Pull request opened** deploys a `pr-<number>` stage (for example, stage `pr-42` creates stack `my-app-pr-42`) for each pull request into the target branch, redeploys on new commits, and comments on the PR with the result. Pull requests from forks are never deployed.

Multiple pushes to the same stage queue and run one after another, never concurrently.

AWS bills the runner and the preview stages separately.

- The first rule prepares a runner for that project, account and region. Even when stopped, the runner's default disks (50 GiB root and 50 GiB cache) cost about $8.80/month in `eu-west-1` until the runner is removed. A GitHub Actions runner can share those disks.
- Preview resources incur charges until deleted. Turn on **Delete the preview when the pull request closes** on your preview rule so merged and closed PRs clean up automatically. If your config sets database deletion protection, disable it for preview stages (or use `deletionProtection: 'production'`).

See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for provider setup and runner details.

## Option 2: Your own CI pipeline

This workflow deploys production on pushes to `main`. Set up an IAM role that trusts GitHub's OIDC provider for this repository and branch. Add its ARN as the `AWS_DEPLOY_ROLE_ARN` repository secret under **Settings → Secrets and variables → Actions**. Save the workflow as `.github/workflows/deploy.yml`.

Check the target before pushing. The `--yes` flag approves prompts, including updates that can delete stateful resources. Without it, an operation that needs confirmation fails with `CONFIRMATION_REQUIRED` in CI.

```yaml
name: Deploy

on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5

      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: eu-west-1

      - run: npm ci

      - name: Deploy to production
        run: npx stacktape deploy --project my-app --stage production --region eu-west-1 --yes
```

The example assumes an npm project with a committed lockfile and `stacktape` installed as a dev dependency. Substitute your project's install step if it uses another package manager. The wizard can also generate a workflow pinned to your CLI version.

- To roll back a failed CloudFormation update, add `--auto-rollback`. On a failed first deploy this deletes the stack.
- To record the deploy in the Console, add [`STACKTAPE_API_KEY`](/stacktape-console/api-keys) to the deploy step's `env`. Otherwise the job uses AWS credentials alone.

### PR previews in custom CI

For trusted branches in your own repository, set `PR_NUMBER` from the pull request event. Pass `--preview` on every preview deploy.

```bash
npx stacktape deploy --project my-app --stage "pr-${PR_NUMBER}" --region eu-west-1 --preview --yes
```

For non-production stages, `--preview` enables idle sleep and Spot instances for container services wherever your config leaves them unset. The stage name alone doesn’t enable these defaults. Delete that same stage when the pull request closes.

```bash
npx stacktape delete --project my-app --stage "pr-${PR_NUMBER}" --region eu-west-1 --yes
```

See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for GitLab CI, Bitbucket Pipelines, and CircleCI examples, and [CI/CD without an account](/cli/open-source-cli#cicd-without-an-account) for account-free CI details.

## How to choose


## Feature Comparison

| Feature | Console Git deployments | Custom CI/CD |
| --- | --- | --- |
| Setup | Connect Git provider in Console; no workflow files | Add a workflow file in your repository |
| Pre-deploy tests and approvals | Not inside the deploy rule (use branch protection) | Full control in the same pipeline |
| PR previews | Built-in with PR comments and optional auto-delete | Deploy and delete dynamic pr-* stages yourself |
| Stacktape account required | Yes (free up to $200/month of managed AWS spend) | No (optional STACKTAPE_API_KEY for Console features) |
| Where builds run | EC2 runner in your AWS account | Your CI provider's runners |


You can combine both options, for example Git deployments for previews and custom CI with an approval step for production.

For multi-branch patterns and runner sizing, see the [CI/CD & GitOps overview](/ci-cd-and-gitops/overview) and [Stacks per Git branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern).
