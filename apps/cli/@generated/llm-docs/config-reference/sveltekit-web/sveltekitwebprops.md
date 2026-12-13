# SvelteKitWebProps API Reference

Resource type: `sveltekit-web`

## TypeScript definition

```typescript
import type { DirectoryUploadFilter, DomainConfiguration, EnvironmentVar, ReleaseCommand, SsrWebCdnConfig, SsrWebDevConfig, SsrWebServerLambdaConfig, StpIamRoleStatement } from 'stacktape';

type SvelteKitWebProps = {
  /** Directory of your SvelteKit app, the one with its `package.json` and Vite config. For monorepos, point to the SvelteKit workspace. */
  appDirectory?: string;
  /** Override the default `vite build` command. */
  buildCommand?: string;
  /** CDN cache controls for SSR routes and specific path patterns. */
  cdn?: SsrWebCdnConfig;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Attach custom domains with auto-managed DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Dev server config for `stacktape dev`. Defaults to `vite dev`. */
  dev?: SsrWebDevConfig;
  /** Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** Set custom headers (e.g., `Cache-Control`) for static files matching a pattern. */
  fileOptions?: Array<DirectoryUploadFilter>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Run a command once on each deploy, inside the VPC, before any workload gets the new code. */
  releaseCommand?: SvelteKitWebReleaseCommand;
  /** Customize the SSR Lambda function (memory, timeout, VPC, logging). */
  serverLambda?: SsrWebServerLambdaConfig;
  /** Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`. */
  useFirewall?: string;
};

/** Union choices used by the properties above. */
type SvelteKitWebReleaseCommand =
  | ReleaseCommand
  | "option-2";
```

## Property: `appDirectory`

- Required: no
- Type: `string`
- Default: `.`

Directory of your SvelteKit app, the one with its `package.json` and Vite config. For monorepos, point to the SvelteKit workspace.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      appDirectory: ./apps/storefront
      environment:
        - name: PUBLIC_API_URL
          value: https://api.example.com
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    appDirectory: './apps/storefront',
    environment: [{ name: 'PUBLIC_API_URL', value: 'https://api.example.com' }]
  });
  return { resources: { web } };
});
```

## Property: `buildCommand`

- Required: no
- Type: `string`

Override the default `vite build` command.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      buildCommand: pnpm run build
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    buildCommand: 'pnpm run build',
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { web } };
});
```

## Property: `cdn`

- Required: no
- Type: `SsrWebCdnConfig`

CDN cache controls for SSR routes and specific path patterns.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      cdn:
        disableInvalidationAfterDeploy: false
        defaultCachingOptions:
          minTTL: 0
          maxTTL: 86400
          defaultTTL: 3600
        pathCachingOverrides:
          - path: /api/*
            cachingOptions:
              cacheMethods:
                - GET
                - HEAD
                - OPTIONS
              minTTL: 0
              maxTTL: 0
              defaultTTL: 0
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    cdn: {
      disableInvalidationAfterDeploy: false,
      defaultCachingOptions: { minTTL: 0, maxTTL: 86400, defaultTTL: 3600 },
      pathCachingOverrides: [
        {
          path: '/api/*',
          cachingOptions: {
            cacheMethods: ['GET', 'HEAD', 'OPTIONS'],
            minTTL: 0,
            maxTTL: 0,
            defaultTTL: 0
          }
        }
      ]
    },
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { web } };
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

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Attach custom domains with auto-managed DNS records and TLS certificates.

**Prerequisite:** A Route 53 hosted zone for your domain must exist in your AWS account.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      customDomains:
        - domainName: app.example.com
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    customDomains: [{ domainName: 'app.example.com' }],
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { web } };
});
```

## Property: `dev`

- Required: no
- Type: `SsrWebDevConfig`

