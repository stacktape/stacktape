# DurableWorkflowProps API Reference

## TypeScript definition

```typescript
import type { AlarmIntegration, BuildpackLambdaPackaging, CloudformationTag, CloudwatchLogIntegration, CustomArtifactLambdaPackaging, DurableWorkflowAlarm, DynamoDbIntegration, EnvironmentVar, EventBusIntegration, JsBundleLambdaPackaging, KafkaTopicIntegration, KinesisIntegration, LambdaEfsMount, LambdaFunctionLogging, LambdaS3FilesMount, S3Integration, ScheduleIntegration, SnsIntegration, SqsIntegration, StpIamRoleStatement } from 'stacktape';

type DurableWorkflowProps = {
  /** How the workflow code is built and packaged. */
  packaging: DurableWorkflowPackaging;
  /** Alarms on the workflow's runs and invocations. */
  alarms?: Array<DurableWorkflowAlarm>;
  /** Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper). */
  architecture?: "arm64" | "x86_64";
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Global alarm names to exclude from this workflow. */
  disabledGlobalAlarms?: Array<string>;
  /** Environment variables available to the workflow. */
  environment?: Array<EnvironmentVar>;
  /** Events that start a run: schedules, event bus events, queues, file uploads and other asynchronous events. */
  events?: Array<DurableWorkflowEvents>;
  /** How many days AWS keeps the history of a finished run (1 - 90). */
  historyRetentionDays?: number;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Connects the workflow to your VPC so it can reach databases, Redis, and other VPC-only resources. */
  joinDefaultVpc?: boolean;
  /** Lambda layer ARNs to attach (max 5). */
  layers?: Array<string>;
  /** Logging settings: retention and log forwarding. */
  logging?: LambdaFunctionLogging;
  /** Memory in MB (128 - 10,240). Also determines CPU power. */
  memory?: number;
  /** How many invocations of this workflow may run at the same time. */
  reservedConcurrency?: number;
  /** How long a whole run may last, in seconds, waits included. */
  runTimeout?: number;
  /** The language runtime. */
  runtime?: "nodejs22.x" | "nodejs24.x" | "python3.13" | "python3.14";
  /** Temporary disk space in MB at `/tmp` (512 - 10,240). */
  storage?: number;
  /** Additional tags for the workflow's function. */
  tags?: Array<CloudformationTag>;
  /** How long one invocation may run, in seconds (at most 1,800). */
  timeout?: number;
  /** Persistent storage volumes (EFS or S3 Files) mounted into the workflow. */
  volumeMounts?: Array<DurableWorkflowVolumeMounts>;
};

/** Union choices used by the properties above. */
type DurableWorkflowPackaging =
  | JsBundleLambdaPackaging
  | BuildpackLambdaPackaging
  | CustomArtifactLambdaPackaging;

type DurableWorkflowEvents =
  | KafkaTopicIntegration
  | SnsIntegration
  | SqsIntegration
  | KinesisIntegration
  | DynamoDbIntegration
  | S3Integration
  | ScheduleIntegration
  | AlarmIntegration
  | CloudwatchLogIntegration
  | EventBusIntegration;

type DurableWorkflowVolumeMounts =
  | LambdaEfsMount
  | LambdaS3FilesMount;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | buildpack | custom-artifact`

How the workflow code is built and packaged.

Use `js-bundle` for TypeScript and JavaScript. Stacktape bundles the durable execution SDK with your code, so the
workflow runs on the SDK version from your lockfile rather than on the one the Lambda runtime ships.

Choices:
- `js-bundle` (`JsBundleLambdaPackaging`) — Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.. Properties: `handlerFunction?: string`, `keepSourceMapsInPackage?: boolean`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `buildpack` (`BuildpackLambdaPackaging`) — Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.. Properties: `entryfilePath: string`, `handlerFunction?: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `python?: PythonBuildpackConfig`, `java?: JavaBuildpackConfig`, `dotnet?: DotnetBuildpackConfig`.
- `custom-artifact` (`CustomArtifactLambdaPackaging`) — Uses a pre-built artifact for Lambda deployment.. Properties: `packagePath: string`, `handler: string`.

### Example 1 (yaml)

```yaml
resources:
  onboarding:
    type: durable-workflow
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/workflows/onboarding.ts
```

### Example 2 (typescript)

```typescript
import { DurableWorkflow, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const onboarding = new DurableWorkflow({
    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/onboarding.ts' } }
  });
  return { resources: { onboarding } };
});
```

## Property: `alarms`

- Required: no
- Type: `Array<DurableWorkflowAlarm>`

Alarms on the workflow's runs and invocations.

Failed and timed-out runs raise an alert without any configuration: each workflow has built-in
`durable-workflow-failed-runs` and `durable-workflow-timed-out-runs` alarms. Define one of them here to add
notification channels; your definition replaces the built-in one. `lambda-error-rate` and `lambda-duration` watch
single invocations.

## Property: `architecture`

- Required: no
- Type: `string: "arm64" | "x86_64"`
- Default: `x86_64`

Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).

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

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this workflow.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables available to the workflow.

Variables from `connectTo` are added automatically. A run keeps the variables of the deploy that started it: a run
that waits for a week wakes up with the values it started with, not with the values of a later deploy.

## Property: `events`

- Required: no
- Type: `Array<kafka-topic | sns | sqs | kinesis-stream | dynamo-db-stream | s3 | schedule | cloudwatch-alarm | cloudwatch-log | event-bus>`

Events that start a run: schedules, event bus events, queues, file uploads and other asynchronous events.

HTTP API, load balancer, AppSync, WebSocket and function URL events wait for a response, so a workflow cannot use
them. Start the run from a function behind the API instead (`connectTo` the workflow).

Queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic`) need `runTimeout` of 1,800
seconds or less, because AWS caps runs started by an event source mapping at 30 minutes.

