# Resources

A Stacktape resource is a named piece of AWS infrastructure (an API, database, container service, or queue) declared under `resources` in your config. From one declaration, Stacktape generates the underlying CloudFormation resources, IAM roles, VPC security groups, and connection environment variables. When you need a CloudFormation property a resource doesn't expose, reach through with [overrides or transforms](/configuration/overrides-and-escape-hatches).


## Defining resources

Add resources to the `resources` object returned by `defineConfig`.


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
    resources: {
      uploads,
      orderQueue,
      api
    }
  };
});
```


Resource names must be alphanumeric (`/^[a-z0-9]+$/i`: letters and numbers only, no hyphens or underscores; use short camelCase). The key matters because it:

- Sets the prefix for injected `connectTo` variables (`uploads` becomes `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN`).
- Identifies the resource in YAML directives such as `$ResourceParam('uploads', 'arn')`. In TypeScript, use `uploads.arn`.
- Maps to the CloudFormation logical ID. **Renaming a stateful resource replaces it on the next deploy**, which can destroy data in databases and buckets.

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

Add target resources to a workload's `connectTo` array to grant scoped IAM permissions, open VPC security group rules (for databases and Redis), and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables automatically.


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
    resources: {
      invoiceBucket,
      processOrder
    }
  };
});
```


Here, `processOrder` gets IAM access to `invoiceBucket` plus `STP_INVOICE_BUCKET_NAME` and `STP_INVOICE_BUCKET_ARN`. In TypeScript pass resource instances (`[invoiceBucket]`); in YAML pass resource name strings.

| Resource type | Injected `STP_<RESOURCE_NAME>_*` suffixes |
|---------------|-------------------------------------------|
| **Bucket** | `NAME`, `ARN` |
| **DynamoDbTable** | `NAME`, `ARN` (plus `STREAM_ARN` when streams are enabled) |
| **RelationalDatabase** | `CONNECTION_STRING`, `JDBC_CONNECTION_STRING`, `HOST`, `PORT`, `DB_NAME` (omitted on SQL Server). Aurora adds `READER_CONNECTION_STRING`, `READER_JDBC_CONNECTION_STRING`, `READER_HOST`, `READER_PORT` |
| **Redis** | `HOST`, `PORT`, `CONNECTION_STRING` (plus `READER_HOST`, `READER_PORT`, `READER_CONNECTION_STRING` on serverless and non-sharded node caches) |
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

See [Connecting resources](/configuration/connecting-resources) for the full per-resource reference.

## Resource references with directives

Use `orderQueue.url` in TypeScript or `$ResourceParam('orderQueue', 'url')` in YAML when you need a resource's output under your own environment variable name or inside another property where `connectTo` doesn't apply.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, SqsQueue, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const orderQueue = new SqsQueue({});

  const worker = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/worker.ts'
    }),
    environment: { QUEUE_URL: orderQueue.url }
  });

  return {
    resources: {
      orderQueue,
      worker
    }
  };
});
```


In TypeScript, `environment` takes a key-value object (`{ QUEUE_URL: ... }`); in YAML, it takes an array of `{ name, value }` entries. See [Directives](/configuration/directives) and [Referenceable parameters](/configuration/referenceable-parameters).

## Inspecting resources and how they map to AWS

In the Stacktape Console, open a stage's **Overview** tab to see every resource's status, or open its **Diagram** tab to see how resources connect. Click any resource to inspect its **Outputs** (`$ResourceParam` values) and **AWS** tab (every underlying CloudFormation child resource and its AWS Console link).


From the CLI, run [`stacktape synth`](/cli/synth) to inspect the compiled CloudFormation template locally before deploying, or [`stacktape status`](/cli/info-stack) for a deployed stack.

Stacktape tags each stack with `stp:project-name`, `stp:stage`, and `stp:stack-name` (propagated by AWS to supported resources). Add your own tags under `stackConfig.tags`; Stacktape reserves the `stp:` prefix and rejects custom keys that start with it.

## Overrides

Most Stacktape resources accept `overrides` (and `transforms` in TypeScript) to customize their underlying CloudFormation child resources. Resources without overrides include third-party services (`mongo-db-atlas-cluster`, `upstash-redis`), `email-sender`, `kafka-cluster`, `convex`, `uptime-check`, `aws-cdk-construct`, `custom-resource-*`, and `deployment-script`. See [Overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## The stack as a unit

Every resource in one config file deploys as one CloudFormation stack (typically one stack per [stage](/configuration/stages-and-environments)):

- All resources share one lifecycle (deploy, update, delete) and resolve cross-references at deploy time.
- Stacktape creates a VPC automatically when the stack includes VPC resources (databases, Redis). Serverless resources like Lambda (without `joinDefaultVpc`), DynamoDB, and S3 run without one. Reuse an existing VPC with `stackConfig.vpc.reuseVpc`.
- By default, a failed deploy keeps what it created or updated so the next deploy continues from the failure. Set `deploymentConfig.autoRollback: true` (or pass `--auto-rollback`) to roll back instead.

## Resources vs cloudformationResources

| | `resources` | `cloudformationResources` |
|---|---|---|
| Typing & IntelliSense | Full Stacktape types | Raw CloudFormation JSON/YAML |
| `connectTo` & auto IAM | Supported | Manual roles, policies, and env vars |
| When to use | Any built-in Stacktape resource | AWS services without a built-in type (or use `AwsCdkConstruct` for multi-resource setups) |


> **Warning:** Renaming a stateful resource (such as `ordersDb` to `mainDatabase`) can create a new empty database and delete the old one. Run [`stacktape diff`](/cli/diff) before structural changes, and set `deletionProtection: true` on production databases plus `deploymentConfig.terminationProtection: true` on production stacks.


## FAQ

### How many resources can I put in one stack, and when should I split?

CloudFormation allows up to 500 resources per template, and one Stacktape resource can generate several (IAM roles, log groups, security groups). Count the entries under `Resources` in `stacktape synth`, and split into separate stacks when you approach the limit or want independent deploy schedules.

### Do resources cost money when idle?

Running containers, provisioned databases, node-based caches, and Lambda provisioned concurrency keep billing without traffic, and on-demand DynamoDB still bills for storage. Check each resource's page for its cost model.

### Can I reference resources across different stacks?

Yes. Export values in `stackConfig.outputs` with `export: true`, then read them from another stack with `$CfStackOutput()` or `$StackOutput()`.
