# Worker Service

A `WorkerService` runs an always-on ECS Fargate (or EC2) container inside your VPC with no public URL and no load balancer. Use it for queue consumers, stream processors, polling loops, and background tasks that keep persistent connections to databases or queues.

**Pricing:** In `us-east-1`, `x86_64` Fargate compute runs from ~$7.29/month (0.25 vCPU) to ~$466/month (16 vCPU), plus ~$1.60/month per 512 MB of memory. Stacktape requires at least one worker task, so idle tasks keep billing. ARM (`arm64`) tasks cost ~20% less.

## When to use

Use a worker service when a background process should stay running continuously with warm connections and no inbound HTTP endpoint: SQS or Kinesis consumers, database sync loops, background job runners, and interval pollers.

At least one task bills 24/7. If work arrives sporadically with long idle gaps, a [Lambda function](/resources/compute/lambda-function) scales to zero. If a job has a clear start and finish, use a [batch job](/resources/compute/batch-job).

## When NOT to use

| Scenario | Use instead |
|----------|-------------|
| Container needs a public HTTPS URL, TLS, custom domain, or CDN | [Web service](/resources/compute/web-service) |
| Container is addressed by name from other stack resources (request/response) | [Private service](/resources/compute/private-service) |
| Work runs to completion (finite jobs, data pipelines) | [Batch job](/resources/compute/batch-job) |
| Event-driven code that benefits from scale-to-zero billing | [Lambda function](/resources/compute/lambda-function) |
| Multiple peer containers with separate traffic routing or explicit startup ordering | [Multi-container workload](/resources/compute/multi-container-workload) |

## Basic example

A minimal worker service needs `packaging` (how to build the container image) and `resources` (CPU and memory). No traffic configuration is needed because a worker service has no public endpoint.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/worker.ts'
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: { worker }
  };
});
```


`cpu: 0.5` allocates 0.5 vCPU and `memory: 1024` allocates 1024 MB of memory for the Fargate task. Supported `cpu` values are `0.25`, `0.5`, `1`, `2`, `4`, `8`, and `16`, and the `memory` value must be compatible with the chosen CPU tier (for example, 0.5 vCPU supports 1024–4096 MB). `JsBundleImagePackaging` bundles the entry file and builds a container image from it.

## Compute resources

`resources` supports two compute engines: **Fargate** (default) and **EC2**. Start with Fargate unless you need a specific EC2 instance family or GPU.

### Fargate

Set `cpu` and `memory` to size the task. Set `architecture: 'arm64'` for AWS Graviton (~20% cheaper than the default `'x86_64'`). `architecture` applies only to Fargate and fails validation if combined with `instanceTypes`.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: {
      cpu: 1,
      memory: 2048,
      architecture: 'arm64'
    }
  });

  return { resources: { worker } };
});
```


Valid Fargate CPU/memory combinations:

| vCPU | Memory range |
|------|-------------|
| 0.25 | 512–2048 MB |
| 0.5 | 1024–4096 MB |
| 1 | 2048–8192 MB |
| 2 | 4096–16384 MB |
| 4 | 8192–30720 MB |
| 8 | 16384–61440 MB |
| 16 | 32768–122880 MB |

Start with Fargate for most workers and adjust the task size after observing real CPU and memory utilization in the [Stacktape Console](/stacktape-console/console-overview) or through [`stacktape metrics`](/cli/metrics).

### EC2