Dev server config for `stacktape dev`. Defaults to `vite dev`.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      dev:
        command: pnpm run dev
        workingDirectory: ./apps/storefront
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    dev: {
      command: 'pnpm run dev',
      workingDirectory: './apps/storefront'
    },
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { web } };
});
```

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values.

### Example 1 (yaml)

```yaml
resources:
  database:
    type: relational-database
    properties:
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
      credentials:
        masterUserPassword: $Secret('database', 'password')
  web:
    type: sveltekit-web
    properties:
      connectTo:
        - database
      environment:
        - name: DATABASE_URL
          value: $ResourceParam('database', 'connectionString')
        - name: STRIPE_SECRET_KEY
          value: $Secret('stripe', 'secretKey')
        - name: PUBLIC_APP_NAME
          value: My Storefront
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, SvelteKitWeb, defineConfig, $Secret, $ResourceParam } from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: {
      type: 'postgres',
      properties: { version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }
    },
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });
  const web = new SvelteKitWeb({
    connectTo: ['database'],
    environment: [
      { name: 'DATABASE_URL', value: $ResourceParam('database', 'connectionString') },
      { name: 'STRIPE_SECRET_KEY', value: $Secret('stripe', 'secretKey') },
      { name: 'PUBLIC_APP_NAME', value: 'My Storefront' }
    ]
  });
  return { resources: { database, web } };
});
```

## Property: `fileOptions`

- Required: no
- Type: `Array<DirectoryUploadFilter>`

Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.

### Example 1 (yaml)

```yaml
resources:
  web:
    type: sveltekit-web
    properties:
      fileOptions:
        - includePattern: '_app/immutable/**'
          headers:
            - key: Cache-Control
              value: 'public, max-age=31536000, immutable'
        - includePattern: '*.html'
          headers:
            - key: Cache-Control
              value: no-cache
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const web = new SvelteKitWeb({
    fileOptions: [
      {
        includePattern: '_app/immutable/**',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
      },
      {
        includePattern: '*.html',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }]
      }
    ],
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { web } };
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

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, inside the VPC, before any workload gets the new code.

Use it for database migrations. The site's server functions hold only bundled code, so Stacktape builds an image of
the whole project and runs the command in a one-off ECS task, with this resource's environment variables and its
access to the resources in `connectTo`. The command runs from the project root. The deploy waits for the task,
prints its logs, and stops if the command fails, so the running version keeps serving.

Set `runWhenChanged` to your migration folder. Without it, each change of the project builds the image and runs the
command. Building the image needs Docker on the machine that deploys.

The old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

## Property: `serverLambda`

- Required: no
- Type: `SsrWebServerLambdaConfig`

Customize the SSR Lambda function (memory, timeout, VPC, logging).

### Example 1 (yaml)

```yaml
resources:
  database:
    type: relational-database
    properties:
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
      credentials:
        masterUserPassword: $Secret('database', 'password')
  web:
    type: sveltekit-web
    properties:
      connectTo:
        - database
      serverLambda:
        memory: 2048
        timeout: 20
        joinDefaultVpc: true
        logging:
          retentionDays: 90
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, SvelteKitWeb, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: {
      type: 'postgres',
      properties: { version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }
    },
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });
  const web = new SvelteKitWeb({
    connectTo: ['database'],
    serverLambda: {
      memory: 2048,
      timeout: 20,
      joinDefaultVpc: true,
      logging: { retentionDays: 90 }
    }
  });
  return { resources: { database, web } };
});
```

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.

### Example 1 (yaml)

```yaml
resources:
  firewall:
    type: web-app-firewall
    properties:
      scope: cdn
  web:
    type: sveltekit-web
    properties:
      useFirewall: firewall
      environment:
        - name: NODE_ENV
          value: production
```

### Example 2 (typescript)

```typescript
import { WebAppFirewall, SvelteKitWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({ scope: 'cdn' });
  const web = new SvelteKitWeb({
    useFirewall: 'firewall',
    environment: [{ name: 'NODE_ENV', value: 'production' }]
  });
  return { resources: { firewall, web } };
});
```
