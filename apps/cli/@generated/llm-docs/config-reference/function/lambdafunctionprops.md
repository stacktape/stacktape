# LambdaFunctionProps API Reference

Resource type: `function`

## TypeScript definition

```typescript
import type { AlarmIntegration, AppSyncApiIntegration, ApplicationLoadBalancerIntegration, BuildpackLambdaPackaging, CdnConfiguration, CloudformationTag, CloudwatchLogIntegration, CustomArtifactLambdaPackaging, DynamoDbIntegration, EnvironmentVar, EventBusIntegration, HttpApiIntegration, JsBundleLambdaPackaging, KafkaTopicIntegration, KinesisIntegration, LambdaAlarm, LambdaDeploymentConfig, LambdaEfsMount, LambdaFunctionDestinations, LambdaFunctionLogging, LambdaS3FilesMount, LambdaUrlConfig, ReleaseCommand, S3Integration, ScheduleIntegration, SnsIntegration, SqsIntegration, StpIamRoleStatement, TracingOptions, WebSocketApiIntegration } from 'stacktape';

type LambdaFunctionProps = {
  /** How your code is built and packaged for deployment. */
  packaging: LambdaFunctionPackaging;
  /** Alarms for this function (merged with global alarms from the Stacktape Console). */
  alarms?: Array<LambdaAlarm>;
  /** Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper). */
  architecture?: "arm64" | "x86_64";
  /** Put a CDN (CloudFront) in front of this function for caching and lower latency. */
  cdn?: CdnConfiguration;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Gradual traffic shifting for safe deployments. */
  deployment?: LambdaDeploymentConfig;
  /** Route async invocation results to another service (SQS, SNS, EventBus, or another function). */
  destinations?: LambdaFunctionDestinations;
  /** Global alarm names to exclude from this function. */
  disabledGlobalAlarms?: Array<string>;
  /** Environment variables available to the function at runtime. */
  environment?: Array<EnvironmentVar>;
  /** What triggers this function: HTTP requests, file uploads, queues, schedules, etc. */
  events?: Array<LambdaFunctionEvents>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Connects the function to your VPC so it can reach databases, Redis, and other VPC-only resources. */
  joinDefaultVpc?: boolean;
  /** Lambda Layer ARNs to attach (shared libraries, custom runtimes, etc.). */
  layers?: Array<string>;
  /** Logging configuration (retention, forwarding). */
  logging?: LambdaFunctionLogging;
  /** Memory in MB (128 - 10,240). Also determines CPU power. */
  memory?: number;
  /** Eliminates cold starts by keeping function instances warm and ready. */
  provisionedConcurrency?: number;
  /** Run a command once on each deploy, inside the VPC, before any workload gets the new code. */
  releaseCommand?: LambdaFunctionReleaseCommand;
  /** Cap the maximum number of concurrent instances for this function. */
  reservedConcurrency?: number;
  /** The language runtime (e.g., `nodejs22.x`, `python3.13`). */
  runtime?: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0";
  /** Size of the `/tmp` directory in MB (512 - 10,240). Ephemeral per invocation. */
  storage?: number;
  /** Additional tags for this function (on top of stack-level tags). Max 50. */
  tags?: Array<CloudformationTag>;
  /** Max execution time in seconds. Function is killed if it exceeds this. */
  timeout?: number;
  /** Distributed tracing for this function. */
  tracing?: LambdaFunctionTracing;
  /** Give this function its own HTTPS URL (no API Gateway needed). */
  url?: LambdaUrlConfig;
  /** Persistent file-system mounts shared across invocations and functions. */
  volumeMounts?: Array<LambdaFunctionVolumeMounts>;
};

/** Union choices used by the properties above. */
type LambdaFunctionPackaging =
  | JsBundleLambdaPackaging
  | BuildpackLambdaPackaging
  | CustomArtifactLambdaPackaging;

type LambdaFunctionEvents =
  | ApplicationLoadBalancerIntegration
  | KafkaTopicIntegration
  | SnsIntegration
  | SqsIntegration
  | KinesisIntegration
  | DynamoDbIntegration
  | S3Integration
  | ScheduleIntegration
  | AlarmIntegration
  | CloudwatchLogIntegration
  | HttpApiIntegration
  | AppSyncApiIntegration
  | WebSocketApiIntegration
  | EventBusIntegration;

type LambdaFunctionReleaseCommand =
  | ReleaseCommand
  | "option-2";

type LambdaFunctionTracing =
  | TracingOptions
  | "option-2";

type LambdaFunctionVolumeMounts =
  | LambdaEfsMount
  | LambdaS3FilesMount;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | buildpack | custom-artifact`