EC2 mode sets `instanceTypes` instead of `cpu`/`memory`, preferring types in the order listed. Set `enableWarmPool: true` (requires a single instance type in `instanceTypes`) to keep pre-initialized instances in a `Stopped` warm pool for faster scale-out; EBS storage still costs money while instances are stopped. The pool can be empty when the group has reached `scaling.maxInstances`.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: {
      instanceTypes: ['c6g.large'],
      enableWarmPool: true
    }
  });

  return { resources: { worker } };
});
```


Use EC2 when you need a specific instance family (for example, compute-optimized `c6g` for CPU-bound processing), GPU instances, or when sustained high utilization makes EC2 pricing more favorable than Fargate per-second billing.


## Feature Comparison

| Feature | Fargate | EC2 |
| --- | --- | --- |
| Configuration | Set cpu + memory | Set instanceTypes |
| Server management | None (serverless) | Auto-managed instances |
| ARM support | architecture: 'arm64' | Use ARM instance type (e.g. c6g) |
| Warm pool | no | yes |
| Best for | Most workers | Sustained compute, GPUs, specific instance needs |


### Spot instances

Set `resources.useSpotInstances` to run instances on Fargate Spot, spare AWS capacity at a lower price that AWS can take back at any time. `true` runs every instance on Spot and is allowed only on a stage known to be non-production; `{ onDemandInstances: 1 }` makes ECS place that many instances on normal capacity first and is allowed on every stage. Nothing falls back to normal capacity when Spot runs out. [How Spot works and when Stacktape allows it](/resources/compute/web-service#spot-instances).

## Scaling

A worker service scales horizontally by running multiple parallel container instances for background processing. By default, both `minInstances` and `maxInstances` are `1`, meaning a single container runs at all times. Set `maxInstances` higher and configure a `scalingPolicy` to auto-scale based on CPU or memory utilization.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    scaling: {
      minInstances: 2,
      maxInstances: 8,
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 70,
        keepAvgMemoryUtilizationUnder: 80
      }
    }
  });

  return { resources: { worker } };
});
```


`keepAvgCpuUtilizationUnder` (default `80`) and `keepAvgMemoryUtilizationUnder` (default `80`) are target-tracking policies: ECS scales out when average utilization exceeds the target and scales in when both policies allow it. Lower the CPU target (for example, to `60`) to leave room for bursts. If CPU stays low while work queues up, raising its target won’t trigger more workers.


> **Warning:** A high `minInstances` keeps containers running and billing at all times. Start with a conservative minimum and increase only after confirming that your downstream systems (databases, APIs, queues) can handle the extra concurrency from multiple parallel consumers.


## Packaging

A worker service uses container packaging to build or reference its image. Stacktape supports four container packaging types. Start with `js-bundle` for a JavaScript or TypeScript worker and `buildpack` for other languages. Switch to a different type when you need tighter control over the base image, system packages or build process.

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. Detects Node.js frameworks, Python, Go, Rust, Java, PHP, Ruby, .NET and more. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the base image, system packages, build steps, entrypoint and command |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Deploy an image already built by another pipeline or stored in a registry |

Use `js-bundle` or `buildpack` when you want Stacktape to build the image from source, `dockerfile` when the worker needs system packages (such as `ffmpeg`, `puppeteer`, or CUDA libraries), and `prebuilt-image` when another pipeline already publishes the image.

## Connecting resources

Use `connectTo` to give a worker service access to other resources in your stack. Stacktape automatically grants IAM permissions, opens security-group rules for databases and Redis, and injects environment variables with connection details. Variable names follow the `STP_[RESOURCE_NAME]_[PARAM]` pattern.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  SqsQueue,
  RelationalDatabase,
  RdsEnginePostgres,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const jobsQueue = new SqsQueue({});
  const mainDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: "$Secret('my-db-password')" },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    connectTo: [jobsQueue, mainDatabase]
  });

  return { resources: { jobsQueue, mainDatabase, worker } };
});
```


With the config above, the worker container receives these environment variables at runtime:

- `STP_JOBS_QUEUE_ARN`, `STP_JOBS_QUEUE_NAME`, `STP_JOBS_QUEUE_URL` (from the SQS queue)
- `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT` (from the relational database)

See [connecting resources](/configuration/connecting-resources) for all injected variables per resource type. Use `iamRoleStatements` for AWS services not modeled as Stacktape resources (such as Bedrock or Rekognition).

## Health checks

An internal health check auto-replaces containers that are still running but no longer healthy. ECS periodically runs the configured command inside the container; if the check fails for the configured number of `retries`, the container is terminated and replaced.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    internalHealthCheck: {
      healthCheckCommand: ['CMD-SHELL', 'node ./healthcheck.js'],
      intervalSeconds: 30,
      timeoutSeconds: 5,
      retries: 3,
      startPeriodSeconds: 60
    }
  });

  return { resources: { worker } };
});
```


