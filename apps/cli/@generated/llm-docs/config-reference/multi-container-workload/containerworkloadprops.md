# ContainerWorkloadProps API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
import type { ContainerWorkloadContainer, ContainerWorkloadDeploymentConfig, ContainerWorkloadResourcesConfig, ContainerWorkloadScaling, ReleaseCommand, StpIamRoleStatement, TracingOptions } from 'stacktape';

type ContainerWorkloadProps = {
  /** Containers in this workload. They share compute resources and scale together. */
  containers: Array<ContainerWorkloadContainer>;
  /** CPU, memory, and compute engine (Fargate or EC2). */
  resources: ContainerWorkloadResourcesConfig;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Gradual traffic shifting (canary/linear) for safe deployments. Requires an ALB integration. */
  deployment?: ContainerWorkloadDeploymentConfig;
  /** Enable `stacktape container shell` for interactive shell access to running containers. */
  enableRemoteSessions?: boolean;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Run a command once on each deploy, in the deployed image, before any workload gets the new code. */
  releaseCommand?: ContainerWorkloadReleaseCommand;
  /** Auto-scaling: how many instances and when to add/remove them. */
  scaling?: ContainerWorkloadScaling;
  /** Distributed tracing for this workload. */
  tracing?: ContainerWorkloadTracing;
  /** Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT. */
  usePrivateSubnetsWithNAT?: boolean;
};

/** Union choices used by the properties above. */
type ContainerWorkloadReleaseCommand =
  | ReleaseCommand
  | "option-2";

type ContainerWorkloadTracing =
  | TracingOptions
  | "option-2";
```

## Property: `containers`

- Required: yes
- Type: `Array<ContainerWorkloadContainer>`

Containers in this workload. They share compute resources and scale together.

## Property: `resources`

- Required: yes
- Type: `ContainerWorkloadResourcesConfig`

CPU, memory, and compute engine (Fargate or EC2).

**Fargate** (set `cpu` + `memory`): Serverless, no servers to manage.
**EC2** (set `instanceTypes`): Choose specific instance types for more control or GPU access.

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
- Type: `ContainerWorkloadDeploymentConfig`

Gradual traffic shifting (canary/linear) for safe deployments. Requires an ALB integration.

## Property: `enableRemoteSessions`

- Required: no
- Type: `boolean`

Enable `stacktape container shell` for interactive shell access to running containers.

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, in the deployed image, before any workload gets the new code.

Use it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment
variables, secrets, IAM role and network access as the chosen container. The deploy waits for the task, prints its
logs, and stops if the command fails, so the running version keeps serving.

The old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

## Property: `scaling`

- Required: no
- Type: `ContainerWorkloadScaling`

Auto-scaling: how many instances and when to add/remove them.

## Property: `tracing`

- Required: no
- Type: `TracingOptions | option-2`

Distributed tracing for this workload.

Overrides the stack-wide `stackConfig.tracing` setting: `false` opts this workload out, `true`
opts it in with the stack-wide sampling, an object opts it in with its own settings.

When enabled, Stacktape runs an OpenTelemetry collector as an additional container in the task
and points every container's OpenTelemetry SDK at it (`http://localhost:4318`) through standard
`OTEL_*` environment variables. The containers need the OpenTelemetry SDK in the application (any
language) — spans they emit are picked up without further configuration.

Traces are stored in your AWS account via X-Ray Transaction Search; see `stackConfig.tracing`
for the account-level effects.

Choices:
- `TracingOptions` (`TracingOptions`). Properties: `enabled?: boolean`, `samplingRate?: number`.
- `option-2`

## Property: `usePrivateSubnetsWithNAT`

- Required: no
- Type: `boolean`
- Default: `false`

Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT.

What you get: the container has no public IP, and all of its outbound internet traffic leaves through the stack's
NAT with one static Elastic IP per availability zone (useful when a third party allowlists your IPs).

Requires `stackConfig.nat` (`ec2`, `ha-ec2` or `gateway`); the cost depends on that choice, and `gateway` adds a
per-GB processing fee on top. Workloads that only talk to AWS services and other stack resources do not need it.
