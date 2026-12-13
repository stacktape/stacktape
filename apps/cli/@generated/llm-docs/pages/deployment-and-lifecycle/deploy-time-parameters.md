# Deploy-Time Parameters

Deploy-time parameters let one Stacktape configuration deploy across stages, regions, and CI contexts. Built-in [directives](/configuration/directives) like `$Stage()`, `$CliArgs()`, and `$Secret()` resolve values during [`stacktape deploy`](/cli/deploy), and TypeScript configs can also read deploy context directly from the `defineConfig` callback.

## TypeScript programmatic config

The `defineConfig` callback receives `stage`, `region`, `command`, `awsProfile`, and `cliArgs`. It also receives `projectName` when configured and `user` when the command authenticates with the Console. You can also use directive strings in your config.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    memory: 2048,
    environment: {
      STAGE: '$Stage()',
      REGION: '$Region()',
      LOG_LEVEL: "$CliArgs('logLevel', 'debug')"
    }
  });

  return { resources: { api } };
});
```


Use directive strings whenever a value must resolve during CloudFormation stack creation, such as [secrets](/configuration/secrets) or [resource references](/configuration/referenceable-parameters).

## Directive syntax

Directives are string expressions of the form `$DirectiveName(param1, param2)`. Use them as standalone property values or combine them with `$Format()` / `$CfFormat()`. For parsed files and objects, chain property notation such as `$File('./config.json').database.host`.

### Resolution phases

Directives resolve in one of two phases:

**Config-time directives** resolve in the CLI before the CloudFormation template is generated, baking a concrete value (string, number, or object) into the template. Config-time directives are `$Stage`, `$Region`, `$CliArgs`, `$File`, `$FileRaw`, `$Format`, `$GitInfo`, `$AwsAccountId`, `$Profile`, `$StackOutput`, `$Var`, and `$This`.

**Runtime directives** (CloudFormation-time) emit CloudFormation expressions that AWS resolves when creating or updating the stack: intrinsic functions (`$CfFormat()` emits `Fn::Sub`, `$CfStackOutput()` emits `Fn::ImportValue`), dynamic references (`$Secret()` and `$SsmParam()` emit Secrets Manager and SSM references), and resource attribute lookups (`$ResourceParam()` and `$CfResourceParam()`). During local workflows such as [`stacktape dev`](/local-development/dev-mode-overview), these directives switch to local resolvers that read from the deployed stack or AWS directly.

See [Directives](/configuration/directives) for the full reference and [Variables and reuse](/configuration/variables-and-reuse) for config composition patterns.

## Deployment context directives

Four config-time directives expose deployment context:

| Directive | Returns | Source |
|---|---|---|
| `$Stage()` | Target stage name | `--stage` flag or saved default |
| `$Region()` | Target AWS region | `--region` flag, config, `AWS_DEFAULT_REGION`, default, or profile |
| `$AwsAccountId()` | Target AWS account ID | Active AWS account |
| `$Profile()` | AWS profile name | `--profile`, `AWS_PROFILE`, saved default, then `default` |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      STAGE: '$Stage()',
      REGION: '$Region()',
      ACCOUNT_ID: '$AwsAccountId()'
    }
  });

  return { resources: { api } };
});
```


Your application reads these from `process.env.STAGE`, `process.env.REGION`, and `process.env.ACCOUNT_ID`.

## Custom CLI arguments

`$CliArgs(argName, defaultValue?)` reads CLI flags and extra arguments passed to the Stacktape command. If the argument isn't passed, it returns `defaultValue` (or `undefined` if no default is given).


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

  return { resources: { api } };
});
```


Always supply a default for values your config requires so missing flags don't resolve to `undefined`. Prefer `$Stage()` and `$Region()` over `$CliArgs()` for stage and region.

## External configuration files

`$File(path)` loads and parses `.env`, JSON, YAML, or INI files at config time, relative to your working directory. Access parsed keys with dot notation, such as `$File('./config.json').database.host`.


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

  return { resources: { api } };
});
```


