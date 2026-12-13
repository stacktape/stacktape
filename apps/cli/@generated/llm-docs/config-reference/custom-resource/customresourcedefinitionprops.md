# CustomResourceDefinitionProps API Reference

Resource type: `custom-resource`

## TypeScript definition

```typescript
import type { BuildpackLambdaPackaging, CustomArtifactLambdaPackaging, EnvironmentVar, JsBundleLambdaPackaging, StpIamRoleStatement } from 'stacktape';

type CustomResourceDefinitionProps = {
  /** How the Lambda function code is packaged and deployed. */
  packaging: CustomResourceDefinitionPackaging;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Environment variables injected into the Lambda function. Use `$ResourceParam()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU. */
  memory?: number;
  /** Lambda runtime. Auto-detected from file extension if not specified. */
  runtime?: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0";
  /** Lambda timeout in seconds, up to 1,800. Allow time to send the response to CloudFormation. */
  timeout?: number;
};

/** Union choices used by the properties above. */
type CustomResourceDefinitionPackaging =
  | JsBundleLambdaPackaging
  | BuildpackLambdaPackaging
  | CustomArtifactLambdaPackaging;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | buildpack | custom-artifact`

How the Lambda function code is packaged and deployed.

Choices:
- `js-bundle` (`JsBundleLambdaPackaging`) — Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.. Properties: `handlerFunction?: string`, `keepSourceMapsInPackage?: boolean`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `buildpack` (`BuildpackLambdaPackaging`) — Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.. Properties: `entryfilePath: string`, `handlerFunction?: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `python?: PythonBuildpackConfig`, `java?: JavaBuildpackConfig`, `dotnet?: DotnetBuildpackConfig`.
- `custom-artifact` (`CustomArtifactLambdaPackaging`) — Uses a pre-built artifact for Lambda deployment.. Properties: `packagePath: string`, `handler: string`.

### Example 1 (yaml)

```yaml
resources:
  stripeWebhookProvisioner:
    type: custom-resource-definition
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: provisioners/stripe-webhook.ts
      environment:
        - name: STRIPE_SECRET_KEY
          value: $Secret('stripe-key')
      timeout: 30
  webhookEndpoint:
    type: custom-resource-instance
    properties:
      definitionName: stripeWebhookProvisioner
      resourceProperties:
        url: https://api.example.com/stripe/webhook
        events:
          - checkout.session.completed
```

### Example 2 (typescript)

```typescript
import { CustomResourceDefinition, CustomResourceInstance, $Secret, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const stripeWebhookProvisioner = new CustomResourceDefinition({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: 'provisioners/stripe-webhook.ts' }
    },
    environment: [{ name: 'STRIPE_SECRET_KEY', value: $Secret('stripe-key') }],
    timeout: 30
  });

  const webhookEndpoint = new CustomResourceInstance({
    definitionName: 'stripeWebhookProvisioner',
    resourceProperties: {
      url: 'https://api.example.com/stripe/webhook',
      events: ['checkout.session.completed']
    }
  });

  return { resources: { stripeWebhookProvisioner, webhookEndpoint } };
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

Environment variables injected into the Lambda function. Use `$ResourceParam()` for dynamic values.

### Example 1 (yaml)

```yaml
resources:
  assetsBucket:
    type: bucket
  cdnProvisioner:
    type: custom-resource-definition
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: provisioners/fastly-purge.ts
      environment:
        - name: FASTLY_API_TOKEN
          value: $Secret('fastly-token')
        - name: ORIGIN_BUCKET
          value: $ResourceParam('assetsBucket', 'name')
      timeout: 45
  cdnConfig:
    type: custom-resource-instance
    properties:
      definitionName: cdnProvisioner
      resourceProperties:
        serviceId: abc123
```

### Example 2 (typescript)

```typescript
import {
  Bucket,
  CustomResourceDefinition,
  CustomResourceInstance,
  $Secret,
  $ResourceParam,
  defineConfig
} from 'stacktape';

export default defineConfig(() => {
  const assetsBucket = new Bucket({});

  const cdnProvisioner = new CustomResourceDefinition({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: 'provisioners/fastly-purge.ts' }
    },
    environment: [
      { name: 'FASTLY_API_TOKEN', value: $Secret('fastly-token') },
      { name: 'ORIGIN_BUCKET', value: $ResourceParam('assetsBucket', 'name') }
    ],
    timeout: 45
  });

  const cdnConfig = new CustomResourceInstance({
    definitionName: 'cdnProvisioner',
    resourceProperties: { serviceId: 'abc123' }
  });

  return { resources: { assetsBucket, cdnProvisioner, cdnConfig } };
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

