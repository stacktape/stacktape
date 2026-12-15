# Configuration Files

A Stacktape configuration file declares the AWS resources your app needs (APIs, databases, containers, functions, queues) so Stacktape can synthesize and deploy them. Stacktape supports TypeScript (`stacktape.ts`, recommended), YAML (`stacktape.yml` / `stacktape.yaml`), JavaScript (`stacktape.js`), and JSON via `--config`. The same resource definitions use the same deployment process in each format.

## Choosing a format

Both formats are checked as you type, with autocompletion and docs on hover. Use TypeScript (`stacktape.ts`) for most projects: you also get `if` and ternary expressions, loops, and imports. YAML works well for smaller configs that stay the same across stages.


## Feature Comparison

| Feature | TypeScript | YAML |
| --- | --- | --- |
| Checked as you type | By the TypeScript compiler | Against the Stacktape schema |
| Autocompletion and hover docs | Any TypeScript editor | VS Code extension, or any editor with YAML schema support |
| Conditional logic | Native (if/else, ternary) | Via directives only |
| Loops / dynamic resources | Native (for, map) | no |
| Code reuse | Imports, functions, modules | Variables only |
| Refactoring support | yes | no |
| Multi-file configs | Imports | Via $File() |


If you migrate a deployed YAML stack to TypeScript, keep the same resource names and properties and verify the result with [`stacktape diff`](/cli/diff).

## TypeScript configuration

Create `stacktape.ts` in your project root and install `stacktape` as a dev dependency for types and resource classes:

```bash
npm install stacktape --save-dev
```

Export a default `defineConfig(...)` call that instantiates resource classes and returns the config object:


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  LambdaFunction,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
  const api = new HttpApiGateway({
    cors: { enabled: true }
  });

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: api,
        method: 'GET',
        path: '/'
      })
    ]
  });

  return {
    resources: {
      api,
      handler
    }
  };
});
```


### The defineConfig callback

`defineConfig` passes deploy-time context to your callback so you can branch by stage or region without separate config files.


| Property      | Type       | Description                                                  |
| ------------- | ---------- | ------------------------------------------------------------ |
| `stage`       | `string`   | Current stage name (e.g. `dev`, `production`)                |
| `region`      | `string`   | AWS region for this deployment (e.g. `eu-west-1`)            |
| `projectName` | `string`   | Project name from `--project`, the settings object, or machine defaults |
| `command`     | `string`   | CLI command being run (`deploy`, `delete`, `dev`, etc.)  |
| `cliArgs`     | `Readonly<Record<string, unknown>>` | Options of the current command. See [Command-line options in the config](#command-line-options-in-the-config) |
| `awsProfile`  | `string`   | Active local AWS profile name, if used                       |
| `user`        | `{ id, name, email }` or `undefined` | Signed-in Stacktape user (undefined in local-only commands like `package`, `synth`, and `validate`) |

### Command-line options in the config

`cliArgs` holds the options you passed to the current command, keyed by their camelCase option names. Some options
have a different internal name: `--config` arrives as `configPath` and `--project` as `projectName`. Options you did
not type are usually not in it, but `projectName` and `region` declared in the config are, so do not treat
their presence as a command-line override. Every value is `unknown`, so check its type before you use it.

`cliArgs` accepts only the command's own options. Pass your own values after `--` and read them with the
[`$CliArgs()`](/configuration/directives#cliargs) directive instead. Write each one as `--name value`; the form
`--name=value` is not split into a name and a value.


Example (bash):

```bash
stacktape deploy --stage dev --region eu-west-1 --config stacktape.ts -- --seed demo
```


For this command, `cliArgs` is `{ stage: 'dev', region: 'eu-west-1', configPath: 'stacktape.ts' }`, and
`$CliArgs('seed')` resolves to `'demo'`:


Example (stacktape.ts):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(({ cliArgs }) => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      // Passed with --config; 'stacktape.ts' when the option was not typed.
      CONFIG_FILE: typeof cliArgs.configPath === 'string' ? cliArgs.configPath : 'stacktape.ts',
      // Passed after --; 'none' when it is missing.
      SEED: "$CliArgs('seed', 'none')"
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


### Project name and region

Declare the project name and region in the first argument of `defineConfig`. Commands run inside the project then need only `--stage`: `stacktape deploy --stage dev`, `stacktape logs api --stage dev`, `stacktape status --stage dev`.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({
  resources: {
    uploads: new Bucket({})
  }
}));
```


