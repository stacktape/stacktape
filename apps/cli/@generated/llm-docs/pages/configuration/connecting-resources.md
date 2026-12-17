# Connecting Resources

Add a target to a workload's `connectTo` list to give it access. Depending on the target, Stacktape adds IAM permissions, injects connection details as `STP_*` environment variables, or opens network access.

## When to use

Use `connectTo` whenever one resource needs to call or read another at runtime: a [Lambda function](/resources/compute/lambda-function) querying a database, a [web service](/resources/compute/web-service) publishing to an SQS queue, or a [script](/configuration/hooks-and-scripts) running maintenance against a deployed bucket.

## When NOT to use

Skip `connectTo` when you need narrower permissions than its defaults. For example, `connectTo` grants read, write, list, and delete access to a [bucket](/resources/storage/s3-bucket). If a workload only needs `s3:GetObject`, leave the bucket out of `connectTo`, grant `s3:GetObject` with `iamRoleStatements`, and pass the bucket name with [`uploads.name`](/configuration/referenceable-parameters). `connectTo` permissions are all-or-nothing per target.

## Basic example


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  Bucket,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const myDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const uploads = new Bucket({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [myDatabase, uploads]
  });

  return {
    resources: {
      myDatabase,
      uploads,
      api
    }
  };
});
```


`connectTo: [myDatabase, uploads]` injects `STP_MY_DATABASE_*` and `STP_UPLOADS_*` environment variables and grants S3 IAM permissions for `uploads`. For a VPC-only database, also set `joinDefaultVpc: true` on the function.

## Complete Lambda and DynamoDB API example

Here `connectTo: [usersTable]` grants DynamoDB read/write access and injects `STP_USERS_TABLE_NAME` for AWS SDK calls:


Example (TypeScript):

```typescript
import {
  defineConfig,
  DynamoDbTable,
  HttpApiGateway,
  LambdaFunction,
  JsBundleLambdaPackaging,
  HttpApiIntegration
} from 'stacktape';
export default defineConfig(() => {
  const usersTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'userId', type: 'string' }
    }
  });

  const apiGateway = new HttpApiGateway({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [usersTable],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: apiGateway,
        method: '*',
        path: '/{proxy+}'
      }),
      new HttpApiIntegration({
        httpApiGatewayName: apiGateway,
        method: '*',
        path: '/'
      })
    ]
  });

  return {
    resources: {
      usersTable,
      apiGateway,
      api
    }
  };
});
```


## What connectTo does


Depending on the target resource type, `connectTo` performs up to three actions:

1. **Grants IAM permissions:** Adds policy statements to the consumer's execution role for AWS API targets (S3, DynamoDB, SQS, SNS, Lambda, Durable Workflows, AgentCore, Kafka, and others).
2. **Opens security group access:** For [relational databases](/resources/databases/relational-database), [Redis caches](/resources/databases/redis), and [OpenSearch domains](/resources/databases/opensearch) with `accessibilityMode: scoping-workloads-in-vpc`, Stacktape admits the connecting workload's security group. [Kafka clusters](/resources/messaging/kafka-cluster) also use `connectTo` for network access.
3. **Injects environment variables:** Injects every referenceable parameter the target exposes as `STP_[RESOURCE_NAME]_[PARAM]` (except on [Edge Lambda functions](/resources/compute/edge-function), because AWS Lambda@Edge does not support environment variables). On workloads, explicit entries in `environment` override an injected variable of the same name. Scripts apply `connectTo` values last if the names collide.

## Environment variable naming

Stacktape converts the resource name and parameter name to `UPPER_SNAKE_CASE` with the `STP_` prefix:

```
STP_[RESOURCE_NAME]_[PARAMETER_NAME]
```

`myDatabase` + `connectionString` becomes `STP_MY_DATABASE_CONNECTION_STRING`. `uploads` + `name` becomes `STP_UPLOADS_NAME`. CamelCase splits at word boundaries (`jobQueue` → `JOB_QUEUE`, `usersTable` → `USERS_TABLE`).

## Injected variables

`connectTo` injects every referenceable parameter the target resource exposes for your configuration. The tables below list the most common variables for each target type (using illustrative resource names). See [Referenceable parameters](/configuration/referenceable-parameters) for the full list per resource type.

### Relational database

Assuming a resource named `myDatabase`:

| Parameter | Example env var | Description |
|---|---|---|
| `connectionString` | `STP_MY_DATABASE_CONNECTION_STRING` | Full connection string |
| `jdbcConnectionString` | `STP_MY_DATABASE_JDBC_CONNECTION_STRING` | JDBC connection string |
| `host` | `STP_MY_DATABASE_HOST` | Database hostname |
| `port` | `STP_MY_DATABASE_PORT` | Database port |
| `dbName` | `STP_MY_DATABASE_DB_NAME` | Database name (when configured) |
| `readerConnectionString` | `STP_MY_DATABASE_READER_CONNECTION_STRING` | Reader endpoint connection string (Aurora only) |
| `readerHost` | `STP_MY_DATABASE_READER_HOST` | Reader endpoint hostname (Aurora only) |

Use [`$Secret()`](/configuration/secrets) for `masterUserPassword` so database credentials stay out of Git. Aurora clusters expose `hosts`, `readerPort`, and `readerJdbcConnectionString`. RDS instances with read replicas expose `readReplicaHosts`, `readReplicaConnectionStrings`, and `readReplicaJdbcConnectionStrings`.

### Aurora DSQL

Assuming a resource named `database`:

| Parameter | Example env var | Description |
|---|---|---|
| `endpoint` | `STP_DATABASE_ENDPOINT` | Public TLS endpoint |
| `port` | `STP_DATABASE_PORT` | PostgreSQL port (`5432`) |
| `databaseName` | `STP_DATABASE_DATABASE_NAME` | Default database (`postgres`) |
| `username` | `STP_DATABASE_USERNAME` | Built-in role (`admin`) |
| `region` | `STP_DATABASE_REGION` | Region used to sign an IAM token |
| `id` | `STP_DATABASE_ID` | Cluster ID |
| `arn` | `STP_DATABASE_ARN` | Cluster ARN |

DSQL does not expose a static password or connection string. Generate a short-lived IAM token for each new connection and keep TLS enabled. `connectTo` grants `dsql:DbConnectAdmin` on the connected cluster; see [Aurora DSQL](/resources/databases/dsql) for the explicit least-privilege path.

### Lambda to Postgres example

Use `connectTo` on the Lambda function to inject database connection variables. For a database resource named `mainDatabase`, the Lambda reads `process.env.STP_MAIN_DATABASE_CONNECTION_STRING`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase,
      api
    }
  };
});
```


