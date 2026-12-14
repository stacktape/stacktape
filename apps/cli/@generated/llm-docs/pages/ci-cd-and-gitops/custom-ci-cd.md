# Custom CI/CD

Stacktape runs in any CI/CD system that executes shell commands: GitHub Actions, GitLab CI, CircleCI, Bitbucket Pipelines, Jenkins, or custom scripts. Pass your `STACKTAPE_API_KEY` as a CI secret, then call [`deploy`](/cli/deploy) or [`delete`](/cli/delete) in your pipeline.


## When to use custom CI/CD

Choose custom CI/CD when you need steps around the deployment itself:

- **Pre-deploy validation:** run tests, type checks, or lint before deploying.
- **Approval gates:** require manual approval or status checks before production deploys.
- **Multi-step pipelines:** deploy staging, run smoke tests, then promote to production.
- **Custom notifications:** post status to Slack, update issue trackers, or trigger downstream jobs.
- **Non-git triggers:** deploy on a schedule, from an external webhook, or with monorepo path filters.

## When NOT to use custom CI/CD

If you only want push-to-deploy and pull request previews, use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) instead. You can also combine both: GitOps for staging and PR previews, custom CI for production.

## Authentication

Create an API key in the Console under **Organization → API keys** (see [API keys](/stacktape-console/api-keys)) and store it as a masked secret in your CI provider. Use a dedicated organization API key for team CI so you can rotate it independently of personal keys.

Pass the key to the CLI in either of two ways:

- **Environment variable (preferred):** set `STACKTAPE_API_KEY` on the job so the key never appears in command arguments.
- **Login step:** run [`stacktape login --api-key <key>`](/cli/login) before deploying to verify and store the key for subsequent steps.

| Provider | Where to store `STACKTAPE_API_KEY` |
|----------|------------------------------------|
| GitHub Actions | Repository Settings → Secrets and variables → Actions |
| GitLab CI | Settings → CI/CD → Variables (masked) |
| Bitbucket Pipelines | Repository Settings → Pipeline → Repository variables |
| CircleCI | Project Settings → Environment Variables |

If the CI job also sets AWS credentials (for example via `aws-actions/configure-aws-credentials`), Stacktape deploys to the connected account they belong to. With more than one connected account, pass `--aws-account <name>` (any AWS credentials present must match it). Deploying without a Stacktape account uses AWS credentials directly instead of `STACKTAPE_API_KEY`: see [Without a Stacktape account](/without-an-account/overview).

## Essential CLI flags for CI

### --yes

[`delete`](/cli/delete) asks before removing a stack, and [`deploy`](/cli/deploy) can prompt when an update risks deleting data, ending workflow runs, or creating a Console project. In CI without a terminal, those prompts fail with `CONFIRMATION_REQUIRED`. Pass `--yes` when the job should approve automatically.

### --stage and --region

Pass `--stage` and `--region` explicitly in CI so the target is unambiguous. Stage names use lowercase letters, numbers, and dashes (`[a-z0-9-]+`), at least 2 characters, and `{projectName}-{stage}` cannot exceed 128 characters.

Deploy in CI:

```bash
npx stacktape deploy --stage production --region us-east-1 --yes
```

Delete a PR stage:

```bash
npx stacktape delete --stage pr-42 --region us-east-1 --yes
```

If one pipeline deploys multiple projects, set `projectName` in each config file or pass `--project` explicitly.

### --full

