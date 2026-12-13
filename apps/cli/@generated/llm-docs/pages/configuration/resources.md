# Resources

A Stacktape resource is a named piece of AWS infrastructure (an API, database, container service, or queue) declared under `resources` in your configuration. Stacktape generates the underlying CloudFormation resources, IAM roles, security groups, and connection environment variables for you.

## Why resources exist

A [web service](/resources/compute/web-service) runs containers on Fargate by default, or EC2 when configured. Stacktape creates the ECS task definition, service, and IAM roles from a single declaration.

When you hit a CloudFormation setting that a resource doesn't expose, reach through to the underlying template with [overrides or transforms](/configuration/overrides-and-escape-hatches).

## Defining resources

Add resources to the `resources` object returned by `defineConfig`. Each key is the resource's name, used in `connectTo` environment variable prefixes (such as `STP_MY_API_URL`) and `$ResourceParam('myApi', 'url')` references.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  Bucket,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const orderQueue = new SqsQueue({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [uploads, orderQueue]
  });

  return {
    resources: { uploads, orderQueue, api }
  };
});
```


The resource name matters because:

- It sets the prefix for injected environment variables (`uploads` produces `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN`).
- It is the key used in `$ResourceParam('uploads', 'arn')` references.
- Renaming it replaces the underlying CloudFormation resources on the next deploy, which can destroy data in stateful resources like databases and buckets.

Resource names must be alphanumeric (`/^[a-z0-9]+$/i`): letters and numbers only, no hyphens or underscores. Use short camelCase names. Stacktape rejects invalid names during validation.

## Resource categories

| Category | Resources | AWS services |
|----------|-----------|--------------|
| **Compute** | [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), [private service](/resources/compute/private-service), [worker service](/resources/compute/worker-service), [multi-container workload](/resources/compute/multi-container-workload), [batch job](/resources/compute/batch-job), [durable workflow](/resources/compute/durable-workflow), [edge function](/resources/compute/edge-function), [Convex](/resources/compute/convex) | Lambda, ECS Fargate/EC2, AWS Batch, Lambda durable functions, Lambda@Edge |
| **Frontend** | [Static hosting](/resources/frontend/static-hosting), [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), [Remix](/resources/frontend/remix) | S3, CloudFront, Lambda |
| **Databases** | [Relational database](/resources/databases/relational-database), [Aurora DSQL](/resources/databases/dsql), [DynamoDB](/resources/databases/dynamodb), [Redis](/resources/databases/redis), [MongoDB Atlas](/resources/databases/mongodb-atlas), [Upstash Redis](/resources/databases/upstash-redis), [OpenSearch](/resources/databases/opensearch) | RDS, Aurora, Aurora DSQL, DynamoDB, ElastiCache, OpenSearch Service |
| **Storage** | [S3 bucket](/resources/storage/s3-bucket), [EFS filesystem](/resources/storage/efs-filesystem) | S3, EFS |
| **Networking** | [HTTP API Gateway](/resources/networking/http-api-gateway), [WebSocket API Gateway](/resources/networking/websocket-api-gateway), [AppSync API](/resources/networking/appsync-api), [Application Load Balancer](/resources/networking/application-load-balancer), [Network Load Balancer](/resources/networking/network-load-balancer), [CDN](/resources/networking/cdn), [custom domains](/resources/networking/custom-domains) | API Gateway, AppSync, ALB, NLB, CloudFront, Route 53, ACM |
| **Messaging** | [Event bus](/resources/messaging/event-bus), [SQS queue](/resources/messaging/sqs-queue), [SNS topic](/resources/messaging/sns-topic), [Kinesis stream](/resources/messaging/kinesis-stream), [Kafka cluster](/resources/messaging/kafka-cluster), [Email sender](/resources/messaging/email-sender) | EventBridge, SQS, SNS, Kinesis, MSK Serverless, SES |
| **Orchestration** | [State machine](/resources/orchestration/state-machine), [durable workflows guide](/resources/orchestration/durable-workflows-guide) | Step Functions, Lambda durable functions |
| **AI** | [AgentCore Runtime](/resources/ai/agentcore-runtime), [Memory](/resources/ai/agentcore-memory), [Gateway](/resources/ai/agentcore-gateway), [Browser](/resources/ai/agentcore-browser), [Code Interpreter](/resources/ai/agentcore-code-interpreter) | Amazon Bedrock AgentCore |
| **Security** | [User auth pool](/resources/security/user-auth-pool), [Web application firewall](/resources/security/web-application-firewall), [Bastion host](/resources/security/bastion-host) | Cognito, WAF, EC2 (bastion) |
| **Advanced** | [Custom resources](/resources/advanced/custom-resources), [deployment scripts](/resources/advanced/deployment-scripts), [CDK constructs](/resources/advanced/aws-cdk-constructs), [raw CloudFormation](/resources/advanced/raw-cloudformation-resources) | Any AWS resource |

## Connecting resources

Add target resources to a workload's `connectTo` array to wire them together. For supported targets, Stacktape:

- Grants scoped IAM permissions (read/write on S3, CRUD on DynamoDB, invoke on Lambda).
- Opens security group rules for VPC resources like relational databases and Redis.
- Injects connection environment variables named `STP_<RESOURCE_NAME>_<PARAM>`.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const invoiceBucket = new Bucket({});

  const processOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-order.ts'
    }),
    connectTo: [invoiceBucket]
  });

  return {
    resources: { invoiceBucket, processOrder }
  };
});
```


