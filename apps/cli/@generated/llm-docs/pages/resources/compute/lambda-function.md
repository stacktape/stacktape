# Lambda Function

A `LambdaFunction` deploys an AWS Lambda function triggered by HTTP requests, queues, schedules, streams, or file uploads. It scales from zero automatically and bills per request and GB-second of compute.

**Pricing:** AWS bills per request and per GB-second. `architecture: 'arm64'` is ~20% cheaper per GB-second than the default `x86_64`. `provisionedConcurrency` bills even while instances sit idle.

At steady traffic a container costs less. For a 100 ms request with 1,024 MB, a function and the smallest web service cost the same at about 11 million requests a month:


## When to use

Use a Lambda function for stateless, event-driven code that finishes within 30 minutes and does not need an always-on process:

- **HTTP APIs with variable traffic:** pair with an [HTTP API Gateway](/resources/networking/http-api-gateway) or enable a function URL for a single HTTPS endpoint.
- **Background event handlers:** react to [SQS](/resources/triggers/sqs-events), [SNS](/resources/triggers/sns-events), [S3](/resources/triggers/s3-events), [DynamoDB stream](/resources/triggers/dynamodb-streams), [Kinesis](/resources/triggers/kinesis-events), [EventBridge](/resources/triggers/event-bus-events), [CloudWatch log](/resources/triggers/cloudwatch-logs), [Kafka topic](/resources/triggers/kafka-topics), or [alarm](/resources/triggers/alarms-as-triggers) events.
- **Scheduled jobs:** run cron or fixed-rate cleanup, reporting, or polling with a [schedule trigger](/resources/triggers/schedule-triggers).
- **Pay-per-use workloads:** without provisioned concurrency, idle functions cost nothing for compute.

## When NOT to use

Three questions settle most cases:


Other needs that point away from a function:

| Need | Use instead |
|---|---|
| Tasks running longer than 30 minutes (or 14 minutes with Kafka triggers) | [Batch job](/resources/compute/batch-job) or [worker service](/resources/compute/worker-service) |
| Multi-step flows with waits, retries, or approvals | [Durable workflow](/resources/compute/durable-workflow) |
| Always-on HTTP servers or container-native frameworks | [Web service](/resources/compute/web-service) |
| VPC access plus heavy outbound internet traffic (to avoid NAT fees) | [Web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service) in public subnets |
| Persistent local state (beyond ephemeral `/tmp`) | [EFS](/resources/storage/efs-filesystem), [S3 bucket](/resources/storage/s3-bucket), or a database |
| Custom OS packages or background daemons | [Web service](/resources/compute/web-service) or [multi-container workload](/resources/compute/multi-container-workload) |

## Basic example

A Lambda function behind an [HTTP API Gateway](/resources/networking/http-api-gateway). Stacktape bundles the handler from `entryfilePath`, detects the runtime from the file extension, and sets up trigger permissions.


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
          httpApiGatewayName: apiGateway,
          method: 'GET',
          path: '/users/{id}'
        }
      }
    ],
    memory: 1024,
    timeout: 30
  });

  return {
    resources: {
      apiGateway,
      getUser
    }
  };
});
```


`memory` defaults to `1024` MB (CPU scales with memory; `1,769` MB = 1 vCPU). `timeout` defaults to `20` seconds and caps at `1800` seconds.

A minimal TypeScript handler:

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

A Hono API connected to a [DynamoDB table](/resources/databases/dynamodb) behind an [HTTP API Gateway](/resources/networking/http-api-gateway). `connectTo` grants IAM permissions and injects `STP_USERS_TABLE_NAME` and `STP_USERS_TABLE_ARN`.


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
          httpApiGatewayName: apiGateway,
          method: '*',
          path: '/{proxy+}'
        }
      }
    ],
    connectTo: [usersTable],
    memory: 512,
    timeout: 30
  });

  return {
    resources: {
      apiGateway,
      usersTable,
      api
    }
  };
});
```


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

