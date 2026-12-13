# Lambda Function

A Stacktape `LambdaFunction` deploys an AWS Lambda function that runs in response to events such as HTTP requests, queues, schedules, and file uploads. It scales from zero automatically and bills per invocation and GB-second of compute.

**Pricing:** AWS bills per request and per GB-second. Setting `architecture: 'arm64'` is ~20% cheaper per GB-second than the default `x86_64`. `provisionedConcurrency` bills even while instances sit idle.

## When to use

Use a Lambda function for stateless, event-driven code that finishes within 30 minutes and does not need a continuously running process:

- **HTTP APIs with variable traffic:** pair with an [HTTP API Gateway](/resources/networking/http-api-gateway) or enable a function URL for a single-function HTTPS endpoint.
- **Background event handlers:** react to [SQS](/resources/triggers/sqs-events), [SNS](/resources/triggers/sns-events), [S3](/resources/triggers/s3-events), [DynamoDB stream](/resources/triggers/dynamodb-streams), [Kinesis](/resources/triggers/kinesis-events), [EventBridge](/resources/triggers/event-bus-events), [CloudWatch log](/resources/triggers/cloudwatch-logs), [Kafka topic](/resources/triggers/kafka-topics), or [alarm](/resources/triggers/alarms-as-triggers) events.
- **Scheduled tasks:** run cron or fixed-rate cleanup, reporting, or polling with a [schedule trigger](/resources/triggers/schedule-triggers).
- **Pay-per-use workloads:** without provisioned concurrency, idle functions incur no Lambda compute charges.

## When NOT to use

- **Long-running tasks:** the maximum `timeout` is `1800` seconds (30 minutes). Stacktape rejects timeouts over `840` seconds (14 minutes) for Kafka triggers. For longer work, use a [batch job](/resources/compute/batch-job) or [worker service](/resources/compute/worker-service), or split the work into steps in a [durable workflow](/resources/compute/durable-workflow).
- **Multi-step work with waits or approvals:** use a [durable workflow](/resources/compute/durable-workflow). Completed steps are not repeated after a failure, and a run can wait for days without billing compute. Start runs from a function with `connectTo`.
- **Always-on HTTP servers:** use a [web service](/resources/compute/web-service) when you need a continuously running container or a container-native web framework.
- **VPC access with heavy internet egress:** `joinDefaultVpc: true` removes direct internet access (S3 and DynamoDB stay reachable through VPC endpoints). Setting `stackConfig.nat` adds internet access through NAT; for heavy outbound traffic, a [web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service) in public subnets avoids NAT entirely.
- **Persistent local state:** `/tmp` is temporary and local to one execution environment. Use [EFS](/resources/storage/efs-filesystem), an [S3 bucket](/resources/storage/s3-bucket), or a database for persistent data.
- **Custom OS or daemon requirements:** Stacktape Lambda packaging builds a zip from source (`js-bundle`, `buildpack`) or uploads your own zip (`custom-artifact`). If you need custom system packages or background daemons, use a [container workload](/resources/compute/multi-container-workload) or [web service](/resources/compute/web-service).

## Basic example

A Lambda function with an [HTTP API Gateway](/resources/networking/http-api-gateway) trigger. Stacktape builds the function from `entryfilePath`, detects the runtime from the file extension, and auto-configures the trigger permissions.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const getUser = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/get-user.ts'
    }),
    events: [
      {
        type: 'http-api-gateway',
        properties: {
          httpApiGatewayName: 'apiGateway',
          method: 'GET',
          path: '/users/{id}'
        }
      }
    ],
    memory: 1024,
    timeout: 30
  });

  return { resources: { apiGateway, getUser } };
});
```


`entryfilePath` points to the handler source file relative to the config file. `memory: 1024` (also the Stacktape default) allocates 1,024 MB and proportional CPU (1,769 MB = 1 vCPU). `timeout: 30` stops the invocation after 30 seconds; the default is `20` and the maximum is `1800`.

A minimal TypeScript handler for this route:

```ts
export async function handler(event: { pathParameters?: { id?: string } }) {
  return {
    statusCode: 200,
    body: JSON.stringify({ id: event.pathParameters?.id })
  };
}
```

## Examples

### HTTP API with DynamoDB

A complete Stacktape config for a Hono API connected to a [DynamoDB table](/resources/databases/dynamodb) through an [HTTP API Gateway](/resources/networking/http-api-gateway). The `connectTo` property grants IAM permissions and injects the `STP_USERS_TABLE_NAME` and `STP_USERS_TABLE_ARN` environment variables automatically.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  DynamoDbTable,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const usersTable = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'userId', type: 'string' } }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    events: [
      {
        type: 'http-api-gateway',
        properties: {
          httpApiGatewayName: 'apiGateway',
          method: '*',
          path: '/{proxy+}'
        }
      }
    ],
    connectTo: [usersTable],
    memory: 512,
    timeout: 30
  });

  return { resources: { apiGateway, usersTable, api } };
});
```