Example (YAML):

```yaml
projectName: my-app
region: eu-west-1
resources:
  uploads:
    type: bucket
```


Stacktape reads `projectName` and `region` before running your callback, so both must be plain strings (variables and computed expressions are rejected). The callback always receives the effective `projectName` and `region`.

`--project` and `--region` override the config for a single command. Without a `region` in config, Stacktape falls back to `AWS_DEFAULT_REGION`, `stacktape defaults set region`, and then your AWS profile. Commands that do not require a config (such as `stacktape secret get`) still read `region` from it when present.

### Conditional logic and loops

Inside `defineConfig`, you have full TypeScript: branch on `stage` to size production differently from development, or build similar resources in a loop.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const usersHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handlers/users.ts'
    }),
    connectTo: [database]
  });

  return {
    resources: {
      database,
      usersHandler
    }
  };
});
```


### Writing idiomatic configs

Four habits let your editor and the type checker catch mistakes before you deploy. Every example in these docs follows them.

**Use a class for every option that has a `type`.** Packaging, database engines, triggers, alarm conditions, and routes all have one, so `{ type: 'sqs', properties: { ... } }` becomes `new SqsIntegration({ ... })`. The editor then completes the options of that type only.

**Pass a resource itself, not its name.** Write `sqsQueueName: jobs` and `connectTo: [jobs]`, where `jobs` is the variable holding the queue. A misspelled variable or a resource of the wrong type is an error in your editor. A misspelled string isn't.

**Read a resource's values from its variable.** `jobs.url` stands for the queue's URL, which AWS assigns during the deploy. It replaces `$ResourceParam('jobs', 'url')`.

**Use `isProd` for what differs in production.** It comes from the `defineConfig` callback and works in plain conditions.


Example (TypeScript):

```typescript
import {
  defineConfig,
  JsBundleLambdaPackaging,
  LambdaFunction,
  SqsIntegration,
  SqsQueue
} from 'stacktape';
export default defineConfig(({ isProd }) => {
  const jobs = new SqsQueue({});

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/worker.ts' }),
    memory: isProd ? 1024 : 512,
    events: [
      new SqsIntegration({
        sqsQueueName: jobs,
        batchSize: 10
      })
    ]
  });

  const scheduler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/scheduler.ts' }),
    environment: { JOBS_URL: jobs.url },
    connectTo: [jobs]
  });

  return {
    resources: {
      jobs,
      worker,
      scheduler
    }
  };
});
```


A resource's name is its key in the returned `resources`, here `jobs`. Renaming the variable therefore renames the resource, and Stacktape would replace the deployed one. To rename only the variable, keep the key: `resources: { jobs: jobQueue }`.

The YAML tab shows the same config in YAML, where resources are referenced by name. Your choice of tab applies to every example in the docs.

### Splitting config across files

For larger stacks, move resource factory functions into separate `.ts` files (for example `config/database.ts`) and import them in `stacktape.ts`. Here is the same pattern written inline:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
const createDatabase = (isProd: boolean) =>
  new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProd ? 'db.t4g.medium' : 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

export default defineConfig(({ isProd }) => {
  const database = createDatabase(isProd);

  return {
    resources: {
      database
    }
  };
});
```


Export `createDatabase` from `./config/database.ts` and import it in `stacktape.ts` to keep the main file short.

### IDE experience

The `stacktape` package ships its own TypeScript declarations (no `@types` package needed), giving your editor autocompletion, JSDoc hover docs, and compile-time error checking on every resource property.

## YAML configuration

Create `stacktape.yml` (or `stacktape.yaml`) in your project root. Each resource uses a `type` and `properties` block matching the TypeScript class and constructor options.

### Checking and autocompletion