If the file isn't `.env`, JSON, YAML, or INI, `$File()` fails and points you to `$FileRaw()`.

**`$FileRaw(path)`** reads the file's raw contents as an unparsed string (useful for plain text, SQL, or HTML templates).

## Git metadata

`$GitInfo(property)` reads `commit`, `branch`, `username`, or `gitUrl` from Git. For each missing value, Stacktape checks `STP_GIT_*` environment variables, then GitHub Actions, GitLab CI, or Bitbucket Pipelines. The directive fails if the value is missing or empty.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      GIT_COMMIT: "$GitInfo('commit')",
      GIT_BRANCH: "$GitInfo('branch')"
    }
  });

  return { resources: { api } };
});
```


The CLI also recognizes `hasUncommitedChanges` but rejects a `false` result. Don't use it to test for a clean working tree.

## String composition

Combine values into one string with `$Format()` (config-time) or `$CfFormat()` (CloudFormation-time). Both replace `{}` placeholders in order with the remaining arguments.

### $Format

`$Format()` resolves during config parsing and bakes a static string into the CloudFormation template.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      APP_DOMAIN: "$Format('https://api-{}.example.com', '$Stage()')",
      DB_NAME: "$Format('myapp_{}', '$Stage()')"
    }
  });

  return { resources: { api } };
});
```


For example, `$Format('api-{}-endpoint', '$Stage()')` resolves to `api-production-endpoint` on the `production` stage.

### $CfFormat

`$CfFormat()` emits a CloudFormation `Fn::Sub` expression resolved during stack creation. Use it when one of the arguments is a runtime directive such as [`$ResourceParam()`](/configuration/referenceable-parameters); for config-time values, use `$Format()` to keep the template simpler. During local resolution (`stacktape dev`), `$CfFormat()` substitutes the `{}` placeholders directly.

## Cross-stack references

Both directives take the full stack name (`{projectName}-{stage}`) and output name. Deploy the source stack first and set `export: true` on the output.

### $StackOutput

`$StackOutput()` reads an exported stack output during CLI execution and bakes its current value into the template as a static string. Pass a third argument to read from a stack in another AWS region: `$StackOutput('shared-infra-production', 'VpcId', 'us-east-1')`.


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

  return { resources: { api } };
});
```


If the stack is missing, check its full name and region. If the output name doesn't exist, the CLI lists any exported outputs. If the output exists but isn't exported, the CLI asks you to export it.

### $CfStackOutput

`$CfStackOutput()` checks that the output exists and is exported, then emits a CloudFormation `Fn::ImportValue` reference. Because it uses CloudFormation's native import/export mechanism, AWS rules apply (for example, `Fn::ImportValue` works only within the same AWS region, and AWS blocks deleting or changing an export while another stack imports it). Use `$StackOutput()` when you need a cross-region reference or a static deploy-time snapshot.

## Secrets and SSM parameters

Use runtime directives for sensitive values so plaintext never appears in the CloudFormation template:

**`$Secret(secretName, jsonKey?)`** references an AWS Secrets Manager secret. During deployment, Stacktape verifies the secret exists, pins its current `VersionId`, and emits a Secrets Manager dynamic reference (`{{resolve:secretsmanager:...}}`). For JSON object secrets, pass a second argument for the top-level key (`$Secret('stripeConfig', 'apiKey')`). Stacktape can generate database passwords. For missing values that require input, it prompts in interactive terminals outside agent mode. In CI, create those secrets first with [`stacktape secret set`](/cli/secret-set). See [Secrets](/configuration/secrets).

**`$SsmParam(paramName)`** references an AWS Systems Manager Parameter Store parameter. It emits an `ssm-secure` dynamic reference for `SecureString` parameters and an `ssm` reference for other types, pinning the current parameter version at deploy time.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    environment: {
      DB_PASSWORD: "$Secret('dbPassword')",
      STRIPE_KEY: "$Secret('stripeConfig', 'apiKey')",
      FEATURE_CONFIG: "$SsmParam('/myapp/feature-config')"
    }
  });

  return { resources: { api } };
});
```


