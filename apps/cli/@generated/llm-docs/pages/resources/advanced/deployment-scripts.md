# Deployment Scripts

A deployment script runs a [Lambda function](/resources/compute/lambda-function) automatically during a stack deployment or deletion. Use it for database migrations, seed data, cache warming, or cleanup tasks that need to execute inside AWS. With `connectTo` and `joinDefaultVpc: true`, it can reach VPC-protected databases and Redis caches. You pay standard AWS Lambda pricing (per invocation and GB-seconds), with no idle cost between deployments.

## When to use

Use a deployment script when a deploy-time or delete-time task must run inside AWS:

- **Database migrations:** run Prisma, Drizzle, or SQL migrations after deploy, with VPC access to your database via `joinDefaultVpc: true`.
- **Seed or reference data:** populate lookup tables, create initial admin users, or warm caches after deploy.
- **Schema and index setup:** create DynamoDB indexes, configure OpenSearch mappings, or initialize Redis keys.
- **Pre-deletion cleanup:** export data, drain queues, or notify external systems before stack resources are deleted.

## When NOT to use

- **Local build steps (compiling, linting, generating assets):** use [lifecycle hooks](/configuration/hooks-and-scripts) with a `local-script`. They run on your machine or CI runner.
- **Tasks that take 15 minutes or more:** the Stacktape function that invokes your script during deploy or delete times out after 900 seconds. Use a [batch job](/resources/compute/batch-job) for heavy ETL or backfills.
- **Recurring tasks:** use a [Lambda function](/resources/compute/lambda-function) with a [schedule trigger](/resources/triggers/schedule-triggers) instead.
- **Tasks needing local files or interactive prompts:** deployment scripts run in AWS Lambda, not locally. Use a [local script](/configuration/hooks-and-scripts) instead.


## Feature Comparison

| Feature | Deployment script | Lifecycle hook (local script) |
| --- | --- | --- |
| Runs in | AWS Lambda | Local machine / CI |
| VPC resource access | Direct (joinDefaultVpc) | Via bastion tunneling |
| Max duration | 15 minutes including invocation overhead | Depends on the local command and runner |
| Needs Lambda packaging | yes | no |
| Can run manually | yes | yes |


If a local command needs to reach VPC-protected databases or Redis caches, use `local-script-with-bastion-tunneling` to tunnel through a [bastion host](/resources/security/bastion-host) (set `bastionResource` when you have more than one bastion). See [hooks and scripts](/configuration/hooks-and-scripts).

## Basic example

This script runs database migrations after every deploy. It connects to `mainDatabase`, joins the default VPC, and sets a 2-minute timeout.


Example (TypeScript):

```typescript
import {
  defineConfig,
  DeploymentScript,
  RelationalDatabase,
  RdsEnginePostgres,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: 'my-secret-password' }
  });

  const runMigrations = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/migrate.ts'
    }),
    connectTo: ['mainDatabase'],
    joinDefaultVpc: true,
    timeout: 120,
    memory: 512
  });

  return {
    resources: { mainDatabase, runMigrations }
  };
});
```


With `trigger: 'after:deploy'`, the script runs once the resources it depends on are ready. If the migration must finish before the application gets new code, use a [release command](/deployment-and-lifecycle/release-commands).

If you omit `timeout`, [Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html) to 3 seconds. Set it explicitly for migrations. `memory` defaults to 128 MB. More memory also gives the function more CPU (1 vCPU at 1,769 MB). `storage` sets the size of `/tmp` from 512 to 10,240 MB and defaults to 512 MB. Increase it if the script needs space for large temporary files.

The handler receives `parameters` as its event payload:

```typescript
import { execSync } from 'child_process';

export default async () => {
  // STP_MAIN_DATABASE_CONNECTION_STRING is auto-injected by connectTo
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: process.env.STP_MAIN_DATABASE_CONNECTION_STRING
    }
  });
};
```

## Trigger behavior

`trigger` determines when the script runs during CloudFormation stack operations.

### after:deploy

Runs when CloudFormation creates or updates the script resource, after its dependencies are ready. If you define several deployment scripts, Stacktape doesn't order them relative to each other.

**If the script fails, the deployment fails.** By default, CloudFormation keeps completed changes. Fix the script and deploy again to continue from `CREATE_FAILED` or `UPDATE_FAILED`. To undo a failed update, run [`stacktape stack recover`](/cli/cf-rollback). With [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) enabled, CloudFormation starts rolling back on failure. Updated application code may already be running when the migration starts.

