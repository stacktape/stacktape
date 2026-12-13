# DeploymentScriptProps API Reference

Resource type: `deployment-script`

## TypeScript definition

```typescript
import type { BuildpackLambdaPackaging, CustomArtifactLambdaPackaging, EnvironmentVar, JsBundleLambdaPackaging, StpIamRoleStatement } from 'stacktape';

type DeploymentScriptProps = {
  /** How the script code is packaged. Use `js-bundle` for auto-bundling. */
  packaging: DeploymentScriptPackaging;
  /** Run on resource creation or update (`after:deploy`) or during stack deletion (`before:delete`). */
  trigger: "after:deploy" | "before:delete";
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access. */
  joinDefaultVpc?: boolean;
  /** Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU. */
  memory?: number;
  /** Structured data passed to the handler function as the event payload. Not for secrets — use `environment`. */
  parameters?: unknown;
  /** Lambda runtime. Auto-detected from file extension if not specified. */
  runtime?: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0";
  /** Ephemeral `/tmp` storage in MB (512–10,240). */
  storage?: number;
  /** Script timeout in seconds. During deployment or deletion, keep it below 900 seconds so Stacktape's service Lambda has time to report the result to CloudFormation. */
  timeout?: number;
};

/** Union choices used by the properties above. */
type DeploymentScriptPackaging =
  | JsBundleLambdaPackaging
  | BuildpackLambdaPackaging
  | CustomArtifactLambdaPackaging;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | buildpack | custom-artifact`

How the script code is packaged. Use `js-bundle` for auto-bundling.

Choices:
- `js-bundle` (`JsBundleLambdaPackaging`) — Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.. Properties: `handlerFunction?: string`, `keepSourceMapsInPackage?: boolean`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `buildpack` (`BuildpackLambdaPackaging`) — Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.. Properties: `entryfilePath: string`, `handlerFunction?: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `python?: PythonBuildpackConfig`, `java?: JavaBuildpackConfig`, `dotnet?: DotnetBuildpackConfig`.
- `custom-artifact` (`CustomArtifactLambdaPackaging`) — Uses a pre-built artifact for Lambda deployment.. Properties: `packagePath: string`, `handler: string`.

### Example 1 (yaml)

```yaml
resources:
  seedData:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/seed.ts
      timeout: 120
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const seedData = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
    timeout: 120
  });

  return { resources: { seedData } };
});
```

## Property: `trigger`

- Required: yes
- Type: `string: "after:deploy" | "before:delete"`

Run on resource creation or update (`after:deploy`) or during stack deletion (`before:delete`).

An unhandled error fails the CloudFormation operation. A failed update rolls back only if rollback is enabled.
A failed cleanup can leave the stack in `DELETE_FAILED` after unrelated resources have been deleted.

### Example 1 (yaml)

```yaml
resources:
  cleanup:
    type: deployment-script
    properties:
      trigger: before:delete
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/cleanup.ts
      timeout: 300
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const cleanup = new DeploymentScript({
    trigger: 'before:delete',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/cleanup.ts' }),
    timeout: 300
  });

  return { resources: { cleanup } };
});
```

## Property: `connectTo`

- Required: no
- Type: `Array<string>`

Give this resource access to other resources in your stack.

List the names of resources this workload needs to communicate with. Stacktape automatically:

**Grants IAM permissions** (e.g., S3 read/write, SQS send/receive)
**Opens network access** (security group rules for databases, Redis)
**Injects environment variables** with connection details: `STP_[RESOURCE_NAME]_[PARAM]`

Example: `connectTo: ["myDatabase", "myBucket"]` gives this workload full access to both
resources and injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_BUCKET_NAME`, etc.

 What each resource type provides:

**`Bucket`** — read/write/delete objects → `NAME`, `ARN`

**`DynamoDbTable`** — CRUD + scan/query → `NAME`, `ARN`, `STREAM_ARN`

**`RelationalDatabase`** — network access + connection details → `CONNECTION_STRING`, `HOST`, `PORT`.
Aurora also gets `READER_CONNECTION_STRING`, `READER_HOST`.

**`MongoDbAtlasCluster`** — temporary credential-less access → `CONNECTION_STRING`

**`Redis`** — network access → `HOST`, `READER_HOST`, `PORT`

**`Function`** — invoke permission → `ARN`

**`BatchJob`** — submit/list/terminate → `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`

**`EventBus`** — publish events → `ARN`

**`UserAuthPool`** — full control → `ID`, `CLIENT_ID`, `ARN`

**`SqsQueue`** — send/receive/delete → `ARN`, `NAME`, `URL`

**`SnsTopic`** — publish/subscribe → `ARN`, `NAME`

**`UpstashRedis`** → `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`

**`PrivateService`** → `ADDRESS`

**`EmailSender`** — scoped SES sending permission → `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
      connectTo:
        - mainDb
        - uploads
  mainDb:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('db-password')
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
  uploads:
    type: bucket
    properties: {}
```