A Hono handler using the injected environment variables for read and write operations:

```ts
import { Hono } from 'hono';
import { handle } from 'hono/aws-lambda';
import { DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';

const app = new Hono();
const client = new DynamoDBClient({});
const tableName = process.env.STP_USERS_TABLE_NAME!;

app.get('/users/:id', async (c) => {
  const result = await client.send(new GetItemCommand({
    TableName: tableName,
    Key: { userId: { S: c.req.param('id') } }
  }));
  return c.json(result.Item ?? {});
});

app.post('/users', async (c) => {
  const body = await c.req.json();
  await client.send(new PutItemCommand({
    TableName: tableName,
    Item: {
      userId: { S: body.id },
      name: { S: body.name },
      email: { S: body.email }
    }
  }));
  return c.json({ success: true }, 201);
});

export const handler = handle(app);
```

### Scheduled cleanup task

A Lambda function that runs every hour to delete expired records. The [schedule trigger](/resources/triggers/schedule-triggers) accepts rate expressions and AWS cron expressions (6-field, UTC).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const sessionsTable = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'sessionId', type: 'string' } }
  });

  const cleanup = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/cleanup.ts'
    }),
    events: [
      {
        type: 'schedule',
        properties: { scheduleRate: 'rate(1 hour)' }
      }
    ],
    connectTo: [sessionsTable],
    timeout: 120
  });

  return { resources: { sessionsTable, cleanup } };
});
```


The cleanup handler scans for expired sessions and deletes them:

```ts
import { DynamoDBClient, ScanCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb';

const client = new DynamoDBClient({});
const tableName = process.env.STP_SESSIONS_TABLE_NAME!;

export async function handler() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const { Items } = await client.send(new ScanCommand({
    TableName: tableName,
    FilterExpression: 'expiresAt < :cutoff',
    ExpressionAttributeValues: { ':cutoff': { N: String(cutoff) } }
  }));

  for (const item of Items ?? []) {
    await client.send(new DeleteItemCommand({
      TableName: tableName,
      Key: { sessionId: item.sessionId }
    }));
  }

  return { deleted: Items?.length ?? 0 };
}
```

## Packaging

Stacktape supports three Lambda packaging types: [`js-bundle`](/packaging/function/js-bundle), [`buildpack`](/packaging/function/buildpack) and [`custom-artifact`](/packaging/function/custom-artifact).

| Type | Best for |
|---|---|
| **`js-bundle`** (JavaScript, TypeScript) | Point to a source file. Stacktape bundles, minifies and source-maps the code, moves code shared between functions into a shared layer, and uploads the package. |
| **`buildpack`** (Python, Java, Go, Ruby, .NET, Rust) | Point to a source file. Stacktape installs dependencies and compiles the code in Docker on the Lambda build image of the function's `runtime`. |
| **`custom-artifact`** | Provide a pre-built zip. Use when your CI already produces a deployment package or when you need a build step Stacktape does not support. |

`js-bundle` and `buildpack` are the better defaults: they detect the runtime from the file extension, build for the selected architecture and skip unchanged packages. Use [custom artifact](/packaging/function/custom-artifact) only when you own the build outside Stacktape.

### JS bundle

`JsBundleLambdaPackaging` options such as `nodeVersion`, `outputModuleFormat`, `disableSourceMaps` and `minify` are direct properties next to `entryfilePath`. See [JS Bundle for Lambda](/packaging/function/js-bundle) for all options.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts',
      nodeVersion: 22,
      outputModuleFormat: 'esm'
    })
  });

  return { resources: { api } };
});
```


