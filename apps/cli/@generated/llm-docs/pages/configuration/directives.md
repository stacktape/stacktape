# Directives

Directives are `$`-prefixed functions that inject values you cannot or should not hardcode in your config: secrets, CloudFormation-provisioned endpoints, stage names, local files, CLI flags, and cross-stack exports.

## Why directives exist

Some config values do not exist when you write the file (a database host is assigned by AWS during deployment), and others should never be committed to Git (passwords and API keys). Directives defer resolution to the right phase: either when Stacktape parses your config (local directives) or when CloudFormation deploys the stack (runtime directives).

## Local vs runtime directives

On one deploy, local directives resolve where you run Stacktape, and runtime directives resolve later, in AWS:


| Category | Resolved when | Use for |
|----------|---------------|---------|
| **Local** | Stacktape parses your config (before deployment) | Stage name, region, file contents, string formatting, CLI args, Git info, local stack output lookup |
| **Runtime** | CloudFormation deploys resources | Secrets, SSM parameters, resource parameters, cross-stack `ImportValue`, runtime string composition |

Stacktape resolves runtime directives in resource properties, raw CloudFormation resources, and supported overrides and transforms. Scripts resolve them locally when they run. The project settings `projectName` and `region` must be plain strings because Stacktape reads them before evaluating directives.


> **Warning:** A local directive such as `$Format()` can't take a runtime directive as an argument. Use `$CfFormat()` to compose runtime values.


## Using directives in TypeScript

The `stacktape` package exports TypeScript helper functions for `$Secret`, `$SsmParam`, `$ResourceParam`, `$CfResourceParam`, `$CfFormat`, `$CfStackOutput`, `$Stage`, `$Region`, and `$GitInfo`. For local operations in TypeScript, use native JavaScript instead: template literals for `$Format`, constants for `$Var`, and `import` or `fs.readFileSync` for `$File`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  $Stage,
  $Region,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      primaryInstance: { instanceSize: 'db.t4g.micro' },
      version: '16'
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      DB_CONNECTION_STRING: database.connectionString,
      STAGE: $Stage(),
      REGION: $Region()
    },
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


## Local directives reference

### $Stage()

Returns the current target stage name.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, $Stage, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: { STAGE: $Stage() }
  });

  return {
    resources: {
      handler
    }
  };
});
```


In TypeScript, `stage` is also passed to the `defineConfig(({ stage }) => ...)` callback, so you can use it in a template literal to build a hostname such as `dev-api.example.com`.

### $IsProd()

Returns `true` when you deploy to production, otherwise `false`. The stage name decides: `prod`, `production`, `prd`, and `live` count as production, alone or as a part of the name such as `prod-eu`. Names such as `pre-prod` and `prod-test` don't. In YAML, a fixed `stackConfig.stageType` decides instead when you set it.

In TypeScript, use `isProd` from the `defineConfig` callback:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(({ isProd }) => {
  const database = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProd ? 'db.t4g.medium' : 'db.t4g.micro',
        multiAz: isProd
      }
    })
  });

  return {
    resources: {
      database
    }
  };
});
```


### $IfProd()

`$IfProd(production, otherwise)` returns the first value in production and the second one everywhere else. The values can be strings, numbers, booleans, or other directives. The YAML tab above uses it for `instanceSize`. In TypeScript, write `isProd ? production : otherwise`.

### $Region()