### Example 2 (typescript)

```typescript
import { WebService, RelationalDatabase, Bucket, RdsEnginePostgres, $Secret, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } })
  });
  const uploads = new Bucket({});
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    connectTo: [mainDb, uploads]
  });

  return { resources: { api, mainDb, uploads } };
});
```

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values.

### Example 1 (yaml)

```yaml
resources:
  seedData:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/seed.ts
      environment:
        - name: STAGE
          value: $Stage()
        - name: ADMIN_API_KEY
          value: $Secret('admin-api-key')
      timeout: 120
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, $Stage, $Secret, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const seedData = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
    environment: [
      { name: 'STAGE', value: $Stage() },
      { name: 'ADMIN_API_KEY', value: $Secret('admin-api-key') }
    ],
    timeout: 120
  });

  return { resources: { seedData } };
});
```

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

### Example 1 (yaml)

```yaml
resources:
  processor:
    type: batch-job
    properties:
      container:
        packaging:
          type: js-bundle
          properties:
            entryfilePath: src/job.ts
      resources:
        cpu: 1
        memory: 2048
      iamRoleStatements:
        - Effect: Allow
          Action:
            - textract:AnalyzeDocument
          Resource:
            - '*'
```

### Example 2 (typescript)

```typescript
import { BatchJob, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const processor = new BatchJob({
    container: { packaging: new JsBundleImagePackaging({ entryfilePath: 'src/job.ts' }) },
    resources: { cpu: 1, memory: 2048 },
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['textract:AnalyzeDocument'],
        Resource: ['*']
      }
    ]
  });

  return { resources: { processor } };
});
```

## Property: `joinDefaultVpc`

- Required: no
- Type: `boolean`

Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.

### Example 1 (yaml)

```yaml
resources:
  runMigrations:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/migrate.ts
      connectTo:
        - mainDatabase
      joinDefaultVpc: true
      timeout: 120
  mainDatabase:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('db-password')
      engine:
        type: postgres
        properties:
          primaryInstance:
            instanceSize: db.t4g.micro
          version: '16'
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, RelationalDatabase, RdsEnginePostgres, $Secret, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({
      primaryInstance: { instanceSize: 'db.t4g.micro' },
      version: '16'
    })
  });

  const runMigrations = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
    connectTo: ['mainDatabase'],
    joinDefaultVpc: true,
    timeout: 120
  });

  return { resources: { mainDatabase, runMigrations } };
});
```

## Property: `memory`

- Required: no
- Type: `number`

Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.

### Example 1 (yaml)

```yaml
resources:
  runMigrations:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/migrate.ts
      memory: 1024
      timeout: 120
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const runMigrations = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
    memory: 1024,
    timeout: 120
  });

  return { resources: { runMigrations } };
});
```

## Property: `parameters`

- Required: no
- Type: `unknown`

Structured data passed to the handler function as the event payload. Not for secrets — use `environment`.

### Example 1 (yaml)

```yaml
resources:
  seedData:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/seed.ts
      parameters:
        seedCount: 100
        truncateFirst: true
        adminEmail: admin@example.com
      timeout: 120
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const seedData = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
    parameters: {
      seedCount: 100,
      truncateFirst: true,
      adminEmail: 'admin@example.com'
    },
    timeout: 120
  });

  return { resources: { seedData } };
});
```

## Property: `runtime`

- Required: no
- Type: `string: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0"`

Lambda runtime. Auto-detected from file extension if not specified.

### Example 1 (yaml)

```yaml
resources:
  runMigrations:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/migrate.ts
      runtime: nodejs22.x
      timeout: 120
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const runMigrations = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
    runtime: 'nodejs22.x',
    timeout: 120
  });

  return { resources: { runMigrations } };
});
```

## Property: `storage`

- Required: no
- Type: `number`
- Default: `512`

Ephemeral `/tmp` storage in MB (512–10,240).

### Example 1 (yaml)

```yaml
resources:
  exportData:
    type: deployment-script
    properties:
      trigger: before:delete
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/export.ts
      storage: 2048
      timeout: 600
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const exportData = new DeploymentScript({
    trigger: 'before:delete',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/export.ts' }),
    storage: 2048,
    timeout: 600
  });

  return { resources: { exportData } };
});
```

## Property: `timeout`

- Required: no
- Type: `number`
- Default: `3`

Script timeout in seconds. During deployment or deletion, keep it below 900 seconds so Stacktape's service Lambda has time to report the result to CloudFormation.

### Example 1 (yaml)

```yaml
resources:
  longSeed:
    type: deployment-script
    properties:
      trigger: after:deploy
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./scripts/seed.ts
      timeout: 600
      memory: 1024
```

### Example 2 (typescript)

```typescript
import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const longSeed = new DeploymentScript({
    trigger: 'after:deploy',
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
    timeout: 600,
    memory: 1024
  });

  return { resources: { longSeed } };
});
```