Runs every hour via a [schedule trigger](/resources/triggers/schedule-triggers) (rate expressions or 6-field UTC AWS cron expressions) to delete expired sessions.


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

  return {
    resources: {
      sessionsTable,
      cleanup
    }
  };
});
```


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

Stacktape supports three Lambda packaging types: [`js-bundle`](/packaging/function/js-bundle), [`buildpack`](/packaging/function/buildpack), and [`custom-artifact`](/packaging/function/custom-artifact).

| Type | Best for |
|---|---|
| **`js-bundle`** (JS, TS) | Point to an entry file. Stacktape bundles, minifies, source-maps, extracts shared code into a layer, and skips unchanged packages. |
| **`buildpack`** (Python, Java, Go, Ruby, .NET, Rust) | Point to an entry file. Stacktape installs dependencies and compiles in Docker for the selected `runtime` and `architecture`. |
| **`custom-artifact`** | Upload a pre-built zip or directory from your own build pipeline. |

### JS bundle

Options such as `nodeVersion`, `outputModuleFormat`, `disableSourceMaps`, and `minify` sit beside `entryfilePath`. See [JS Bundle for Lambda](/packaging/function/js-bundle) for all options.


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

  return {
    resources: {
      api
    }
  };
});
```


Keep `nodeVersion` aligned with the function's `runtime`. Node.js 24+ defaults to `'esm'` (enables top-level `await`); earlier versions default to `'cjs'`.

### Buildpack

The function's `runtime` sets the build language version; language-specific options live under `python`, `java`, and `dotnet`. See [Buildpack for Lambda](/packaging/function/buildpack).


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

  return {
    resources: {
      processor
    }
  };
});
```


### Custom artifact

Point `packagePath` at a pre-built zip or directory (Stacktape zips directories and non-zip files before upload). Set `runtime` on the resource and `handler` (`filepath:functionName` inside the artifact). Pre-compile native dependencies for `arm64` yourself when using ARM.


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

  return {
    resources: {
      processor
    }
  };
});
```


## Triggers

Add event sources to `events`. Stacktape supports 14 trigger types and wires the required AWS permissions automatically.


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

For queue and stream triggers (`sqs`, `kinesis-stream`, `dynamo-db-stream`), a failed batch retries every record by default, including ones that already succeeded. Keep handlers idempotent, or enable `reportBatchItemFailures` and return `batchItemFailures` for partial failure handling.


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
          sqsQueueName: jobs,
          batchSize: 10,
          maxBatchWindowSeconds: 30
        }
      }
    ]
  });

  return {
    resources: {
      jobs,
      worker
    }
  };
});
```


`batchSize` defaults to `10` for SQS and `100` for Kinesis and DynamoDB Streams (max `10,000` for standard SQS and streams; keep `<= 10` and omit `maxBatchWindowSeconds` on SQS FIFO queues). When `batchSize` is above `10`, set `maxBatchWindowSeconds` to at least `1` (max `300`); Lambda invokes earlier once the batch fills or hits 6 MB.

## Function URLs

Enable `url.enabled: true` to give one function a direct HTTPS endpoint (`https://{id}.lambda-url.{region}.on.aws`) without an API Gateway.