`nodeVersion` selects the Node.js major version for the build; keep it aligned with the function's `runtime`. `outputModuleFormat` switches between `'cjs'` (CommonJS) and `'esm'` (ES Modules, enables top-level `await`). Node.js 24 and later use ESM output automatically; earlier versions default to CommonJS. Some npm packages do not support ESM.

### Buildpack

`BuildpackLambdaPackaging` builds Python, Java, Go, Ruby, .NET and Rust functions. The function's `runtime` selects the language version. Language options are grouped under `python`, `java` and `dotnet`. See [Buildpack for Lambda](/packaging/function/buildpack) for all options.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    runtime: 'python3.13',
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/process.py',
      python: { packageManagerFile: './pyproject.toml' }
    })
  });

  return { resources: { processor } };
});
```


### Custom artifact

The `CustomArtifactLambdaPackaging` class takes a `packagePath` pointing to a pre-built deployment package. If the path points to a directory or a non-zip file, Stacktape zips it before upload. With `custom-artifact`, there is no source file for runtime auto-detection, so you must set `runtime` on the resource and `handler` in the packaging. Use the path inside the artifact when specifying the [handler](/packaging/function/custom-artifact#handler). If you use `architecture: 'arm64'`, pre-compile any native dependencies for that architecture yourself.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './dist/processor.zip',
      handler: 'index.js:handler'
    }),
    runtime: 'nodejs22.x'
  });

  return { resources: { processor } };
});
```


`handler` follows the format `filepath:functionName` and tells Lambda which exported function to invoke.

## Triggers

A Lambda function receives work through its `events` array. Stacktape supports 14 trigger types and configures the required AWS permissions for each.

| Trigger type | Event discriminator | Docs |
|---|---|---|
| HTTP API Gateway | `http-api-gateway` | [HTTP triggers](/resources/triggers/http-triggers) |
| WebSocket API Gateway | `websocket-api-gateway` | [WebSocket API Gateway](/resources/networking/websocket-api-gateway) |
| Application Load Balancer | `application-load-balancer` | [HTTP triggers](/resources/triggers/http-triggers) |
| AppSync API | `appsync-api` | [AppSync API](/resources/networking/appsync-api) |
| Schedule | `schedule` | [Schedule triggers](/resources/triggers/schedule-triggers) |
| S3 | `s3` | [S3 events](/resources/triggers/s3-events) |
| SQS | `sqs` | [SQS events](/resources/triggers/sqs-events) |
| SNS | `sns` | [SNS events](/resources/triggers/sns-events) |
| DynamoDB stream | `dynamo-db-stream` | [DynamoDB streams](/resources/triggers/dynamodb-streams) |
| Kinesis stream | `kinesis-stream` | [Kinesis events](/resources/triggers/kinesis-events) |
| EventBridge | `event-bus` | [EventBridge events](/resources/triggers/event-bus-events) |
| CloudWatch log | `cloudwatch-log` | [CloudWatch logs](/resources/triggers/cloudwatch-logs) |
| CloudWatch alarm | `cloudwatch-alarm` | [Alarms as triggers](/resources/triggers/alarms-as-triggers) |
| Kafka topic | `kafka-topic` | [Kafka topics](/resources/triggers/kafka-topics) |

