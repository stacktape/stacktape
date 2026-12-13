# Deployment Scripts and Hooks

Use a hook to run your existing migration CLI. Use a deployment script to run a Lambda function as part of the CloudFormation operation.

- **Hooks** run named scripts before or after `deploy`, `delete`, or `dev`. Scripts can run locally, on a CI runner, or on a bastion host.
- **Deployment scripts** run as AWS Lambda functions inside CloudFormation during `after:deploy` or `before:delete`.

## When to use hooks vs deployment scripts

A hook failure affects the CLI command. A deployment script failure affects the CloudFormation operation.

| | Hooks + scripts | Deployment scripts |
|---|---|---|
| **Runs on** | Your machine, CI runner, or bastion host | AWS Lambda |
| **Triggered by** | CLI commands (`deploy`, `delete`, `dev`) | CloudFormation lifecycle (`after:deploy`, `before:delete`) |
| **Failure after deployment** | `afterDeploy` fails the CLI command by default. Deployed resources stay live. | `after:deploy` fails the CloudFormation deployment. [Rollback rules](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) apply. |
| **Failure before deletion** | `beforeDelete` stops the command by default. | An unhandled `before:delete` error can leave the stack in `DELETE_FAILED`. |
| **Max timeout** | None | 900 seconds (AWS Lambda limit) |
| **VPC access** | Run on a bastion or tunnel through one | Join the VPC and configure access to the target |
| **Local file access** | On the machine running the script | Packaged files only |

**Use hooks** when you need local files or tools already installed on your machine or CI runner (builds, linters, Prisma/Drizzle CLIs).

**Use deployment scripts** when you need a Lambda function inside your VPC or an error should stop the CloudFormation operation. An `after:deploy` deployment script makes every `stacktape deploy` go through CloudFormation.

## Hooks

Hooks run scripts from the top-level `scripts` section before or after CLI commands. To let a hook fail without stopping the command, set `onFailure: 'continue'` on its entry. See [hooks and scripts configuration](/configuration/hooks-and-scripts) for all hook points and entry options.

### Basic hook example

This config builds the app before deploy and runs database migrations after:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  LocalScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  const build = new LocalScript({
    executeCommand: 'npm run build'
  });

  const migrate = new LocalScript({
    executeCommand: 'npx prisma migrate deploy',
    connectTo: [database]
  });

  return {
    hooks: {
      beforeDeploy: [{ scriptName: 'build' }],
      afterDeploy: [{ scriptName: 'migrate' }]
    },
    scripts: { build, migrate },
    resources: { database, api }
  };
});
```


The `beforeDeploy` hook runs the build before packaging. Stacktape asks for missing inputs and checks for destructive changes first. If a change needs confirmation and the CLI can't prompt, the command stops unless you passed `--yes`. The `afterDeploy` hook then runs migrations after a successful deploy. The `migrate` script receives the database connection details through `connectTo`.

### Skipping hooks in CI or locally

Use `skipOnCI` or `skipOnLocal` on a hook entry when a step only makes sense in one environment (such as opening a browser locally or posting to Slack from CI):


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  LocalScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    })
  });

  const openBrowser = new LocalScript({
    executeCommand: 'open https://my-app.example.com'
  });

  const notifySlack = new LocalScript({
    executeScript: './scripts/notify-slack.ts'
  });

  return {
    hooks: {
      afterDeploy: [
        { scriptName: 'openBrowser', skipOnCI: true },
        { scriptName: 'notifySlack', skipOnLocal: true }
      ]
    },
    scripts: { openBrowser, notifySlack },
    resources: { api }
  };
});
```


## Scripts

