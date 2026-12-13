# Custom CI/CD

Stacktape runs in any CI/CD system that can execute shell commands: GitHub Actions, GitLab CI, CircleCI, Bitbucket Pipelines, Jenkins, or custom scripts. Give the job AWS credentials, or a Stacktape API key if you use the Console, then run [`deploy`](/cli/deploy) or [`delete`](/cli/delete) as a pipeline step.

## When to use custom CI/CD

Choose custom CI/CD when you need steps around the deployment itself:

- **Pre-deploy validation:** run tests, type checks, or lint before deploying
- **Approval gates:** require manual approval or status checks before production deploys
- **Multi-step pipelines:** build artifacts, deploy staging, run smoke tests, then deploy production
- **Notifications and reporting:** post deploy status to Slack, update issue trackers, or trigger downstream jobs
- **Non-git triggers:** deploy on a schedule, from another system's webhook, or from a monorepo path filter

## When NOT to use custom CI/CD

If you only want push-to-deploy and pull request previews, use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) instead.

You can combine both: GitOps for staging and PR previews, custom CI for production where you need test and approval gates.

## Authentication

### Without a Stacktape account

The open-source CLI deploys with the AWS credentials the job has. Set them before running Stacktape, for example with `aws-actions/configure-aws-credentials` and an IAM role that trusts GitHub's OIDC provider, and don't set `STACKTAPE_API_KEY`. Deploys go to the AWS account the credentials belong to. Console features such as deploy history and alert channels are not available in this mode. See [CI/CD without an account](/cli/open-source-cli#cicd-without-an-account) for an example workflow.

### With the Console

Create an API key in the Stacktape Console under [API keys](/stacktape-console/api-keys) and store it as a masked secret in your CI provider. You can pass it to the CLI in two ways:

- **Environment variable (preferred in CI):** set `STACKTAPE_API_KEY` on the job. The examples below use this method so the key never appears in command arguments.
- **Explicit login step:** run [`stacktape login --api-key <key>`](/cli/login) before deploying. The command verifies the key and stores it for later CLI steps.

If the pipeline also sets AWS credentials, for example with `aws-actions/configure-aws-credentials`, Stacktape deploys to the connected account they belong to. Pass `--aws-account <name>` to choose the account explicitly; the AWS credentials must then belong to it. See [Choosing the account for a CLI command](/stacktape-console/connecting-your-aws-account#choosing-the-account-for-a-cli-command).

| Provider | Where to store the secret |
|----------|--------------------------|
| GitHub Actions | Repository Settings → Secrets and variables → Actions |
| GitLab CI | Settings → CI/CD → Variables (masked) |
| Bitbucket Pipelines | Repository Settings → Pipeline → Repository variables |
| CircleCI | Project Settings → Environment Variables |


> **Tip:** For team CI/CD, create a dedicated organization API key. You can rotate it independently of developers’ keys.


## Essential CLI flags for CI

### --yes

[`delete`](/cli/delete) asks before removing a stack. [`deploy`](/cli/deploy) can ask when an update risks deleting data or ending workflow runs, or when creating a Console project. Without a terminal, these prompts fail with `CONFIRMATION_REQUIRED`. Pass `--yes` in CI only when the job should approve those changes automatically.

### --stage and --region

Pass `--stage` and `--region` explicitly in CI so the target is unambiguous. Stage names use lowercase letters, numbers, and dashes, with at least 2 characters. Together with the project name they form the CloudFormation stack name (`{projectName}-{stage}`, up to 128 characters); when an AWS resource name would exceed its limit, Stacktape shortens it with a hash. Keep derived PR or branch stage names short.

A full deploy command in CI:

```bash
npx stacktape deploy --stage production --region us-east-1 --yes
```

A delete command (for PR cleanup):

```bash
npx stacktape delete --stage pr-42 --region us-east-1 --yes
```

If a pipeline deploys more than one Stacktape project, declare `projectName` in each config file or pass `--project` explicitly.

### --full

When only code changed, `stacktape deploy` updates the changed [Lambda functions](/resources/compute/lambda-function) and container workloads directly, without CloudFormation (see [Fast deployments](/cli/deploy#fast-deployments)). The `--full` flag deploys every change through CloudFormation instead.

```bash
npx stacktape deploy --stage staging --region us-east-1 --full --yes
```

### --auto-rollback

By default, a failed CloudFormation deployment keeps what it created or updated. With `--auto-rollback`, a failed first deploy deletes the stack and a failed update rolls back to the last successful deployment. For `--runner ec2`, set `deploymentConfig.autoRollback` in the committed config instead. The runner rejects the flag.

Stacktape enables rollback automatically if `deploymentConfig.triggerRollbackOnAlarms` lists at least one alarm or `deploymentConfig.monitoringTimeAfterDeploymentInMinutes` is greater than zero. An update that may replace resources also rolls back on failure. When continuing a stack in `CREATE_FAILED` or `UPDATE_FAILED`, CloudFormation requires rollback to be off.

```bash
npx stacktape deploy --stage production --region us-east-1 --auto-rollback --yes
```

Use automatic rollback for production pipelines that must not leave a stack halfway between two versions. To turn it on for every deploy of a stage, set `deploymentConfig.autoRollback` with `$Stage()`.

## GitHub Actions

A GitHub Actions workflow can run the Stacktape CLI from a Node.js runner with a single `run` step. Create `.github/workflows/deploy.yml` in your repository:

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

Store `STACKTAPE_API_KEY` in your repository's Actions secrets. The `npx stacktape` invocation downloads and caches the CLI on first run.

### Adding tests before deploy

```yaml
name: Test and Deploy
on:
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - run: npm ci
      - run: npm test
  deploy:
    needs: test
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

The `needs: test` dependency ensures the deploy only runs when tests pass.

### PR preview environments

Deploy a separate stack for each pull request from a branch in your repository and tear it down on close. Both jobs skip pull requests from forks. Each PR stage creates real AWS resources for everything in your config, so delete preview stages on close to avoid idle charges.

The jobs use GitHub OIDC for AWS credentials. Set the repository variable `AWS_PREVIEW_ROLE_ARN` to an IAM role that trusts your repository’s [pull-request OIDC subject](https://docs.github.com/en/actions/reference/security/oidc#filtering-for-pull_request-events) and can deploy and delete preview stacks. Replace `my-project` with your project name in both jobs. Both workflows use the same [concurrency group](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency) per pull request. Each job checks the current PR state so a delayed run can skip a stale open or close event.

```yaml
name: PR Preview
on:
  pull_request:
    types: [opened, synchronize, reopened]
concurrency:
  group: pr-preview-${{ github.event.pull_request.number }}
  queue: max
jobs:
  deploy-preview:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
      pull-requests: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ vars.AWS_PREVIEW_ROLE_ARN }}
          aws-region: us-east-1
      - name: Deploy PR preview
        env:
          GH_TOKEN: ${{ github.token }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
        run: |
          head=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER" --jq 'select(.state == "open") | .head.sha')
          checkout=$(git rev-parse HEAD)
          if [ "$head" = "$checkout" ]; then
            npx stacktape deploy --project my-project --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
          fi
```

Add a cleanup workflow that runs when the PR is closed. Both jobs check out the PR's head commit so cleanup can load delete hooks defined on that branch.

```yaml
name: Cleanup PR Preview
on:
  pull_request:
    types: [closed]
concurrency:
  group: pr-preview-${{ github.event.pull_request.number }}
  queue: max
jobs:
  delete-preview:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
      pull-requests: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ vars.AWS_PREVIEW_ROLE_ARN }}
          aws-region: us-east-1
      - name: Delete PR preview
        env:
          GH_TOKEN: ${{ github.token }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
        run: |
          state=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER" --jq .state)
          if [ "$state" = closed ]; then
            status=0
            output=$(npx stacktape delete --project my-project --stage "pr-${PR_NUMBER}" --region us-east-1 --yes --json) || status=$?
            printf '%s\n' "$output"
            if [ "$status" -ne 0 ]; then
              jq -es 'last | .type == "result" and .ok == false and (.code | IN("NON_EXISTING_STACK_E30", "NON_EXISTING_STACK_E32"))' <<< "$output" >/dev/null || exit "$status"
            fi
          fi
```


> **Warning:** Each preview stage provisions the full set of resources in your config (databases, functions, containers, and networking) and bills AWS while it exists.

If GitHub skips cleanup because the PR has merge conflicts, delete the stage with the preview's AWS credentials: `stacktape delete --project my-project --stage pr-<n> --region us-east-1 --yes` (replace `<n>` with the PR number).

If the preview uses a database with deletion protection, [turn off protection for that stage](/ci-cd-and-gitops/stacks-per-git-branch-pattern#auto-delete-on-pr-close) before cleanup.


For more on the branch-to-stage mapping pattern, see [stacks per git branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern).

### Concurrency control

Stacktape runs one deploy, rollback or delete at a time per stage. A second deploy waits for the stack lock, which occupies a CI worker. If two first deploys race before the stage has a lock, one can stop and need a retry. To keep waiting jobs off your GitHub Actions workers, put this `concurrency` group on the deploy job:

```yaml
concurrency:
  group: deploy-production
  cancel-in-progress: false
```

`cancel-in-progress: false` lets the running deploy finish. By default, GitHub keeps only one pending job in the group. A new job replaces the pending one. [GitHub Actions concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) doesn't guarantee commit order.

## GitLab CI

A GitLab CI pipeline can run the Stacktape CLI from a Node.js Docker image. Add to `.gitlab-ci.yml`:

```yaml
deploy:
  image: node:20
  stage: deploy
  only:
    - main
  script:
    - npx stacktape deploy --stage production --region us-east-1 --yes
  variables:
    STACKTAPE_API_KEY: $STACKTAPE_API_KEY
```

Store `STACKTAPE_API_KEY` as a masked CI/CD variable in your GitLab project settings.

### Multi-stage pipeline with tests

```yaml
stages:
  - test
  - deploy

test:
  image: node:20
  stage: test
  script:
    - npm ci
    - npm test

deploy-staging:
  image: node:20
  stage: deploy
  only:
    - develop
  script:
    - npx stacktape deploy --stage staging --region us-east-1 --yes
  variables:
    STACKTAPE_API_KEY: $STACKTAPE_API_KEY

deploy-production:
  image: node:20
  stage: deploy
  only:
    - main
  script:
    - npx stacktape deploy --stage production --region us-east-1 --yes
  variables:
    STACKTAPE_API_KEY: $STACKTAPE_API_KEY
  when: manual
```

`when: manual` on production requires a developer to click **Run** in GitLab before deploying. Use GitLab resource groups to queue parallel deploys to the same stage.

## Bitbucket Pipelines

Add to `bitbucket-pipelines.yml`:

```yaml
image: node:20

pipelines:
  branches:
    main:
      - step:
          name: Deploy to production
          script:
            - npx stacktape deploy --stage production --region us-east-1 --yes
```

Store `STACKTAPE_API_KEY` as a repository variable in Bitbucket Pipeline settings.

## CircleCI

Add to `.circleci/config.yml`:

```yaml
version: 2.1
jobs:
  deploy:
    docker:
      - image: cimg/node:20.0
    steps:
      - checkout
      - run:
          name: Deploy to production
          command: npx stacktape deploy --stage production --region us-east-1 --yes
workflows:
  deploy-on-push:
    jobs:
      - deploy:
          filters:
            branches:
              only: main
```

Store `STACKTAPE_API_KEY` as a project environment variable in CircleCI.

## Choosing CI runner capacity

| Scenario | Recommended command |
|----------|-------------------|
| Small to medium project, CI runner has enough CPU/RAM | `stacktape deploy` (default `--runner local`) |
| Large dependencies or container builds | [`deploy`](/cli/deploy) on a larger CI worker |
| Need a consistent build environment | Pin the CI image and tool versions |
| Need AWS-hosted GitHub Actions compute | [`deploy`](/cli/deploy) on a [self-hosted runner](/ci-cd-and-gitops/self-hosted-github-actions-runners) |
| Want fastest possible deploy from CI | `stacktape deploy` with caching |

The default `deploy` command runs the build and deployment on your CI worker. Configure CPU, memory, disk, Docker support, and dependency caches in the CI provider. For GitHub Actions, Stacktape can manage an EC2-based [self-hosted runner](/ci-cd-and-gitops/self-hosted-github-actions-runners) in your AWS account.

## Multi-environment patterns

A common pattern maps branches to stages:

| Branch | Stage | Region | Trigger |
|--------|-------|--------|---------|
| `main` | `production` | `us-east-1` | Push (after tests pass) |
| `develop` | `staging` | `us-east-1` | Push |
| PR branch | `pr-{number}` | `us-east-1` | PR opened/updated |

Implement this with separate workflow triggers or CI stages. Only the `--stage` value changes between environments.

### Passing config-level variables per environment

Keep one configuration file across all environments and vary database sizes, instance counts, or feature flags with [deploy-time parameters](/deployment-and-lifecycle/deploy-time-parameters) and [directives](/configuration/directives).

## Previewing changes before deploying

In pipelines with approval gates, run [`diff`](/cli/diff) in an earlier step so reviewers can inspect the planned infrastructure changes before approving the deploy:

```bash
npx stacktape diff --stage production --region us-east-1
```

See the [`diff` CLI reference](/cli/diff) for output options.

## Troubleshooting

### CLI fails with `CONFIRMATION_REQUIRED`

Add `--yes` to your [`deploy`](/cli/deploy) or [`delete`](/cli/delete) command. Without an interactive terminal, commands that require confirmation stop with `CONFIRMATION_REQUIRED` instead of waiting for input.

### Authentication fails

Without a Stacktape account, check that the job has valid, unexpired AWS credentials before the Stacktape step runs.

With the Console, check that `STACKTAPE_API_KEY` (case-sensitive) is set or that [`stacktape login --api-key <key>`](/cli/login) ran before the deploy step, and confirm the key has not expired or been revoked under [API keys](/stacktape-console/api-keys).

### Stack name too long or resource names shortened

Stacktape rejects a `{projectName}-{stage}` longer than 128 characters. Shorten the stage name and retry. If only a generated resource name exceeds its AWS limit, Stacktape warns and shortens that name with a hash. Short stage names like `pr-42` keep the generated names readable.

### Concurrent deploys to the same stage

A stack runs one deploy, rollback or delete at a time. If two CI runs deploy to the same stage simultaneously, the second waits for the first to finish, names it while it waits, and then deploys on top of what the first one deployed. If a CI job is killed, its lock expires within two minutes and the waiting deploy continues. If the killed job was running a [release command](/deployment-and-lifecycle/release-commands), the waiting deploy also waits for that command to finish. Runs wait in no particular order, so a run of an older commit can finish last. Use CI concurrency controls to avoid tying up workers. If only the latest commit should deploy, check the branch head before starting the deploy.

The first deploy of a new stage is the exception: until the stage exists, it has nowhere to keep the lock. If two first deploys of the same stage run at once, the second stops without changing anything; run it again.

## FAQ

### How do I authenticate Stacktape in a CI pipeline?

Without a Stacktape account, give the job AWS credentials; nothing else is needed. With the Console, set `STACKTAPE_API_KEY` as a masked secret in your CI provider (or run [`stacktape login --api-key <key>`](/cli/login) before deploying). Create API keys under [API keys](/stacktape-console/api-keys), and use a dedicated organization key for team CI so you can rotate it independently of developers' keys.

### When should I use custom CI/CD vs GitOps?

Use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for push-to-deploy and PR previews without maintaining workflow files. Use custom CI/CD when you need pre-deploy test gates, manual approvals, multi-step pipelines, or non-git triggers. You can combine both, such as GitOps for staging and custom CI for production.

### Where does the deployment build run?

By default (`--runner local`), [`deploy`](/cli/deploy) builds on the CI worker that runs it. Size that worker for your workload and configure provider-level caches for package managers and Docker. If you use Stacktape's [self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners), the workflow runs on the project's EC2 runner in your AWS account.

### What happens when a deploy fails in CI?

If CloudFormation leaves the stack in `CREATE_FAILED` or `UPDATE_FAILED`, fix the issue and run the pipeline again. When a deploy [rolls back automatically](#--auto-rollback), Stacktape removes artifacts from the rolled-back attempt. It skips that cleanup if stack monitoring fails or CloudFormation is still working. See [Rollbacks](/deployment-and-lifecycle/rollbacks).

### How do I deploy to multiple AWS regions from CI?

Run the deploy command once per region with the same stage name and different `--region` values. Each region creates an independent stack, so you can run those jobs in parallel. See [multi-region deployments](/deployment-and-lifecycle/multi-region-deployments) for details.

### What happens when two deploys to the same stage run at once?

On an existing stage, the second deploy waits for the stack lock, even for a fast deployment that skips CloudFormation. The lock expires within two minutes if the first job dies, but a release command can keep the next deploy waiting longer. See [Concurrent deploys to the same stage](#concurrent-deploys-to-the-same-stage) for the first-deploy exception.
