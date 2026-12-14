# Deploy from Git and CI

Connect your repository in the Stacktape Console for push-to-deploy and pull request previews without workflow files. If you need custom pre-deploy tests or approval gates, [run the CLI in your own CI pipeline](#option-2-your-own-ci-pipeline).

## Option 1: Git deployments in the Stacktape Console

Console Git deployments watch GitHub (Stacktape GitHub App), GitLab (`gitlab.com` groups), or Bitbucket Cloud and run builds on an EC2 runner inside your own AWS account.


1. Connect your Git provider under **Configuration → Git connections**.
2. Open your project in **Projects** (if it shows **No Git repository**, click **Connect** first), open **Project settings** (gear icon), and click **Configure Git deployments**. (After deploying a new stage interactively, the CLI can also offer to set up deploys from your current branch.)
3. Add a rule using one of two triggers:
   - **Push to a branch** — deploys a fixed stage (such as `staging` or `production`) on every push to that branch.
   - **Pull request opened** — deploys a `pr-<number>` preview stage (for example, stack `my-app-pr-42`), redeploys on new commits, and comments on the PR. Pull requests from forks are never deployed.

Multiple pushes to the same stage queue and run one after another, never concurrently.


AWS bills the runner and preview stages separately:

- The first rule creates an EC2 runner for that project, account, and region. Even when stopped, its default disks (50 GiB root + 50 GiB cache) cost about $8.80/month in `eu-west-1` until you remove the runner. A self-hosted GitHub Actions runner can share those disks.
- Preview resources incur AWS charges until deleted. Turn on **Delete preview stage when the pull request closes** on your preview rule so merged and closed PRs clean up automatically, and disable database deletion protection on preview stages (or set `deletionProtection: 'production'`).

See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for provider setup and runner details.

## Option 2: Your own CI pipeline

Create an organization API key in the Console under **Organization → API keys** (see [API keys](/stacktape-console/api-keys)) and save it as `STACKTAPE_API_KEY` in your CI provider (in GitHub Actions: **Settings → Secrets and variables → Actions**).

Save this workflow as `.github/workflows/deploy.yml` to deploy production on pushes to `main`. The `--yes` flag approves confirmation prompts (including updates that can replace stateful resources); without it, CI runs fail with `CONFIRMATION_REQUIRED`.

```yaml
name: Deploy

on:
  push:
    branches: [main]

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npm ci

      - name: Deploy to production
        env:
          STACKTAPE_API_KEY: ${{ secrets.STACKTAPE_API_KEY }}
        run: npx stacktape deploy --project my-app --stage production --region eu-west-1 --yes
```

- Pass `--aws-account <name>` if your organization has more than one connected AWS account.
- Add `--auto-rollback` to roll back a failed CloudFormation update automatically (on a failed first deploy, this deletes the stack).
- Deploying from CI without a Stacktape account? Use AWS credentials directly (such as GitHub OIDC) instead of `STACKTAPE_API_KEY` — see [CI/CD without an account](/without-an-account/overview#cicd-without-an-account).

### PR previews in custom CI

For trusted branches in your repository, set `PR_NUMBER` from the pull request event and pass `--preview` on every preview deploy:

```bash
npx stacktape deploy --project my-app --stage "pr-${PR_NUMBER}" --region eu-west-1 --preview --yes
```

On non-production stages, `--preview` enables idle sleep and Spot instances for container services wherever your config leaves them unset. Delete that stage when the pull request closes:

```bash
npx stacktape delete --project my-app --stage "pr-${PR_NUMBER}" --region eu-west-1 --yes
```

See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for GitLab CI, Bitbucket Pipelines, and CircleCI examples.

## How to choose


## Feature Comparison

| Feature | Console Git deployments | Custom CI/CD |
| --- | --- | --- |
| Setup | Connect Git provider in Console; no workflow files | Add a workflow file in your repository |
| Pre-deploy tests and approvals | Outside the deploy rule (use branch protection) | Full control in the same pipeline |
| PR previews | Built-in with PR comments and auto-delete | Deploy and delete dynamic pr-* stages yourself |
| Authentication | Uses your connected AWS account automatically | STACKTAPE_API_KEY secret in your CI provider |
| Where builds run | EC2 runner in your AWS account | Your CI provider's runners |


You can combine both — for example, Console Git deployments for PR previews and custom CI with an approval gate for production. See [CI/CD & GitOps overview](/ci-cd-and-gitops/overview) and [Stacks per Git branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern).