For databases that restrict access to VPC-only modes, the consuming Lambda function may need VPC placement. See the [Lambda function](/resources/compute/lambda-function) and [relational database](/resources/databases/relational-database) pages for VPC and accessibility mode configuration.

### Bucket

Assuming a resource named `uploads`:

| Parameter | Example env var | Description |
|---|---|---|
| `name` | `STP_UPLOADS_NAME` | Bucket name |
| `arn` | `STP_UPLOADS_ARN` | Bucket ARN |

A bucket with a CDN exposes `cdnDomain` and, when there are no custom domains, `cdnUrl`. See [referenceable parameters](/configuration/referenceable-parameters).

### Hosting bucket

A [hosting bucket](/resources/frontend/static-hosting) exposes the same S3 `name` and `arn` variables as a regular bucket, using the hosting resource's name in the variable prefix. `connectTo` automatically grants access to the underlying S3 bucket; you do not need to know or reference its nested resource name.

### EFS filesystem

Assuming a resource named `sharedFiles`:

| Parameter | Example env var | Description |
|---|---|---|
| `id` | `STP_SHARED_FILES_ID` | EFS filesystem ID |
| `arn` | `STP_SHARED_FILES_ARN` | EFS filesystem ARN |

`connectTo` deliberately does not mount the filesystem. A mount needs a local path and root-directory decision that Stacktape cannot safely infer. Configure the workload's EFS `volumeMounts` when it needs filesystem access; use `connectTo` alone when code only needs the ID or ARN.

### DynamoDB table

Assuming a resource named `usersTable`:

| Parameter | Example env var | Description |
|---|---|---|
| `name` | `STP_USERS_TABLE_NAME` | Table name |
| `arn` | `STP_USERS_TABLE_ARN` | Table ARN |
| `streamArn` | `STP_USERS_TABLE_STREAM_ARN` | DynamoDB Streams ARN |
| `endpoint` | `STP_USERS_TABLE_ENDPOINT` | Dev mode only: address of the local DynamoDB Local |