Choices:
- `kafka-topic` (`KafkaTopicIntegration`) — Triggers a function when new messages are available in a Kafka topic.
- `sns` (`SnsIntegration`) — Triggers a function when a new message is published to an SNS topic.. Properties: `snsTopicName?: string`, `snsTopicArn?: string`, `filterPolicy?: unknown`, `onDeliveryFailure?: SnsOnDeliveryFailure`.
- `sqs` (`SqsIntegration`) — Triggers a function when new messages are available in an SQS queue.. Properties: `sqsQueueName?: string`, `sqsQueueArn?: string`, `batchSize?: number`, `maxBatchWindowSeconds?: number`, `reportBatchItemFailures?: boolean`, `maximumConcurrency?: number`.
- `kinesis-stream` (`KinesisIntegration`) — Triggers a function when new records are available in a Kinesis Data Stream.. Properties: `kinesisStreamName?: string`, `streamArn?: string`, `consumerArn?: string`, `autoCreateConsumer?: boolean`, `maxBatchWindowSeconds?: number`, `batchSize?: number`, `startingPosition?: string: "LATEST" | "TRIM_HORIZON"`, `maximumRetryAttempts?: number`, `onFailure?: DestinationOnFailure`, `parallelizationFactor?: number`, `bisectBatchOnFunctionError?: boolean`, `reportBatchItemFailures?: boolean`.
- `dynamo-db-stream` (`DynamoDbIntegration`) — Triggers a function when items are created, updated, or deleted in a DynamoDB table.. Properties: `streamArn: string`, `maxBatchWindowSeconds?: number`, `batchSize?: number`, `startingPosition?: string`, `maximumRetryAttempts?: number`, `onFailure?: DestinationOnFailure`, `parallelizationFactor?: number`, `bisectBatchOnFunctionError?: boolean`, `reportBatchItemFailures?: boolean`.
- `s3` (`S3Integration`) — Triggers a function when files are created, deleted, or restored in an S3 bucket.. Properties: `bucketArn: string`, `s3EventType: string: "s3:ObjectCreated:*" | "s3:ObjectCreated:CompleteMultipartUpload" | "s3:ObjectCreated:Copy" | "s3:ObjectCreated:Post" | "s3:ObjectCreated:Put" | "s3:ObjectRemoved:*" | "s3:ObjectRemoved:Delete" | "s3:ObjectRemoved:DeleteMarkerCreated" | "s3:ObjectRestore:*" | "s3:ObjectRestore:Completed" | "s3:ObjectRestore:Post" | "s3:ReducedRedundancyLostObject" | "s3:Replication:*" | "s3:Replication:OperationFailedReplication" | "s3:Replication:OperationMissedThreshold" | "s3:Replication:OperationNotTracked" | "s3:Replication:OperationReplicatedAfterThreshold"`, `filterRule?: S3FilterRule`.
- `schedule` (`ScheduleIntegration`) — Triggers a function on a recurring schedule (cron jobs, periodic tasks).. Properties: `scheduleRate: string`, `enabled?: boolean`, `input?: unknown`, `inputPath?: string`, `inputTransformer?: EventInputTransformer`.
- `cloudwatch-alarm` (`AlarmIntegration`). Properties: `alarmName: string`.
- `cloudwatch-log` (`CloudwatchLogIntegration`) — Triggers a function when new log records appear in a CloudWatch log group.. Properties: `logGroupArn: string`, `filter?: string`.
- `event-bus` (`EventBusIntegration`) — Triggers a batch job when an event matching a specified pattern is received by an event bus.. Properties: `eventBusArn?: string`, `eventBusName?: string`, `useDefaultBus?: boolean`, `eventPattern: EventBusIntegrationPattern`, `onDeliveryFailure?: EventBusOnDeliveryFailure`, `input?: unknown`, `inputPath?: string`, `inputTransformer?: EventInputTransformer`.