| Option | Use when |
|---|---|
| **Function URL** | One function handles all routes (Hono/Express) or serves a single webhook/internal endpoint. |
| **[HTTP API Gateway](/resources/networking/http-api-gateway)** | You need route-level `method`/`path` matching or multiple functions behind one API. |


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

  return {
    resources: {
      webhook
    }
  };
});
```


- **`authMode`:** defaults to `'NONE'` (public). Set `'AWS_IAM'` to require signed IAM credentials.
- **`cors`:** `cors.enabled: true` allows `*` origins and methods by default. Configure CORS either here or in your handler, not both, to avoid duplicate headers on non-preflight requests.
- **Streaming:** set `url.responseStreamEnabled: true` with AWS's streaming handler API to stream bytes early and raise the [response limit](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) from 6 MB to 200 MB.

## Runtime resources

`runtime` is auto-detected from the source file extension for `js-bundle` (`nodejs24.x`) and `buildpack` (`python3.13` for Python). Set it explicitly to pin a version, for Rust (`provided.al2023`), or for `custom-artifact`.

| Language | Supported `runtime` values |
|---|---|
| Node.js | `nodejs18.x`, `nodejs20.x`, `nodejs22.x`, `nodejs24.x`, `nodejs26.x` |
| Python | `python3.8`, `python3.9`, `python3.10`, `python3.11`, `python3.12`, `python3.13`, `python3.14` |
| Ruby | `ruby3.3`, `ruby3.4`, `ruby4.0` |
| Java | `java8`, `java8.al2`, `java11`, `java17`, `java21`, `java25` |
| .NET | `dotnet6`, `dotnet7`, `dotnet8`, `dotnet10` |
| Custom / Rust / Go | `provided.al2`, `provided.al2023` |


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

  return {
    resources: {
      imageProcessor
    }
  };
});
```


> Picture: Limits of a Lambda function. Timeout: up to 30 minutes, 20 seconds by default. Memory: up to 10,240 MB, 1,024 MB by default, with one vCPU for every 1,769 MB. Files in /tmp: up to 10,240 MB, 512 MB by default.


- **`memory`:** `128` to `10,240` MB (default `1024` MB). CPU scales proportionally (`1,769` MB = 1 vCPU), so raising memory on CPU-bound code often lowers total cost.
- **`architecture`:** `'x86_64'` (default) or `'arm64'` (AWS Graviton, ~20% cheaper per GB-second). `js-bundle` and `buildpack` build for the chosen architecture automatically.
- **`storage`:** ephemeral `/tmp` size from `512` MB (default) to `10,240` MB. Files persist across warm invocations in the same environment, but Lambda can discard that environment at any time.
- **`timeout`:** default `20` seconds, max `1800` seconds (30 minutes), or `840` seconds with a Kafka trigger. AWS stops the invocation once it exceeds `timeout`.

## Concurrency

- **`reservedConcurrency`:** caps concurrent executions and reserves those slots exclusively for this function at no extra cost. Use it to protect databases or downstream APIs from traffic spikes.
- **`provisionedConcurrency`:** keeps pre-warmed instances ready to avoid cold starts. Bills continuously even when idle and adds ~2–5 minutes to deploy time, so reserve it for latency-sensitive user paths.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const checkout = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/checkout.ts' }),
    reservedConcurrency: 25,
    provisionedConcurrency: 3
  });

  return {
    resources: {
      checkout
    }
  };
});
```


Three instances stay warm, and never more than 25 run:


## Networking

Leave `joinDefaultVpc` off unless the function must reach VPC-only resources such as a [relational database](/resources/databases/relational-database) with `accessibilityMode: 'vpc'`, [Redis](/resources/databases/redis), or [EFS](/resources/storage/efs-filesystem).

With `joinDefaultVpc: true`, Stacktape creates VPC endpoints for S3 and DynamoDB, but external internet calls fail unless you configure `stackConfig.nat` (without it, `stacktape deploy` warns you).

| `stackConfig.nat` | Approx. cost | Failover |
|---|---|---|
| `ec2` | ~$7/month (1 Stacktape-managed instance) | None |
| `ha-ec2` | ~$7/month per AZ | Automatic (~1 min outage on instance loss) |
| `gateway` | ~$32/month per AZ + $0.045/GB | Managed AWS NAT Gateways |

See [VPC and networking](/configuration/connecting-resources#vpc-and-networking) for details. If a workload needs both VPC access and heavy internet egress, a [web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service) in public subnets avoids NAT costs.

### Connecting to resources

`connectTo` grants IAM permissions, opens security-group rules for databases and Redis, and injects `STP_[RESOURCE_NAME]_[PARAM]` environment variables (see [connecting resources](/configuration/connecting-resources)).

Use `environment` for explicit runtime values (strings, numbers, booleans). Store sensitive values on the **Secrets** page in the Console (**New secret**) or with [`stacktape secret set`](/cli/secret-set), then reference them with [`$Secret()`](/configuration/directives).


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

  return {
    resources: {
      database,
      api
    }
  };
});
```