`healthCheckCommand` runs inside the container (exit code `0` = healthy). Defaults: `intervalSeconds` `30` (range 5–300), `timeoutSeconds` `5` (range 2–60), `retries` `3` (range 1–10). `startPeriodSeconds` (range 0–300) ignores failures during startup while the worker initializes connections.

Add an `internalHealthCheck` when a worker can hang or deadlock without exiting. Skip it for simple workers whose process exits on error, because ECS already replaces crashed containers automatically.

## Graceful shutdown

The `stopTimeout` property controls how long ECS waits between sending `SIGTERM` and `SIGKILL` during container shutdown. The value must be 2–120 seconds. The default is 30 seconds. A full deployment waits until the old workers have stopped. A [fast deployment](/deployment-and-lifecycle/deploying-stacks#fast-deployments) (only code changed) finishes once the new workers have passed their `internalHealthCheck`, or, without one, once ECS counts them healthy, 40 seconds after they start running. It lets the old ones shut down in the background.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    stopTimeout: 60
  });

  return { resources: { worker } };
});
```


The default 30 seconds suits workers that process a message in under about 20 seconds and stop taking new messages after receiving `SIGTERM`. Increase `stopTimeout` for queue consumers that need longer to finish the current message, flush telemetry, or release distributed locks. A worker that ignores `SIGTERM` keeps running for the whole timeout, so handle the signal and exit once the current work is done.

## Side containers

Use `sideContainers` to run helper containers alongside the main worker in the same ECS task:

- **`run-on-init`:** must exit with code `0` before the main container starts (migrations, setup). Marked non-essential so exiting cleanly does not restart the task.
- **`always-running`:** runs alongside the main container for the task's lifetime (log forwarders, monitoring agents) and can talk over `localhost` on Fargate. Marked essential, so if it crashes ECS replaces the entire task.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  JsBundleImagePackaging,
  DockerfilePackaging
} from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 1, memory: 2048 },
    sideContainers: [
      {
        name: 'migrate',
        containerType: 'run-on-init',
        packaging: new DockerfilePackaging({
          buildContextPath: './migrations'
        })
      },
      {
        name: 'log-forwarder',
        containerType: 'always-running',
        packaging: new DockerfilePackaging({
          buildContextPath: './log-forwarder'
        })
      }
    ]
  });

  return { resources: { worker } };
});
```


Each side container must have a unique `name` within the workload and its own `packaging` configuration. Side containers share the CPU and memory allocated by `resources` with the main container. If your use case needs multiple peer containers with independent traffic routing or per-container configuration at the top level, use [multi-container workload](/resources/compute/multi-container-workload) instead.

## EFS storage

Mount an [EFS filesystem](/resources/storage/efs-filesystem) when files must survive container replacement or be shared across worker instances (for example, ML model files or large intermediate results).


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  EfsFilesystem,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const sharedData = new EfsFilesystem({});

  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    connectTo: [sharedData],
    volumeMounts: [
      {
        type: 'efs',
        properties: {
          efsFilesystemName: 'sharedData',
          mountPath: '/mnt/shared',
          rootDirectory: '/workers'
        }
      }
    ]
  });

  return { resources: { sharedData, worker } };
});
```


`mountPath` is the absolute path inside the container where the volume appears, and `rootDirectory` (default `'/'`) limits the mount to a subdirectory. Skip EFS when the state belongs in a database, queue, or S3 bucket, because EFS adds network latency and separate storage charges.

## Private subnets with NAT

Set `usePrivateSubnetsWithNAT: true` to run the worker in private subnets without public IPs, routing outbound internet traffic through the stack's NAT (`stackConfig.nat`) so external services see static Elastic IPs (one for `ec2`, or one per availability zone for `ha-ec2` and `gateway`). When `false` (default), containers run in public subnets with direct outbound internet access and no NAT cost.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    usePrivateSubnetsWithNAT: true
  });

  return { resources: { worker } };
});
```