When only application code changed, `stacktape deploy` updates changed [Lambda functions](/resources/compute/lambda-function) and container workloads directly without CloudFormation (see [Fast deployments](/cli/deploy#fast-deployments)). Pass `--full` to deploy every change through CloudFormation instead:

```bash
npx stacktape deploy --stage staging --region us-east-1 --full --yes
```

### --auto-rollback

By default, a failed CloudFormation deployment keeps what it created or updated. With `--auto-rollback`, a failed first deploy deletes the stack and a failed update rolls back to the last working state.

```bash
npx stacktape deploy --stage production --region us-east-1 --auto-rollback --yes
```

Rollback also turns on automatically when `deploymentConfig.triggerRollbackOnAlarms` lists an alarm, `deploymentConfig.monitoringTimeAfterDeploymentInMinutes` is greater than zero, or an update may replace resources. When continuing a stack already in `CREATE_FAILED` or `UPDATE_FAILED`, CloudFormation requires rollback to be off. For `--runner ec2`, set `deploymentConfig.autoRollback` in your config instead (the runner rejects the CLI flag).

## GitHub Actions

Create `.github/workflows/deploy.yml`:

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

### PR preview environments

If you don't need custom CI steps, [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) handles PR previews and cleanup automatically without workflow files. To run previews in GitHub Actions instead, use these two workflows (replace `my-project` with your project name). Both skip forks, share a per-PR concurrency group, and verify the PR's current state so delayed runs don't redeploy a closed PR:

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
      pull-requests: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - name: Deploy PR preview
        env:
          GH_TOKEN: ${{ github.token }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
          STACKTAPE_API_KEY: ${{ secrets.STACKTAPE_API_KEY }}
        run: |
          head=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER" --jq 'select(.state == "open") | .head.sha')
          checkout=$(git rev-parse HEAD)
          if [ "$head" = "$checkout" ]; then
            npx stacktape deploy --project my-project --stage "pr-${PR_NUMBER}" --region us-east-1 --yes
          fi
```

Pair it with a cleanup workflow on PR close (checks out the PR head commit so delete hooks from that branch run):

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
      pull-requests: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - name: Delete PR preview
        env:
          GH_TOKEN: ${{ github.token }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
          STACKTAPE_API_KEY: ${{ secrets.STACKTAPE_API_KEY }}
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


> **Warning:** Each preview stage bills AWS for all resources in your config until deleted. If GitHub skips cleanup due to merge conflicts, delete the stage from its **Settings** tab in the Console or run `stacktape delete --project my-project --stage pr-<n> --region us-east-1 --yes`. If a database has deletion protection enabled, [turn it off for preview stages](/ci-cd-and-gitops/stacks-per-git-branch-pattern#auto-delete-on-pr-close).


See [Stacks per Git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for naming and `--preview` sleep/Spot defaults.

### Concurrency control

Stacktape runs one deploy, rollback, or delete at a time per stage. Add a `concurrency` group so queued jobs don't hold GitHub Actions runners idle while waiting for the lock:

```yaml
concurrency:
  group: deploy-production
  cancel-in-progress: false
```

`cancel-in-progress: false` lets the active deploy finish. GitHub keeps at most one pending job in the group (newer pushes replace the pending job) and doesn't guarantee commit order.

## GitLab CI

Add to `.gitlab-ci.yml` (store `STACKTAPE_API_KEY` as a masked CI/CD variable):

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

`when: manual` requires clicking **Run** in GitLab before deploying production. Use GitLab resource groups to serialize deploys to the same stage.

## Bitbucket Pipelines

Add to `bitbucket-pipelines.yml` (store `STACKTAPE_API_KEY` as a repository variable):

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

## CircleCI

Add to `.circleci/config.yml` (store `STACKTAPE_API_KEY` as a project environment variable):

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

## Choosing CI runner capacity

By default (`--runner local`), `deploy` builds on your CI worker. Configure worker CPU, memory, Docker support, and package caches in your CI provider, or use Stacktape's [self-hosted GitHub Actions runners](/ci-cd-and-gitops/self-hosted-github-actions-runners) to build on EC2 in your AWS account.

| Scenario | Recommended setup |
|----------|-------------------|
| Small to medium project | `stacktape deploy` (default `--runner local`) |
| Large dependencies or container builds | Larger CI worker with Docker/package caching |
| Heavy GitHub Actions builds on AWS | [Self-hosted GitHub Actions runner](/ci-cd-and-gitops/self-hosted-github-actions-runners) |
| Consistent build environment | Pin the CI Docker image and runtime versions |

## Multi-environment patterns

Map branches to stages with one config file, changing only `--stage` per environment:

| Branch | Stage | Region | Trigger |
|--------|-------|--------|---------|
| `main` | `production` | `us-east-1` | Push (after tests pass) |
| `develop` | `staging` | `us-east-1` | Push |
| PR branch | `pr-{number}` | `us-east-1` | PR opened or updated |

### Passing config-level variables per environment

Vary database sizes, instance counts, or feature flags per stage with [deploy-time parameters](/deployment-and-lifecycle/deploy-time-parameters) and [directives](/configuration/directives).

## Previewing changes before deploying

In pipelines with approval gates, run [`diff`](/cli/diff) in an earlier step so reviewers can inspect infrastructure changes before approving:

```bash
npx stacktape diff --stage production --region us-east-1
```

## Troubleshooting

### CLI fails with `CONFIRMATION_REQUIRED`

Pass `--yes` to [`deploy`](/cli/deploy) or [`delete`](/cli/delete). Without an interactive terminal, commands that need confirmation exit with `CONFIRMATION_REQUIRED` instead of hanging.

### Authentication fails

Verify that `STACKTAPE_API_KEY` (case-sensitive) is set on the job (or that [`stacktape login --api-key <key>`](/cli/login) ran earlier), and check under **Organization → API keys** that the key hasn't expired or been revoked.

### Stack name too long or resource names shortened

Stacktape rejects `{projectName}-{stage}` longer than 128 characters; shorten `--stage` and retry. When only a generated AWS resource name exceeds its AWS limit, Stacktape warns and shortens it with a hash.

### Concurrent deploys to the same stage

A stack runs one deploy, rollback, or delete at a time. A second deploy to an existing stage waits for the stack lock (even for fast deployments), and a dead job's lock expires within two minutes unless a [release command](/deployment-and-lifecycle/release-commands) is still running. Waiting runs have no ordering guarantee, so use CI concurrency controls to avoid stale commits winning or tying up workers.

The first deploy of a brand-new stage has nowhere to store a lock yet: if two first deploys race, one stops without changing anything and must be retried.

## FAQ

### How do I authenticate Stacktape in a CI pipeline?

Create an API key under **Organization → API keys** in the Console and set `STACKTAPE_API_KEY` as a masked CI secret (or run [`stacktape login --api-key <key>`](/cli/login)). Use a dedicated organization key for team CI so you can rotate it separately from personal keys. If you deploy without a Stacktape account, give the job AWS credentials instead (see [Without a Stacktape account](/without-an-account/overview)).

### When should I use custom CI/CD vs GitOps?

Use [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for push-to-deploy and PR previews with no workflow files. Use custom CI/CD when you need pre-deploy tests, manual approval gates, multi-step promotion, or non-git triggers.

### How do I deploy to multiple AWS regions from CI?

Run `stacktape deploy` once per region with the same `--stage` and different `--region` flags. Each region is an independent CloudFormation stack, so those jobs can run in parallel (see [multi-region deployments](/deployment-and-lifecycle/multi-region-deployments)).