Here, `processOrder` gets IAM access to `invoiceBucket` plus `STP_INVOICE_BUCKET_NAME` and `STP_INVOICE_BUCKET_ARN` in its environment.

In TypeScript `defineConfig`, pass resource instances directly (`[invoiceBucket]`); in YAML, pass resource name strings. Common injected suffixes include (some appear only when the corresponding option is enabled):

| Resource type | Injected variables |
|---------------|-------------------|
| **Bucket** | `NAME`, `ARN` |
| **DynamoDbTable** | `NAME`, `ARN` (plus `STREAM_ARN` when streams are enabled) |
| **RelationalDatabase** | `CONNECTION_STRING`, `JDBC_CONNECTION_STRING`, `HOST`, `PORT`, `DB_NAME` (except on SQL Server). Aurora adds `READER_CONNECTION_STRING`, `READER_JDBC_CONNECTION_STRING`, `READER_HOST`, `READER_PORT` |
| **Redis** | `HOST`, `PORT`, `CONNECTION_STRING` (plus `READER_HOST`, `READER_PORT`, `READER_CONNECTION_STRING` on serverless and non-sharded node-based caches) |
| **MongoDbAtlasCluster** | `CONNECTION_STRING` |
| **UpstashRedis** | `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL` |
| **SqsQueue** | `ARN`, `NAME`, `URL` |
| **SnsTopic** | `ARN`, `NAME` |
| **EventBus** | `ARN` |
| **Function** | `ARN` |
| **UserAuthPool** | `ID`, `CLIENT_ID`, `ARN` |
| **BatchJob** | `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN` |
| **PrivateService** | `ADDRESS` |
| **WebService** | `URL` |
| **EmailSender** | `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`, `FEEDBACK_TOPIC_ARN` |
| **KafkaCluster** | `ARN`, `NAME`, `BOOTSTRAP_SERVERS` |

All injected variables follow `STP_<RESOURCE_NAME>_<PARAM>`. See [Connecting resources](/configuration/connecting-resources) for the full per-resource reference.

Use the native [Email sender](/resources/messaging/email-sender) resource for SES: it verifies or reuses the identity, injects the sending values, and scopes permissions to that identity and configuration set.

## Resource references with directives