Returns the target AWS region (for example `us-east-1` or `eu-west-1`).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $Region,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: { DEPLOY_REGION: $Region() }
  });

  return {
    resources: {
      handler
    }
  };
});
```


### $Format()

Interpolates strings in YAML configs by replacing each `{}` placeholder with the matching positional argument (counts must match). For example, `$Format('{}-api.example.com', $Stage())` resolves to `dev-api.example.com` on stage `dev`.

In TypeScript, use a template literal with `stage` from `defineConfig(({ stage }) => ...)` instead.

### $Var()

Reads values from the `variables` section in YAML configs. Access nested keys with dot notation: `$Var().myProperty.nested`. In TypeScript, use ordinary variables instead.

### $File()

Loads and parses a file relative to Stacktape's working directory. Supported data formats:

| Format | Returns |
|--------|---------|
| `.env` | Object keyed by variable name |
| `.json` | Parsed JSON value |
| `.yml` / `.yaml` | Parsed YAML value |
| `.ini` | Parsed INI object |

`$File()` can also load `.js`, `.ts`, and `.py` modules. Access nested properties with dot notation (`$File('config.json').database.host`). Unsupported file types fail with a directive error suggesting `$FileRaw()`.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      API_URL: "$File('.env').API_URL",
      FEATURE_FLAGS: "$File('./config/flags.json').enabled"
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


The TypeScript example reads simple `NAME=value` lines into a `Record<string, string>` for `environment`. In YAML, read a single value with `$File('.env').API_URL`.

### $FileRaw()

Reads a file as a raw UTF-8 string without parsing. Use it when you want the literal text (such as a JSON blob or template string in an environment variable).

### $GitInfo()

Returns information about the current Git repository (falling back to CI environment variables when Git metadata is unavailable). Pass one of `commit`, `branch`, `username`, or `gitUrl`:

| Property | Description |
|----------|-------------|
| `commit` | Current commit SHA |
| `branch` | Current branch name |
| `username` | Git username |
| `gitUrl` | Repository URL |


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $GitInfo,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      GIT_COMMIT: $GitInfo('commit'),
      GIT_BRANCH: $GitInfo('branch')
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


### $CliArgs()

Reads custom arguments passed after `--` on the command line (or CLI options of the current command, with arguments after `--` taking precedence). Accepts an optional second argument as a fallback when the value is not provided.

Write custom arguments after `--` as `--name value` (`--name=value` is not split):

```bash
stacktape deploy --stage production --region eu-west-1 -- --featureFlag true --apiVersion v2
```

Reference them as `$CliArgs('featureFlag')`, or with a default: `$CliArgs('featureFlag', 'false')`.

### $StackOutput()

Reads an exported CloudFormation output from another already-deployed stack at config-parse time (local resolution, so the source stack is not locked against deletion).

Arguments: `$StackOutput('stackName', 'outputName', region?)`, where `stackName` is the full CloudFormation stack name (`{projectName}-{stage}`), `outputName` is the CloudFormation `OutputKey`, and `region` lets you read from a stack in another AWS region. Run [`stacktape status`](/cli/info-stack) to see a stack's output keys.


> **Warning:** The referenced output must be exported from its stack, and that stack must already be deployed. Unexported outputs fail resolution.


### $Profile()

Returns the active local AWS profile name.

### $AwsAccountId()

Returns the target AWS account ID.

### $This()

Returns the raw configuration object (`$This().resources.myApi`). In TypeScript, reference your local variables directly.

## Runtime directives reference

In a CloudFormation template, `$Secret` and `$SsmParam` normally produce dynamic references. `$CfFormat` and `$CfStackOutput` produce intrinsic functions. `$ResourceParam` and `$CfResourceParam` return the requested value or a reference to it.

### $Secret()

References a secret in AWS Secrets Manager. Create secrets in the Console under **Configuration** → **Secrets** (**New secret**), or with [`stacktape secret set`](/cli/secret-set).


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      primaryInstance: { instanceSize: 'db.t4g.micro' },
      version: '16'
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  return {
    resources: {
      database
    }
  };
});
```


If Stacktape can't fetch an existing secret, deployment fails. For missing secrets, see [What happens if a referenced secret doesn't exist?](#what-happens-if-a-referenced-secret-doesnt-exist).


> **Warning:** Stacktape pins the secret's `VersionId` in the CloudFormation template. After rotating the secret, redeploy the stack to pick up the new version.


When the CLI resolves `$Secret()` locally, including in `stacktape dev` and scripts, it reads the current secret value (`AWSCURRENT`), just as `$SsmParam()` reads the current parameter value. A prior deployment does not pin local directive resolution. See [Secrets](/configuration/secrets#how-secret-resolution-works) for the distinction between local directives and deployed database credentials.

For a secret that stores a JSON object, pass the top-level key as the second argument, as in `$Secret('secret-name', 'key')`. With two arguments, Stacktape treats the first as the exact name, including any dots. Use `$Secret('name.with.dots', '')` to read the whole secret.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $Secret,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      STRIPE_KEY: $Secret('api-keys', 'stripe'),
      SENDGRID_KEY: $Secret('api-keys', 'sendgrid')
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


The Stacktape 3 form `$Secret('secret-name.key')` still works (the segment before the first `.` is the secret name and the next is the JSON key). Use the two-argument form in new configs, and always when a secret name contains a dot.

Create a JSON secret in the Console under **Configuration** → **Secrets** (**New secret**), or from the CLI:

```bash
stacktape secret set --region us-east-1
```

When prompted, enter a name (e.g., `api-keys`) and a JSON object (e.g., `{"stripe": "sk_...", "sendgrid": "SG..."}`).

### $SsmParam()

References a parameter from AWS Systems Manager Parameter Store. Create and edit parameters in the Console under **Configuration** → **Parameters** (**New parameter**), or let an interactive deploy prompt for missing ones. Stacktape emits an `ssm-secure` dynamic reference for `SecureString` or `ssm` for `String` and pins the current version, so redeploy stacks after updating a parameter.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $SsmParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      FEATURE_FLAGS: $SsmParam('/myapp/feature-flags'),
      DB_HOST: $SsmParam('/prod/database/host')
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


SSM parameters support hierarchical paths such as `/myapp/prod/database/host`. Use `$Secret` for credentials in Secrets Manager and `$SsmParam` for configuration values in SSM Parameter Store.

### $ResourceParam()

References a parameter of another Stacktape resource in the same stack (URLs, ARNs, hosts, connection strings). See [Referenceable parameters](/configuration/referenceable-parameters) for every parameter available per resource type.


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new HttpApiGateway({});

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: { API_URL: api.url }
  });

  return {
    resources: {
      api,
      handler
    }
  };
});
```


Use `api.url` in TypeScript. In YAML, pass the resource name (its key in `resources`) and the parameter name to `$ResourceParam`. If the resource exists but the parameter doesn't, the error lists the available parameters, if any.

For ordinary resource-to-resource access, prefer [`connectTo`](/configuration/connecting-resources), which injects `STP_*` environment variables and grants IAM or security group access automatically. Use `$ResourceParam()` when you need a parameter in a custom variable name or another property.

### $CfResourceParam()

References a `GetAtt` or `Ref` attribute of a [raw CloudFormation resource](/resources/advanced/raw-cloudformation-resources) defined in `cloudformationResources` (or a child CloudFormation resource of a Stacktape resource).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $CfResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: { TOPIC_ARN: $CfResourceParam('mySnsTopic', 'TopicArn') }
  });

  return {
    resources: {
      handler
    },
    cloudformationResources: {
      mySnsTopic: {
        Type: 'AWS::SNS::Topic',
        Properties: { TopicName: 'my-notifications' }
      }
    }
  };
});
```