For queue and stream triggers (`sqs`, `kinesis-stream`, `dynamo-db-stream`), `batchSize` and `maxBatchWindowSeconds` control how many records the function receives per invocation. Keep handlers idempotent. By default, failed batches retry records that already succeeded. Enable `reportBatchItemFailures` and return `batchItemFailures` for partial failure handling; see [SQS](/resources/triggers/sqs-events), [Kinesis](/resources/triggers/kinesis-events) and [DynamoDB streams](/resources/triggers/dynamodb-streams).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const jobs = new SqsQueue({});

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/worker.ts' }),
    events: [
      {
        type: 'sqs',
        properties: {
          sqsQueueName: 'jobs',
          batchSize: 10,
          maxBatchWindowSeconds: 30
        }
      }
    ]
  });

  return { resources: { jobs, worker } };
});
```


`batchSize` defaults to `10` for SQS and `100` for Kinesis and DynamoDB Streams. The [maximum batch size](https://docs.aws.amazon.com/lambda/latest/api/API_CreateEventSourceMapping.html) is `10,000` for standard SQS queues and both stream types. When you set `batchSize` above `10`, set `maxBatchWindowSeconds` to at least `1` (maximum `300`). Lambda invokes the function earlier if the batch fills or reaches 6 MB. For SQS FIFO queues, keep `batchSize` at or below `10` and omit the batching window.

A schedule trigger runs the function on a cron expression or fixed rate. `scheduleRate` accepts rate expressions like `rate(5 minutes)` and cron expressions like `cron(0 18 ? * MON-FRI *)` (6-field AWS cron, UTC). See [schedule triggers](/resources/triggers/schedule-triggers) for full syntax.

## Function URLs

A Lambda function URL gives one function its own HTTPS endpoint (`https://{id}.lambda-url.{region}.on.aws`) without requiring an API Gateway resource. Use function URLs for single-function endpoints, webhooks, or internal tools where the routing configuration of a full gateway is unnecessary.

**When to use a function URL:** the function handles all paths itself (e.g., a Hono or Express app behind `handle()`), or you have exactly one function serving a narrow purpose like a webhook receiver.

**When to use an [HTTP API Gateway](/resources/networking/http-api-gateway) instead:** you need route-level `method`/`path` matching or a shared API surface across multiple functions.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const webhook = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/webhook.ts' }),
    url: {
      enabled: true,
      authMode: 'NONE',
      cors: {
        enabled: true,
        allowedOrigins: ['https://app.example.com'],
        allowedMethods: ['POST']
      }
    }
  });

  return { resources: { webhook } };
});
```


`authMode` defaults to `'NONE'` (public: anyone can invoke the URL). Set `authMode: 'AWS_IAM'` to require signed IAM credentials with invoke permission. `cors.enabled: true` allows `*` for origins and methods by default; set `allowedOrigins` and `allowedMethods` to narrow them. Configure CORS in one place. For [non-preflight requests](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html), Lambda can return duplicate headers if your handler also sets them.

Set `url.responseStreamEnabled: true` and use the AWS streaming handler API to send the first bytes before the response is complete. The [response size limit](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) rises from 6 MB to 200 MB.

## Runtime resources

`runtime`, `architecture`, `memory`, `timeout`, and `storage` control the execution environment of each invocation.

`runtime` is auto-detected from the source file extension when using `js-bundle` or `buildpack` packaging (defaulting to `nodejs24.x` for JS/TS and `python3.13` for Python). Supported runtime identifiers are `nodejs18.x`, `nodejs20.x`, `nodejs22.x`, `nodejs24.x`, `nodejs26.x`, `python3.8`, `python3.9`, `python3.10`, `python3.11`, `python3.12`, `python3.13`, `python3.14`, `ruby3.3`, `ruby3.4`, `ruby4.0`, `java8`, `java8.al2`, `java11`, `java17`, `java21`, `java25`, `dotnet6`, `dotnet7`, `dotnet8`, `dotnet10`, `provided.al2`, and `provided.al2023`. With `buildpack`, `runtime` also selects the language version used during the build. Set `runtime` explicitly when you need a specific version, for Rust (`provided.al2023`), or with `custom-artifact` packaging where there is no source file to inspect.

`memory` defaults to `1024` MB and accepts `128` to `10,240` MB. CPU scales proportionally with memory (`1,769` MB = 1 vCPU, `3,538` MB = 2 vCPUs). For CPU-bound functions, raising memory often lowers total cost because shorter runtime offsets the higher per-millisecond rate.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const imageProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/image-processor.ts' }),
    runtime: 'nodejs22.x',
    architecture: 'arm64',
    memory: 2048,
    timeout: 120,
    storage: 2048
  });

  return { resources: { imageProcessor } };
});
```