For `database`, Stacktape injects `STP_DATABASE_CONNECTION_STRING`, `STP_DATABASE_HOST`, and `STP_DATABASE_PORT` alongside `LOG_LEVEL`.

For AWS services outside `connectTo` (such as Rekognition or Bedrock), add `iamRoleStatements`:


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

  return {
    resources: {
      analyzer
    }
  };
});
```


## Storage

- **Ephemeral `/tmp`:** local to one execution environment (`storage`: `512`–`10,240` MB). Other instances cannot see it.
- **Volume mounts (`volumeMounts`):** attach persistent storage using `efs` ([EFS filesystem](/resources/storage/efs-filesystem)) or `s3files` (an existing S3 Files access point ARN managed outside Stacktape). Both require `joinDefaultVpc: true` and a `mountPath` starting with `/mnt/`.

Skip EFS when an [S3 bucket](/resources/storage/s3-bucket) or database fits, because EFS adds VPC overhead and storage charges.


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
          efsFilesystemName: sharedFiles,
          rootDirectory: '/renders',
          mountPath: '/mnt/renders'
        }
      }
    ]
  });

  return {
    resources: {
      sharedFiles,
      renderer
    }
  };
});
```


`rootDirectory` scopes the mount to a subdirectory (default `'/'`).

## CDN

Set `cdn.enabled: true` to put CloudFront in front of the function. Stacktape creates a public function URL automatically if you omit `url.enabled`. The default cache TTL is zero, so return cache headers or set `cdn.cachingOptions.defaultTTL` to cache public responses. Skip CDN for writes or personalized responses. See [CDN](/resources/networking/cdn) for cache and domain options.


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

  return {
    resources: {
      catalog
    }
  };
});
```


## Deployments

Set `deployment.strategy` to control how CodeDeploy shifts traffic to a new version.

| Strategy family | Variants | Behavior |
|---|---|---|
| **Canary** | `Canary10Percent5Minutes`, `Canary10Percent10Minutes`, `Canary10Percent15Minutes`, `Canary10Percent30Minutes` | Send 10% of traffic to the new version, then 100% after the wait period. |
| **Linear** | `Linear10PercentEvery1Minute`, `Linear10PercentEvery2Minutes`, `Linear10PercentEvery3Minutes`, `Linear10PercentEvery10Minutes` | Shift 10% of traffic at regular intervals until 100%. |
| **AllAtOnce** | `AllAtOnce` | Switch all traffic immediately. |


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

  return {
    resources: {
      api
    }
  };
});
```


Optional `beforeAllowTrafficFunction` and `afterTrafficShiftFunction` run validation hooks; if `beforeAllowTrafficFunction` reports failure to CodeDeploy, the deploy rolls back. See [gradual deployments](/deployment-and-lifecycle/gradual-deployments).

## Destinations

`destinations` routes results of asynchronous invocations (`Event` invokes, or SNS, EventBridge, and S3 triggers) to an SQS queue, SNS topic, EventBridge bus, or another Lambda function via `onSuccess` or `onFailure` ARNs.