**Cost:** requires `stackConfig.nat`: `ec2` (one Stacktape-managed NAT instance, ~$7/month, no failover), `ha-ec2` (one per availability zone with automatic failover, ~$7/month per zone, no per-GB fee, ~1 minute of failed outbound calls if an instance dies), or `gateway` (AWS NAT Gateways, ~$32/month per zone plus per-GB data processing fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).

Enable this only when external APIs require fixed allowlisted egress IPs or security policy forbids public IPs on containers. Leave it off for workers that only talk to AWS services and other stack resources.

## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically with 90-day default retention. View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview). Set `logging.retentionDays` to a supported CloudWatch retention period (for example, `7`, `30`, or `90` days), disable logging with `logging.disabled: true`, or configure [log forwarding](/observability/log-forwarding).

## Remote sessions

Remote sessions are disabled by default. Set `enableRemoteSessions: true` to turn on ECS Exec for the service and grant the task role the SSM permissions needed by [`stacktape container shell`](/cli/container-session).


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    enableRemoteSessions: true
  });

  return { resources: { worker } };
});
```


Enable remote sessions on dev or staging when debugging stuck workers, inspecting environment variables, or checking mounted EFS files. On production, rely on logs and metrics unless temporary shell access is needed.

## FAQ

### Can a worker service scale to zero?

No. `minInstances` must be at least `1`, so at least one task bills continuously. For scale-to-zero, use a [Lambda function](/resources/compute/lambda-function).

### How much does an ECS Fargate worker service cost?

In `us-east-1`, `x86_64` Fargate compute runs from ~$7.29/month (0.25 vCPU) to ~$466/month (16 vCPU), plus ~$1.60/month per 512 MB of memory. `arm64` cuts compute cost by ~20%. See [managing costs](/managing-costs/overview).

### Worker service vs Lambda function — when should I use each?

Use a worker service for long-running processes, polling loops, or steady queue consumers that benefit from warm connections. Use a [Lambda function](/resources/compute/lambda-function) for bursty or infrequent event-driven work where scale-to-zero matters more than persistent connections.

### How do I run database migrations before my worker starts?

Add a `sideContainers` entry with `containerType: 'run-on-init'`. It must exit with code `0` before the main container starts (see [side containers](#side-containers)).

### How do I debug a running worker service?

Inspect logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview), check CPU and memory with [`stacktape metrics`](/cli/metrics), or enable `enableRemoteSessions` and run [`stacktape container shell`](/cli/container-session).

### What happens when a worker service container crashes?

ECS automatically replaces containers that exit unexpectedly. If `internalHealthCheck` is configured, ECS also replaces running containers that fail the check repeatedly (catching hung or deadlocked processes).

### Why is my worker killed mid-task during a deploy or scale-in?

ECS sends `SIGTERM`, waits `stopTimeout` (default `30` seconds, max `120`), then sends `SIGKILL`. Raise `stopTimeout` and handle `SIGTERM` in your worker so it stops pulling new messages and finishes in-flight work before exiting. See [graceful shutdown](#graceful-shutdown).

## API Reference


### Definition: `WorkerServiceProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/worker-service` with definition name `WorkerServiceProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| prebuilt-image \| dockerfile \| buildpack` | - |
| `resources` | yes | `ContainerWorkloadResourcesConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `enableRemoteSessions` | no | `boolean` | `false` |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `internalHealthCheck` | no | `ContainerHealthCheck` | - |
| `logging` | no | `ContainerWorkloadContainerLogging` | - |
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| option-2` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |
| `volumeMounts` | no | `Array<ContainerEfsMount>` | - |


## Referenceable parameters


## Referenceable Parameters: `worker-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