`architecture` is `'x86_64'` by default. `'arm64'` (AWS Graviton) is ~20% cheaper per GB-second and often works without code changes. When using `js-bundle` or `buildpack`, Stacktape builds for the selected architecture automatically; with a custom artifact, you must pre-compile for the target.

`storage` sets the size of `/tmp` in each Lambda execution environment, from `512` MB (default) to `10,240` MB. Files can survive subsequent invocations in the same environment, but Lambda can discard that environment at any time.


> **Warning:** AWS stops an invocation when it exceeds `timeout`. The Stacktape default is `20` seconds and the maximum is `1800` seconds (30 minutes), or `840` seconds with a Kafka trigger. For longer work, use a [batch job](/resources/compute/batch-job), a [worker service](/resources/compute/worker-service), or split the work into steps in a [durable workflow](/resources/compute/durable-workflow).


## Concurrency

- **`reservedConcurrency`:** caps this function's concurrent executions and reserves those slots exclusively for it so other functions in the account cannot use them. No extra cost. Use it to protect a database, downstream API, or queue consumer from unbounded parallelism.
- **`provisionedConcurrency`:** keeps the configured number of instances pre-warmed to avoid cold starts. Bills for those instances even when idle and adds ~2–5 minutes to deploy time. Use it on latency-sensitive user paths and skip it on background jobs or cron tasks.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const checkout = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/checkout.ts' }),
    reservedConcurrency: 25,
    provisionedConcurrency: 3
  });

  return { resources: { checkout } };
});
```


In this example, `checkout` cannot scale past 25 concurrent executions and keeps 3 instances warm at all times.

## Networking

A Lambda function does not need VPC attachment by default. Set `joinDefaultVpc: true` only when the function must reach VPC-only resources such as a [relational database](/resources/databases/relational-database) with `accessibilityMode: 'vpc'`, a [Redis cache](/resources/databases/redis), or an [EFS filesystem](/resources/storage/efs-filesystem).

With `joinDefaultVpc` enabled, Stacktape creates VPC endpoints for S3 and DynamoDB. Without NAT, calls to external APIs such as payment providers and SaaS webhooks will fail.

To give VPC functions internet access, set `stackConfig.nat`. Once it is set, every function with `joinDefaultVpc` is placed in the private subnets and reaches the internet through the NAT. Three kinds are available: `ec2` (one small Stacktape-managed instance, about $7 per month, no failover), `ha-ec2` (one instance per availability zone with automatic failover, about $7 per month per zone) and `gateway` (managed NAT Gateways, about $32 per month per zone plus $0.045 per GB). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking) for how to choose. Without it, `stacktape deploy` prints a warning for every VPC function that has no internet access. If you need VPC access and push a lot of traffic to the internet, a [web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service) in the public subnets avoids NAT costs.

### Connecting to resources

The `connectTo` property grants IAM permissions, opens network access (security group rules for databases and Redis), and injects environment variables with connection details using the `STP_[RESOURCE_NAME]_[PARAM]` pattern. See [connecting resources](/configuration/connecting-resources) for the full list of injected variables per resource type.

Use the `environment` property for explicit runtime variables such as `LOG_LEVEL` or feature flags. Values can be strings, numbers, or booleans. For secrets, use [`$Secret()`](/configuration/directives) directives rather than hard-coded values. Variables from `connectTo` are added automatically alongside any `environment` entries.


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
export default defineConfig(() => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    connectTo: [database],
    joinDefaultVpc: true,
    environment: { LOG_LEVEL: 'info' },
    memory: 1024,
    timeout: 30
  });

  return { resources: { database, api } };
});
```


For the relational database named `database`, Stacktape injects `STP_DATABASE_CONNECTION_STRING`, `STP_DATABASE_HOST`, and `STP_DATABASE_PORT` alongside explicit `environment` entries such as `LOG_LEVEL`.