In [dev mode](/getting-started/develop-and-redeploy), local tables run in DynamoDB Local. A workload, local script or frontend connected to them also gets `AWS_ENDPOINT_URL_DYNAMODB`, which the AWS SDK reads, so `new DynamoDBClient({})` reaches the local tables without code changes. A workload connected to both a local and a deployed table does not get it, because one endpoint cannot serve both; pass `STP_<TABLE>_ENDPOINT` as the `endpoint` of the client for the local table instead.

### SQS queue

Assuming a resource named `jobQueue`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_JOB_QUEUE_ARN` | Queue ARN |
| `name` | `STP_JOB_QUEUE_NAME` | Queue name |
| `url` | `STP_JOB_QUEUE_URL` | Queue URL (used for sending/receiving) |

### SNS topic

Assuming a resource named `notifications`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_NOTIFICATIONS_ARN` | Topic ARN |
| `name` | `STP_NOTIFICATIONS_NAME` | Topic name |

### Redis cache

Assuming a resource named `cache`:

| Parameter | Example env var | Description |
|---|---|---|
| `host` | `STP_CACHE_HOST` | Primary host endpoint (the configuration endpoint of a sharded cluster) |
| `port` | `STP_CACHE_PORT` | Port number |
| `connectionString` | `STP_CACHE_CONNECTION_STRING` | Full URL with the `default` user's password |
| `readerHost` | `STP_CACHE_READER_HOST` | Reader endpoint (clusters without sharding) |
| `readerPort` | `STP_CACHE_READER_PORT` | Reader port (clusters without sharding) |
| `readerConnectionString` | `STP_CACHE_READER_CONNECTION_STRING` | Full URL of the reader endpoint (clusters without sharding) |

The deployed cluster uses TLS, so its connection string starts with `rediss://`. In [dev mode](/local-development/dev-mode-overview) the local Redis has no TLS, and the connection string starts with `redis://`. Code that connects with `STP_CACHE_CONNECTION_STRING` therefore works in both, while code that builds its own URL from the host and port has to switch TLS itself. The local Redis has no reader endpoint.

### Event bus

Assuming a resource named `events`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_EVENTS_ARN` | Event bus ARN |

The `archiveArn` parameter is also exposed when archiving is configured; see [referenceable parameters](/configuration/referenceable-parameters).

### User auth pool

Assuming a resource named `auth`:

| Parameter | Example env var | Description |
|---|---|---|
| `id` | `STP_AUTH_ID` | Cognito User Pool ID |
| `clientId` | `STP_AUTH_CLIENT_ID` | App client ID |
| `arn` | `STP_AUTH_ARN` | User Pool ARN |

### Lambda function

Assuming a resource named `myFunction`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_MY_FUNCTION_ARN` | Function ARN |

### Batch job

Assuming a resource named `myJob`:

| Parameter | Example env var | Description |
|---|---|---|
| `jobDefinitionArn` | `STP_MY_JOB_JOB_DEFINITION_ARN` | Batch job definition ARN |
| `stateMachineArn` | `STP_MY_JOB_STATE_MACHINE_ARN` | Step Functions state machine ARN (wraps the batch job) |

### Durable workflow

