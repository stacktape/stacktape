# PrivateServiceProps API Reference

Resource type: `private-service`

## TypeScript definition

```typescript
import type { BuildpackCwImagePackaging, ContainerEfsMount, ContainerHealthCheck, ContainerWorkloadContainerLogging, ContainerWorkloadResourcesConfig, ContainerWorkloadScaling, DockerfileCwImagePackaging, EnvironmentVar, JsBundleCwImagePackaging, PrebuiltCwImagePackaging, PrivateServiceLoadBalancing, ReleaseCommand, SecretEnvironmentVar, ServiceHelperContainer, StpIamRoleStatement, TracingOptions } from 'stacktape';

type PrivateServiceProps = {
  /** Configures the container image for the service. */
  packaging: PrivateServicePackaging;
  /** CPU, memory, and compute engine for the container. */
  resources: ContainerWorkloadResourcesConfig;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Allow SSH-like access to running containers for debugging. */
  enableRemoteSessions?: boolean;
  /** Environment variables injected into the container at runtime. */
  environment?: Array<EnvironmentVar>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Health check that auto-replaces unhealthy containers. */
  internalHealthCheck?: ContainerHealthCheck;
  /** How traffic reaches this service from other resources. */
  loadBalancing?: PrivateServiceLoadBalancing;
  /** Logging configuration. */
  logging?: ContainerWorkloadContainerLogging;
  /** Port this service listens on. Injected as the `PORT` env var. */
  port?: number;
  /** Protocol for metrics collection. Set to enable protocol-specific metrics (e.g., HTTP 5xx tracking). */
  protocol?: "grpc" | "http" | "http2";
  /** Run a command once on each deploy, in the deployed image, before any workload gets the new code. */
  releaseCommand?: PrivateServiceReleaseCommand;
  /** Auto-scaling: add/remove container instances based on demand. */
  scaling?: ContainerWorkloadScaling;
  /** Sensitive environment variables fetched by the container runtime.

Values must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for
secrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features
are useful. */
  secrets?: Array<SecretEnvironmentVar>;
  /** Helper containers that run alongside the main container. */
  sideContainers?: Array<ServiceHelperContainer>;
  /** Seconds to wait for graceful shutdown before force-killing the container. */
  stopTimeout?: number;
  /** Distributed tracing for this service. */
  tracing?: PrivateServiceTracing;
  /** Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT. */
  usePrivateSubnetsWithNAT?: boolean;
  /** Persistent EFS volumes shared across containers and restarts. */
  volumeMounts?: Array<ContainerEfsMount>;
};

/** Union choices used by the properties above. */
type PrivateServicePackaging =
  | JsBundleCwImagePackaging
  | PrebuiltCwImagePackaging
  | DockerfileCwImagePackaging
  | BuildpackCwImagePackaging;

type PrivateServiceReleaseCommand =
  | ReleaseCommand
  | "option-2";

type PrivateServiceTracing =
  | TracingOptions
  | "option-2";
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | prebuilt-image | dockerfile | buildpack`

Configures the container image for the service.

Choices:
- `js-bundle` (`JsBundleCwImagePackaging`) — Builds a container image from a bundled JavaScript or TypeScript entry file.. Properties: `requiresGlibcBinaries?: boolean`, `customDockerBuildCommands?: Array<string>`, `runtime?: string: "bun" | "deno" | "node"`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `prebuilt-image` (`PrebuiltCwImagePackaging`) — Uses a pre-built container image.. Properties: `repositoryCredentialsSecretArn?: string`, `entryPoint?: Array<string>`, `image: string`, `command?: Array<string>`.
- `dockerfile` (`DockerfileCwImagePackaging`) — Builds a container image from your own Dockerfile.. Properties: `entryPoint?: Array<string>`, `dockerfilePath?: string`, `buildContextPath: string`, `buildArgs?: Array<DockerBuildArg>`, `command?: Array<string>`.
- `buildpack` (`BuildpackCwImagePackaging`) — Builds a container image from a project directory without a Dockerfile.. Properties: `sourceDirectoryPath?: string`, `startCommand?: string`, `buildCommand?: string`, `installCommand?: string`, `packages?: unknown`, `aptPackages?: Array<string>`, `buildEnvironment?: Array<EnvironmentVar>`, `railpackConfig?: unknown`.