Use `iamRoleStatements` for AWS services not covered by `connectTo` (e.g., Rekognition, Bedrock, Textract):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const analyzer = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/analyzer.ts' }),
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['rekognition:DetectLabels', 'rekognition:DetectText'],
        Resource: ['*']
      }
    ]
  });

  return { resources: { analyzer } };
});
```


## Storage

A Lambda function has two storage paths: ephemeral `/tmp` and persistent volume mounts via the `volumeMounts` property.

**Ephemeral `/tmp`** is local to each execution environment (`storage` defaults to `512` MB and supports up to `10,240` MB). You can cache files across [warm invocations](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html), but other instances cannot see them.

**Volume mounts** attach persistent file systems through the `volumeMounts` property. Stacktape supports two volume mount types: `efs` (EFS filesystem) and `s3files` (S3 Files access point). EFS mounts are the common path for persistent, shared file storage across Lambda invocations. The `s3files` mount type accepts an existing S3 Files access point ARN; this is an advanced path for teams that already manage S3 Files access points outside Stacktape. Both volume mount types require `joinDefaultVpc: true`, and the `mountPath` must start with `/mnt/`.

Use [EFS](/resources/storage/efs-filesystem) when files must persist across invocations, be shared across multiple functions, or exceed the `/tmp` size limit. Skip EFS when an [S3 bucket](/resources/storage/s3-bucket) or database fits better, because EFS adds VPC attachment overhead and storage cost.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  EfsFilesystem,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const sharedFiles = new EfsFilesystem({});

  const renderer = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/renderer.ts' }),
    joinDefaultVpc: true,
    storage: 2048,
    volumeMounts: [
      {
        type: 'efs',
        properties: {
          efsFilesystemName: 'sharedFiles',
          rootDirectory: '/renders',
          mountPath: '/mnt/renders'
        }
      }
    ]
  });

  return { resources: { sharedFiles, renderer } };
});
```


`efsFilesystemName` references an EFS resource in the same config. `rootDirectory` restricts the mount to a subdirectory (default `'/'`). `mountPath` is where the volume appears inside the function and must start with `/mnt/`.

## CDN

Set `cdn.enabled: true` to put CloudFront in front of your function. Stacktape creates a function URL even if you omit `url.enabled`. The URL is public by default. The default cache policy has a TTL of zero, so return cache headers or set `cdn.cachingOptions.defaultTTL` to cache repeatable public responses and reduce invocations. Skip CDN for personalized responses, writes, or endpoints where every request must run your handler. CloudFront adds distribution propagation time on first deploy and can serve stale data if cache rules are too broad.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const catalog = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/catalog.ts' }),
    url: { enabled: true },
    cdn: {
      enabled: true
    }
  });

  return { resources: { catalog } };
});
```


`cdn.enabled: true` places CloudFront in front of the Lambda function with default caching behavior. The `cdn` property uses the shared CDN configuration; see [CDN](/resources/networking/cdn) for cache and routing options.

## Deployments

Set `deployment.strategy` to control how CodeDeploy moves traffic to a new function version. Use a canary or linear rollout to limit how many requests reach a new version at first. `AllAtOnce` switches all traffic immediately.

| Strategy family | Variants | Behavior |
|---|---|---|
| **Canary** | `Canary10Percent5Minutes`, `Canary10Percent10Minutes`, `Canary10Percent15Minutes`, `Canary10Percent30Minutes` | Send 10% of traffic to the new version, then all traffic after the wait period. |
| **Linear** | `Linear10PercentEvery1Minute`, `Linear10PercentEvery2Minutes`, `Linear10PercentEvery3Minutes`, `Linear10PercentEvery10Minutes` | Shift 10% of traffic at regular intervals until 100%. |
| **AllAtOnce** | `AllAtOnce` | Instant switch, no gradual rollout. |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return { resources: { api } };
});
```


`Canary10Percent5Minutes` sends 10% of traffic to the new version and waits 5 minutes before shifting the remaining 90%. Optional `beforeAllowTrafficFunction` and `afterTrafficShiftFunction` run Lambda-based validation hooks before and after the traffic shift. `beforeAllowTrafficFunction` must signal success or failure to CodeDeploy; if it fails, the deployment rolls back.