How your code is built and packaged for deployment.

**`js-bundle`** (recommended for JavaScript and TypeScript): Point to your source file and Stacktape builds,
bundles, and uploads it automatically.
**`buildpack`**: Point to a Python, Java, Go, Ruby, .NET or Rust source file and Stacktape builds it in Docker.
**`custom-artifact`**: Provide a pre-built zip file. Stacktape handles the upload.

Choices:
- `js-bundle` (`JsBundleLambdaPackaging`) — Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.. Properties: `handlerFunction?: string`, `keepSourceMapsInPackage?: boolean`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `buildpack` (`BuildpackLambdaPackaging`) — Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.. Properties: `entryfilePath: string`, `handlerFunction?: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `python?: PythonBuildpackConfig`, `java?: JavaBuildpackConfig`, `dotnet?: DotnetBuildpackConfig`.
- `custom-artifact` (`CustomArtifactLambdaPackaging`) — Uses a pre-built artifact for Lambda deployment.. Properties: `packagePath: string`, `handler: string`.

## Property: `alarms`

- Required: no
- Type: `Array<LambdaAlarm>`

Alarms for this function (merged with global alarms from the Stacktape Console).

## Property: `architecture`

- Required: no
- Type: `string: "arm64" | "x86_64"`
- Default: `x86_64`

Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).

`arm64` is cheaper per GB-second and often faster. Works with most code out of the box.
If using `js-bundle` or `buildpack` packaging, Stacktape builds for the selected architecture automatically.
With `custom-artifact`, you must pre-compile for the target architecture.

## Property: `cdn`

- Required: no
- Type: `CdnConfiguration`

Put a CDN (CloudFront) in front of this function for caching and lower latency.

Caches responses at edge locations worldwide. Reduces function invocations and bandwidth costs.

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

## Property: `deployment`

- Required: no
- Type: `LambdaDeploymentConfig`

Gradual traffic shifting for safe deployments.

Instead of switching all traffic to the new version instantly, shift it gradually
(canary or linear). If issues arise, traffic rolls back automatically.

## Property: `destinations`

- Required: no
- Type: `LambdaFunctionDestinations`

Route async invocation results to another service (SQS, SNS, EventBus, or another function).

Useful for building event-driven workflows: send successful results to one destination
and failures to another for error handling.

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this function.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables available to the function at runtime.

Variables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.

## Property: `events`

- Required: no
- Type: `Array<application-load-balancer | kafka-topic | sns | sqs | kinesis-stream | dynamo-db-stream | s3 | schedule | cloudwatch-alarm | cloudwatch-log | http-api-gateway | appsync-api | websocket-api-gateway | event-bus>`

What triggers this function: HTTP requests, file uploads, queues, schedules, etc.

Stacktape auto-configures permissions for each trigger.
The event payload your function receives depends on the trigger type.

Choices:
- `application-load-balancer` (`ApplicationLoadBalancerIntegration`) — Triggers a function when an Application Load Balancer receives a matching HTTP request.. Properties: `loadBalancerName: string`, `listenerPort?: number`, `priority: number`, `paths?: Array<string>`, `methods?: Array<string>`, `hosts?: Array<string>`, `headers?: Array<LbHeaderCondition>`, `queryParams?: Array<LbQueryParamCondition>`, `sourceIps?: Array<string>`.
- `kafka-topic` (`KafkaTopicIntegration`) — Triggers a function when new messages are available in a Kafka topic.
- `sns` (`SnsIntegration`) — Triggers a function when a new message is published to an SNS topic.. Properties: `snsTopicName?: string`, `snsTopicArn?: string`, `filterPolicy?: unknown`, `onDeliveryFailure?: SnsOnDeliveryFailure`.
- `sqs` (`SqsIntegration`) — Triggers a function when new messages are available in an SQS queue.. Properties: `sqsQueueName?: string`, `sqsQueueArn?: string`, `batchSize?: number`, `maxBatchWindowSeconds?: number`, `reportBatchItemFailures?: boolean`, `maximumConcurrency?: number`.
- `kinesis-stream` (`KinesisIntegration`) — Triggers a function when new records are available in a Kinesis Data Stream.. Properties: `kinesisStreamName?: string`, `streamArn?: string`, `consumerArn?: string`, `autoCreateConsumer?: boolean`, `maxBatchWindowSeconds?: number`, `batchSize?: number`, `startingPosition?: string: "LATEST" | "TRIM_HORIZON"`, `maximumRetryAttempts?: number`, `onFailure?: DestinationOnFailure`, `parallelizationFactor?: number`, `bisectBatchOnFunctionError?: boolean`, `reportBatchItemFailures?: boolean`.
- `dynamo-db-stream` (`DynamoDbIntegration`) — Triggers a function when items are created, updated, or deleted in a DynamoDB table.. Properties: `streamArn: string`, `maxBatchWindowSeconds?: number`, `batchSize?: number`, `startingPosition?: string`, `maximumRetryAttempts?: number`, `onFailure?: DestinationOnFailure`, `parallelizationFactor?: number`, `bisectBatchOnFunctionError?: boolean`, `reportBatchItemFailures?: boolean`.
- `s3` (`S3Integration`) — Triggers a function when files are created, deleted, or restored in an S3 bucket.. Properties: `bucketArn: string`, `s3EventType: string: "s3:ObjectCreated:*" | "s3:ObjectCreated:CompleteMultipartUpload" | "s3:ObjectCreated:Copy" | "s3:ObjectCreated:Post" | "s3:ObjectCreated:Put" | "s3:ObjectRemoved:*" | "s3:ObjectRemoved:Delete" | "s3:ObjectRemoved:DeleteMarkerCreated" | "s3:ObjectRestore:*" | "s3:ObjectRestore:Completed" | "s3:ObjectRestore:Post" | "s3:ReducedRedundancyLostObject" | "s3:Replication:*" | "s3:Replication:OperationFailedReplication" | "s3:Replication:OperationMissedThreshold" | "s3:Replication:OperationNotTracked" | "s3:Replication:OperationReplicatedAfterThreshold"`, `filterRule?: S3FilterRule`.
- `schedule` (`ScheduleIntegration`) — Triggers a function on a recurring schedule (cron jobs, periodic tasks).. Properties: `scheduleRate: string`, `enabled?: boolean`, `input?: unknown`, `inputPath?: string`, `inputTransformer?: EventInputTransformer`.
- `cloudwatch-alarm` (`AlarmIntegration`) — Triggers the function when an alarm from the `alarms` section goes off.. Properties: `alarmName: string`.
- `cloudwatch-log` (`CloudwatchLogIntegration`) — Triggers a function when new log records appear in a CloudWatch log group.. Properties: `logGroupArn: string`, `filter?: string`.
- `http-api-gateway` (`HttpApiIntegration`) — Triggers a function when an HTTP API Gateway receives a matching request.. Properties: `httpApiGatewayName: string`, `method: string: "*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT"`, `path: string`, `authorizer?: cognito | lambda | aws-iam`, `payloadFormat?: string: "1.0" | "2.0"`.
- `appsync-api` (`AppSyncApiIntegration`) — Resolves one GraphQL field with a Lambda function through AWS AppSync.. Properties: `appsyncApiName: string`, `field: string`.
- `websocket-api-gateway` (`WebSocketApiIntegration`) — Routes a WebSocket lifecycle event or message to a Lambda function.. Properties: `websocketApiGatewayName: string`, `routeKey: string`, `authorizer?: aws-iam | lambda`, `returnResponse?: boolean`.
- `event-bus` (`EventBusIntegration`) — Triggers a batch job when an event matching a specified pattern is received by an event bus.. Properties: `eventBusArn?: string`, `eventBusName?: string`, `useDefaultBus?: boolean`, `eventPattern: EventBusIntegrationPattern`, `onDeliveryFailure?: EventBusOnDeliveryFailure`, `input?: unknown`, `inputPath?: string`, `inputTransformer?: EventInputTransformer`.

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

## Property: `joinDefaultVpc`

- Required: no
- Type: `boolean`
- Default: `false`

Connects the function to your VPC so it can reach databases, Redis, and other VPC-only resources.

Set this to `true` when the function must reach VPC-only resources such as a database with
`accessibilityMode: 'vpc'`/`'scoping-workloads-in-vpc'`, a Redis cluster, or EFS.

**Tradeoff:** The function loses direct internet access. It can still reach S3 and DynamoDB
(Stacktape auto-creates VPC endpoints), but calls to external APIs (Stripe, OpenAI, etc.) will fail.
If you need both VPC access and internet, use a `web-service` or `worker-service` instead.

Required when using `volumeMounts` (EFS or S3 Files).

## Property: `layers`

- Required: no
- Type: `Array<string>`

Lambda Layer ARNs to attach (shared libraries, custom runtimes, etc.).

Layers are zip archives with additional code/data mounted into the function.
Provide the layer ARN (e.g., from AWS console or another stack). Max 5 layers per function.

## Property: `logging`

- Required: no
- Type: `LambdaFunctionLogging`

Logging configuration (retention, forwarding).

Logs (`stdout`/`stderr`) are auto-sent to CloudWatch. View with `stacktape logs` or in the Stacktape Console.

## Property: `memory`

- Required: no
- Type: `number`

Memory in MB (128 - 10,240). Also determines CPU power.

Lambda scales CPU proportionally to memory: 1,769 MB = 1 vCPU, 3,538 MB = 2 vCPUs, etc.
If your function is slow, increasing memory gives it more CPU, which often makes it faster
and cheaper overall (less execution time).

## Property: `provisionedConcurrency`

- Required: no
- Type: `number`

Eliminates cold starts by keeping function instances warm and ready.

When a function hasn't been called recently, the first request can take 1-5+ seconds ("cold start").
This setting pre-warms the specified number of instances so they respond instantly.

**When to use:** User-facing APIs, web/mobile backends, or any function where response time matters.
Skip this for background jobs, cron tasks, or data pipelines.

**Cost:** You pay for each provisioned instance even when idle. Also increases deploy time by ~2-5 minutes.

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, inside the VPC, before any workload gets the new code.

Use it for database migrations. A function's package holds only its bundled code, so Stacktape builds an image of
the whole project and runs the command in a one-off ECS task, with this function's environment variables and its
access to the resources in `connectTo`. The deploy waits for the task, prints its logs, and stops if the command
fails, so the running version keeps serving.

Set `runWhenChanged` to your migration folder. Without it, each code change builds the image and runs the command.
Building the image needs Docker on the machine that deploys.

The old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

## Property: `reservedConcurrency`

- Required: no
- Type: `number`

Cap the maximum number of concurrent instances for this function.

Reserves this many execution slots exclusively for this function — other functions can't use them,
and this function can't scale beyond it. **No additional cost.**

Common uses:

Prevent overwhelming a database with too many connections
Guarantee capacity for critical functions
Throttle expensive downstream API calls

## Property: `runtime`

- Required: no
- Type: `string: "dotnet10" | "dotnet6" | "dotnet7" | "dotnet8" | "java11" | "java17" | "java21" | "java25" | "java8" | "java8.al2" | "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "provided.al2" | "provided.al2023" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9" | "ruby3.3" | "ruby3.4" | "ruby4.0"`

The language runtime (e.g., `nodejs22.x`, `python3.13`).

Auto-detected from your source file extension when using `js-bundle` or `buildpack` packaging.
Override only if you need a specific version.

## Property: `storage`

- Required: no
- Type: `number`
- Default: `512`

Size of the `/tmp` directory in MB (512 - 10,240). Ephemeral per invocation.

Increase if your function downloads/processes large files temporarily.

## Property: `tags`

- Required: no
- Type: `Array<CloudformationTag>`

Additional tags for this function (on top of stack-level tags). Max 50.

## Property: `timeout`

- Required: no
- Type: `number`
- Default: `10`

Max execution time in seconds. Function is killed if it exceeds this.

Maximum: 1,800 seconds (30 minutes). For longer tasks, use a `durable-workflow`, a `batch-job` or a `worker-service`.

## Property: `tracing`

- Required: no
- Type: `TracingOptions | option-2`

Distributed tracing for this function.

When omitted, the function inherits the stack-wide `stackConfig.tracing` setting. Set `false` to
opt this function out, `true` to opt it in with the stack-wide sampling, or an object to opt it
in with its own settings. Stacktape attaches the OpenTelemetry instrumentation automatically —
no code changes required.

Choices:
- `TracingOptions` (`TracingOptions`). Properties: `enabled?: boolean`, `samplingRate?: number`.
- `option-2`

## Property: `url`

- Required: no
- Type: `LambdaUrlConfig`

Give this function its own HTTPS URL (no API Gateway needed).

Simpler and cheaper than an API Gateway for single-function endpoints.
URL format: `https://{id}.lambda-url.{region}.on.aws`

## Property: `volumeMounts`

- Required: no
- Type: `Array<efs | s3files>`

Persistent file-system mounts shared across invocations and functions.

Unlike `/tmp`, mounted file systems persist independently from the function runtime and can be
shared across multiple functions.
Requires `joinDefaultVpc: true` (Stacktape will remind you if you forget).

Choices:
- `efs` (`LambdaEfsMount`). Properties: `efsFilesystemName: string`, `rootDirectory?: string`, `mountPath: string`.
- `s3files` (`LambdaS3FilesMount`). Properties: `accessPointArn: option-1 | option-2`, `mountPath: string`.