Pass the CloudFormation logical ID and attribute name (`GetAtt` attributes like `TopicArn`, `Arn`, `DomainName`, or a `Ref` attribute for the resource's primary identifier). `AWS::CloudFormation::CustomResource` accepts any attribute name. For standard AWS types, see the [AWS CloudFormation resource type reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).

### $CfFormat()

Interpolates strings at CloudFormation deploy time via `Fn::Sub`. Unlike `$Format()`, `$CfFormat()` accepts runtime directives as arguments.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  $CfFormat,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      primaryInstance: { instanceSize: 'db.t4g.micro' },
      version: '16'
    }),
    credentials: {
      masterUserPassword: $Secret('db-password')
    }
  });

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      JDBC_URL: $CfFormat(
        'jdbc:postgresql://{}:{}/{}',
        database.host,
        database.port,
        database.dbName
      )
    }
  });

  return {
    resources: {
      database,
      handler
    }
  };
});
```


### $CfStackOutput()

Imports an exported output from another deployed stack at CloudFormation deploy time via `Fn::ImportValue`. Because CloudFormation tracks the import, **the referenced stack cannot be deleted** while this stack still imports from it.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $CfStackOutput,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      SHARED_QUEUE_URL: $CfStackOutput('shared-infra-production', 'QueueQueueUrl')
    }
  });

  return {
    resources: {
      handler
    }
  };
});
```


Pass the full CloudFormation `stackName` and `outputName` (`OutputKey`). The TypeScript helper takes `$CfStackOutput(stackName, outputName)`. In string syntax, an optional third `region` argument is accepted for lookup validation, but CloudFormation `Fn::ImportValue` only resolves within the same AWS region; use `$StackOutput()` for cross-region imports.


> **Warning:** The referenced output must be exported from its stack, and that stack must already be deployed.


| Directive | Resolution time | Deletion protection | Use when |
|-----------|----------------|---------------------|----------|
| `$StackOutput()` | Config parse time (local) | None | You want a snapshot or cross-region lookup; source stack can be deleted independently |
| `$CfStackOutput()` | CloudFormation deploy time | Referenced stack is locked | You want CloudFormation to prevent deleting the shared stack while this stack imports from it |

## Directive nesting

You can nest directives inside other directive arguments (for example `$CfFormat('{}/v1', $ResourceParam('api', 'url'))`). Stacktape resolves inner directives before the outer directive that consumes them.

Two rules apply:

- **Local directives cannot depend on runtime directives.** Passing a runtime directive like `$ResourceParam()` or `$Secret()` into a local directive like `$Format()` fails with `DIRECTIVE_RUNTIME_DEPENDENCY_INVALID`. Use `$CfFormat()` to combine runtime values.
- **No cycles.** Directives that depend on each other in a cycle fail with `DIRECTIVE_DEPENDENCIES_UNRESOLVED`.