For the full deployment lifecycle, see [gradual deployments](/deployment-and-lifecycle/gradual-deployments).

## Destinations

`destinations` routes the result of an asynchronous invocation (`aws lambda invoke --invocation-type Event`, or SNS, EventBridge, or S3 triggers) to an SQS queue, SNS topic, EventBridge bus, or another Lambda function. Use `onSuccess` to chain successful results and `onFailure` to send the invocation record, including error details, to a dead-letter queue or alerting system.

Destinations have no effect on synchronous triggers such as API Gateway or Application Load Balancer, which return the response directly to the caller. Kinesis and DynamoDB stream integrations have their own `onFailure` property for failed batches; the SQS trigger does not expose `onFailure` on the event source.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const deadLetterQueue = new SqsQueue({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/processor.ts' }),
    destinations: {
      onFailure: "$ResourceParam('deadLetterQueue', 'arn')"
    }
  });

  return { resources: { deadLetterQueue, processor } };
});
```


`onSuccess` and `onFailure` each accept an ARN string. Use [`$ResourceParam()`](/configuration/directives) to reference a resource defined in the same config.

## Observability

Lambda function logs from `stdout` and `stderr` are sent to CloudWatch Logs automatically. View logs with [`stacktape logs`](/cli/logs) or in the Stacktape Console.

`logging.retentionDays` defaults to `90`. Lower it for high-volume functions when old logs are not needed, or raise it for audit-heavy paths. `logging.disabled: true` disables CloudWatch logging entirely.

Lambda functions also support log forwarding to external services (HTTP endpoints, Datadog, Highlight.io) through the `logging.logForwarding` property. See [log forwarding](/observability/log-forwarding) for configuration details.

### Alarms

Lambda function alarms support `lambda-error-rate` and `lambda-duration` triggers. Define alarms in the function config and deploy to apply changes. Existing legacy Console rules can be [exported into config](/observability/alarms#migrating-legacy-console-alarm-rules); `disabledGlobalAlarms` excludes named legacy rules during migration.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    logging: {
      retentionDays: 30
    },
    alarms: [
      {
        trigger: {
          type: 'lambda-error-rate',
          properties: { thresholdPercent: 5 }
        }
      },
      {
        trigger: {
          type: 'lambda-duration',
          properties: { thresholdMilliseconds: 5000 }
        }
      }
    ]
  });

  return { resources: { api } };
});
```


`thresholdPercent: 5` fires the error-rate alarm when more than 5% of invocations fail. `thresholdMilliseconds: 5000` fires the duration alarm when execution time exceeds 5 seconds. Alarm evaluation settings (period, evaluated periods, breached periods) and `notificationChannels` are configurable on each alarm. See [alarms](/observability/alarms) for notification target types and setup.

## Layers

Lambda layers are zip archives with additional code or data that get mounted into the function at runtime. Set `layers` to an array of Lambda layer ARNs to attach shared libraries, custom runtimes, or large datasets that multiple functions need without duplicating them in each deployment package. Stacktape supports up to 5 layer ARNs per function.

Most teams do not need layers. `js-bundle` and `buildpack` handle dependencies automatically. Use layers when you need a binary dependency too large for the zip package, a shared custom runtime, or a public layer maintained by a third party.

## FAQ

### Does a Stacktape Lambda function scale to zero?

Yes. A Lambda function only runs when invoked, so idle functions do not consume compute. The exception is `provisionedConcurrency`: those instances stay warm and bill even when idle. Most teams start without provisioned concurrency and add it only for latency-sensitive paths.

### Should I use a function URL or an HTTP API Gateway?

Use `url.enabled: true` when one function handles all routing itself (such as a Hono or Express app behind `handle()`, or a webhook receiver). Use an [HTTP API Gateway](/resources/networking/http-api-gateway) when you need route-level `method`/`path` matching or multiple functions behind one API. A function URL defaults to `authMode: 'NONE'` (public); set `authMode: 'AWS_IAM'` to require IAM credentials.

### How do I connect a Lambda function to a database?