## Property: `resources`

- Required: yes
- Type: `ContainerWorkloadResourcesConfig`

CPU, memory, and compute engine for the container.

Two compute engines:

**Fargate** (default): Serverless — just specify `cpu` and `memory`.
**EC2**: Specify `instanceTypes` for more control and potentially lower cost.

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

## Property: `enableRemoteSessions`

- Required: no
- Type: `boolean`
- Default: `false`

Allow SSH-like access to running containers for debugging.

Enables `stacktape container shell` to open an interactive shell inside the container.
Adds a small SSM agent that uses minimal CPU/memory.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables injected into the container at runtime.

Use for configuration like API keys, feature flags, or secrets.
Variables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

## Property: `internalHealthCheck`

- Required: no
- Type: `ContainerHealthCheck`

Health check that auto-replaces unhealthy containers.

If a container fails the health check, it's terminated and replaced automatically.

## Property: `loadBalancing`

- Required: no
- Type: `PrivateServiceLoadBalancing`
- Default: `service-connect`

How traffic reaches this service from other resources.

**`service-connect`** (default, ~$0.50/mo): Direct container-to-container. Cheapest option.
Only reachable from other container-based resources in the stack.
**`application-load-balancer`** (~$18/mo): HTTP load balancer. Reachable from any VPC resource.

## Property: `logging`

- Required: no
- Type: `ContainerWorkloadContainerLogging`

Logging configuration.

Container output (`stdout`/`stderr`) is automatically sent to CloudWatch and retained for 90 days.
View logs with `stacktape logs` or in the Stacktape Console.

## Property: `port`

- Required: no
- Type: `number`
- Default: `3000`

Port this service listens on. Injected as the `PORT` env var.

## Property: `protocol`

- Required: no
- Type: `string: "grpc" | "http" | "http2"`

Protocol for metrics collection. Set to enable protocol-specific metrics (e.g., HTTP 5xx tracking).

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, in the deployed image, before any workload gets the new code.

Use it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment
variables, secrets, IAM role and network access as this service. The deploy waits for the task, prints its logs, and
stops if the command fails, so the running version keeps serving.

The old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

## Property: `scaling`

- Required: no
- Type: `ContainerWorkloadScaling`

Auto-scaling: add/remove container instances based on demand.

Traffic is automatically distributed across all running containers.

## Property: `secrets`

- Required: no
- Type: `Array<SecretEnvironmentVar>`

Sensitive environment variables fetched by the container runtime.

Values must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for
secrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features
are useful.

## Property: `sideContainers`

- Required: no
- Type: `Array<ServiceHelperContainer>`

Helper containers that run alongside the main container.

**`run-on-init`**: Runs to completion before the main container starts (e.g., database migrations).
**`always-running`**: Runs for the entire lifecycle (e.g., log forwarders, monitoring agents).
Can reach the main container via `localhost`.

## Property: `stopTimeout`

- Required: no
- Type: `number`
- Default: `30`

Seconds to wait for graceful shutdown before force-killing the container.

The container receives `SIGTERM` first, then `SIGKILL` after this timeout. Must be 2-120.

A full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy
up to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the
background. Services with a gradual `deployment` (blue/green) default to 2 seconds.

## Property: `tracing`

- Required: no
- Type: `TracingOptions | option-2`

Distributed tracing for this service.

Overrides the stack-wide `stackConfig.tracing` setting: `false` opts this service out, `true`
opts it in with the stack-wide sampling, an object opts it in with its own settings.

When enabled, Stacktape runs an OpenTelemetry collector as a sidecar container and points the
service's OpenTelemetry SDK at it (`http://localhost:4318`) through standard `OTEL_*`
environment variables. The service needs the OpenTelemetry SDK in the application (any
language) — spans it emits are picked up without further configuration.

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

## Property: `volumeMounts`

- Required: no
- Type: `Array<ContainerEfsMount>`

Persistent EFS volumes shared across containers and restarts.

Data stored in EFS volumes persists even when containers are replaced.
Multiple containers can mount the same volume. All data is encrypted in transit.