### before:delete

Runs during [`stacktape delete`](/cli/delete), before CloudFormation removes the resources the script depends on. Removing just the script from your config doesn't trigger it. Use it to export data, drain queues, or clean up external integrations.

**An unhandled error can leave the stack in `DELETE_FAILED`.** CloudFormation may already have deleted unrelated resources. For best-effort cleanup, catch and log non-critical errors in the handler.


Example (TypeScript):

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const cleanup = new DeploymentScript({
    trigger: 'before:delete',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/cleanup.ts'
    }),
    timeout: 300
  });

  return {
    resources: { cleanup }
  };
});
```


## Packaging

Deployment scripts use the three [Lambda packaging](/packaging/overview) types: `js-bundle` for JavaScript and TypeScript, `buildpack` for other languages, and `custom-artifact` for pre-built artifacts.

| Type | Class | When to use |
|------|-------|-------------|
| [`js-bundle`](/packaging/function/js-bundle) | `JsBundleLambdaPackaging` | For JavaScript and TypeScript. Point to a source file; Stacktape bundles code and dependencies into a Lambda zip. |
| [`buildpack`](/packaging/function/buildpack) | `BuildpackLambdaPackaging` | Python, Java, Go, Ruby, .NET, or Rust. Point to a source file; Stacktape installs dependencies and compiles the code. |
| [`custom-artifact`](/packaging/function/custom-artifact) | `CustomArtifactLambdaPackaging` | You have a pre-built zip or directory from a custom build step. |

When `runtime` is omitted with `js-bundle` or `buildpack`, Stacktape detects it from the file extension.

### Custom artifact packaging

Use `CustomArtifactLambdaPackaging` when your build pipeline produces a zip, file, or directory (Stacktape zips directories and non-zip files automatically). Both `packagePath` and `handler` (in `filepath:functionName` format, or Lambda's native format for Java and .NET) are required, along with `runtime` on the deployment script.


Example (TypeScript):

```typescript
import { defineConfig, DeploymentScript, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const runMigrations = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './dist/migration-bundle',
      handler: 'index.js:handler'
    }),
    runtime: 'nodejs22.x',
    timeout: 120
  });

  return {
    resources: { runMigrations }
  };
});
```


For bundling options such as `nodeVersion` and `outputModuleFormat`, see [JS Bundle for Lambda](/packaging/function/js-bundle). For other languages, the script's `runtime` selects the language version; see [Buildpack for Lambda](/packaging/function/buildpack).

## Connecting to resources

Use `connectTo` to grant your script access to databases, buckets, queues, and other resources in your stack:

- **IAM permissions** are added to the script's Lambda execution role.
- **Security group rules** are opened for [relational databases](/resources/databases/relational-database) and [Redis caches](/resources/databases/redis). You must also set `joinDefaultVpc: true` so the Lambda runs inside the VPC and can reach them.
- **Environment variables** are injected using the `STP_[RESOURCE_NAME]_[PARAM]` naming pattern (for example `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, and `STP_MAIN_DATABASE_PORT`). See [connecting resources](/configuration/connecting-resources) for every resource type.

Joining the VPC removes direct outbound internet access (standard AWS Lambda VPC behavior). If your script needs both VPC database access and outbound internet calls, either configure [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) or split the work into a VPC-joined script and a non-VPC script.

For AWS services not covered by `connectTo` (such as Amazon Bedrock or a cross-account S3 bucket), add IAM policy statements with `iamRoleStatements`.

## Environment and parameters

- **`environment`** injects runtime environment variables into the Lambda. Use it for configuration, API keys, and secrets via [`$Secret()`](/configuration/directives) or [`$ResourceParam()`](/configuration/directives).
- **`parameters`** passes structured data to your handler as the `event` payload. Stacktape includes `parameters` in the CloudFormation template and logs them when it invokes the script during a stack operation. Put secrets in `environment` with `$Secret()`.