Scripts are named commands or `.js`/`.ts`/`.py` files defined under `scripts`. Run them manually with [`stacktape script run`](/cli/script-run) or attach them to [hooks](#hooks).

### Local scripts

A local script runs on the machine executing the Stacktape command (your laptop or a CI runner). Each script specifies one of `executeCommand`, `executeScript`, `executeCommands`, or `executeScripts`.

`connectTo` injects connection environment variables for each listed resource using the `STP_<RESOURCE_NAME>_<PARAM>` pattern (for example, `STP_DATABASE_CONNECTION_STRING`). See [hooks and scripts configuration](/configuration/hooks-and-scripts) for all script properties.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  LocalScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  const migrate = new LocalScript({
    executeCommand: 'npx prisma migrate deploy',
    connectTo: [database]
  });

  const seed = new LocalScript({
    executeScript: './scripts/seed.ts',
    connectTo: [database],
    environment: { SEED_COUNT: '100' }
  });

  const setup = new LocalScript({
    executeCommands: ['npm run build', 'npm run test', 'npm run lint']
  });

  return {
    scripts: { migrate, seed, setup },
    resources: { database, api }
  };
});
```


### Bastion scripts

A bastion script runs on a [bastion host](/resources/security/bastion-host) inside your VPC, giving it direct network access to VPC-only resources. Set `bastionResource` to the name of the bastion resource.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  Bastion,
  LambdaFunction,
  $Secret,
  BastionScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const bastion = new Bastion({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  const checkDb = new BastionScript({
    executeCommand: 'psql -c "SELECT count(*) FROM users;"',
    connectTo: [database],
    bastionResource: 'bastion'
  });

  return {
    scripts: { checkDb },
    resources: { database, bastion, api }
  };
});
```


### Local scripts with bastion tunneling

A local script with bastion tunneling runs on your machine while tunneling traffic to private VPC resources (databases, Redis) through a [bastion host](/resources/security/bastion-host). Use it to run local tools like Prisma or Drizzle against a database that isn't publicly accessible.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  Bastion,
  LambdaFunction,
  $Secret,
  LocalScriptWithBastionTunneling,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const bastion = new Bastion({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  const migrate = new LocalScriptWithBastionTunneling({
    executeCommand: 'npx prisma migrate deploy',
    connectTo: [database],
    bastionResource: 'bastion'
  });

  return {
    scripts: { migrate },
    resources: { database, bastion, api }
  };
});
```


### Shared script properties

All three script types (`LocalScript`, `BastionScript`, `LocalScriptWithBastionTunneling`) share:

- **`connectTo`**: injects `STP_<RESOURCE_NAME>_<PARAM>` environment variables for the listed resources.
- **`environment`**: extra environment variables; accepts [`$ResourceParam()`](/configuration/directives) and [`$Secret()`](/configuration/directives).
- **`assumeRoleOfResource`**: assumes the IAM role of a deployed resource and injects temporary AWS credentials for AWS SDKs and CLIs. The target resource must already be deployed. See [hooks and scripts configuration](/configuration/hooks-and-scripts) for supported resource types.

### Running scripts manually

Run any named script directly with [`stacktape script run`](/cli/script-run):

```bash
stacktape script run migrate --stage staging
```

## Deployment scripts

A [deployment script](/resources/advanced/deployment-scripts) is a resource that runs as an AWS Lambda function during CloudFormation stack updates or deletions.

### Triggers

- **`after:deploy`** runs once the stack resources it depends on are ready. If it fails, the deployment fails. Enable [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) to undo changes to a previously healthy stack.
- **`before:delete`** runs during stack deletion. If it throws an unhandled error, CloudFormation marks the script resource `DELETE_FAILED`. For best-effort cleanup, catch and log the error in the handler.

### Basic example

This deployment script runs a database migration after each deploy, reading the connection string via [`$ResourceParam()`](/configuration/directives) and joining the VPC with `joinDefaultVpc: true`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  DeploymentScript,
  LambdaFunction,
  $Secret,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const migrate = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/migrate.ts'
    }),
    environment: { DATABASE_URL: $ResourceParam('database', 'connectionString') },
    joinDefaultVpc: true,
    timeout: 120,
    memory: 512
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  return {
    resources: { database, migrate, api }
  };
});
```


