# Deployment Scripts and Hooks

Use a **hook** to run your existing build or migration CLI before or after a command. Use a **deployment script** to run a Lambda function inside AWS as part of the CloudFormation deploy or delete operation.

- **Hooks** run named scripts before or after `deploy`, `delete`, or `dev`, on your machine, a CI runner, or a bastion host.
- **Deployment scripts** run as AWS Lambda functions inside CloudFormation during `after:deploy` or `before:delete`.

On a deploy, the new code goes live after the `beforeDeploy` hooks and the [release command](/deployment-and-lifecycle/release-commands), and before the `after:deploy` deployment script and the `afterDeploy` hooks:


> Picture: The order of a deploy. On your machine or CI, beforeDeploy hooks run, then Stacktape builds and uploads. In your AWS account, the release command runs in a one-off task, then the new code goes live in api, then the after:deploy deployment script runs. Back on your machine or CI, afterDeploy hooks run last. A failure before the new code is live leaves the old code serving. After that, the new code is already live.


## Hooks vs deployment scripts

A hook failure fails the CLI command; a deployment script failure fails the CloudFormation operation.

| | Hooks + scripts | Deployment scripts |
|---|---|---|
| **Runs on** | Your machine, CI runner, or bastion host | AWS Lambda |
| **Triggered by** | CLI commands (`deploy`, `delete`, `dev`) | CloudFormation lifecycle (`after:deploy`, `before:delete`) |
| **Failure after deployment** | `afterDeploy` fails the CLI command by default; deployed resources stay live | `after:deploy` fails the CloudFormation deploy; [rollback rules](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) apply |
| **Failure before deletion** | `beforeDelete` stops the command by default | Unhandled `before:delete` error can leave the stack in `DELETE_FAILED` |
| **Max timeout** | None | 900 seconds (AWS Lambda limit) |
| **VPC access** | Run on a bastion or tunnel through one | Join the VPC and configure access to the target |
| **Local file access** | On the machine running the script | Packaged files only |

- **Use hooks** when you need local files or CLIs already installed on your machine or CI runner (builds, linters, Prisma/Drizzle).
- **Use deployment scripts** when code must run inside AWS/VPC or an error should fail the CloudFormation operation. Note that an `after:deploy` deployment script forces every `stacktape deploy` through CloudFormation (no fast code-only deploys).

## Hooks

Hooks run scripts declared under top-level `scripts`. Set `onFailure: 'continue'` on a hook entry to keep going if it fails. See [Hooks and scripts configuration](/configuration/hooks-and-scripts) for all hook points and options.

### Basic hook example

This runs a build before packaging (`beforeDeploy`) and database migrations after a successful deploy (`afterDeploy`), with database connection env vars injected via `connectTo`:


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
      beforeDeploy: [{ scriptName: build }],
      afterDeploy: [{ scriptName: migrate }]
    },
    scripts: { build, migrate },
    resources: {
      database,
      api
    }
  };
});
```


Stacktape checks for missing inputs and destructive changes before `beforeDeploy` runs (stopping in non-interactive runs unless `--yes` is passed).

### Skipping hooks in CI or locally

Set `skipOnCI: true` or `skipOnLocal: true` on a hook entry when a step only makes sense in one environment:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, LocalScript, JsBundleLambdaPackaging } from 'stacktape';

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
        { scriptName: openBrowser, skipOnCI: true },
        { scriptName: notifySlack, skipOnLocal: true }
      ]
    },
    scripts: { openBrowser, notifySlack },
    resources: {
      api
    }
  };
});
```


## Scripts

Scripts are named commands or `.js`/`.ts`/`.py` files under `scripts`. Attach them to hooks or run them on demand with [`stacktape script run`](/cli/script-run):

```bash
stacktape script run migrate --stage staging
```

All three script types share `connectTo` (injects `STP_<RESOURCE_NAME>_<PARAM>` env vars), `environment` (accepts `$ResourceParam()` and `$Secret()`), and `assumeRoleOfResource` (assumes a deployed resource's IAM role and injects temporary AWS credentials).

### Local scripts

Run on your machine or CI runner using `executeCommand`, `executeScript`, `executeCommands`, or `executeScripts`:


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
    resources: {
      database,
      api
    }
  };
});
```


### Bastion scripts

Run directly on a [bastion host](/resources/security/bastion-host) inside your VPC (`bastionResource` names the bastion):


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
    bastionResource: bastion
  });

  return {
    scripts: { checkDb },
    resources: {
      database,
      bastion,
      api
    }
  };
});
```


### Local scripts with bastion tunneling

