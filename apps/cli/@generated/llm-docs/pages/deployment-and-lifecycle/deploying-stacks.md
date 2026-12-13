# Deploying Stacks

The [`stacktape deploy`](/cli/deploy) command prepares your application artifacts, generates a CloudFormation template from your configuration, uploads artifacts, and asks CloudFormation to create or update the stack. Each stage of a project maps to one CloudFormation stack in your AWS account. By default, a failed deploy keeps the resources it created or updated. See [When a deployment fails](#when-a-deployment-fails) for recovery and rollback options.

## How deployment works

A deployment runs through six phases: validation, packaging, planning, upload, deployment, and post-deploy tasks.


## Flow
1. **Validate & prepare**: Parse config, check guardrails, create missing secrets and SSM parameters
2. **Package & prepare template**: Bundle Lambda code, build container images, resolve resources, prepare CloudFormation template
3. **Plan & protect**: Fingerprint the final target, template, workload builds, and protected-resource risks
4. **Upload**: Upload packaged artifacts to S3, push container images to ECR
5. **Deploy**: Create or update the CloudFormation stack, or update changed code directly
6. **Post-deploy**: Run afterDeploy hooks, sync hosting buckets, invalidate CDN caches, send notifications


### Validate and prepare

Stacktape validates your configuration and can generate missing database passwords. In an interactive terminal outside agent mode, it prompts for missing [secrets](/configuration/secrets) and SSM parameters that require input. On a local deploy connected to the Console, the CLI checks organization [guardrails](/guardrails/overview) after `beforeDeploy` hooks and before packaging.

### Package and prepare template

Stacktape packages workloads in parallel: [Lambda functions](/resources/compute/lambda-function) are bundled and [container workloads](/resources/compute/web-service) build OCI images. Stacktape then resolves all resources and generates the CloudFormation template.

### Upload

Stacktape uploads packaged artifacts to the stage's S3 deployment bucket and pushes container images to ECR.

### Deploy

For a new stack, Stacktape creates the CloudFormation stack. For an existing stack, it submits the updated template and CloudFormation creates, updates, or deletes resources in dependency order. For eligible code-only changes, Stacktape updates those Lambda functions and container services directly through AWS APIs instead (see [Fast deployments](#fast-deployments)).

An update is finished once the new resources are in place. Resources the update removed or replaced, such as a CDN distribution or a database you took out of the config, are then deleted by CloudFormation in the background, which can take several minutes. The CLI says when this happens. The next deploy, delete or rollback of the stage waits until the deletion has finished. The first of them to see an old resource AWS could not delete reports it once, because that resource then stays in your account.

### Release commands

A [release command](/deployment-and-lifecycle/release-commands) runs before any workload gets the new code, on full and on fast deployments. A failed command stops the deploy.

### Post-deploy

Once the stack is updated, Stacktape syncs [hosting buckets](/resources/frontend/static-hosting) with local build output, invalidates [CDN](/resources/networking/cdn) caches when needed, runs `afterDeploy` [hooks](/deployment-and-lifecycle/deployment-scripts-and-hooks), writes stack info to disk if configured, and sends notifications to configured [alert channels](/observability/alert-channels). On the first deploy with a Console connection, the CLI offers to set up [CI/CD](/ci-cd-and-gitops/overview) if it detects a supported Git repository and branch and can prompt you interactively outside agent mode.

## Running a deployment

Every deployment targets a **stage** (such as `dev`, `staging`, or `production`) and an AWS **region**. Set them with flags or use the defaults described below.

```bash
stacktape deploy --stage dev --region eu-west-1
```

Stage names must have at least two characters and use lowercase letters, numbers, and hyphens (see [Stages and environments](/configuration/stages-and-environments)). Stacktape looks for your config in the current directory. Pass `--config` to use another path.


> **Tip:** Run [`stacktape defaults set`](/cli/defaults-configure) to save a default stage, region, and AWS profile so you can run `stacktape deploy` without flags during development.


### Key options

| Flag | Description |
| --- | --- |
| `--stage` (`-s`) | Stage name (`dev`, `staging`, `production`). Required unless you saved a default. |
| `--region` (`-r`) | AWS region. If omitted, Stacktape checks the project config (for example `defineConfig({ region: 'eu-west-1' }, ...)`), `AWS_DEFAULT_REGION`, the saved default, then the AWS profile. |
| `--config` | Path to your [configuration file](/configuration/configuration-files), such as `stacktape.ts` or `stacktape.yml`. |
| `--full` | Deploy through CloudFormation even when only code changed. |
| `--yes` (`-y`) | Skip confirmation prompts for destructive changes. Required for risky non-interactive CI/CD deploys. |
| `--auto-rollback` | Roll back the stack if this deploy fails instead of keeping what it created. |
| `--no-cache` | Ignore build caches and package from scratch. |
| `--keep-temp-files` | Keep generated CloudFormation templates on disk for inspection. |
| `--log-level` | Log verbosity (`info`, `debug`, or `error`). |
| `--aws-account` | Connected AWS account to deploy to. |
| `--profile` (`-p`) | Local AWS profile. For Console deployments without `--aws-account`, deploys to the connected account this profile belongs to. |
| `--project` | Stacktape project name. |

See the [`deploy` CLI reference](/cli/deploy) for all flags and aliases.

## Deployment modes

Every `stacktape deploy` picks one of two modes on its own: a full deployment through CloudFormation, or a fast deployment that updates only the changed code directly. When workloads or infrastructure change, both create a release that [`rollback`](/cli/rollback) can return to.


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

Stacktape generates a CloudFormation template and lets CloudFormation create, update, or delete resources as needed. CloudFormation handles dependency ordering, parallelizes independent resource operations, and can roll back the entire stack if any resource fails.

```bash
stacktape deploy --stage production --region eu-west-1 --full
```

Full deploys are the only mode that can add or remove resources, change IAM permissions, update API routes, or modify resource configuration like memory and timeouts.

### Fast deployments

For eligible code-only updates to functions or container services, `stacktape deploy` updates them directly instead of through CloudFormation. A function update takes seconds. A container service runs a normal rolling deployment, and Stacktape finishes a few seconds after the new containers are healthy and registered with the load balancer or API Gateway, while the old ones drain and shut down in the background ([details](/resources/compute/web-service#how-deploys-replace-containers)). Behind an HTTP API, give the service an `internalHealthCheck`: without one, nothing shows when the new containers are ready, so the deploy waits about 3 more minutes for the old containers to stop. Stacktape decides this on its own for every deployment, using CloudFormation whenever anything else changed. It prints the reason when it does.

A deployment uses CloudFormation when:

- the stack is new, or the template changes anything other than function code or container images built by Stacktape (configuration, environment variables, permissions, resources, external images),
- stack settings changed, such as tags or termination protection,
- a changed function uses an alias (`deployment` or provisioned concurrency) or a changed container service uses blue/green deployment,
- the stack has an `after:deploy` [deployment script](/resources/advanced/deployment-scripts), which runs through CloudFormation on every deployment,
- you pass `--full`.

A fast deployment is a release like any other: it gets the next version number, and [`rollback`](/cli/rollback) can return to it or from it. A deployment that changes nothing creates no release, even with `--full`. If some updates fail, Stacktape still finishes the others and lists which workloads run the new code. Deploying again updates the rest. The CloudFormation template is updated by the next full deployment.

## When a deployment fails

By default, a failed full deployment keeps everything it created or updated, and the next deployment continues from the failure:

- A failed **first deployment** leaves the stack in `CREATE_FAILED`. Resources that were created stay, for example a database that took several minutes. Fix the error and run `stacktape deploy` again: it updates the stack, creates only what is missing and retries what failed. To remove everything instead, run [`stacktape delete`](/cli/delete).
- A failed **update** leaves the stack in `UPDATE_FAILED`. Resources that updated successfully keep their new configuration, and the ones that failed return to their previous state. Fix the error and deploy again, or return the whole stack to the last successful deployment with [`stacktape stack recover`](/cli/cf-rollback).

The CLI prints which state the stack is in and these options when a deployment fails. A deployment over a failed stack always goes through CloudFormation, even when only code changed. When it succeeds, Stacktape removes the deployment artifacts that the failed attempts left behind.

CloudFormation can replace a resource (for example a container's task definition, which every container change replaces) only in a deployment it may roll back. Stacktape therefore handles replacements this way:

- An update of a healthy stack that replaces resources rolls back if it fails. The CLI says so before it deploys.
- When the fix for a failed deployment replaces resources that the failed deployment created (for example the task definition of a new container service that did not start), Stacktape first removes those resources and everything that depends on them, then deploys the full configuration, which creates them again. They have not served traffic yet, so this interrupts nothing. It stops instead if this would remove a database or another data store.
- When the fix would replace resources of the last successful deployment, Stacktape stops before changing anything. Run [`stacktape stack recover`](/cli/cf-rollback) (or [`stacktape delete`](/cli/delete) for a stack that was never deployed successfully), then deploy again.


> **Warning:** A failed stack can run a mix of old and new configuration. On production stacks, fix the issue and redeploy promptly, or recover the stack with [`stacktape stack recover`](/cli/cf-rollback).


### Automatic rollback

Set `deploymentConfig.autoRollback: true`, or pass `--auto-rollback` for one deployment, to have CloudFormation undo a failed deployment instead. A failed update then returns the whole stack to its previous state, and a failed first deployment deletes the new stack and the deployment bucket and image repository Stacktape created for it. Automatic rollback is on whenever `deploymentConfig.triggerRollbackOnAlarms` or `monitoringTimeAfterDeploymentInMinutes` is set, because rollback alarms need it.

When a rollback happens, Stacktape also removes the deployment artifacts of the rolled-back attempt. The exception is stack-monitoring failures: when monitoring loses track of the deployment outcome, artifacts are kept because the deployment may have succeeded.

A stack already left in `CREATE_FAILED` or `UPDATE_FAILED` can only be continued without rollback, so the next deployment over it never rolls back, even with automatic rollback turned on.

## Deployment confirmation

Every local, full CloudFormation deploy computes a versioned change plan after the final template is ready and before deployment artifacts are uploaded. The plan binds the resolved AWS account, region, project, stage, stack identity, previous and candidate semantic template digests, workload build digests, Stacktape resource-change counts, and protected stateful resources at risk. Stacktape prints a short plan ID; a successful JSONL/agent result also includes the complete `stacktape.change-plan.v1` object at `data.result.changePlan`. The plan contains target identifiers, but omits templates, resolved property values, credentials, and local paths.

Ordinary creates and updates continue without an extra confirmation. Stacktape asks you to confirm only when the final local diff shows that a protected stateful resource—such as a database, DynamoDB table, S3 bucket, user pool, OpenSearch domain, or EFS file system—will be destroyed or replaced.

The default deploy path still submits the template directly to CloudFormation; creating the local plan adds no AWS change-set request and no second packaging pass. Use [`stacktape diff`](/cli/diff) when you want AWS's property-level replacement assessment before deploying. Its plan records `aws-change-set` as its evidence source; the faster deploy plan records `local-template-diff`.

In non-interactive CI/CD, explicitly skip the protected-resource confirmation with `--yes`:

```bash
stacktape deploy --stage production --region eu-west-1 --yes
```


> **Tip:** Pass `--yes` only in a pipeline where deployment approval is handled outside Stacktape. Without it, a risky non-interactive deployment fails closed instead of waiting for input.


> **Info:** The plan ID is a same-invocation audit fingerprint of semantic templates, workload build inputs, target identity, and the displayed Stacktape resource changes. It is not a checksum of uploaded bytes, a signature, or a reusable cross-job approval token. Portable approvals, signed plans, and immutable cross-account artifact promotion are separate workflows.


Fast deployments do not emit a CloudFormation change plan because they update selected Lambda or ECS targets directly. EC2 runner deployments still use their existing launcher-level confirmation in this version; their remote execution is not yet bound to a returned plan ID.

## Previewing changes

The [`stacktape diff`](/cli/diff) command generates the CloudFormation template and computes the diff against the currently deployed stack without updating your application resources. It can create missing secret/parameter inputs, upload a preview template, and create a temporary CloudFormation change set. Use it to verify that your config changes produce the expected infrastructure changes before committing to a deploy.

```bash
stacktape diff --stage dev --region eu-west-1
```

See [Previewing changes](/deployment-and-lifecycle/previewing-changes) for details.

## CloudFormation stack states

Use the stack state to decide whether to redeploy, wait, or recover from a failed update.

| State | Meaning | What you can do |
| --- | --- | --- |
| `CREATE_COMPLETE` | Stack created and healthy | Deploy updates, delete |
| `UPDATE_COMPLETE` | Last update succeeded | Deploy updates, delete |
| `UPDATE_ROLLBACK_COMPLETE` | Last update failed and rolled back | Deploy again (fix the issue first), delete |
| `CREATE_FAILED` | First deployment failed; created resources were kept | Fix and redeploy, or delete |
| `UPDATE_FAILED` | Update failed; updated resources were kept | Fix and redeploy, or [recover with `stack recover`](/cli/cf-rollback) |
| `ROLLBACK_COMPLETE` | First deployment failed and was rolled back | Delete the stack and try again |
| `*_IN_PROGRESS` | Operation running | Wait for it to finish |
| `DELETE_COMPLETE` | Stack deleted | Deploy to create a new stack |

## Deploying from the Stacktape Console

The [Stacktape Console](/stacktape-console/console-overview) provides GitOps deployments: connect a Git repository, map branches to stages, and deploy on push, including preview environments for pull requests. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for setup.

To deploy from an existing CI/CD system instead, run `stacktape deploy` directly in your pipeline. See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).

## Dev mode and deployment

[`stacktape dev`](/cli/dev) creates a dev-mode stack managed differently from deployed stacks. `stacktape deploy` refuses to deploy over a dev-mode stack, so use separate stage names for dev mode and regular deploys (or delete the dev stack first with `stacktape delete`).

Run dev mode on its own stage:

```bash
stacktape dev --stage dev-local --region eu-west-1
```

Then deploy to a separate stage:

```bash
stacktape deploy --stage dev --region eu-west-1
```

## Troubleshooting

### Stack is in ROLLBACK_COMPLETE state

A `ROLLBACK_COMPLETE` state means the initial stack creation failed and CloudFormation rolled back all provisioned resources. The stack itself is an empty shell that blocks the name. Delete it first:

```bash
stacktape delete --stage dev --region eu-west-1
```

Once the delete completes, deploy again:

```bash
stacktape deploy --stage dev --region eu-west-1
```

### Stack name too long

The full stack name, `{projectName}-{stage}`, must fit within 128 characters. Individual AWS resources have their own limits. Stacktape shortens resource names that would exceed those limits and adds a hash. Keep the project and stage short if you want readable names.

### No changes to deploy

CloudFormation detected that your template matches the currently deployed stack. Verify that you saved your config file, that you're deploying the right stage, and that your changes affect Stacktape-managed resources. Changes to raw [CloudFormation overrides](/configuration/overrides-and-escape-hatches) follow the same template-based diff logic.

### Deployment is slow

Common causes of slow deployments:

- **Large container images**: use multi-stage Docker builds or [`js-bundle` packaging](/packaging/containers/js-bundle) for Node.js services.
- **Many resources**: CloudFormation serializes dependent resources.
- **Slow local builds**: improve package and Docker caching, use a faster machine, or deploy through Console GitOps on its [dedicated EC2 runner](/ci-cd-and-gitops/build-runners).
- **First deploy of a stage**: Stacktape creates the stage's deployment bucket and ECR repository directly while your workloads build (a few seconds), then creates the whole stack in one CloudFormation operation after the upload. For a new CDN, it also looks up the default domain certificate and creates the version of Stacktape's edge functions (URL normalization, single-page-app rewrites) in `us-east-1` during the build, so CloudFormation starts the distribution without waiting for them.

Run with `--log-level debug` to see where time is spent.

### Missing secrets in CI/CD

If your config references missing `$Secret()` values that require input, the CLI prompts you to create them in an interactive terminal outside agent mode. Without a terminal or with `--agent`, the deploy fails when it finds them. Create secrets before deploying using [`secret set`](/cli/secret-set) or the [Stacktape Console](/configuration/secrets):

```bash
stacktape secret set mySecret --region eu-west-1
```

## FAQ

### How long does a Stacktape deployment take?

It depends on resource count, resource types (databases and CDNs take several minutes to provision on first deploy), and build/upload size. Fast code-only updates for Lambda functions take seconds. Container services normally take one rolling deployment. Eligible services with [code swap](/deployment-and-lifecycle/code-swap) enabled can update in place.

### What happens if a CloudFormation deployment fails midway?

By default, the stack keeps what the deployment created or updated and stays in `CREATE_FAILED` or `UPDATE_FAILED`. Fix the error and deploy again to continue from the failure. With [automatic rollback](#automatic-rollback), CloudFormation reverts the stack to its previous working state, and Stacktape cleans up artifacts from the failed attempt. See [Rollbacks](/deployment-and-lifecycle/rollbacks) for manual rollback options.

### Can I deploy multiple stages from the same config?

Yes. Run `stacktape deploy --stage dev` and `stacktape deploy --stage production` from the same `stacktape.ts` to create independent stacks with separate AWS resources. Branch on `stage` in `defineConfig(({ stage }) => ...)` (or `$Stage()` in YAML) to vary sizing and settings per stage.

### Do I have to choose between a fast and a full deployment?

No. `stacktape deploy` updates code directly for eligible code-only changes and uses CloudFormation for everything else. Pass `--full` to always use CloudFormation.

### Do fast deployments cause CloudFormation drift?

Briefly. After a fast deployment, the functions and services it updated run code the CloudFormation template does not reference yet. The next full deployment brings the template up to date. [`rollback`](/cli/rollback) restores a release's exact code either way.
