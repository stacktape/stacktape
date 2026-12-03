# deploy

The `stacktape deploy` command deploys your stack to AWS. If the stack does not exist yet, it creates a new one. If it already exists, it updates it with the current configuration. This is the primary command for shipping changes to any stage — development, staging, or production.

## Usage

```bash
stacktape deploy --stage <stage> --region <region>
```

A deploy needs a stage and a region. If you omit `--stage`, Stacktape uses the stage saved with [`defaults set`](/cli/defaults-configure). Without `--region`, Stacktape uses the first region it finds in the config's `region`, `AWS_DEFAULT_REGION`, `defaults set` or your AWS profile. If it finds none, it prompts in a terminal. The command requires a valid Stacktape configuration file (usually `stacktape.ts`, with `stacktape.yml` still supported) in the current directory, or a path passed with `--config`.

```bash
stacktape deploy --stage production --region eu-west-1 --config ./infra/stacktape.ts
```

## What happens during deploy

1. **Validate** — Reads your config and validates guardrails. Asks before an update deletes or replaces stateful resources, and asks for missing secret and SSM parameter values; database passwords are generated. For CI, see [this example](#non-interactive-deploy-in-cicd).
2. **Build & package** — Packages workloads for deployment. Cached artifacts are reused when possible.
3. **Upload** — Uploads deployment artifacts for the stack.
4. **Deploy** — Creates or updates a CloudFormation stack. When only code changed, updates the changed functions and container services directly instead (see [Fast deployments](#fast-deployments)). [Release commands](/deployment-and-lifecycle/release-commands) that are due, such as database migrations, run before the workloads that depend on them get the new code. A failed command stops the deploy.
5. **Post-deploy** — Syncs hosting buckets, invalidates CDN caches, and prints resource URLs.

After a successful deploy, Stacktape prints short stack information and completion links, including a Stacktape Console URL for the deployed stack when you use the Console.

## Fast deployments

When only the code of functions or container services changed, `stacktape deploy` updates them directly instead of through CloudFormation. A function update takes seconds; a container service runs a normal rolling deployment. Stacktape decides this on its own for every deployment, using CloudFormation whenever anything else changed. It prints the reason when it does.

Code that several functions share is packaged into a Lambda layer. A change to it is a code change too: Stacktape publishes the new layer version itself and gives every function that uses it the new version together with its own code, so a change to shared code deploys as fast as a change to one function.

When both a handler and its shared code change, Stacktape attaches the new layer before switching the handler if the old handler can use it. This includes adding a helper and using it in the new handler. When compatibility cannot be proved, Stacktape temporarily keeps both generations available. A failed code update can leave the old handler on the new layer; deploying again completes the update.

The compatibility check protects the forward deployment. CloudFormation updates code and layers separately during a rollback, so rolling back across an edit that added a used export can briefly fail invocations if the old layer is restored before the new handler is replaced. Stacktape prints a note during the fast deployment when it detects this risk. See [rollback safety](/cli/rollback#safety-warnings).

A deployment uses CloudFormation when:

- the stack is new, or the template changes anything other than function code or container images built by Stacktape (configuration, environment variables, permissions, resources, external images),
- stack settings changed, such as tags or termination protection,
- a changed function uses an alias (`deployment` or provisioned concurrency) or a changed container service uses blue/green deployment,
- the stack has an `after:deploy` [deployment script](/resources/advanced/deployment-scripts), which runs through CloudFormation on every deployment,
- you pass `--full`.

A fast deployment is a release like any other: it gets the next version number, and [`rollback`](/cli/rollback) can return to it or from it. A deployment that changes nothing creates no release, even with `--full`. If some updates fail, Stacktape still finishes the others and lists which workloads run the new code. Deploying again updates the rest. The CloudFormation template is updated by the next full deployment.

For eligible Node.js and Python web services on x86 Fargate, `properties.codeSwap: true` enables [in-place code swaps](/deployment-and-lifecycle/code-swap) with the same deploy command ([limits](/deployment-and-lifecycle/code-swap#supported-services)). The opt-in applies in every stage, including production, within the task cap. Failed memory screening or an unsupported change uses an image deploy, with the reason in CLI output. Old and new processes share memory during a swap; a sudden memory increase can fail in-flight requests.

When the build is the slow part, [`--runner ec2`](#--runner) builds and deploys on your project's EC2 runner. See [Deployment is slow](/deployment-and-lifecycle/deploying-stacks#deployment-is-slow) for more causes.

## Common flags

### `--full`

Deploys every change through CloudFormation, even when only code changed.

```bash
stacktape deploy --stage production --region eu-west-1 --full
```

### `--yes`

Confirms the deploy when it needs confirmation: an update that may delete stateful resources, or a project that does not exist yet and would be created. Use `--yes` in CI/CD pipelines and other non-interactive runs. Without it, such a deploy fails with `CONFIRMATION_REQUIRED` before it changes anything. `--agent` only switches the output to JSONL; it does not confirm.

```bash
stacktape deploy --stage production --region eu-west-1 --yes
```

### `--auto-rollback`

By default, a failed deployment keeps what it created or updated. The stack stays in `CREATE_FAILED` (first deployment) or `UPDATE_FAILED` (update), and running `deploy` again after fixing the error continues from the failure instead of creating everything again. A failed update that replaces a resource rolls back anyway. Any failed deployment rolls back when you configure rollback alarms (`deploymentConfig.triggerRollbackOnAlarms`) or a monitoring period above zero (`monitoringTimeAfterDeploymentInMinutes`). With `--auto-rollback`, CloudFormation undoes this deployment if it fails: an update returns to the last successful deployment, and a first deployment deletes the new stack. The flag overrides `deploymentConfig.autoRollback` for one deployment.

```bash
stacktape deploy --stage production --region eu-west-1 --auto-rollback
```

To undo a failed update later, use [`stack recover`](/cli/cf-rollback). To remove a failed first deployment, use [`delete`](/cli/delete). To return to an earlier successful version, use [`rollback`](/cli/rollback). See [when a deployment fails](/deployment-and-lifecycle/deploying-stacks#when-a-deployment-fails).

### `--no-cache`

Forces a fresh build of all compute resources, ignoring cached artifacts from previous deploys. Use this when you suspect a stale cache is causing issues.

```bash
stacktape deploy --stage dev --region eu-west-1 --no-cache
```

### `--config`

Points to a Stacktape configuration file when it is not in the default location (current directory).

```bash
stacktape deploy --stage production --region eu-west-1 --config ./infra/stacktape.ts
```

### `--no-layer-optimization`

By default, Stacktape extracts shared code into Lambda layers to reduce per-function deployment size. Disable this to bundle all code directly into each Lambda function — useful if you need to inspect the full function package or if layer extraction causes issues.

### `--skip-release-command`

Deploys without running the [release commands](/deployment-and-lifecycle/release-commands#skipping-and-interrupting). Use it when you already ran the command yourself, or to deploy a fix for the command. The next deploy without the flag runs it if it is still due.

### `--database-resize`

Decides how a deploy that changes the size of a relational database applies the change. With `short-pause`, the database is resized before CloudFormation with a pause of seconds where that is possible, and the deploy takes 20 to 40 minutes longer. With `plain`, AWS restarts the database on the new size, with about two minutes without connections. Without the flag, a deploy in a terminal asks, and a deploy that cannot ask resizes the plain way. See [Changing the instance size](/resources/databases/relational-database#changing-the-instance-size).

```bash
stacktape deploy --stage production --region eu-west-1 --database-resize short-pause
```

### `--resize-to-configured-size`

After you remove [`autoResize`](/resources/databases/relational-database#automatic-resizing) from a database that runs on another size than its `instanceSize`, this flag resizes it to `instanceSize`. Without it a deploy in a terminal asks, and a deploy that cannot ask (CI, `--agent`) stops before it changes anything. To keep the size the database runs on instead, set `instanceSize` to that size.

```bash
stacktape deploy --stage production --region eu-west-1 --resize-to-configured-size
```

### `--preview`

Marks the deploy as a preview of a pull request. Wherever the config leaves them out, the stage sleeps when nobody uses it (`stackConfig.sleep.whenIdle`) and its container services run on Spot (`resources.useSpotInstances`). A stage that counts as production gets neither, and what the config sets wins. The deploy says in one line what it turned on. `STACKTAPE_PREVIEW=true` does the same as the flag, and Git deployments in the Stacktape Console set it for their pull request deploys. A deploy without the flag removes the defaults again. See [Sleep and Spot for previews](/ci-cd-and-gitops/stacks-per-git-branch-pattern#sleep-and-spot-for-previews).

```bash
stacktape deploy --stage pr-42 --region eu-west-1 --preview
```

### `--runner`

`--runner ec2` runs the build and deployment on the project's [EC2 runner](/ci-cd-and-gitops/build-runners) in your AWS account instead of your machine. It deploys the current Git commit, so uncommitted changes are left out. The runner currently ignores `--skip-release-command`, `--no-cache`, `--no-remote-cache` and `--no-layer-optimization`. It needs a Stacktape Console sign-in and does not accept `--auto-rollback`; set `deploymentConfig.autoRollback` in the config instead.

```bash
stacktape deploy --stage production --region eu-west-1 --runner ec2
```

### `--no-remote-cache`

In CI, image builds for an existing stack keep Docker's layer cache in the stack's ECR repository, so a fresh CI machine still reuses unchanged layers. Outside CI, Docker's local cache is used. Pass `--no-remote-cache` to skip the ECR cache in CI.

### `--show-secrets`

Includes secret values, such as database passwords and connection strings with credentials, in the `--agent` result (`data.result.stackInfo`) and in the stack-info file. Without it, each of them is `<<OMITTED>>`. Use it only where the output stays private, never in shared CI logs. The terminal summary never prints secret values.

## All flags


## CLI Options: `stacktape deploy`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | conditional | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | conditional | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--auto-rollback` | no | `boolean` | Auto-Rollback — If `true`, a failed deploy rolls back instead of keeping what it created. Overrides `deploymentConfig.autoRollback` for this deploy. • **Without auto-rollback (default):** A failed deploy keeps what it created or updated. The stack stays in `CREATE_FAILED` or `UPDATE_FAILED`, and the next deploy continues from there. • **With auto-rollback (`--auto-rollback`):** A failed update rolls back to the last successful deploy, and a failed first deploy deletes the stack. This is the default when `deploymentConfig.triggerRollbackOnAlarms` or `monitoringTimeAfterDeploymentInMinutes` is set. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `--database-resize` | no | `string` | Database Resize — How this deploy changes the size of a relational database, when it changes one. • `short-pause`: The database is resized before CloudFormation, with a pause of seconds, where that is possible: Aurora, and RDS for PostgreSQL, MySQL and MariaDB. The deploy takes 20 to 40 minutes longer, and on RDS the previous instance is kept, and billed, until `stacktape database resize --finish` or the first deploy after 24 hours deletes it. Where it is not possible, the deploy stops before it changes anything and says why; pass `plain` to resize such a database the plain way. • `plain`: AWS restarts the database on the new size: about 2 minutes without connections. Without this flag, a deploy in a terminal asks. A deploy that cannot ask (CI, `--agent`) resizes the plain way. | `short-pause`, `plain` |
| `--no-remote-cache` | no | `boolean` | Disable Docker Remote Cache — In CI, image builds for an existing stack import and export Docker's layer cache in the stack's ECR repository, so a runner without a local build cache still reuses unchanged layers. Outside CI, Docker's local build cache is used and nothing is cached in ECR. Set to `true` to build without the ECR cache in CI as well. | - |
| `--no-layer-optimization` | no | `boolean` | Disable Layer Optimization — If `true`, disables the shared Lambda layer optimization. By default, Stacktape extracts shared code into Lambda layers to reduce deployment size. Use this flag to bundle all code directly into each Lambda function. | - |
| `--docker-args` | no | `array` | Docker Arguments — Additional arguments for `docker run` when `stacktape dev` starts local workload containers. | - |
| `--full` | no | `boolean` | Full Deploy — If `true`, deploys every change through CloudFormation. By default, when only the code of `functions` and container workloads changed, Stacktape updates them directly, which takes seconds instead of minutes. Changes to infrastructure always use CloudFormation. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-cache` | no | `boolean` | No Cache — If `true`, disables the use of cached artifacts and forces a fresh build of compute resources. | - |
| `--keep-temp-files` | no | `boolean` | Preserve Temporary Files — If `true`, preserves the temporary files generated by the operation, such as the CloudFormation template and packaged resources. These files are saved to `.stacktape/[invocation-id]`. | - |
| `--preview` | no | `boolean` | Preview — Deploys the stage as a short-lived preview, such as the stage of a pull request. Unless the config sets them itself, the stage gets `stackConfig.sleep.whenIdle: true` (it sleeps after 30 minutes without use and wakes when someone opens it) and its container services run on Spot (`resources.useSpotInstances: true`). A value in the config always wins, also `sleep: false` and `useSpotInstances: false`. Only a stage that is clearly not production gets these defaults: `stackConfig.stageType: non-production`, a non-production type chosen in the Stacktape Console, or a name such as `pr-12` or `preview`. A stage that counts as production deploys without them. The stage name alone never makes a deploy a preview: pass this flag, or set the environment variable `STACKTAPE_PREVIEW=true`, in every deploy of the preview. The Stacktape Console does this for its pull-request deploys. A deploy without it removes the defaults again. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--resize-to-configured-size` | no | `boolean` | Resize To Configured Size — After `autoResize` is removed from a database that runs on another size than its `instanceSize`, resizes it to the `instanceSize`. Without this flag, a deploy in a terminal asks, and a deploy that cannot ask (in CI or from a coding agent) stops and changes nothing. To keep the size it runs on instead, set `instanceSize` to that size. | - |
| `--runner` | no | `string` | Deploy Runner — Controls where deployment build and packaging work runs. • `local`: Run deployment locally. • `ec2`: Run deployment on a configured EC2 runner in your AWS account. | `local`, `ec2` |
| `--show-secrets` | no | `boolean` | Show Secrets — If `true`, the command includes secret values in its output: database passwords, connection strings with credentials and other stack parameters Stacktape stores as sensitive, and the value a `secret get` reads. Without it, each of them is `<<OMITTED>>` in the terminal, in JSON output and in the stack-info file. Use it only where the output stays private, never in shared CI logs. | - |
| `--skip-release-command` | no | `boolean` | Skip Release Command — If `true`, this deploy does not run the `releaseCommand` of any service. Use it when you already ran the command yourself, or to deploy a fix for the command. The next deploy without this flag runs it. | - |


## Examples

### Deploy a new production stage

```bash
stacktape deploy --stage production --region us-east-1
```

### Deploy to the account of an AWS profile

The deploy goes to the AWS account that `my-aws-profile` belongs to. When the CLI is signed in to the Console, that account must be connected to your organization, or the deploy fails.

```bash
stacktape deploy --stage staging --region eu-west-1 --profile my-aws-profile --project my-app
```

### Deploy to a named connected account

With the Console, choose one of the organization's connected AWS accounts by name.

```bash
stacktape deploy --stage production --region eu-west-1 --aws-account production
```

### Deploy through CloudFormation

```bash
stacktape deploy --stage production --region eu-west-1 --full
```

### Non-interactive deploy in CI/CD

```bash
stacktape deploy --stage production --region us-east-1 --yes
```

The CI job needs AWS credentials, or a Stacktape API key when you use the Console; see [authentication in CI](/ci-cd-and-gitops/custom-ci-cd#authentication). Database passwords are generated. Create the other secrets and SSM parameters the config uses with [`secret set`](/cli/secret-set) or in AWS before the first run: a missing one fails the deploy. If a deploy of the stage is already running, the next one [waits for it](/ci-cd-and-gitops/custom-ci-cd#concurrent-deploys-to-the-same-stage); two first deploys of a new stage can't wait, and one of them stops.

### Preview changes before deploying

Use [`diff`](/cli/diff) to see what a deploy would modify without actually applying changes:

```bash
stacktape diff --stage production --region us-east-1
```

Stacktape does not currently check CloudFormation resource drift before deploying. Manual changes to stack resources can affect an update; review the proposed changes with [`diff`](/cli/diff).

## When sleep, spend protection or autoResize stops a deploy

Before a deploy, rollback or delete, the CLI brings back what [sleep](/managing-costs/sleeping-stages),
[spend protection](/managing-costs/spend-protection) and
[automatic resizing](/resources/databases/relational-database#automatic-resizing) changed in the stage. When sleep
cannot wake the stage, the command stops before it changes the stack: CloudFormation fails on a stopped database it
has to change.

Spend protection and automatic resizing do not stop a deploy, rollback or `dev` update. When the CLI cannot restore a
stop or update a record in time, it prints a warning and goes on, and the stage check finishes the work within minutes
after the command. A delete, or a deploy that turns the feature off, still stops, because nothing would finish the work
afterwards. So does a deploy that sets spend protection's `stop: never`, or after which it no longer stops that resource
the same way: the stage check would not be allowed to restore it.

Run a command that stopped again: it continues from what is already brought back. For an urgent fix that cannot wait,
set `STP_STAGE_FORCE` to the stack's name (`<project>-<stage>`):

```bash
STP_STAGE_FORCE=shop-production stacktape deploy --stage production --region eu-west-1
```

The command then goes on with a warning that says what it leaves as it is. Each error says the same before you set the
variable. The variable works only for the stack it names, so a value left in a CI environment does not change other
stages. It covers these errors:

| Error | What it means | What going on leaves |
|---|---|---|
| `STAGE_RECONCILE_FAILED`, `STAGE_RECONCILE_TIMED_OUT` | A feature could not bring back what it changed, or took too long. | What the feature changed stays as it is. A stopped database that CloudFormation has to change makes the deploy fail. |
| `STAGE_STATE_LOST` | The record of what the features changed in the stage is unreadable, and so is its copy. | The CLI starts from an empty record and brings back only what it sees on the resources. Look at the stage first. |
| `STAGE_SETTINGS_UNREADABLE` | The settings of the deployed release are missing, or a newer Stacktape wrote them. | The same as above. |
| `STAGE_FEATURE_NEEDS_NEWER_STACKTAPE` | A newer version of Stacktape turned on a feature this version does not know. | What that feature changed stays as it is. Prefer the newer version. |
| `STAGE_RUNS_NOT_STOPPED` | Runs of a feature's workflow could not be stopped before the deploy removes the workflow. | The runs change nothing more and fail once the workflow is gone. |

`STP_STAGE_FORCE` never goes past another command that took the stack over, and it does not let a deploy start while
automatic resizing moves a database.

## Free plan cost limit

Deploys pause when a Free organization’s managed AWS costs for the current calendar month (UTC) are above $200
and its grace period no longer applies. The one-time grace lasts up to seven days and applies only in the UTC month it starts. The CLI stops before changing your stack and prints a
`Free Plan Limit Reached` error with this month’s costs, the limit and the link to upgrade.

```text
[x] Free Plan Limit Reached

Deploys are paused. This organization is on the Free plan, and the AWS costs Stacktape manages for it are
$242.17 in October 2026 (UTC), above the plan's limit of $200 a month.
```

Upgrading to the Flexible plan lifts the limit immediately; otherwise deploys resume when the next month starts.
[`delete`](/cli/delete) and [`rollback`](/cli/rollback) keep working, and running infrastructure is not affected. See
[Free plan cost limit](/stacktape-console/billing-and-subscription#free-plan-cost-limit) for what counts.

## Dev stacks cannot be deployed

Stages created by [`stacktape dev`](/cli/dev) (dev stacks) cannot be updated with `deploy`. If you attempt this, Stacktape rejects the deploy with an error. To deploy a production stack, use a different stage name (e.g., `--stage production`). To remove a dev stack, use [`stacktape delete`](/cli/delete).

## Related commands

| Command | Description |
|---|---|
| [`diff`](/cli/diff) | Previews a deploy without updating the live stack. It can write to AWS. |
| [`rollback`](/cli/rollback) | Rolls back to a previous Stacktape deployment version. |
| [`stack recover`](/cli/cf-rollback) | Recovers a CloudFormation stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED` state. |