This example raises `timeout` from 10 to 120 seconds and sets `memory` to 512 MB. `joinDefaultVpc: true` puts the function in the VPC. For a database that restricts access to specific workloads, also add `connectTo: [database]` to the deployment script.

```typescript
// scripts/migrate.ts
import { Client } from 'pg';

export const handler = async () => {
  const client = new Client({
    connectionString: process.env.DATABASE_URL
  });
  await client.connect();

  await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);

  await client.end();
  return { success: true };
};
```


> **Warning:** Enabling `joinDefaultVpc` connects the Lambda function to the default VPC and removes direct internet access. If your script also calls external APIs, configure a NAT gateway on the VPC.


### Passing parameters

Use `parameters` to pass non-sensitive structured data as the Lambda handler's `event` payload. Values accept [directives](/configuration/directives) like `$ResourceParam()`. For secrets and credentials, use `environment` with [`$Secret()`](/configuration/directives) instead because Stacktape logs the parameters when it invokes the function.


Example (TypeScript):

```typescript
import {
  defineConfig,
  DeploymentScript,
  Bucket,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const cleanup = new DeploymentScript({
    trigger: 'before:delete',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/cleanup.ts'
    }),
    connectTo: ['uploads'],
    parameters: {
      bucketName: $ResourceParam('uploads', 'name')
    },
    timeout: 300
  });

  return {
    resources: { uploads, cleanup }
  };
});
```


The handler receives the `parameters` object as the Lambda event payload:

```typescript
// scripts/cleanup.ts
import { S3Client, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

export const handler = async (event: { bucketName: string }) => {
  const s3 = new S3Client({});
  console.info(`Cleaning up bucket ${event.bucketName}`);

  const listed = await s3.send(new ListObjectsV2Command({ Bucket: event.bucketName }));
  if (listed.Contents?.length) {
    await s3.send(new DeleteObjectsCommand({
      Bucket: event.bucketName,
      Delete: { Objects: listed.Contents.map(obj => ({ Key: obj.Key })) }
    }));
  }

  return { deleted: listed.Contents?.length || 0 };
};
```

### Running deployment scripts manually

Use [`stacktape deployment-script run`](/cli/deployment-script-run) to execute a deployment script outside of the normal deploy lifecycle. This is useful during development or when a migration needs to be re-applied. See the [CLI reference](/cli/deployment-script-run) for the available flags.

```bash
stacktape deployment-script run migrate --stage staging --region eu-west-1
```

### Memory, timeout, and storage

| Property | Range | Default | Notes |
|----------|-------|---------|-------|
| `memory` | 128–10,240 MB | 128 MB (AWS default) | CPU scales proportionally; 1,769 MB = 1 vCPU. |
| `timeout` | 1–900 seconds | 10 seconds | 15-minute Lambda maximum; increase for migrations. |
| `storage` | 512–10,240 MB | 512 MB | Ephemeral `/tmp` storage. |
| `runtime` | — | Auto-detected | Inferred from the entry file extension when omitted. |

### Packaging

Deployment scripts support the same three Lambda packaging types: **`js-bundle`** (`JsBundleLambdaPackaging`) for JavaScript/TypeScript, **`buildpack`** (`BuildpackLambdaPackaging`) for Python, Java, Go, Ruby, .NET, and Rust, and **`custom-artifact`** (`CustomArtifactLambdaPackaging`) for pre-built zips or directories. See [Lambda packaging](/packaging/overview).

## Common patterns

### Database migrations — choosing the right approach

Stacktape supports three ways to run migrations:

- **Release command (preferred for container services)**: set [`releaseCommand`](/deployment-and-lifecycle/release-commands) on the service. It runs inside your deployed image in the VPC before any workload gets new code, works on both fast and full deploys, and stops the deploy if it fails.
- **Hook**: attach a [local script with `connectTo`](#local-scripts) (or `LocalScriptWithBastionTunneling` for private databases) to `afterDeploy`. Runs your existing migration CLI (Prisma, Drizzle, Knex) directly on your machine or CI runner.
- **Deployment script**: use a [deployment script](#basic-example) with `trigger: 'after:deploy'`. A failed migration fails the deployment. [Automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) can undo CloudFormation changes to a healthy stack. It won't undo SQL changes the script already committed.

### Build before deploy

Run local checks or a build step before Stacktape packages your code:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  LocalScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './dist/handler.js'
    })
  });

  const build = new LocalScript({
    executeCommands: ['npm run typecheck', 'npm run build']
  });

  return {
    hooks: {
      beforeDeploy: [{ scriptName: 'build' }]
    },
    scripts: { build },
    resources: { api }
  };
});
```


### Using assumeRoleOfResource

When a local script needs the same AWS permissions as a deployed workload (to interact with AWS services directly), use `assumeRoleOfResource` instead of configuring IAM permissions separately. The script assumes the IAM role of the specified resource, and Stacktape injects temporary AWS credentials that AWS SDKs pick up automatically. See [hooks and scripts configuration](/configuration/hooks-and-scripts) for the list of supported resource types.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  LocalScript,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const table = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'pk', type: 'string' } }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [table]
  });

  const seedData = new LocalScript({
    executeScript: './scripts/seed.ts',
    assumeRoleOfResource: 'api'
  });

  return {
    hooks: {
      afterDeploy: [{ scriptName: 'seedData' }]
    },
    scripts: { seedData },
    resources: { table, api }
  };
});
```


The script inherits the `api` function's IAM role, which has DynamoDB access through `connectTo`. The specified resource must be deployed before the script runs.

## Debugging

View logs from the Lambda function behind the `migrate` deployment script using [`stacktape logs`](/cli/logs):

```bash
stacktape logs migrateScriptFunction --stage staging --region eu-west-1
```

Local script and bastion script output is visible in your terminal when running the script. See [hooks and scripts configuration](/configuration/hooks-and-scripts) for any output-handling options exposed by each script type.

## FAQ

### When should I use a hook vs a deployment script for database migrations?

If you deploy a container service, prefer [`releaseCommand`](/deployment-and-lifecycle/release-commands) so the migration runs before any container receives new code. Otherwise, use a **hook** when you want to run your local migration CLI (Prisma, Drizzle, Knex) from your machine or CI runner, and use a **deployment script** (paired with `deploymentConfig.autoRollback: true`) when you want a failed migration to roll back the CloudFormation deploy automatically.

### What happens when a deployment script fails?

An `after:deploy` failure fails the deployment. By default, CloudFormation keeps the changes so you can fix the script and redeploy. Set `deploymentConfig.autoRollback: true` or pass `--auto-rollback` to roll back a failed update to a healthy stack. [Rollback rules](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) differ for replacements and retries of failed stacks. An unhandled `before:delete` failure can stop deletion with `DELETE_FAILED`.

### How long can a deployment script run?

Up to 900 seconds (15 minutes), which is the AWS Lambda limit. The default is 10 seconds, so raise `timeout` for migrations. For jobs longer than 15 minutes, use a hook script on your machine or CI runner instead.

### Can I pass secrets to deployment scripts?

Pass secrets in `environment` using [`$Secret()`](/configuration/directives). Stacktape logs `parameters` before invoking the script.

### Can I re-run a deployment script without redeploying?

Yes. Run [`stacktape deployment-script run`](/cli/deployment-script-run) to invoke the script Lambda directly without triggering a full deploy.

### How do I access a private database from a deployment script?

Set `joinDefaultVpc: true` on the deployment script. Because VPC-attached Lambda functions have no direct internet access, configure a NAT gateway if the script also calls external APIs.

## API reference

The full property reference for the `DeploymentScript` resource. For script and hook entry properties (`LocalScript`, `BastionScript`, `LocalScriptWithBastionTunneling`, hook entries), see [hooks and scripts configuration](/configuration/hooks-and-scripts).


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
