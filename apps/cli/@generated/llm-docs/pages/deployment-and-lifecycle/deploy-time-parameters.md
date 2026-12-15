# Deploy-Time Parameters

Deploy-time parameters let one config deploy across stages, regions, and CI runs. Use built-in [directives](/configuration/directives) like `$Stage()`, `$CliArgs()`, and `$Secret()` in any config format, or read deploy context directly from the `defineConfig` callback in TypeScript.

## TypeScript programmatic config

In `stacktape.ts`, the `defineConfig` callback receives `stage`, `isProd`, `region`, `projectName`, `command`, `awsProfile`, `cliArgs`, and `user`. You can also use directive strings whenever a value must resolve inside AWS during stack creation, such as [secrets](/configuration/secrets) or [resource references](/configuration/referenceable-parameters).


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(({ stage, region }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    memory: 2048,
    environment: {
      STAGE: stage,
      REGION: region,
      LOG_LEVEL: "$CliArgs('logLevel', 'debug')"
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Directive syntax and resolution phases

Directives use the form `$DirectiveName(param1, param2)`, standalone or combined with `$Format()` / `$CfFormat()`. For parsed files and objects, chain dot notation like `$File('./config.json').database.host`.

| Phase | When it resolves | Directives |
|---|---|---|
| **Config-time** | In the CLI before generating the CloudFormation template (bakes concrete values into the template) | `$Stage`, `$Region`, `$CliArgs`, `$File`, `$FileRaw`, `$Format`, `$GitInfo`, `$AwsAccountId`, `$Profile`, `$StackOutput`, `$Var`, `$This` |
| **Runtime (CloudFormation-time)** | Inside AWS during stack creation/update via CloudFormation expressions (`Fn::Sub`, `Fn::ImportValue`, Secrets Manager / SSM dynamic references, `Fn::GetAtt` / `Ref`) | `$CfFormat`, `$CfStackOutput`, `$Secret`, `$SsmParam`, `$ResourceParam`, `$CfResourceParam` |

During [`stacktape dev`](/local-development/dev-mode-overview), runtime directives resolve locally from AWS or the deployed stack. See [Directives](/configuration/directives#local-vs-runtime-directives) for the order on one deploy and the full reference.

## Deployment context directives

| Directive | Returns | Source |
|---|---|---|
| `$Stage()` | Target stage name | `--stage` flag or saved default |
| `$Region()` | Target AWS region | `--region` flag, config, `AWS_DEFAULT_REGION`, default, or profile |
| `$AwsAccountId()` | Target AWS account ID | Active connected AWS account |
| `$Profile()` | AWS profile name | `--profile`, `AWS_PROFILE`, saved default, then `default` |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(({ stage, region }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      STAGE: stage,
      REGION: region,
      ACCOUNT_ID: '$AwsAccountId()'
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Custom CLI arguments

`$CliArgs(argName, defaultValue?)` reads CLI flags and extra arguments passed to Stacktape, returning `defaultValue` (or `undefined`) when omitted. Always provide a default for required settings, and prefer `$Stage()` / `$Region()` over `$CliArgs()` for stage and region.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      LOG_LEVEL: "$CliArgs('logLevel', 'info')",
      API_VERSION: "$CliArgs('apiVersion', 'v1')"
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## External configuration files

- **`$File(path)`** loads and parses `.env`, JSON, YAML, or INI files relative to your working directory (access nested keys with dot notation, like `$File('./config.json').database.host`). Other file types fail and point you to `$FileRaw()`.
- **`$FileRaw(path)`** reads a file's raw contents as an unparsed string (for plain text, SQL, or HTML templates).


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      API_ENDPOINT: "$File('./config/settings.json').apiEndpoint",
      CACHE_TTL: "$File('./config/settings.json').cacheTtl"
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Git metadata

`$GitInfo(property)` reads `commit`, `branch`, `username`, or `gitUrl` from Git (falling back to `STP_GIT_*`, then GitHub Actions, GitLab CI, or Bitbucket Pipelines environment variables). It fails if the value is missing or empty. Don't use `hasUncommitedChanges` to check for a clean tree, because the CLI rejects a `false` result.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging, $GitInfo } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      GIT_COMMIT: $GitInfo('commit'),
      GIT_BRANCH: $GitInfo('branch')
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## String composition

Both `$Format()` and `$CfFormat()` replace `{}` placeholders in order with the remaining arguments:

- **`$Format(...)`** resolves at config time and writes a static string into the template. Use it for config-time values like `$Stage()`.
- **`$CfFormat(...)`** emits CloudFormation `Fn::Sub` so you can combine runtime directives like [`$ResourceParam()`](/configuration/referenceable-parameters).


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(({ stage }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      APP_DOMAIN: 'https://api-' + stage + '.example.com',
      DB_NAME: 'myapp_' + stage
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Cross-stack references

Both directives take the full stack name (`{projectName}-{stage}`) and output name. The source stack must be deployed first with `export: true` on the output.

| Directive | Resolution | Cross-region? | Locking |
|---|---|---|---|
| `$StackOutput(stackName, outputName, region?)` | Config-time CLI lookup (bakes static value) | Yes (pass 3rd arg, e.g. `'us-east-1'`) | None |
| `$CfStackOutput(stackName, outputName)` | CloudFormation `Fn::ImportValue` | Same region only | AWS blocks deleting or changing the export while imported |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      SHARED_API_URL: "$StackOutput('shared-infra-production', 'ApiUrl')"
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Secrets and SSM parameters

Use runtime directives for sensitive values so plaintext never lands in the CloudFormation template:

- **`$Secret(secretName, jsonKey?)`**: verifies the AWS Secrets Manager secret exists, pins its current `VersionId`, and emits a `{{resolve:secretsmanager:...}}` reference. Pass `jsonKey` for a top-level key in a JSON secret (`$Secret('stripeConfig', 'apiKey')`). Manage secrets in the Console under **Configuration → Secrets** (**New secret**), or with [`stacktape secret set`](/cli/secret-set). Stacktape can auto-generate database passwords and prompts for other missing secrets in interactive terminals outside agent mode.
- **`$SsmParam(paramName)`**: emits an `ssm-secure` reference for `SecureString` parameters or `ssm` for other types, pinning the current version at deploy time. Manage parameters in the Console under **Configuration → Parameters** (**New parameter**).


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging, $Secret, $SsmParam } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      DB_PASSWORD: $Secret('dbPassword'),
      STRIPE_KEY: $Secret('stripeConfig', 'apiKey'),
      FEATURE_CONFIG: $SsmParam('/myapp/feature-config')
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Resource references

- **`$ResourceParam(resourceName, paramName)`**: reads a Stacktape resource's [referenceable parameter](/configuration/referenceable-parameters) when you want a custom variable name or need a value inside `$CfFormat()` or another property `connectTo` doesn't cover. In TypeScript, reference the parameter directly, for example `uploads.arn`. Unknown names fail validation with the list of valid parameters.
- **`$CfResourceParam(logicalName, attribute)`**: reads an attribute from a CloudFormation resource by its CloudFormation logical ID (emitting `Fn::GetAtt` or `Ref`). For the `Ref` value, pass the attribute name (such as `FunctionName` or `BucketName`) rather than `Ref`. Invalid names fail with the accepted list (except on `AWS::CloudFormation::CustomResource`, which accepts any name).


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    connectTo: [uploads],
    environment: {
      BUCKET_ARN: uploads.arn
    }
  });

  return {
    resources: {
      uploads,
      api
    }
  };
});
```


## Variables and self-reference

- **`$Var()`**: reads from the top-level `variables` object (`$Var().myDomain`). See [Variables and reuse](/configuration/variables-and-reuse).
- **`$This()`**: reads values defined elsewhere in the same raw config object. Both resolve at config time.

## FAQ

### What is the difference between $Format and $CfFormat?

`$Format()` resolves in the CLI and writes a static string into the template; `$CfFormat()` emits a CloudFormation `Fn::Sub` expression resolved during deployment. Use `$CfFormat()` only when combining runtime directives like `$ResourceParam()`, and `$Format()` for everything else.

### How do I manage different configurations for development and production?

In TypeScript, use `isProd` for production settings and `stage` for the stage name. In YAML, use `$IfProd()` for production settings or combine `$Stage()`, `$Format()`, per-stage `$File()` lookups, and stage-specific `$Secret()` names. See [Stages and environments](/configuration/stages-and-environments).

### How do CloudFormation-time directives behave during local development?

In [`stacktape dev`](/local-development/dev-mode-overview), `$Secret()` and `$SsmParam()` read directly from AWS, and `$ResourceParam()` reads from the deployed stack. With `--no-emulation`, a valid parameter that has no value yet gets a placeholder; unknown parameters or undeployed resources still fail.

### When should I use $File vs $CliArgs for external configuration?

Use `$File()` for version-controlled config files (JSON, YAML, `.env`, INI) with dot-path access. Use `$CliArgs()` for one-off flags passed from a terminal or CI job, always with a default value.