Assuming a resource named `onboarding`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_ONBOARDING_ARN` | ARN of the workflow's `stp-live` alias. `start()` from `@stacktape/workflows` reads it |
| `functionName` | `STP_ONBOARDING_FUNCTION_NAME` | Lambda function name |
| `logGroupArn` | `STP_ONBOARDING_LOG_GROUP_ARN` | Log group ARN |

### MongoDB Atlas cluster

Assuming a resource named `mongo`:

| Parameter | Example env var | Description |
|---|---|---|
| `connectionString` | `STP_MONGO_CONNECTION_STRING` | MongoDB connection string |

### Upstash Redis

Assuming a resource named `redis`:

| Parameter | Example env var | Description |
|---|---|---|
| `host` | `STP_REDIS_HOST` | Redis host |
| `port` | `STP_REDIS_PORT` | Redis port |
| `password` | `STP_REDIS_PASSWORD` | Redis password |
| `restToken` | `STP_REDIS_REST_TOKEN` | REST API token |
| `restUrl` | `STP_REDIS_REST_URL` | REST API URL |
| `redisUrl` | `STP_REDIS_REDIS_URL` | Full Redis URL |

### Private service

A script that lists `backend` in `connectTo` receives the variable below. In a deployed workload's `environment`, use `backend.address` in TypeScript or `$ResourceParam('backend', 'address')` in YAML. The CLI rejects `private-service` as a workload `connectTo` target. The address is `host:port` and the caller still needs network access.

| Parameter | Example env var | Description |
|---|---|---|
| `address` | `STP_BACKEND_ADDRESS` | Internal service address |

### AgentCore resources

AgentCore targets inject their resource identifiers and grant only the data-plane permissions needed to use that target:

| Target | Injected parameters | Access granted |
|---|---|---|
| [Runtime](/resources/ai/agentcore-runtime) | `id`, `arn`, `endpointName`, `endpointArn` | Invoke the runtime and configured endpoints |
| [Memory](/resources/ai/agentcore-memory) | `id`, `arn` | Create, read, search, update, and delete events and memory records |
| [Gateway](/resources/ai/agentcore-gateway) | `id`, `arn`, `url` | Invoke the gateway |
| [Browser](/resources/ai/agentcore-browser) | `id`, `arn` | Start, use, inspect, and stop browser sessions |
| [Code Interpreter](/resources/ai/agentcore-code-interpreter) | `id`, `arn` | Start, invoke, inspect, and stop code-interpreter sessions |

### WebSocket API Gateway

Assuming a gateway named `realtime`:

| Parameter | Example env var | Description |
|---|---|---|
| `apiId` | `STP_REALTIME_API_ID` | API Gateway ID |
| `url` | `STP_REALTIME_URL` | Public `wss://` client URL |
| `managementEndpoint` | `STP_REALTIME_MANAGEMENT_ENDPOINT` | HTTPS endpoint used by `ApiGatewayManagementApiClient` |
| `canonicalDomain` | `STP_REALTIME_CANONICAL_DOMAIN` | AWS DNS target, useful with external DNS |

Connecting to a WebSocket gateway grants only `execute-api:ManageConnections`, scoped to that API and Stacktape's managed stage. Lambda functions that own a WebSocket route receive this wiring automatically; use explicit `connectTo: [realtime]` for other producers that need to send messages to clients.

Stacktape does not create a connection registry. Add a [DynamoDB table](/resources/databases/dynamodb) when your application needs broadcasts, rooms, presence, or user-to-connection lookup. See [WebSocket API Gateway](/resources/networking/websocket-api-gateway) for the cleanup pattern.

### Kafka cluster

Assuming a cluster named `events`:

| Parameter | Example env var | Description |
|---|---|---|
| `arn` | `STP_EVENTS_ARN` | Amazon MSK cluster ARN |
| `name` | `STP_EVENTS_NAME` | Physical MSK cluster name |
| `bootstrapServers` | `STP_EVENTS_BOOTSTRAP_SERVERS` | Comma-separated IAM/TLS broker endpoints |

`connectTo` grants Kafka IAM access scoped to the cluster, its topics, and consumer groups, including `CreateTopic`
but excluding `AlterTopic` and `DeleteTopic`. It also opens port 9098 from deployed workloads. A Lambda function used
as a direct Kafka client must set `joinDefaultVpc: true`; Lambda Kafka triggers have separate event-source networking.
See [Kafka cluster](/resources/messaging/kafka-cluster).

### Additional connectTo targets

`connectTo` also supports these IAM-scoped targets, injecting every referenceable parameter the target exposes:

| Target | Injected parameters |
|---|---|
| [Email sender](/resources/messaging/email-sender) | `identity`, `identityArn`, `region`, `configurationSetName` (when set), `feedbackTopicArn` (only when Stacktape manages the identity) |
| [AppSync API](/resources/networking/appsync-api) | `apiId`, `arn`, `url`, `realtimeUrl`, `customDomainUrl` (with a custom domain), `apiKey` (when API-key auth is enabled) |
| [OpenSearch domain](/resources/databases/opensearch) | `domainEndpoint`, `arn` |
| [Kinesis stream](/resources/messaging/kinesis-stream) | `arn`, `name` |
| [State machine](/resources/orchestration/state-machine) | `arn`, `name` |
| [Multi-container workload](/resources/compute/multi-container-workload) | IAM access only (no top-level parameters) |

A single target can grant several kinds of access. Kafka grants IAM permissions and opens network access. EFS and Upstash Redis only inject connection details.

### Script-only variables