Destinations do not run on synchronous triggers (API Gateway, ALB). Kinesis and DynamoDB Streams have their own `onFailure` property; the SQS trigger does not expose `onFailure` on the event source.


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

  return {
    resources: {
      deadLetterQueue,
      processor
    }
  };
});
```


## Observability

Open the function in the Console to inspect and test it:

- **Logs** tab: search CloudWatch **History** or stream **Live tail** (also reachable from **Logs** in the sidebar).
- **Metrics** tab: check invocations, errors, and duration (also on **Metrics**).
- **Invoke** tab: send a test HTTP request or event directly and inspect the response, duration, billed time, memory used, and cold start time.


From the CLI, use [`stacktape logs`](/cli/logs) and [`stacktape metrics`](/cli/metrics).

`logging.retentionDays` defaults to `90`. Set `logging.disabled: true` to turn off CloudWatch logging, or use `logging.logForwarding` to send logs to HTTP endpoints, Datadog, or Highlight.io (see [log forwarding](/observability/log-forwarding)).

### Alarms

Lambda supports `lambda-error-rate` and `lambda-duration` alarms. Define them in config and deploy; firing alarms and history appear on the **Alarms** page in the Console. Legacy Console rules can be [exported into config](/observability/alarms#migrating-legacy-console-alarm-rules), and `disabledGlobalAlarms` excludes named legacy rules during migration.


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

  return {
    resources: {
      api
    }
  };
});
```


See [alarms](/observability/alarms) for evaluation periods and notification channels.

## Layers

Pass up to 5 Lambda layer ARNs in `layers` when you need a binary dependency too large for the deployment zip, a shared custom runtime, or a third-party layer. Most functions do not need layers because `js-bundle` and `buildpack` package dependencies automatically.

## FAQ

### Does a Stacktape Lambda function scale to zero?

Yes. Idle functions incur no Lambda compute charges unless you set `provisionedConcurrency`, which bills continuously for the warm instances.

### Should I use a function URL or an HTTP API Gateway?

Use `url.enabled: true` when one function handles all routes itself or serves a single webhook (`authMode` defaults to `'NONE'`; set `'AWS_IAM'` for IAM auth). Use an [HTTP API Gateway](/resources/networking/http-api-gateway) when you need route-level `method`/`path` matching or multiple functions behind one API.

### How do I connect a Lambda function to a database?

Add the database to `connectTo` so Stacktape grants access and injects connection variables. For VPC-only databases, also set `joinDefaultVpc: true` (and `stackConfig.nat` if the function calls external internet APIs).

### Why are records being processed more than once from my SQS or stream trigger?

When a batch fails on `sqs`, `kinesis-stream`, or `dynamo-db-stream`, AWS retries the whole batch by default, including records that succeeded. Enable `reportBatchItemFailures`, return `batchItemFailures`, and keep handlers idempotent.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `reservedConcurrency` | no | `number` | - |
| `runtime` | no | `string: "dotnet10" \| "dotnet6" \| "dotnet7" \| "dotnet8" \| "java11" \| "java17" \| "java21" \| "java25" \| "java8" \| "java8.al2" \| "nodejs18.x" \| "nodejs20.x" \| "nodejs22.x" \| "nodejs24.x" \| "nodejs26.x" \| "provided.al2" \| "provided.al2023" \| "python3.10" \| "python3.11" \| "python3.12" \| "python3.13" \| "python3.14" \| "python3.8" \| "python3.9" \| "ruby3.3" \| "ruby3.4" \| "ruby4.0"` | - |
| `storage` | no | `number` | `512` |
| `tags` | no | `Array<CloudformationTag>` | - |
| `timeout` | no | `number` | `10` |
| `tracing` | no | `TracingOptions \| boolean` | - |
| `url` | no | `LambdaUrlConfig` | - |
| `volumeMounts` | no | `Array<efs \| s3files>` | - |


## Referenceable parameters


## Referenceable Parameters: `function`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the function | `$ResourceParam("<<resource-name>>", "arn")` |
| `logGroupArn` | Arn of the log group aggregating logs from the function | `$ResourceParam("<<resource-name>>", "logGroupArn")` |