Run local tools like Prisma or Drizzle on your machine while tunneling traffic to private VPC resources (databases, Redis) through a [bastion host](/resources/security/bastion-host):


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
    bastionResource: bastion
  });

  return {
    scripts: { migrate },
    resources: {
      database,
      bastion,
      api
    }
  };
});
```


## Deployment scripts

A [deployment script](/resources/advanced/deployment-scripts) is a stack resource that runs as an AWS Lambda function during CloudFormation stack updates (`after:deploy`) or deletions (`before:delete`).

- **`after:deploy`**: runs once the resources it depends on are ready. A failure fails the CloudFormation deploy (enable [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) to revert changes to a healthy stack).
- **`before:delete`**: runs during stack deletion. Catch and log errors for best-effort cleanup, because an unhandled error can leave the stack in `DELETE_FAILED`.

### Basic example

This runs a migration after each deploy inside the VPC (`joinDefaultVpc: true`). If the database restricts access to specific workloads, also add `connectTo: [database]`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  DeploymentScript,
  LambdaFunction,
  $Secret,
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
    environment: { DATABASE_URL: database.connectionString },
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
    resources: {
      database,
      migrate,
      api
    }
  };
});
```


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


> **Warning:** `joinDefaultVpc: true` removes direct internet access from the Lambda function. Configure a NAT gateway on the VPC if your script also calls external APIs.


### Passing parameters

Pass non-sensitive structured data in `parameters`, which the Lambda handler receives as its `event` payload. Never put secrets in `parameters` (Stacktape logs them on invocation); pass secrets in `environment` with [`$Secret()`](/configuration/directives).


Example (TypeScript):

```typescript
import {
  defineConfig,
  DeploymentScript,
  Bucket,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const cleanup = new DeploymentScript({
    trigger: 'before:delete',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './scripts/cleanup.ts'
    }),
    connectTo: [uploads],
    parameters: {
      bucketName: uploads.name
    },
    timeout: 300
  });

  return {
    resources: {
      uploads,
      cleanup
    }
  };
});
```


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

Re-run a deployment script without redeploying using [`stacktape deployment-script run`](/cli/deployment-script-run):

```bash
stacktape deployment-script run migrate --stage staging --region eu-west-1
```

### Limits and packaging

| Property | Range | Default | Notes |
|----------|-------|---------|-------|
| `memory` | 128–10,240 MB | 128 MB | CPU scales with memory (1,769 MB = 1 vCPU) |
| `timeout` | 1–900 seconds | 10 seconds | Raise for migrations |
| `storage` | 512–10,240 MB | 512 MB | Ephemeral `/tmp` storage |
| `runtime` | — | Auto-detected | Inferred from entry file extension |

Deployment scripts support the same Lambda packaging types as functions: `js-bundle`, `buildpack`, and `custom-artifact`. See [Lambda packaging](/packaging/overview).

## Common patterns

### Database migrations

- **Container services (preferred)**: set [`releaseCommand`](/deployment-and-lifecycle/release-commands) on the service. It runs inside your deployed image in the VPC before traffic shifts, works on fast and full deploys, and stops the deploy on failure.
- **Local/CI migration CLI**: attach a `LocalScript` (or `LocalScriptWithBastionTunneling` for private databases) to `afterDeploy`.
- **Inside CloudFormation**: use an `after:deploy` `DeploymentScript`. Automatic rollback can undo CloudFormation changes, but won't undo SQL already committed.

### Build before deploy


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, LocalScript, JsBundleLambdaPackaging } from 'stacktape';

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
      beforeDeploy: [{ scriptName: build }]
    },
    scripts: { build },
    resources: {
      api
    }
  };
});
```


### Assuming a workload's IAM role

Set `assumeRoleOfResource` so a local script inherits temporary AWS credentials from an already-deployed workload's IAM role instead of duplicating IAM permissions:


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
    assumeRoleOfResource: api
  });

  return {
    hooks: {
      afterDeploy: [{ scriptName: seedData }]
    },
    scripts: { seedData },
    resources: {
      table,
      api
    }
  };
});
```


## Viewing logs

The Console doesn't show deployment script logs. Read them with the CLI:

```bash
stacktape logs migrateScriptFunction --stage staging --region eu-west-1
```

Local and bastion scripts stream output directly to the terminal (or to the stage's deploy log in **Activity** when run on a Console runner).

## FAQ

### When should I use a hook vs a deployment script for database migrations?

For container services, prefer [`releaseCommand`](/deployment-and-lifecycle/release-commands) so migrations finish before any container gets new code. Otherwise, use a hook to run your existing local/CI migration CLI (Prisma, Drizzle, Knex), or a deployment script with `deploymentConfig.autoRollback: true` when a failed migration should roll back the CloudFormation deploy.

### What happens when a deployment script fails?

An `after:deploy` failure fails the deploy; by default CloudFormation keeps completed changes so you can fix and redeploy, unless [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) is on. An unhandled `before:delete` failure can leave the stack in `DELETE_FAILED`.

### How long can a deployment script run?

Up to 900 seconds (15 minutes, the AWS Lambda limit), defaulting to 10 seconds. For longer jobs, use a hook script on your machine or CI runner.

### How do I access a private database from a deployment script?

Set `joinDefaultVpc: true` (and `connectTo: [database]` if the database restricts access). Add a NAT gateway if the script also makes outbound internet requests.

## API reference

Full property reference for `DeploymentScript`. For `LocalScript`, `BastionScript`, `LocalScriptWithBastionTunneling`, and hook entry options, see [Hooks and scripts configuration](/configuration/hooks-and-scripts).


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