Pass `api.url` directly to `$CfFormat()` in TypeScript. The YAML tab shows the nested `$ResourceParam()` directive.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $CfFormat,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new HttpApiGateway({});

  const handler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    environment: {
      API_ENDPOINT: $CfFormat('{}/v1', api.url)
    }
  });

  return {
    resources: {
      api,
      handler
    }
  };
});
```


## Complete directive summary

| Directive | Category | Arguments | Description |
|-----------|----------|-----------|-------------|
| `$Stage()` | Local | None | Current stage name |
| `$IsProd()` | Local | None | `true` in production, otherwise `false` |
| `$IfProd()` | Local | `(production, otherwise)` | One value in production, another everywhere else |
| `$Region()` | Local | None | AWS region |
| `$Profile()` | Local | None | AWS profile name |
| `$AwsAccountId()` | Local | None | Target AWS account ID |
| `$Format()` | Local | `(template, ...values)` | String interpolation with `{}` placeholders |
| `$Var()` | Local | None (access via `.property`) | Reference the `variables` section |
| `$This()` | Local | None (access via `.property`) | Reference the raw config object |
| `$File()` | Local | `(filePath)` | Parse `.env`, JSON, YAML, or INI file (or load `.js`/`.ts`/`.py`) |
| `$FileRaw()` | Local | `(filePath)` | Read file as raw UTF-8 string |
| `$GitInfo()` | Local | `(property)` | Git repository information (`commit`, `branch`, `username`, `gitUrl`) |
| `$CliArgs()` | Local | `(argName, defaultValue?)` | CLI options and custom arguments passed after `--` |
| `$StackOutput()` | Local | `(stackName, outputName, region?)` | Exported output from another deployed stack |
| `$Secret()` | Runtime | `(secretName, jsonKey?)` | AWS Secrets Manager value, or one top-level key of a JSON secret |
| `$SsmParam()` | Runtime | `(paramName)` | SSM Parameter Store value (`String` or `SecureString`) |
| `$ResourceParam()` | Runtime | `(resourceName, param)` | Parameter from a Stacktape resource in the same stack |
| `$CfResourceParam()` | Runtime | `(logicalId, attribute)` | `GetAtt` or `Ref` attribute from a CloudFormation resource |
| `$CfFormat()` | Runtime | `(template, ...values)` | Runtime string interpolation via `Fn::Sub` |
| `$CfStackOutput()` | Runtime | `(stackName, outputName)` | Cross-stack `Fn::ImportValue` with deletion lock. String syntax also accepts a lookup region. |

## When to use directives vs alternatives

| Need | Best approach |
|------|--------------|
| Pass a database URL or bucket name to your code | Use [`connectTo`](/configuration/connecting-resources) (grants IAM or security group access and injects `STP_*` variables) |
| Compose strings from stage or region | TypeScript: template literals. YAML: `$Format()` |
| Use a different value in production | TypeScript: `isProd`. YAML: `$IfProd()` |
| Share values across resources | TypeScript: variables. YAML: `variables` + `$Var()` |
| Read config from a file | TypeScript: `import` or `readFileSync`. YAML: `$File()` |
| Reference a secret credential | `$Secret()` |
| Build a string from runtime resource outputs | `$CfFormat()` |
| Consume an output from another stack | `$StackOutput()` (local/cross-region) or `$CfStackOutput()` (same-region with deletion lock) |

## FAQ

### What's the difference between $Secret and $SsmParam?

`$Secret` reads AWS Secrets Manager (for passwords, API keys, and tokens). `$SsmParam` reads AWS Systems Manager Parameter Store (`String` or `SecureString`, commonly used for config values and feature flags).

### Can I use $Secret in the variables section?

Yes. Assign `$Secret('name')` to a variable (or TypeScript constant) and pass it into a resource's `environment`; Stacktape forwards the runtime reference to CloudFormation. Local directives like `$Format()` still cannot consume it.

### What happens if a referenced secret doesn't exist?

During `deploy` and `dev`, Stacktape can generate database passwords and prompts for missing API keys or SSM parameters in a terminal. Non-interactive runs stop until you create them in the Console (**Configuration** → **Secrets** or **Parameters**) or via [`stacktape secret set`](/cli/secret-set).

### Can I import an output from a stack in another region?

Use `$StackOutput('stackName', 'outputName', 'us-east-1')`, which resolves locally at config-parse time and works across regions. `$CfStackOutput` emits `Fn::ImportValue`, which CloudFormation limits to the same region.

### How do I access JSON properties from $Secret?

Pass the top-level key as the second argument: `$Secret('my-secret', 'apiKey')`. Dots in the key are treated literally; Stacktape does not traverse nested JSON objects.
