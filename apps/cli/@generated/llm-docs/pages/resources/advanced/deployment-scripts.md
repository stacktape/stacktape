# Deployment Scripts

A deployment script runs a [Lambda function](/resources/compute/lambda-function) automatically during stack deployment or deletion. Use it for database migrations, seed data, cache warming, or pre-deletion cleanup inside AWS, including VPC-protected databases and Redis caches via `connectTo` and `joinDefaultVpc: true`. You pay standard AWS Lambda rates only when it runs, with zero idle cost.


## When to use

Use a deployment script for deploy-time or delete-time tasks that run inside AWS (migrations, seeding, schema/index setup, pre-deletion cleanup) and finish well under 15 minutes.

Skip it when another tool fits better:

- **Local build steps, interactive prompts, or tasks over 15 minutes:** use [lifecycle hooks](/configuration/hooks-and-scripts) (`local-script`, or `local-script-with-bastion-tunneling` through a [bastion host](/resources/security/bastion-host) for VPC access) or a [batch job](/resources/compute/batch-job) for heavy ETL/backfills.
- **Recurring jobs:** use a [Lambda function](/resources/compute/lambda-function) with a [schedule trigger](/resources/triggers/schedule-triggers).


## Feature Comparison

| Feature | Deployment script | Lifecycle hook (local script) |
| --- | --- | --- |
| Runs in | AWS Lambda | Local machine / CI |
| VPC resource access | Direct (joinDefaultVpc) | Via bastion tunneling |
| Max duration | 15 minutes including invocation overhead | Depends on the local command and runner |
| Needs Lambda packaging | yes | no |
| Can run manually | yes | yes |


## Basic example

This script runs database migrations after every deploy with VPC access to `mainDatabase` and a 2-minute timeout:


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
    connectTo: [mainDatabase],
    joinDefaultVpc: true,
    timeout: 120,
    memory: 512
  });

  return {
    resources: {
      mainDatabase,
      runMigrations
    }
  };
});
```


`trigger: 'after:deploy'` runs after dependencies are ready. If a migration must complete before new application code receives traffic, use a [release command](/deployment-and-lifecycle/release-commands) instead.

Set `timeout` explicitly, as [Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html) to 3 seconds. `memory` defaults to 128 MB (1 vCPU at 1,769 MB), and `storage` sets `/tmp` size from 512 to 10,240 MB (default 512 MB).

The handler receives `parameters` as its event argument:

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

### after:deploy

Runs on stack create and update once the script's dependencies are ready. Multiple deployment scripts have no guaranteed order between them.

**If the script fails, the deploy fails.** CloudFormation keeps completed changes by default. Fix the script and redeploy, or run [`stacktape stack recover`](/cli/cf-rollback) to undo the failed update. With [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) enabled, CloudFormation rolls back automatically. Note that updated app code may already be serving while an `after:deploy` migration runs.

### before:delete

Runs during [`stacktape delete`](/cli/delete) before CloudFormation removes the resources the script depends on (removing only the script from config does not trigger it).

**An unhandled error can leave the stack in `DELETE_FAILED`**, after unrelated resources are already gone. Catch and log non-critical errors if deletion should continue.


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
    resources: {
      cleanup
    }
  };
});
```


## Packaging

Deployment scripts use the three [Lambda packaging](/packaging/overview) types. With `js-bundle` or `buildpack`, Stacktape infers `runtime` from the file extension unless you pin it.

| Type | Class | When to use |
|------|-------|-------------|
| [`js-bundle`](/packaging/function/js-bundle) | `JsBundleLambdaPackaging` | JavaScript or TypeScript entry file |
| [`buildpack`](/packaging/function/buildpack) | `BuildpackLambdaPackaging` | Python, Java, Go, Ruby, .NET, or Rust entry file |
| [`custom-artifact`](/packaging/function/custom-artifact) | `CustomArtifactLambdaPackaging` | Pre-built zip, file, or directory (requires `packagePath`, `handler`, and `runtime`) |

### Custom artifact packaging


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
    resources: {
      runMigrations
    }
  };
});
```


## Connecting to resources

`connectTo` grants IAM permissions, opens security groups for [relational databases](/resources/databases/relational-database) and [Redis caches](/resources/databases/redis) (also set `joinDefaultVpc: true`), and injects `STP_[RESOURCE_NAME]_[PARAM]` environment variables. See [connecting resources](/configuration/connecting-resources).

Joining the VPC removes direct outbound internet access (standard AWS Lambda behavior). If your script needs both a VPC database and internet calls, enable [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) or split it into two scripts. For AWS services outside `connectTo`, add `iamRoleStatements`.

## Environment and parameters

- **`environment`** injects runtime environment variables. Put secrets here using [`$Secret()`](/configuration/directives).
- **`parameters`** passes structured data as the handler's `event` argument. Stacktape embeds `parameters` in the CloudFormation template and logs them during invocation, so never put secrets in `parameters`.


Example (TypeScript):

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging, $Secret } from 'stacktape';
export default defineConfig(() => {
  const seedData = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/seed.ts'
    }),
    environment: { SEED_COUNT: '100', ADMIN_EMAIL: $Secret('admin-email') },
    parameters: {
      tableName: 'seed-jobs',
      region: 'eu-west-1'
    },
    timeout: 60
  });

  return {
    resources: {
      seedData
    }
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

## Logs and manual execution

To inspect a script's output or diagnose a failed run, use [`stacktape logs`](/cli/logs).

To re-run a deployed script without a full deploy (for example after a migration hotfix), run [`stacktape deployment-script run`](/cli/deployment-script-run). It rebuilds and hot-swaps the Lambda code, resolves `parameters` locally, and invokes the script. Run [`stacktape deploy`](/cli/deploy) first if the script isn't deployed yet or if you changed infrastructure settings (`connectTo`, `environment`, `timeout`, `memory`, `storage`, `runtime`, or `joinDefaultVpc`).

## FAQ

### What happens if my after:deploy or before:delete script fails?

An `after:deploy` failure fails the deploy; fix the script and redeploy, run [`stacktape stack recover`](/cli/cf-rollback), or enable `deploymentConfig.autoRollback: true`. A `before:delete` failure can leave the stack in `DELETE_FAILED`, so catch and log non-critical errors if deletion should proceed.

### Can I re-run a deployment script without a full deploy?

Yes. [`stacktape deployment-script run`](/cli/deployment-script-run) updates the Lambda code, resolves `parameters`, and invokes it directly. Run [`stacktape deploy`](/cli/deploy) first if you changed permissions, environment variables, sizing, or VPC settings.

### How long can a deployment script run?

`timeout` defaults to 3 seconds. During deploy or delete, Stacktape's service Lambda has 900 seconds (15 minutes) total to invoke your script and report back to CloudFormation, so keep your script timeout below that. Use a [batch job](/resources/compute/batch-job) for longer tasks.

### Should I use a deployment script or a lifecycle hook for migrations?

Use a deployment script when the migration fits under 15 minutes and needs direct VPC access. Use a lifecycle hook (`local-script`, or `local-script-with-bastion-tunneling` through a [bastion host](/resources/security/bastion-host)) when the tool doesn't package well as a Lambda or runs longer than 15 minutes.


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