[Scripts](/configuration/hooks-and-scripts) read connection details from the deployed stack without changing the script's IAM permissions. For example, a script can list a [web service](/resources/compute/web-service) in `connectTo`. It receives `STP_[RESOURCE_NAME]_URL` for an application load balancer or HTTP API, and `STP_[RESOURCE_NAME]_DOMAIN` for a network load balancer. A deployed workload can't target `web-service` with `connectTo`.

## Using injected variables in code

Access the `STP_*` variables through `process.env` in your application code:

```typescript
import { Client } from 'pg';

export const handler = async () => {
  const client = new Client({
    connectionString: process.env.STP_MY_DATABASE_CONNECTION_STRING
  });

  await client.connect();
  const result = await client.query('SELECT NOW()');
  await client.end();

  return { statusCode: 200, body: JSON.stringify(result.rows) };
};
```

For S3 operations, use the injected bucket name:

```typescript
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({});

export const handler = async () => {
  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.STP_UPLOADS_NAME,
      Key: 'hello.txt',
      Body: 'Hello, world!'
    })
  );

  return { statusCode: 200, body: 'Uploaded' };
};
```

AWS SDK clients automatically use the execution role's temporary credentials from the environment, so no access keys are needed.

## Permissions granted

Stacktape generates IAM policies at deploy time based on the target resource type:

| Target resource | Access granted |
|---|---|
| [Bucket](/resources/storage/s3-bucket) | Read, write, and delete objects; list bucket contents |
| [Hosting bucket](/resources/frontend/static-hosting) | Read, write, and delete objects in its underlying S3 bucket; list bucket contents |
| [DynamoDB table](/resources/databases/dynamodb) | CRUD operations (get, put, update, delete) + query and scan |
| [SQS queue](/resources/messaging/sqs-queue) | Send, receive, and delete messages |
| [SNS topic](/resources/messaging/sns-topic) | Publish and subscribe |
| [Event bus](/resources/messaging/event-bus) | Publish events |
| [Lambda function](/resources/compute/lambda-function) | Invoke the function |
| [Batch job](/resources/compute/batch-job) | Submit, list, and terminate jobs |
| [Durable workflow](/resources/compute/durable-workflow) | Start runs, read, stop and resume them, and answer their callbacks |
| [User auth pool](/resources/security/user-auth-pool) | Full Cognito User Pool control |
| [MongoDB Atlas cluster](/resources/databases/mongodb-atlas) | An Atlas database user tied to the workload's IAM role, with `readWriteAnyDatabase` scoped to the connected clusters |
| [Relational database](/resources/databases/relational-database) | Network access (security group rules, not IAM) |
| [Aurora DSQL](/resources/databases/dsql) | Connect as the built-in `admin` role on the target cluster (`dsql:DbConnectAdmin`) |
| [Redis cache](/resources/databases/redis) | Network access (security group rules, not IAM) |
| [AgentCore Runtime](/resources/ai/agentcore-runtime) | Invoke the runtime and its configured endpoints |
| [AgentCore Memory](/resources/ai/agentcore-memory) | Use events and short- and long-term memory records |
| [AgentCore Gateway](/resources/ai/agentcore-gateway) | Invoke the gateway |
| [AgentCore Browser](/resources/ai/agentcore-browser) | Use browser sessions and streams |
| [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) | Use code-interpreter sessions |
| [EFS filesystem](/resources/storage/efs-filesystem) | No access change from `connectTo`; use an explicit volume mount for IAM and network wiring |
| [Email sender](/resources/messaging/email-sender) | `ses:SendEmail` and `ses:SendRawEmail`, scoped to the exact identity and configuration set |
| [AppSync API](/resources/networking/appsync-api) | Call GraphQL operations on the API |
| [Kafka cluster](/resources/messaging/kafka-cluster) | IAM cluster/topic/group access and port 9098 network access; no topic deletion or alteration |

[Multi-container workloads](/resources/compute/multi-container-workload), [state machines](/resources/orchestration/state-machine), [OpenSearch domains](/resources/databases/opensearch), and [Kinesis streams](/resources/messaging/kinesis-stream) also add scoped IAM statements to the consumer's role. Generated policies may include supporting describe/list actions; run [`stacktape synth`](/cli/synth) to inspect the exact policy document.

## Custom permissions with iamRoleStatements