Example (TypeScript):

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const seedData = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/seed.ts'
    }),
    environment: { SEED_COUNT: '100', ADMIN_EMAIL: '$Secret(admin-email)' },
    parameters: {
      tableName: 'seed-jobs',
      region: 'eu-west-1'
    },
    timeout: 60
  });

  return {
    resources: { seedData }
  };
});
```


The handler receives `parameters` as the event argument and reads `environment` variables from `process.env`:

```typescript
export default async (event: { tableName: string; region: string }) => {
  const seedCount = Number(process.env.SEED_COUNT);
  console.info(`Seeding ${seedCount} rows into ${event.tableName} in ${event.region}`);
  // ... seeding logic
};
```

## Manual execution

Run [`stacktape deployment-script run`](/cli/deployment-script-run) to invoke a deployed script on demand without a full deploy (for example to re-run migrations after a hotfix or re-seed data). The command rebuilds and hot-swaps your script's code and resolves `parameters` locally before invoking the Lambda. Run a full [`stacktape deploy`](/cli/deploy) first when the script isn't deployed yet or when you changed its infrastructure configuration (`connectTo`, `environment`, `timeout`, `memory`, `storage`, `runtime`, or `joinDefaultVpc`).

## FAQ

### What happens if my after:deploy script fails?

The deployment fails. By default, CloudFormation keeps completed changes. Fix the script and redeploy, or use [`stacktape stack recover`](/cli/cf-rollback) to undo a failed update. Set `deploymentConfig.autoRollback: true` to start a rollback automatically on failure.

### What happens if my before:delete script fails?

An unhandled error causes CloudFormation to mark the script resource `DELETE_FAILED` and can block deletion of the resources it depends on. Inspect the failure with [`stacktape logs`](/cli/logs). If you want deletion to continue when cleanup fails, catch and log errors inside your handler instead of throwing.

### Can I re-run a deployment script without a full deploy?

Yes. [`stacktape deployment-script run`](/cli/deployment-script-run) rebuilds and updates the script's Lambda code, resolves `parameters`, and invokes it directly. Run [`stacktape deploy`](/cli/deploy) first if the script hasn't been deployed yet or if you changed its permissions, environment variables, timeout, memory, or VPC settings.

### Can a deployment script access my database?

Yes. Add the database to `connectTo` and set `joinDefaultVpc: true`. For a relational database, `connectTo` injects `STP_[RESOURCE_NAME]_CONNECTION_STRING`, `STP_[RESOURCE_NAME]_HOST`, and `STP_[RESOURCE_NAME]_PORT` (plus `STP_[RESOURCE_NAME]_READER_CONNECTION_STRING` and `STP_[RESOURCE_NAME]_READER_HOST` for Aurora clusters).

### How long can a deployment script run, and what's the default timeout?

The script's `timeout` defaults to 3 seconds. During deployment or deletion, Stacktape's service Lambda has 900 seconds (15 minutes) to invoke your script and report the result to CloudFormation. Keep the script's timeout below that limit. Use a [batch job](/resources/compute/batch-job) for longer tasks.

### Should I use a deployment script or a lifecycle hook for migrations?

Use a deployment script when the migration fits within the 15-minute deployment window and needs direct VPC access to the database. Use a lifecycle hook with `local-script` when the migration tool doesn't package well as a Lambda or runs longer than 15 minutes; if it still needs VPC access, use `local-script-with-bastion-tunneling` through a [bastion host](/resources/security/bastion-host).

### How much does running a deployment script cost?

Standard AWS Lambda pricing: per request plus duration in GB-seconds. A 10-second migration at 512 MB costs a fraction of a cent, with no cost between deploys. See [AWS Lambda pricing](https://aws.amazon.com/lambda/pricing/).


### Definition: `DeploymentScriptProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-script` with definition name `DeploymentScriptProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| buildpack \| custom-artifact` | - |
| `trigger` | yes | `string: "after:deploy" \| "before:delete"` | - |
| `connectTo` | no | `Array<string>` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `joinDefaultVpc` | no | `boolean` | - |
| `memory` | no | `number` | - |
| `parameters` | no | `unknown` | - |
| `runtime` | no | `string: "dotnet10" \| "dotnet6" \| "dotnet7" \| "dotnet8" \| "java11" \| "java17" \| "java21" \| "java25" \| "java8" \| "java8.al2" \| "nodejs18.x" \| "nodejs20.x" \| "nodejs22.x" \| "nodejs24.x" \| "nodejs26.x" \| "provided.al2" \| "provided.al2023" \| "python3.10" \| "python3.11" \| "python3.12" \| "python3.13" \| "python3.14" \| "python3.8" \| "python3.9" \| "ruby3.3" \| "ruby3.4" \| "ruby4.0"` | - |
| `storage` | no | `number` | `512` |
| `timeout` | no | `number` | `3` |
