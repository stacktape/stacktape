# Deploying Stacks

Each stage of a project deploys as one AWS CloudFormation stack in your AWS account. You can deploy automatically on Git push, trigger deploys manually from the Stacktape Console, or run [`stacktape deploy`](/cli/deploy) from your terminal or CI pipeline. By default, a failed deploy keeps what it created or updated so the next deploy continues from the failure (see [When a deployment fails](#when-a-deployment-fails)).

## Deploying from the Console

In the Stacktape Console, open your project under **Projects**:

- **Automatic deploys on Git push & PR previews**: open your project's **Git deployments** page, connect your repository, and map branches or pull requests to stages. Deploys run on your project's [EC2 runner](/ci-cd-and-gitops/build-runners). See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console).
- **Manual deploy**: open a stage and click **Deploy stage** to ship the **Deploy latest commit** on the stage's branch or **Redeploy last attempted commit**. The dialog shows what currently runs and whether automatic rollback is enabled.
- **Create a new stage**: click **New stage** in the project's stage bar, choose a name, AWS account, and region, and deploy a commit from your repo (or run the generated CLI command).
- **Live progress & history**: open a stage's **Activity** tab to watch deploy logs, inspect config diffs, or roll back (**Roll back to this**).


## Deploying from the CLI

Run [`stacktape deploy`](/cli/deploy) with a `--stage` and `--region` (or save defaults with [`stacktape defaults set`](/cli/defaults-configure)):

```bash
stacktape deploy --stage dev --region eu-west-1
```

Stage names must be at least 2 characters using lowercase letters, numbers, and hyphens. Pass `--config` if your config file isn't in the current directory. For custom CI/CD pipelines, see [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).

### Key CLI options

| Flag | Description |
| --- | --- |
| `--stage` (`-s`) | Stage name (`dev`, `staging`, `production`). Required unless saved in defaults. |
| `--region` (`-r`) | AWS region. Falls back to config `region`, `AWS_DEFAULT_REGION`, saved default, then AWS profile. |
| `--config` | Path to your [config file](/configuration/configuration-files) (`stacktape.ts` or `stacktape.yml`). |
| `--full` | Force a full CloudFormation deploy even when only code changed. |
| `--yes` (`-y`) | Skip confirmation prompts for destructive changes (required for risky non-interactive CI deploys). |
| `--auto-rollback` | Roll back the stack if this deploy fails instead of keeping partial changes. |
| `--no-cache` | Ignore build caches and package from scratch. |
| `--keep-temp-files` | Keep generated CloudFormation templates on disk for inspection. |
| `--log-level` | Log verbosity (`info`, `debug`, or `error`). |
| `--aws-account` | Connected AWS account name to deploy to. |
| `--profile` (`-p`) | Local AWS profile (deploys to the matching connected AWS account when `--aws-account` is omitted). |
| `--project` | Stacktape project name. |

See the [`deploy` CLI reference](/cli/deploy) for all flags.

## How deployment works


## Flow
1. **Validate & prepare**: Parse config, check guardrails, create missing secrets and SSM parameters
2. **Package & prepare template**: Bundle Lambda code, build container images, resolve resources, prepare CloudFormation template
3. **Plan & protect**: Fingerprint the final target, template, workload builds, and protected-resource risks
4. **Upload**: Upload packaged artifacts to S3, push container images to ECR
5. **Deploy**: Create or update the CloudFormation stack, or update changed code directly
6. **Post-deploy**: Run afterDeploy hooks, sync hosting buckets, invalidate CDN caches, send notifications


1. **Validate & prepare**: validates your config, generates missing database passwords, prompts interactively for other missing secrets/SSM parameters (outside agent mode), and checks organization [guardrails](/guardrails/overview) after `beforeDeploy` hooks and before packaging.
2. **Package & prepare template**: bundles [Lambda functions](/resources/compute/lambda-function) and builds container images in parallel, then resolves resources into a CloudFormation template.
3. **Plan & upload**: computes the change plan, uploads packaged artifacts to the stage's S3 deployment bucket, and pushes container images to ECR.
4. **Release commands**: any configured [release command](/deployment-and-lifecycle/release-commands) runs before workloads receive new code (on both full and fast deploys). A failure stops the deploy.
5. **Deploy**: creates or updates the CloudFormation stack in dependency order, or updates changed code directly on a [fast deployment](#fast-deployments). An update finishes as soon as the new resources are live; removed or replaced resources (like a CDN or removed database) finish deleting in the background, and the next deploy, delete, or rollback waits for that cleanup.
6. **Post-deploy**: syncs [hosting buckets](/resources/frontend/static-hosting), invalidates [CDN](/resources/networking/cdn) caches when needed, runs `afterDeploy` [hooks](/deployment-and-lifecycle/deployment-scripts-and-hooks), writes stack info if configured, and notifies your [alert channels](/observability/alert-channels). On a first CLI deploy from a Git repo, the CLI offers to set up Console [CI/CD](/ci-cd-and-gitops/overview).

## Deployment modes

Every deploy automatically picks either a **full deployment** through CloudFormation or a **fast deployment** that updates changed code directly. Both create a versioned release you can roll back to when workloads or infrastructure change.


## Feature Comparison

| Feature | Full deploy | Fast deploy |
| --- | --- | --- |
| Can update all resource types | yes | no |
| Adds or removes resources | yes | no |
| Changes IAM, networking, config | yes | no |
| Optional automatic rollback on failure | yes | no |
| Typical duration | Minutes (varies with stack complexity) | Seconds for functions, one rolling deployment for services |
| Execution environment | Invoking CLI or Console EC2 runner | Invoking CLI or Console EC2 runner |


### Full deployment

CloudFormation creates, updates, or deletes resources in dependency order and can roll back the whole stack if anything fails. Force a full deploy anytime with `--full`:

```bash
stacktape deploy --stage production --region eu-west-1 --full
```

### Fast deployments

For eligible code-only updates, Stacktape updates Lambda functions and container services directly instead of going through CloudFormation:

- **Lambda functions** update in seconds.
- **Container services** run a rolling deployment and finish a few seconds after new containers are healthy and registered, while old containers drain in the background ([details](/resources/compute/web-service#how-deploys-replace-containers)). Behind an HTTP API Gateway, add an `internalHealthCheck`; without one, the deploy waits about 3 extra minutes for old containers to stop.

The more functions a change touches, the more this saves:


Stacktape falls back to CloudFormation (and prints why) when:

- The stack is new, or anything changed beyond function code or Stacktape-built container images (config, env vars, IAM, resources, external images, stack tags, termination protection).
- A changed function uses an alias (`deployment` or provisioned concurrency) or a changed container uses blue/green deployment.
- The stack has an `after:deploy` [deployment script](/resources/advanced/deployment-scripts).
- You pass `--full`.

A no-op deploy creates no release (even with `--full`). If a fast deploy fails on one workload, Stacktape finishes the others and lists which ones run the new code; deploy again to update the rest. The next full deploy brings the CloudFormation template back in sync.

## When a deployment fails

By default, a failed full deployment keeps what it created or updated so you don't lose slow resources like a newly created database:

- **Failed first deploy (`CREATE_FAILED`)**: created resources stay. Fix the error and deploy again to retry only what failed, or run [`stacktape delete`](/cli/delete) to remove everything.
- **Failed update (`UPDATE_FAILED`)**: updated resources keep their new config; failed ones stay on their previous state. Fix the error and deploy again, or undo the whole update with [`stacktape stack recover`](/cli/cf-rollback).

The Console deploy detail page (under **Activity**) shows the failure reason and the exact next step (redeploying the same commit, pushing a fix, or running a CLI fix). Deploying over a failed stack always goes through CloudFormation, and cleans up failed-attempt artifacts once it succeeds.

Because CloudFormation allows resource replacements (like an ECS task definition) only when rollback is permitted:

- An update to a healthy stack that replaces resources automatically rolls back if it fails (the CLI tells you beforehand).
- When fixing a failed deploy requires replacing a resource that the failed attempt itself created (and hasn't served traffic yet), Stacktape removes that resource and its dependents first, then deploys cleanly. If doing so would remove a database or data store, it stops instead.
- When the fix would replace a resource from the last successful deploy, Stacktape stops before changing anything: run [`stacktape stack recover`](/cli/cf-rollback) (or `stacktape delete` for a stack that never succeeded), then deploy again.


> **Warning:** A failed stack in `UPDATE_FAILED` can run a mix of old and new config. On production stacks, fix and redeploy promptly or recover with [`stacktape stack recover`](/cli/cf-rollback).


### Automatic rollback

Set `deploymentConfig.autoRollback: true` (or pass `--auto-rollback` for one deploy) to have CloudFormation revert failed deploys automatically: failed updates return to the previous working state, and failed first deploys delete the new stack, deployment bucket, and ECR repository. Automatic rollback is always on when `deploymentConfig.triggerRollbackOnAlarms` or `monitoringTimeAfterDeploymentInMinutes` is configured.

Rolled-back attempt artifacts are cleaned up automatically (except when stack monitoring loses track of the deploy outcome). A stack already in `CREATE_FAILED` or `UPDATE_FAILED` cannot roll back on its next retry, even with `autoRollback: true`.

## Deployment confirmation and change plans

Every local full CloudFormation deploy computes a versioned `stacktape.change-plan.v1` plan before uploading artifacts (binding the target account, region, stack identity, template/build digests, resource counts, and any protected stateful resources at risk, while omitting templates, secrets, and local paths).

- Ordinary creates and updates run with no extra prompt.
- Stacktape asks you to confirm only when the local diff shows a **protected stateful resource** (database, DynamoDB table, S3 bucket, user pool, OpenSearch domain, or EFS filesystem) will be destroyed or replaced.
- In CI/CD, pass `--yes` only when approval happens outside Stacktape (without `--yes`, a risky non-interactive deploy fails closed):

```bash
stacktape deploy --stage production --region eu-west-1 --yes
```

The plan ID is a same-invocation audit fingerprint (available in JSONL/agent output at `data.result.changePlan`), not a reusable approval token. Fast deploys don't emit a CloudFormation change plan, and EC2 runner deploys use launcher-level confirmation.

## Previewing changes

Run [`stacktape diff`](/cli/diff) to inspect AWS's property-level replacement assessment via a temporary CloudFormation change set (`aws-change-set`) without updating your stack:

```bash
stacktape diff --stage dev --region eu-west-1
```

See [Previewing changes](/deployment-and-lifecycle/previewing-changes) for details.

## CloudFormation stack states

| State | Meaning | What to do |
| --- | --- | --- |
| `CREATE_COMPLETE` / `UPDATE_COMPLETE` | Stack is healthy | Deploy updates or delete |
| `UPDATE_ROLLBACK_COMPLETE` | Last update failed and rolled back | Fix the issue and deploy again |
| `CREATE_FAILED` | First deploy failed; created resources kept | Fix and deploy again, or delete |
| `UPDATE_FAILED` | Update failed; updated resources kept | Fix and deploy again, or run [`stacktape stack recover`](/cli/cf-rollback) |
| `ROLLBACK_COMPLETE` | First deploy failed and rolled back (empty shell) | Delete the stack first, then deploy again |
| `*_IN_PROGRESS` | Operation running | Wait for it to finish |
| `DELETE_COMPLETE` | Stack deleted | Deploy to create a new stack |

## Dev mode and deployment

`stacktape deploy` refuses to deploy over a stack created by [`stacktape dev`](/cli/dev). Keep dev mode on its own stage name (or delete the dev stack first):

```bash
stacktape dev --stage dev-local --region eu-west-1
stacktape deploy --stage dev --region eu-west-1
```

## Troubleshooting

### Stack is in ROLLBACK_COMPLETE state

The failed first deploy left an empty stack shell that blocks the name. Delete it first, then deploy again:

```bash
stacktape delete --stage dev --region eu-west-1
stacktape deploy --stage dev --region eu-west-1
```

### Stack name too long

`{projectName}-{stage}` must be 128 characters or fewer. Individual AWS resources that exceed AWS limits are automatically shortened with a hash.

### No changes to deploy

Your compiled template matches the deployed stack. Check that your config file is saved and you targeted the right stage.

### Deployment is slow

Common causes (run with `--log-level debug` to see where time goes):

- **Large container images**: use multi-stage Docker builds or [`js-bundle` packaging](/packaging/containers/js-bundle) for Node.js services.
- **Many resources**: CloudFormation serializes dependent resources.
- **Slow local builds**: improve Docker/package caching, or deploy on your project's [Console EC2 runner](/ci-cd-and-gitops/build-runners).
- **First deploy of a stage**: creates the deployment bucket and ECR repo in parallel with your build, and for a new CDN provisions edge functions in `us-east-1` during the build before starting CloudFormation.

### Missing secrets in CI/CD

Interactive terminals prompt for missing `$Secret()` values, but CI and `--agent` mode fail closed. Create secrets ahead of time in the Console under **Configuration → Secrets** (**New secret**), or with [`stacktape secret set`](/cli/secret-set):

```bash
stacktape secret set mySecret --region eu-west-1
```

## FAQ

### How long does a Stacktape deployment take?

First deploys with databases or CDNs take several minutes. Fast code-only updates take seconds for Lambda functions and one rolling deploy for container services (or faster with [code swap](/deployment-and-lifecycle/code-swap)).

### Do I have to choose between a fast and a full deployment?

No. `stacktape deploy` picks fast updates automatically for eligible code-only changes and uses CloudFormation for everything else. Pass `--full` whenever you want to force CloudFormation.

### Do fast deployments cause CloudFormation drift?

Temporarily. Updated workloads run newer code than the last CloudFormation template references until the next full deploy updates it. Rollback restores a release's exact code either way.