When you need access to an AWS service not covered by `connectTo`, or narrower permissions than `connectTo` grants, use `iamRoleStatements`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging, $CfFormat } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const reader = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/reader.ts'
    }),
    environment: { BUCKET_NAME: uploads.name },
    iamRoleStatements: [
      {
        Resource: [$CfFormat('{}/*', uploads.arn)],
        Action: ['s3:GetObject']
      }
    ]
  });

  return {
    resources: {
      uploads,
      reader
    }
  };
});
```


Here `reader` gets read-only `s3:GetObject` access instead of the full read/write/delete access `connectTo` grants. `$CfFormat('{}/*', uploads.arn)` appends `/*` at CloudFormation deploy time because `s3:GetObject` applies to objects inside the bucket (`arn:aws:s3:::bucket-name/*`), not the bucket ARN itself. Check [referenceable parameters](/configuration/referenceable-parameters) for the available keys.

`iamRoleStatements` adds a separate IAM policy alongside any `connectTo` policies. Using both on the same target combines their permissions; `iamRoleStatements` does not narrow `connectTo`.

## Scripts with connectTo

[Scripts](/configuration/hooks-and-scripts) support `connectTo` for local commands that interact with deployed resources (migrations, seeding, checks):


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  Bastion,
  LocalScriptWithBastionTunneling,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const myDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const bastion = new Bastion({});
  const migrate = new LocalScriptWithBastionTunneling({
    bastionResource: bastion,
    executeCommand: 'npx prisma migrate deploy',
    connectTo: [myDatabase]
  });

  return {
    resources: {
      myDatabase,
      bastion
    },
    scripts: {
      migrate
    }
  };
});
```


Run the script with [`stacktape script run`](/cli/script-run):

```bash
stacktape script run migrate --stage production --region eu-west-1
```

Use `local-script` when your machine can reach the target directly. For a VPC-only database, `local-script-with-bastion-tunneling` rewrites the injected endpoints to use local ports forwarded through a [bastion host](/resources/security/bastion-host). A `bastion-script` runs on the bastion itself. Set `properties.bastionResource` to choose the bastion.

Use `environment` for a tool that expects a different variable name and `assumeRoleOfResource` to run with a deployed workload's IAM permissions. See [hooks and scripts](/configuration/hooks-and-scripts) for execution options, `cwd`, and `stdioMode`.

## Resources that use connectTo

These **consumer** resources accept `connectTo`:

- [Lambda function](/resources/compute/lambda-function)
- [Durable workflow](/resources/compute/durable-workflow)
- [Web service](/resources/compute/web-service)
- [Private service](/resources/compute/private-service)
- [Worker service](/resources/compute/worker-service)
- [Multi-container workload](/resources/compute/multi-container-workload)
- [Batch job](/resources/compute/batch-job)
- [AgentCore Runtime](/resources/ai/agentcore-runtime)
- SSR frontends (applies to the server workload): [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), [Remix](/resources/frontend/remix)
- [Deployment scripts](/resources/advanced/deployment-scripts)
- [Custom resource definitions](/resources/advanced/custom-resources)
- [Edge Lambda functions](/resources/compute/edge-function) (IAM permissions only; Lambda@Edge does not support environment variables, VPC security groups, or MongoDB Atlas targets)
- Scripts (`local-script`, `local-script-with-bastion-tunneling`, `bastion-script`)

## VPC and networking

Containers and databases stand in the VPC's public subnets, where security groups decide who may connect. A function that joins the VPC stands in the private subnets and reaches the internet through a NAT:


For [relational databases](/resources/databases/relational-database) and [Redis caches](/resources/databases/redis), `accessibilityMode: scoping-workloads-in-vpc` limits access to the workloads that list the target in `connectTo` and any other sources you explicitly allow. Workloads connecting to VPC-only databases or Redis must run in the same VPC; see [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), and [relational database](/resources/databases/relational-database) for VPC placement options.


> **Warning:** Lambda functions placed in a VPC lose direct internet access. If your function needs to call external APIs while connecting to a VPC database, configure `stackConfig.nat` (below) or use an internet-accessible database for development stages.


### NAT: internet access from private subnets

Workloads in private subnets reach the internet through the stack's NAT, leaving via one static Elastic IP per availability zone (ready for external allowlists). Three resource types use it:

- Container workloads with `usePrivateSubnetsWithNAT: true` (requires `stackConfig.nat`).
- Lambda functions and SSR frontends with `joinDefaultVpc: true` (no internet access until `stackConfig.nat` is set; uses it automatically once set).
- AgentCore runtimes connected to a VPC-only database or Redis.

`stackConfig.nat` chooses the NAT mode:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' }),
    joinDefaultVpc: true
  });

  return {
    stackConfig: { nat: 'ha-ec2' },
    resources: {
      api
    }
  };
});
```


| | `ec2` | `ha-ec2` | `gateway` |
| --- | --- | --- | --- |
| What it is | One small EC2 instance (`t4g.nano` by default), managed by Stacktape | One instance per availability zone (two by default) | AWS-managed NAT Gateway per zone |
| Cost | ~$7/month, no per-GB charge | ~$7/month per zone, no per-GB charge | ~$36/month per zone + $0.045/GB processed |
| Throughput | 5 Gbps burst on `t4g.nano` (pick a larger `instanceSize` for sustained load) | Same, per zone | Up to 100 Gbps |
| Instance failure | AWS replaces it (~3 min outage) | Fails over to another zone within ~1 min, then back once healthy (open connections reset) | AWS-managed, no visible impact |
| Updates | Replaced on new Amazon Linux image or `instanceSize` (~3 min outage) | One zone at a time (~1 min failover per zone) | None needed |

Two gateways cost more than five times as much as two NAT instances, and they also charge for every gigabyte:


- Use `ec2` for dev stages, `ha-ec2` for most production stacks, and `gateway` for high sustained throughput or zero-failover requirements.
- You can switch NAT types on a deployed stack without replacing the VPC: the old NAT serves until the new one is ready, only open connections reset, and the outbound Elastic IPs change (update any external allowlists).
- Failovers open an incident in the Console showing the affected zone and recovery. Instances use AWS Systems Manager only (no SSH).

Use the object form to customize `instanceSize` (`ec2`, `ha-ec2`) or `availabilityZones` (`ha-ec2`, `gateway`):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' }),
    joinDefaultVpc: true
  });

  return {
    stackConfig: {
      nat: {
        type: 'ha-ec2',
        instanceSize: 't4g.small',
        availabilityZones: 3
      }
    },
    resources: {
      api
    }
  };
});
```


### Shared network for non-production stages

Non-production stages in an AWS account and region share one VPC (`stacktape-network`) instead of creating a VPC per stage. First deploys skip VPC setup, teams with many preview stages stay under AWS's default limit of 5 VPCs per region, and stages needing `stackConfig.nat` share one `t4g.nano` NAT (`stacktape-network-nat`, about $7.70/month total; `nat.instanceSize` does not apply on the shared NAT).


The first stage to need each shared stack creates it during build (~1 minute for the network, ~3 minutes for the NAT). Every deploy prints where the stage runs and why:

```text
Network: shared non-production network `stacktape-network` (the stage name `pr-42` marks a non-production stage).
Network: own VPC (the stage name `acme` does not say whether it is production). Set `stackConfig.stageType` or `stackConfig.vpc.shared` to choose.
```

**How placement is decided** on the first deploy with networked resources:

1. `stackConfig.vpc.shared: true` or `false` takes precedence.
2. Otherwise `stackConfig.stageType`, then the stage type chosen in the Console: non-production stages join `stacktape-network`; production stages get their own VPC.
3. Otherwise the stage name: `dev`, `staging`, `test`, `qa`, `uat`, `preview`, `sandbox`, `pr`, `feature`, `feat`, `e2e`, or `ci` join the shared network; `prod`, `production`, `prd`, and `live` get their own VPC.
4. Ambiguous names (`main`, `acme`, `pre-prod`) prompt once in a terminal and default to their own VPC in CI, agents, MCP, and remote runners. Add the printed `stackConfig.stageType` line to your config so paging, permissions, and security checks agree.

Stages using `vpc.reuseVpc`, [MongoDB Atlas](/resources/databases/mongodb-atlas), Kafka clusters with function triggers, or `stackConfig.nat` set to `gateway` or `ha-ec2` always get their own VPC.

**Key rules and trade-offs:**

- **Placement is fixed after first deploy:** Moving a deployed stage between the shared network and its own VPC requires deleting and redeploying it. A stage later marked production stays on the shared network with a warning until you set `stackConfig.vpc.shared: true`.
- **Stage isolation:** Each stage keeps its own security groups. Databases, Redis, OpenSearch (`accessibilityMode: vpc`), internal load balancers, and Service Connect ports admit only their own stage group, so stages cannot reach each other by private IP (`connectTo` works as usual). You give up cross-stage private IP access (use `reuseVpc`), custom CIDRs, per-stage VPC peering/transit gateways, and a dedicated NAT IP. This prevents accidental cross-stage access, not a hostile deployer with account permissions.
- **Fast VPC Lambda deploys:** In the shared network, a `joinDefaultVpc` Lambda that reaches nothing private (no database/Redis/OpenSearch/Kafka `connectTo`, no EFS mount, and no private stage endpoints) runs in a shared no-access security group kept warm by two hourly keeper functions (`stacktape-network-keeper-public` and `stacktape-network-keeper-private`). Sharing network interfaces avoids AWS's ~4-minute ENI creation and up to 20-minute deletion delays; existing functions keep their current group until their connections change.
- **Automatic cleanup:** An hourly janitor Lambda (`/aws/lambda/stacktape-network-janitor`) deletes `stacktape-network-nat` after 24 hours with no stages using it, and deletes `stacktape-network` (including its keeper functions and itself) 24 hours after the last stage is removed. Deleting a stage never waits for this; any shared stack holding manually added AWS resources is left untouched and logged.

**Permissions for restricted CI roles:** Deploys through the Stacktape Console and its runners use the connected account's role and need nothing extra. A custom stage-scoped CI role using the shared network also needs:

- `cloudformation:DescribeStacks`, `CreateStack`, `UpdateStack`, and `UpdateTerminationProtection` on `arn:aws:cloudformation:<region>:<account>:stack/stacktape-network*/*`
- `ssm:PutParameter` on `arn:aws:ssm:<region>:<account>:parameter/stacktape/shared-network/*`
- Network creation: `ec2:CreateVpc`, `ModifyVpcAttribute`, `CreateSubnet`, `ModifySubnetAttribute`, `CreateRouteTable`, `AssociateRouteTable`, `CreateRoute`, `CreateInternetGateway`, `AttachInternetGateway`, `CreateVpcEndpoint`, `CreateTags`, `ec2:Describe*`
- Janitor and no-access group: `iam:CreateRole`, `PutRolePolicy`, `GetRole`, `PassRole`, `lambda:CreateFunction`, `GetFunction`, `UpdateFunctionCode`, `UpdateFunctionConfiguration`, `InvokeFunction`, `logs:CreateLogGroup`, `PutRetentionPolicy`, `scheduler:CreateSchedule`, `GetSchedule`, `ec2:CreateSecurityGroup`
- Shared NAT: `ec2:AllocateAddress`, `CreateNetworkInterface`, `CreateSecurityGroup`, `AuthorizeSecurityGroupIngress`, `AuthorizeSecurityGroupEgress`, `CreateLaunchTemplate`, `RunInstances`, `autoscaling:CreateAutoScalingGroup`, `autoscaling:Describe*`, `iam:CreateRole`, `PutRolePolicy`, `AttachRolePolicy`, `PassRole`, `lambda:CreateFunction`, `GetFunction`, `InvokeFunction`, `ssm:PutParameter`, `ssm:GetParameters`

No delete actions are needed (the janitor deletes the shared stacks with its own scoped role). To avoid granting these, set `stackConfig.vpc.shared: false` so the stage creates its own VPC.

## FAQ

### What is the difference between IAM permissions and security groups?

IAM controls which AWS API calls a role can make (such as `s3:GetObject` or `dynamodb:Query`), while security groups control TCP traffic inside a VPC (such as port 5432 to PostgreSQL). API services like S3 and DynamoDB need IAM; VPC databases and Redis need security groups; MSK Kafka needs both.

### Can I connect to resources in a different stack?

Not with `connectTo`, which only targets resources in the same config. Read exported outputs from another stack with [`$StackOutput()` or `$CfStackOutput()`](/configuration/directives#stackoutput) into `environment` and add the needed `iamRoleStatements`.

### What happens if I remove a resource from connectTo?

On the next deploy, Stacktape removes the permissions, security group rules, and `STP_*` variables created for that connection while leaving the target deployed. Check for any separate VPC rules or `iamRoleStatements` that still grant access.

### Why can't my Lambda function reach the database I connected to?

For a VPC-only database or Redis cache, the Lambda function must also set `joinDefaultVpc: true`. Joining a VPC removes direct internet access, so enable `stackConfig.nat` if the function also calls external APIs.