Your editor checks YAML configs against the Stacktape schema: it underlines unknown properties, wrong types, and missing required values, completes property names, and shows their docs on hover.

- **VS Code:** install the [Stacktape extension](https://marketplace.visualstudio.com/items?itemName=stacktape.vscode-stacktape). It opens `stacktape.yml` files, uses the schema of your installed Stacktape version, and also flags `connectTo` entries and directives that point to a resource or variable that doesn't exist.
- **Other editors:** any editor with YAML schema support, such as a JetBrains IDE, Neovim, or Zed, can use the published schema. Add it as the first line of the file:

```yaml
# yaml-language-server: $schema=https://schemas.stacktape-dev.com/config-schema.json
```

The CLI checks the config again before it does anything. To run that check without deploying, use [`stacktape validate`](/cli/validate).

### When YAML falls short

YAML has no loops, imports, or helper functions. You rely on [directives](/configuration/directives) for deploy-time values, including [`$IfProd()`](/configuration/directives#ifprod) for a different value in production, and on [variables](/configuration/variables-and-reuse) for reuse. Once your config repeats resource patterns or has more than two sizes, switch to TypeScript.

## Config file structure

Both formats share the same top-level fields. Only `resources` is required.

| Top-level field            | Purpose                                                                 |
| -------------------------- | ----------------------------------------------------------------------- |
| `resources`                | Required. Your infrastructure: functions, containers, databases, buckets, and other resources |
| `projectName`              | Optional project name (plain string; in TypeScript, pass it in the first argument of `defineConfig`) |
| `region`                   | Optional default AWS region (plain string; in TypeScript, pass it in the first argument of `defineConfig`) |
| `variables`                | Reusable values referenced with `$Var().variableName` (mostly for YAML; TypeScript can use ordinary constants) |
| `hooks`                    | Scripts triggered before or after `deploy`, `delete`, or `dev` |
| `scripts`                  | Local or bastion commands run manually with `script run` or via `hooks` |
| `directives`               | Custom JS/TS/Python functions that compute config values                |
| `deploymentConfig`         | Rollback behavior, termination protection, artifact retention           |
| `stackConfig`              | Stage type, tags, custom outputs, VPC, NAT, sleep settings              |
| `providerConfig`           | Credentials for third-party services (MongoDB Atlas, Upstash)           |
| `cloudformationResources`  | Raw CloudFormation resources merged into the synthesized template       |

This example wires a Lambda function to a PostgreSQL database with `connectTo`. See [Hooks and scripts](/configuration/hooks-and-scripts) for `scripts` and `hooks`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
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

  return {
    resources: {
      database,
      api
    }
  };
});
```


## Config file detection

Stacktape auto-detects `stacktape.ts`, `stacktape.yml`, `stacktape.yaml`, or `stacktape.js` in the project root (or in `--cwd`). Pass [`--config`](/cli/deploy) to use another path or a `.json` config file.

When the directory holds more than one of these files, for example a `stacktape.yml` left next to its `stacktape.ts` rewrite, a command that loads the config stops with `CONFIG_FILE_AMBIGUOUS` instead of guessing. Pass the one to use with `--config`, or delete or rename the file you no longer use. Each file can name another project, stage or region, so Stacktape does not pick one by precedence.

```bash
stacktape deploy --stage production --region eu-west-1 --config ./infrastructure/stacktape.ts
```

## Directives in configuration

Both TypeScript and YAML configs support [directives](/configuration/directives) to inject values resolved at config-parse time or CloudFormation deploy time.

The `stacktape` package exports nine directive functions for TypeScript: `$Secret()`, `$SsmParam()`, `$ResourceParam()`, `$CfResourceParam()`, `$CfFormat()`, `$CfStackOutput()`, `$Stage()`, `$Region()`, and `$GitInfo()`.

| Directive | Purpose |
| --- | --- |
| `$Secret()` | Reference a secret in AWS Secrets Manager |
| `$SsmParam()` | Reference a parameter in AWS SSM Parameter Store |
| `$ResourceParam()` | Reference a Stacktape resource's parameter |
| `$CfResourceParam()` | Reference a raw CloudFormation resource's `Ref` or `GetAtt` attribute |
| `$CfFormat()` | Compose a string from runtime directives via `Fn::Sub` |
| `$CfStackOutput()` | Import an exported CloudFormation output from another stack |
| `$Stage()` | Current stage name |
| `$Region()` | Current AWS region |
| `$GitInfo()` | Current Git commit, branch, username, or repository URL |

Directives without TypeScript helpers, including `$Format()`, `$Var()`, `$File()`, `$FileRaw()`, `$CliArgs()`, `$StackOutput()`, `$Profile()`, `$AwsAccountId()`, and `$This()`, use string syntax (for example `"$CliArgs('seed', 'none')"` when used in TypeScript). In TypeScript, prefer template literals over `$Format()`, ordinary constants over `$Var()`, and `import` or `readFileSync` over `$File()`.

See [Directives](/configuration/directives) for the full list and examples.

## How TypeScript maps to YAML

YAML resources use `type` and `properties`. In TypeScript, each resource is a class whose constructor takes those properties. Nested typed blocks (packaging modes, database engines, integrations) work the same way.

Common mappings between TypeScript classes and YAML types (not exhaustive; see individual resource pages for every resource type):

| TypeScript class                       | YAML type                       |
| -------------------------------------- | ------------------------------- |
| `LambdaFunction`                       | `function`                      |
| `EdgeLambdaFunction`                   | `edge-lambda-function`          |
| `WebService`                           | `web-service`                   |
| `PrivateService`                       | `private-service`               |
| `WorkerService`                        | `worker-service`                |
| `MultiContainerWorkload`               | `multi-container-workload`      |
| `BatchJob`                             | `batch-job`                     |
| `NextjsWeb`                            | `nextjs-web`                    |
| `RelationalDatabase`                   | `relational-database`           |
| `DynamoDbTable`                        | `dynamo-db-table`               |
| `Redis`                                | `redis`                         |
| `MongoDbAtlasCluster`                  | `mongo-db-atlas-cluster`        |
| `UpstashRedis`                         | `upstash-redis`                 |
| `OpenSearchDomain`                     | `open-search-domain`            |
| `HttpApiGateway`                       | `http-api-gateway`              |
| `ApplicationLoadBalancer`              | `application-load-balancer`     |
| `NetworkLoadBalancer`                  | `network-load-balancer`         |
| `Bucket`                               | `bucket`                        |
| `HostingBucket`                        | `hosting-bucket`                |
| `EfsFilesystem`                        | `efs-filesystem`                |
| `SqsQueue`                             | `sqs-queue`                     |
| `SnsTopic`                             | `sns-topic`                     |
| `EventBus`                             | `event-bus`                     |
| `UserAuthPool`                         | `user-auth-pool`                |
| `WebAppFirewall`                       | `web-app-firewall`              |
| `Bastion`                              | `bastion`                       |
| `StateMachine`                         | `state-machine`                 |

## FAQ

### Can I switch from YAML to TypeScript?

Yes. Keep the same resource names and properties, remove or rename `stacktape.yml` (or pass `--config stacktape.ts`) to avoid `CONFIG_FILE_AMBIGUOUS`, and run [`stacktape diff`](/cli/diff) on deployed stacks to confirm nothing unexpected changes.

### How do I pass per-stage values without duplicating config?

In TypeScript, branch on `stage` inside `defineConfig(({ stage }) => ...)` (for example, `stage === 'production' ? 'db.t4g.medium' : 'db.t4g.micro'`). In YAML, combine `variables` with `$Stage()` and `$Format()`.

### How do I keep secrets out of my config file?

Create them in the Console under **Configuration** → **Secrets** (**New secret**), or with [`stacktape secret set`](/cli/secret-set), and reference them with `$Secret('secret-name')` (or `$Secret('secret-name', 'key')` for JSON secrets). See [Secrets](/configuration/secrets).

### Can I use raw CloudFormation alongside Stacktape resources?

Yes. Add raw CloudFormation definitions under `cloudformationResources`; Stacktape merges them into the synthesized template alongside managed resources. See [Raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources).