### Example 1 (yaml)

```yaml
resources:
  nightlyReport:
    type: durable-workflow
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/workflows/nightly-report.ts
      events:
        - type: schedule
          properties:
            scheduleRate: cron(0 3 * * ? *)
```

### Example 2 (typescript)

```typescript
import { DurableWorkflow, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const nightlyReport = new DurableWorkflow({
    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/nightly-report.ts' } },
    events: [{ type: 'schedule', properties: { scheduleRate: 'cron(0 3 * * ? *)' } }]
  });
  return { resources: { nightlyReport } };
});
```

## Property: `historyRetentionDays`

- Required: no
- Type: `number`
- Default: `14`

How many days AWS keeps the history of a finished run (1 - 90).

The history holds each step's input, output and errors. The Console and `stacktape workflow` commands read it from
your AWS account. A failed run keeps its id until its history expires.

AWS lets you set this only when the workflow is created. Changing it later replaces the workflow.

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
- Default: `false`

Connects the workflow to your VPC so it can reach databases, Redis, and other VPC-only resources.

The workflow loses direct internet access, the same as a function in the VPC.

## Property: `layers`

- Required: no
- Type: `Array<string>`

Lambda layer ARNs to attach (max 5).

## Property: `logging`

- Required: no
- Type: `LambdaFunctionLogging`

Logging settings: retention and log forwarding.

Logs are sent to CloudWatch, the same as for a function.

## Property: `memory`

- Required: no
- Type: `number`
- Default: `1024`

Memory in MB (128 - 10,240). Also determines CPU power.

## Property: `reservedConcurrency`

- Required: no
- Type: `number`

How many invocations of this workflow may run at the same time.

Lambda throttles invocations above the limit and retries them later.

## Property: `runTimeout`

- Required: no
- Type: `number`
- Default: `31622400`

How long a whole run may last, in seconds, waits included.

At most 31,622,400 seconds (366 days), which is also the default: waiting costs nothing, and a short limit would
end long waits without warning. A run that exceeds it ends as timed out and raises an alert.

Set it to 1,800 seconds or less to use queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`,
`kafka-topic`).

AWS lets you set this only when the workflow is created. Changing it later replaces the workflow, and Stacktape
asks for confirmation when runs are in progress.

### Example 1 (yaml)

```yaml
resources:
  resizeImages:
    type: durable-workflow
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/workflows/resize-images.ts
      runTimeout: 1800
      events:
        - type: sqs
          properties:
            sqsQueueName: uploads
  uploads:
    type: sqs-queue
```

### Example 2 (typescript)

```typescript
import { DurableWorkflow, SqsQueue, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const uploads = new SqsQueue({});
  const resizeImages = new DurableWorkflow({
    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/resize-images.ts' } },
    runTimeout: 1800,
    events: [{ type: 'sqs', properties: { sqsQueueName: 'uploads' } }]
  });
  return { resources: { uploads, resizeImages } };
});
```

## Property: `runtime`

- Required: no
- Type: `string: "nodejs22.x" | "nodejs24.x" | "python3.13" | "python3.14"`

The language runtime.

Durable workflows support Node.js 22 and 24 and Python 3.13 and 3.14. Stacktape picks the runtime from the
entry file when you leave this out.

## Property: `storage`

- Required: no
- Type: `number`
- Default: `512`

Temporary disk space in MB at `/tmp` (512 - 10,240).

## Property: `tags`

- Required: no
- Type: `Array<CloudformationTag>`

Additional tags for the workflow's function.

Tags help with cost tracking in AWS Cost Explorer. Up to 50 tags.

## Property: `timeout`

- Required: no
- Type: `number`
- Default: `300`

How long one invocation may run, in seconds (at most 1,800).

A run is made of invocations. Each invocation replays the finished steps from their recorded results and runs
steps until the workflow waits or ends. This limit applies to one invocation, not to the whole run: a run that
waits for three days still needs only a few seconds per invocation. For the whole run, see `runTimeout`.

## Property: `volumeMounts`

- Required: no
- Type: `Array<efs | s3files>`

Persistent storage volumes (EFS or S3 Files) mounted into the workflow.

Requires `joinDefaultVpc: true`.

Choices:
- `efs` (`LambdaEfsMount`). Properties: `efsFilesystemName: string`, `rootDirectory?: string`, `mountPath: string`.
- `s3files` (`LambdaS3FilesMount`). Properties: `accessPointArn: option-1 | option-2`, `mountPath: string`.