## Resource references

Two runtime directives read outputs and attributes from resources in the same stack.

### $ResourceParam

`$ResourceParam(resourceName, paramName)` returns a Stacktape resource's [referenceable parameter](/configuration/referenceable-parameters). An unknown resource fails validation. An unknown parameter produces a list of valid names for that resource. During local resolution (such as [`stacktape dev`](/local-development/dev-mode-overview)), it reads from the deployed stack.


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
      BUCKET_ARN: "$ResourceParam('uploads', 'arn')"
    }
  });

  return { resources: { uploads, api } };
});
```


Use `$ResourceParam()` when you want a custom environment variable name or need a value inside `$CfFormat()` or another resource property that `connectTo` doesn't cover. See [Referenceable parameters](/configuration/referenceable-parameters) for parameter names and availability.

### $CfResourceParam

`$CfResourceParam(logicalName, attribute)` reads an attribute from a CloudFormation resource by its CloudFormation logical ID (not its Stacktape resource name) and emits `Fn::GetAtt` or `Ref`. Use it with [raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources) or child resources when `$ResourceParam()` doesn't expose the attribute you need. To get the value CloudFormation's `Ref` returns, pass that attribute's name (such as `FunctionName` or `BucketName`) rather than `Ref`. Invalid attributes fail with the list of accepted names, except on `AWS::CloudFormation::CustomResource`, which accepts any attribute name.

## Variables and self-reference

**`$Var()`** returns the top-level `variables` object so you can read shared values as `$Var().myDomain`. See [Variables and reuse](/configuration/variables-and-reuse).

**`$This()`** returns the raw config object, letting you reference values defined elsewhere in the same config. Both resolve at config time.

## FAQ

### What is the difference between $Format and $CfFormat?

`$Format()` resolves in the CLI and writes a static string into the template. `$CfFormat()` emits a CloudFormation `Fn::Sub` expression resolved during deployment. Use `$CfFormat()` only when combining runtime directives like `$ResourceParam()`, and use `$Format()` for everything else.

### How do I manage different configurations for development and production?

In TypeScript, destructure `stage` in `defineConfig(({ stage }) => ...)` and branch directly. In YAML or directive strings, use `$Stage()` and `$Format()`, load per-stage files with `$File()`, and keep separate [secrets](/configuration/secrets) per stage. See [Stages and environments](/configuration/stages-and-environments).

### How do I pass secrets to my application at deploy time?

Use `$Secret('secretName')` (or `$Secret('secretName', 'jsonKey')` for a JSON object secret) in `environment`. Stacktape validates the secret, pins its version, and writes a Secrets Manager dynamic reference into the template so plaintext never appears there. Create secrets ahead of time for CI/CD with [`stacktape secret set`](/cli/secret-set).

### Can I reference outputs from a stack in a different AWS region?

Use `$StackOutput('my-stack-production', 'ApiUrl', 'us-east-1')`. Because `$StackOutput()` reads the output in the CLI at config time, cross-region lookups work. `$CfStackOutput()` emits CloudFormation's `Fn::ImportValue`, which AWS restricts to the same region. Either way, the source stack must export the output with `export: true`.

### How do CloudFormation-time directives behave during local development?

During local resolution in [`stacktape dev`](/local-development/dev-mode-overview), `$Secret()` reads from Secrets Manager and `$SsmParam()` reads from SSM Parameter Store. `$ResourceParam()` looks up the deployed value. If a valid parameter has no value yet on a deployed resource, `--no-emulation` allows a placeholder. An unknown parameter or an undeployed resource still fails that lookup.

### When should I use $File vs $CliArgs for external configuration?

Use `$File()` for structured, version-controlled config files (JSON, YAML, `.env`, INI) with dot-path access like `$File('./config.json').database.host`. Use `$CliArgs()` for one-off CLI overrides passed from a terminal or CI job, and always include a default value so missing arguments don't resolve to `undefined`.