Use `$ResourceParam` when you need a resource's output under your own environment variable name or inside another resource property where `connectTo` doesn't apply.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  SqsQueue,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const orderQueue = new SqsQueue({});

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/worker.ts'
    }),
    environment: { QUEUE_URL: "$ResourceParam('orderQueue', 'url')" }
  });

  return {
    resources: { orderQueue, worker }
  };
});
```


In TypeScript `defineConfig`, `environment` takes a key-value object (`{ QUEUE_URL: ... }`); in YAML, it takes an array of `{ name, value }` entries.

See [Directives](/configuration/directives) for all built-in directives and [Referenceable parameters](/configuration/referenceable-parameters) for parameter names and availability.

## How resources map to AWS

Each Stacktape resource compiles into one or more CloudFormation resources. When you run [`stacktape deploy`](/cli/deploy), Stacktape resolves variables, directives, and secrets, translates each resource into CloudFormation definitions with its IAM roles and security groups, and submits the template to AWS.

Inspect the generated template locally with [`stacktape synth`](/cli/synth) before deploying, or check deployed resources with [`stacktape status`](/cli/info-stack).

Stacktape sets `stp:project-name`, `stp:stage`, and `stp:stack-name` on the CloudFormation stack. AWS propagates stack tags to supported resources. Add your own tags under `stackConfig.tags`. Stacktape reserves the `stp:` prefix and rejects custom keys that use it.

## Overrides

Most Stacktape resources accept `overrides` (and, in TypeScript, `transforms`) to customize their underlying CloudFormation child resources. Some resources don't support overrides, including third-party services (`mongo-db-atlas-cluster`, `upstash-redis`), `email-sender`, `kafka-cluster`, `convex`, `uptime-check`, `aws-cdk-construct`, `custom-resource-*`, and `deployment-script`.

Overrides take child logical IDs with nested objects or dot-notation property paths. Find logical IDs with `stacktape synth` or `stacktape status`. See [Overrides and escape hatches](/configuration/overrides-and-escape-hatches) for details.

## The stack as a unit

Every resource in one configuration file deploys as one CloudFormation stack:

- All resources in the stack share one lifecycle (deploy, update, delete).
- Stacktape handles VPC networking automatically when a stack includes VPC resources (reusing an existing VPC when `stackConfig.vpc.reuseVpc` is set).
- Cross-resource references resolve at deploy time.
- By default, a failed deployment keeps what it created or updated so the next deploy continues from the failure. Set `deploymentConfig.autoRollback: true` (or pass `--auto-rollback`) to roll back instead.

One stack per [stage](/configuration/stages-and-environments) is the standard layout: the same config deploys independent `dev`, `staging`, and `production` stacks.

## Resources vs cloudformationResources

`resources` holds Stacktape's typed abstractions (IntelliSense, `connectTo`, automatic IAM wiring, lifecycle management). `cloudformationResources` accepts raw CloudFormation definitions for AWS services Stacktape doesn't abstract.

Raw CloudFormation resources don't work with `connectTo`. To share their values with other stacks, expose them in `stackConfig.outputs` with `export: true` and read them with `$CfStackOutput()` or `$StackOutput()`.


> **Warning:** Renaming a stateful resource can cause data loss. For example, renaming `ordersDb` to `mainDatabase` can create an empty database and delete the old one. Run [`stacktape diff`](/cli/diff) before deploying structural changes. Set `deletionProtection: true` on production databases and `deploymentConfig.terminationProtection: true` to block deletion of the entire stack.


## FAQ

### How many resources can I put in one stack, and when should I split?

CloudFormation allows up to 500 resources in one template. A single Stacktape resource can generate several, including IAM roles, log groups, and security groups. Count the entries under `Resources` in the output of `stacktape synth`. Split into separate stacks when you approach the limit or need independent deploy schedules or failure isolation.

### Do resources cost money when idle?

Running containers, provisioned database instances, and node-based caches keep billing even without traffic. On-demand DynamoDB tables can still incur storage charges, and Lambda provisioned concurrency costs money even without invocations. Check each resource's page for its cost model.

### Can I reference resources across different stacks?

Yes. Export values in `stackConfig.outputs` with `export: true`, then read them from another stack with `$CfStackOutput()` or `$StackOutput()`. This works well for shared infrastructure like a VPC or database used by multiple services.

### Can I use AWS services that Stacktape doesn't have a built-in resource for?

Yes. Add [raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources) under `cloudformationResources`, or embed [AWS CDK constructs](/resources/advanced/aws-cdk-constructs) with `AwsCdkConstruct`. Both deploy as part of the same stack.

### How does Stacktape handle VPC networking?

Stacktape sets up a VPC automatically when your stack includes resources that need private networking, such as relational databases or Redis caches. Serverless resources that don't need a VPC (Lambda functions without `joinDefaultVpc`, DynamoDB, S3) run without one. To reuse an existing VPC across stacks, configure `stackConfig.vpc.reuseVpc`.