## Property: `memory`

- Required: no
- Type: `number`

Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.

### Example 1 (yaml)

```yaml
resources:
  imageOptimizerProvisioner:
    type: custom-resource-definition
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: provisioners/optimize-images.ts
      timeout: 600
      memory: 2048
  bannerOptimization:
    type: custom-resource-instance
    properties:
      definitionName: imageOptimizerProvisioner
      resourceProperties:
        sourcePrefix: raw/banners/
        targetPrefix: optimized/banners/
        quality: 80
```

### Example 2 (typescript)

```typescript
import { CustomResourceDefinition, CustomResourceInstance, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const imageOptimizerProvisioner = new CustomResourceDefinition({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: 'provisioners/optimize-images.ts' }
    },
    timeout: 600,
    memory: 2048
  });

  const bannerOptimization = new CustomResourceInstance({
    definitionName: 'imageOptimizerProvisioner',
    resourceProperties: {
      sourcePrefix: 'raw/banners/',
      targetPrefix: 'optimized/banners/',
      quality: 80
    }
  });

  return { resources: { imageOptimizerProvisioner, bannerOptimization } };
});
```

## Property: `runtime`

- Required: no
- Type: `string: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0"`

Lambda runtime. Auto-detected from file extension if not specified.

### Example 1 (yaml)

```yaml
resources:
  datadogMonitorProvisioner:
    type: custom-resource-definition
    properties:
      packaging:
        type: buildpack
        properties:
          entryfilePath: provisioners/datadog_monitor.py
      runtime: python3.12
      environment:
        - name: DD_API_KEY
          value: $Secret('datadog-api-key')
        - name: DD_APP_KEY
          value: $Secret('datadog-app-key')
      timeout: 60
  apiLatencyMonitor:
    type: custom-resource-instance
    properties:
      definitionName: datadogMonitorProvisioner
      resourceProperties:
        name: API p99 latency
        query: avg(last_5m):p99:trace.http.request{service:api} > 2
        thresholdSeconds: 2
```

### Example 2 (typescript)

```typescript
import { CustomResourceDefinition, CustomResourceInstance, $Secret, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const datadogMonitorProvisioner = new CustomResourceDefinition({
    packaging: {
      type: 'buildpack',
      properties: { entryfilePath: 'provisioners/datadog_monitor.py' }
    },
    runtime: 'python3.12',
    environment: [
      { name: 'DD_API_KEY', value: $Secret('datadog-api-key') },
      { name: 'DD_APP_KEY', value: $Secret('datadog-app-key') }
    ],
    timeout: 60
  });

  const apiLatencyMonitor = new CustomResourceInstance({
    definitionName: 'datadogMonitorProvisioner',
    resourceProperties: {
      name: 'API p99 latency',
      query: 'avg(last_5m):p99:trace.http.request{service:api} > 2',
      thresholdSeconds: 2
    }
  });

  return { resources: { datadogMonitorProvisioner, apiLatencyMonitor } };
});
```

## Property: `timeout`

- Required: no
- Type: `number`
- Default: `3`

Lambda timeout in seconds, up to 1,800. Allow time to send the response to CloudFormation.

### Example 1 (yaml)

```yaml
resources:
  algoliaIndexProvisioner:
    type: custom-resource-definition
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: provisioners/algolia-index.ts
      environment:
        - name: ALGOLIA_APP_ID
          value: $Secret('algolia-app-id')
        - name: ALGOLIA_ADMIN_KEY
          value: $Secret('algolia-admin-key')
      timeout: 300
  productsIndex:
    type: custom-resource-instance
    properties:
      definitionName: algoliaIndexProvisioner
      resourceProperties:
        indexName: products
        searchableAttributes:
          - title
          - description
```

### Example 2 (typescript)

```typescript
import { CustomResourceDefinition, CustomResourceInstance, $Secret, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const algoliaIndexProvisioner = new CustomResourceDefinition({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: 'provisioners/algolia-index.ts' }
    },
    environment: [
      { name: 'ALGOLIA_APP_ID', value: $Secret('algolia-app-id') },
      { name: 'ALGOLIA_ADMIN_KEY', value: $Secret('algolia-admin-key') }
    ],
    timeout: 300
  });

  const productsIndex = new CustomResourceInstance({
    definitionName: 'algoliaIndexProvisioner',
    resourceProperties: {
      indexName: 'products',
      searchableAttributes: ['title', 'description']
    }
  });

  return { resources: { algoliaIndexProvisioner, productsIndex } };
});
```