Add the database to `connectTo`. Stacktape grants the permissions and network access the resource needs and injects its connection parameters. For VPC-only databases, also set `joinDefaultVpc: true`. Set `stackConfig.nat` if the function also needs outbound internet access. See [connecting resources](/configuration/connecting-resources).

### When should I use a Lambda function instead of a web service?

Use a Lambda function for short-lived, event-driven work that finishes within 30 minutes and does not need a persistent process. Use a [web service](/resources/compute/web-service) for always-on containers, workloads that need both VPC access and heavy internet egress without NAT costs, or tasks needing more than 10,240 MB of memory. Lambda scales to zero and bills per invocation; a web service bills continuously per running task.

### How much memory should I allocate, and how do I lower cost?

Memory defaults to `1024` MB (range `128`–`10,240` MB) and scales CPU proportionally (`1,769` MB = 1 vCPU). Start with the smallest memory that meets your latency target, then test raising it for CPU-bound work, where faster execution often lowers total cost. Setting `architecture: 'arm64'` (AWS Graviton) cuts compute cost by ~20% per GB-second and usually works without code changes.

### Why are records being processed more than once from my SQS or stream trigger?

For queue and stream triggers (`sqs`, `kinesis-stream`, `dynamo-db-stream`), a failed batch is retried in full by default, including records that already succeeded. Enable `reportBatchItemFailures` and return `batchItemFailures` for partial failure handling; see [SQS](/resources/triggers/sqs-events), [Kinesis](/resources/triggers/kinesis-events), and [DynamoDB streams](/resources/triggers/dynamodb-streams). Keep handlers idempotent so reprocessing is safe. `batchSize` defaults to `10` for SQS and `100` for Kinesis and DynamoDB Streams.

## API Reference


### Definition: `LambdaFunctionProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/function` with definition name `LambdaFunctionProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| buildpack \| custom-artifact` | - |
| `alarms` | no | `Array<LambdaAlarm>` | - |
| `architecture` | no | `string: "arm64" \| "x86_64"` | `x86_64` |
| `cdn` | no | `CdnConfiguration` | - |
| `connectTo` | no | `Array<string>` | - |
| `deployment` | no | `LambdaDeploymentConfig` | - |
| `destinations` | no | `LambdaFunctionDestinations` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `events` | no | `Array<application-load-balancer \| kafka-topic \| sns \| sqs \| kinesis-stream \| dynamo-db-stream \| s3 \| schedule \| cloudwatch-alarm \| cloudwatch-log \| http-api-gateway \| appsync-api \| websocket-api-gateway \| event-bus>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `joinDefaultVpc` | no | `boolean` | `false` |
| `layers` | no | `Array<string>` | - |
| `logging` | no | `LambdaFunctionLogging` | - |
| `memory` | no | `number` | - |
| `provisionedConcurrency` | no | `number` | - |
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `reservedConcurrency` | no | `number` | - |
| `runtime` | no | `string: "dotnet10" \| "dotnet6" \| "dotnet7" \| "dotnet8" \| "java11" \| "java17" \| "java21" \| "java25" \| "java8" \| "java8.al2" \| "nodejs18.x" \| "nodejs20.x" \| "nodejs22.x" \| "nodejs24.x" \| "nodejs26.x" \| "provided.al2" \| "provided.al2023" \| "python3.10" \| "python3.11" \| "python3.12" \| "python3.13" \| "python3.14" \| "python3.8" \| "python3.9" \| "ruby3.3" \| "ruby3.4" \| "ruby4.0"` | - |
| `storage` | no | `number` | `512` |
| `tags` | no | `Array<CloudformationTag>` | - |
| `timeout` | no | `number` | `10` |
| `tracing` | no | `TracingOptions \| option-2` | - |
| `url` | no | `LambdaUrlConfig` | - |
| `volumeMounts` | no | `Array<efs \| s3files>` | - |


## Referenceable parameters


## Referenceable Parameters: `function`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the function | `$ResourceParam("<<resource-name>>", "arn")` |
| `logGroupArn` | Arn of the log group aggregating logs from the function | `$ResourceParam("<<resource-name>>", "logGroupArn")` |
