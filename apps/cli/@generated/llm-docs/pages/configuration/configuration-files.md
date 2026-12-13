# Configuration Files

A Stacktape configuration file declares the AWS resources your app needs (APIs, databases, containers, functions, queues) so Stacktape can synthesize and deploy them. Stacktape supports TypeScript (`stacktape.ts`, recommended), YAML (`stacktape.yml` / `stacktape.yaml`), JavaScript (`stacktape.js`), and JSON via `--config`. The same resource definitions use the same deployment process in each format.

## Choosing a format

Use TypeScript (`stacktape.ts`) for most projects: you get type checking, IDE autocompletion, per-stage branching with normal `if`/ternary expressions, loops, and multi-file imports. YAML works for small, static stacks with no branching.


## Feature Comparison

| Feature | TypeScript | YAML |
| --- | --- | --- |
| Type checking | yes | no |
| IDE autocompletion | Full | With VS Code extension |
| Conditional logic | Native (if/else, ternary) | Via directives only |
| Loops / dynamic resources | Native (for, map) | no |
| Code reuse | Imports, functions, modules | Variables only |
| Refactoring support | yes | no |
| Multi-file configs | Imports | Via $File() |


## When to use TypeScript

Default to TypeScript when you have more than a few resources, size stages differently (`dev` vs `production`), or want shared helper functions across projects. Typos in property names and invalid option values fail in your editor before you run a deploy.

## When to use YAML

YAML fits small, static setups such as a single Lambda function behind an API gateway or a static hosting bucket with a custom domain. If you switch to TypeScript, keep the same resource names and properties and check the proposed changes with [`stacktape diff`](/cli/diff).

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
        httpApiGatewayName: 'api',
        method: 'GET',
        path: '/'
      })
    ]
  });

  return {
    resources: { api, handler }
  };
});
```


### The defineConfig callback

The `defineConfig` function receives a callback whose argument provides deploy-time context. Use these values for per-stage branching without separate config files.

| Property      | Type       | Description                                                  |
| ------------- | ---------- | ------------------------------------------------------------ |
| `stage`       | `string`   | Current stage name (e.g. `dev`, `production`)                |
| `region`      | `string`   | AWS region for this deployment (e.g. `eu-west-1`)            |
| `projectName` | `string`   | Project name: `--project`, the settings object, or the machine-wide default |
| `command`     | `string`   | The CLI command being run (`deploy`, `delete`, `dev`, etc.)  |
| `cliArgs`     | `Readonly<Record<string, unknown>>` | The options of the current command, as typed on the command line. See [Command-line options in the config](#command-line-options-in-the-config) |
| `awsProfile`  | `string`   | The local AWS profile the command uses                       |
| `user`        | `{ id, name, email }` or `undefined` | The signed-in Stacktape user. Local commands such as `package`, `synth` and `validate` have none |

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

  return { resources: { handler } };
});
```


### Project name and region

Declare the project name and region in the first argument of `defineConfig`. Commands run inside the project then need only `--stage`: `stacktape deploy --stage dev`, `stacktape logs api --stage dev`, `stacktape status --stage dev`.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({
  resources: { uploads: new Bucket({}) }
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


Stacktape reads these two values before it runs the config, because choosing credentials and the AWS region comes first. Write them as plain strings: a variable, an environment variable or another computed value is rejected with the supported form. Return everything else from the callback; the callback always receives the effective `projectName` and `region`.

A `--project` or `--region` flag overrides the config for one command. Without a value in the config, the region comes from `AWS_DEFAULT_REGION`, the machine-wide default (`stacktape defaults set region`) and then the AWS profile, in that order. Commands that do not use the config, such as `stacktape secret get`, take only the region from it and never fail because of it.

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
    resources: { database, usersHandler }
  };
});
```


### Splitting config across files

For larger stacks, move resource factory functions into separate `.ts` files (for example `config/database.ts`) and import them in `stacktape.ts`. Here is the same pattern written inline:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
const createDatabase = (stage: string) =>
  new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: stage === 'production' ? 'db.t4g.medium' : 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

export default defineConfig(({ stage }) => {
  const database = createDatabase(stage);
  return { resources: { database } };
});
```


Export `createDatabase` from `./config/database.ts` and import it in `stacktape.ts` to keep the main file short.

### IDE experience

The `stacktape` package ships its own TypeScript declarations (no `@types` package needed), giving your editor autocompletion, JSDoc hover docs, and compile-time error checking on every resource property.

## YAML configuration

Create `stacktape.yml` (or `stacktape.yaml`) in your project root. Each resource uses a `type` and `properties` block matching the TypeScript class and constructor options. Install the Stacktape VS Code extension for YAML autocompletion, schema validation, and hover docs.

### When YAML falls short

YAML has no native conditionals, loops, or imports. You rely on [directives](/configuration/directives) for deploy-time values and [variables](/configuration/variables-and-reuse) for reuse. Once your config needs per-stage sizing or repeated resource patterns, switch to TypeScript.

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
    resources: { database, api }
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

### Should I use TypeScript or YAML for my Stacktape config?

Use TypeScript for most projects: you get type checking, IDE autocompletion, conditionals, loops, and multi-file imports. YAML also works well for small, static stacks.

### Can I switch from YAML to TypeScript?

Yes. Keep the resource names and properties the same when translating them to TypeScript. Remove or rename `stacktape.yml` before running [`stacktape validate`](/cli/validate), or pass `--config stacktape.ts` to avoid `CONFIG_FILE_AMBIGUOUS`. For a deployed stack, use [`stacktape diff`](/cli/diff) to check what would change.

### Can I use JavaScript instead of TypeScript?

Yes. Stacktape auto-detects `stacktape.js`. Its default export can be a plain config object or a function that returns one.

### How do I pass per-stage values without duplicating config?

In TypeScript, branch on the `stage` argument in `defineConfig(({ stage }) => ...)` (for example, `stage === 'production' ? 'db.t4g.medium' : 'db.t4g.micro'`). In YAML, combine `variables` with `$Stage()` and `$Format()`.

### How do I keep secrets out of my config file?

Store them in AWS Secrets Manager with [`stacktape secret set`](/cli/secret-set) and reference them with `$Secret('secret-name')` (or `$Secret('secret-name', 'key')` for JSON secrets). See [Secrets](/configuration/secrets).

### How do I validate my configuration before deploying?

Run [`stacktape validate`](/cli/validate) to check config, resources, security findings, and template synthesis without updating the stack. Add `--thorough` to package workloads and request CloudFormation validation. Before the first deploy, templates larger than 51,200 bytes skip that check with a warning. Use [`stacktape synth`](/cli/synth) to inspect the compiled template on disk.

### Can I use raw CloudFormation alongside Stacktape resources?

Yes. Add raw CloudFormation definitions under `cloudformationResources`; Stacktape merges them into the synthesized template alongside Stacktape-managed resources. See [Raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources).
