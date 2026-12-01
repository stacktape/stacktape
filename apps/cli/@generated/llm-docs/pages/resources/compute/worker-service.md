# Worker Service

A Stacktape worker service runs an always-on container inside your VPC with no public URL. Use it for background workers, queue consumers, polling loops, and internal tasks that need persistent access to databases, queues, or other stack resources. Under the hood, it runs as an ECS Fargate (or EC2) service.

**Pricing context:** Fargate vCPU billing ranges from ~$7.29/month per 0.25 vCPU to ~$466/month per 16 vCPU, plus memory from ~$1.60/month per 512 MB to ~$384/month per 120 GB. Idle tasks still bill — Fargate cannot scale to zero. ARM (`arm64`) tasks cost ~20% less than x86.

## When to use

A worker service fits when a process must stay alive continuously and does not need an inbound public endpoint. Typical use cases include SQS queue consumers, Kinesis stream processors, database sync loops, background job runners, and containers that poll an external API on an interval. The always-on model keeps clients warm, connections open, and processing latency low — work starts the moment it arrives rather than waiting for a cold start.

The tradeoff is cost: at least one running container task bills continuously. If work arrives in unpredictable bursts with long idle gaps, a [Lambda function](/resources/compute/lambda-function) gives you per-invocation billing with scale-to-zero. If your process has a clear start and finish, a [batch job](/resources/compute/batch-job) is a better fit.

## When NOT to use

A Stacktape worker service is not the right fit when the workload needs inbound traffic routing, has a finite execution lifecycle, or benefits from scale-to-zero billing. Choose a more targeted resource type in those cases.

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

A worker service supports two compute engines through the `resources` property: **Fargate** (serverless) and **EC2** (self-managed instances). Most teams should start with Fargate because there are no instances to manage — you specify CPU, memory, and optionally architecture, and AWS handles the underlying capacity.

### Fargate

Fargate is the default compute engine. Set `cpu` and `memory` to size the task. Optionally set `architecture` to `'arm64'` to run on Graviton processors, which cost ~20% less than x86 and work well when your image and native dependencies support ARM. The default architecture is `'x86_64'`.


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

EC2 mode uses `instanceTypes` instead of `cpu`/`memory`. The first instance type in the list is preferred and instances are auto-managed. Set `enableWarmPool: true` to keep pre-initialized instances ready for faster scaling.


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


Use EC2 when you need a specific instance family (for example, compute-optimized `c6g` for CPU-bound processing), GPU instances, or when sustained high utilization makes EC2 pricing more favorable than Fargate per-second billing. For most background workers, Fargate is simpler and the cost difference is small.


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


`keepAvgCpuUtilizationUnder` (default `80`) and `keepAvgMemoryUtilizationUnder` (default `80`) are target-tracking policies — ECS adds instances when average utilization exceeds the target and removes them when it drops. For queue-processing workers, CPU utilization typically correlates well with queue depth. Lower the CPU target (for example, `60`) when you need more headroom for bursty workloads; raise it when the worker is I/O-bound and CPU stays low even under load.


> **Warning:** A high `minInstances` keeps containers running and billing at all times. Start with a conservative minimum and increase only after confirming that your downstream systems (databases, APIs, queues) can handle the extra concurrency from multiple parallel consumers.


## Packaging

A worker service uses container packaging to build or reference its image. Stacktape supports four container packaging types. Start with `js-bundle` for a JavaScript or TypeScript worker and `buildpack` for other languages. Switch to a different type when you need tighter control over the base image, system packages or build process.

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. Detects Node.js frameworks, Python, Go, Rust, Java, PHP, Ruby, .NET and more. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the base image, system packages, build steps, entrypoint and command |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Deploy an image already built by another pipeline or stored in a registry |

`js-bundle` and `buildpack` are the shortest path for teams that own source code and want Stacktape to handle image creation. `dockerfile` gives the most control and is the right choice when the worker needs specific system-level dependencies (for example, `ffmpeg`, `puppeteer`, or CUDA libraries). Prebuilt image skips the build step entirely, useful when a platform team publishes hardened images that application teams consume.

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

- `STP_JOBS_QUEUE_ARN`, `STP_JOBS_QUEUE_NAME`, `STP_JOBS_QUEUE_URL` — from the SQS queue
- `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT` — from the relational database

Your application code reads these values from `process.env` (or your language's equivalent) without managing credentials or network rules manually. See [connecting resources](/configuration/connecting-resources) for the full list of injected variables by resource type.

Use `iamRoleStatements` only for permissions not covered by `connectTo`, such as calling an AWS service that is not modeled as a Stacktape resource (for example, Amazon Bedrock or Rekognition).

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


`healthCheckCommand` is the command ECS runs inside the container — exit code `0` means healthy, anything else means unhealthy. `intervalSeconds` (default `30`, range 5–300) controls how often the check runs. `retries` (default `3`, range 1–10) sets how many consecutive failures trigger replacement. `startPeriodSeconds` (range 0–300) is a grace period after container start during which failures are not counted — set this to at least the time your worker needs to initialize connections and warm up.

**When to enable:** Add a health check when the worker process can hang without exiting — for example, a polling loop that loses its queue connection but keeps the event loop alive, or a worker with a deadlocked thread pool.

**When the default is fine:** Skip health checks for simple workers where process exit already signals failure clearly. ECS automatically replaces crashed containers regardless of health check configuration.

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

A worker service can run helper containers alongside the main worker container using `sideContainers`. Two types are available:

- **`run-on-init`** — must exit with code 0 before the main container starts. Use for database migrations, schema validation, or one-time setup steps.
- **`always-running`** — runs for the entire worker service lifecycle alongside the main container. Use for log forwarders, monitoring agents, or helper processes that communicate with the main container over `localhost`.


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

A worker service can mount an [EFS filesystem](/resources/storage/efs-filesystem) for persistent, shared file storage. Data in EFS survives container replacement, and multiple container instances can mount the same volume concurrently. This is useful when a worker needs to read or write files that must persist across task restarts — for example, ML model files, shared configuration, or intermediate processing results.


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


`mountPath` is the absolute path inside the container where the volume appears. `rootDirectory` (default `'/'`) restricts the mount to a subdirectory within the EFS filesystem. Skip EFS when the worker's state belongs in a database, queue, or S3 bucket — EFS adds network I/O latency and its own storage cost model.

## Private subnets with NAT

Set `usePrivateSubnetsWithNAT: true` to deploy the worker service in private subnets and route all outbound internet traffic through a NAT Gateway. The NAT Gateway provides a static Elastic IP per availability zone — useful when an external service requires IP whitelisting. When `usePrivateSubnetsWithNAT` is `false` (the default), the container has direct outbound internet access without NAT.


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


**Cost:** the flag requires `stackConfig.nat`. `ec2` is one Stacktape-managed NAT instance (~$7/month, no failover), `ha-ec2` one per availability zone with automatic failover (~$7/month per zone, no per-GB fee, about a minute of failed outbound calls when an instance dies), `gateway` NAT Gateways (~$32/month per zone plus data processing fees); see [VPC and networking](/configuration/connecting-resources#vpc-and-networking).

**When to enable:** Only when you need fixed outbound IPs for allowlisting with external APIs or payment providers, or when your security policy requires that containers never have public IPs.

**When the default is fine:** Most workers communicate only with AWS services and other stack resources, which don't require NAT. The default (`usePrivateSubnetsWithNAT: false`) handles outbound traffic without the extra NAT Gateway cost.

## Logging

Container output (`stdout`/`stderr`) is automatically sent to CloudWatch Logs and retained for 90 days by default. View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview). Adjust retention with `logging.retentionDays` — supported values range from 1 day to 3653 days (10 years). Set `logging.disabled: true` only when CloudWatch logging is intentionally not needed.

For most worker services, keep logging enabled and make log output structured enough to identify the job ID, queue message, or resource the worker was processing. Forward logs to external services (Datadog, Splunk) using [log forwarding](/observability/log-forwarding).

## Remote sessions

Set `enableRemoteSessions: true` to allow interactive shell access to running worker containers through [`stacktape container shell`](/cli/container-session). Stacktape adds a small SSM agent sidecar that uses minimal CPU and memory. Remote sessions are disabled by default.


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


**When to enable:** Useful for debugging stuck workers, inspecting environment variables, or validating mounted EFS files in a deployed stage. Consider enabling on development and staging stages where the debugging value outweighs the small resource overhead.

**When to skip:** Production stages where you rely on logs and metrics for observability. Remote shell access is best treated as a temporary debugging tool, not a standard operational workflow.

## FAQ

### Can a worker service scale to zero?

No. A worker service is an always-on resource and Fargate cannot scale to zero — at least one task bills continuously. The minimum `minInstances` is 1. If you need scale-to-zero billing, use a [Lambda function](/resources/compute/lambda-function) for event-driven workloads.

### How much does an ECS Fargate worker service cost?

Fargate bills per vCPU-second and per GB-second for each running task. Costs range from ~$7.29/month for 0.25 vCPU to ~$466/month for 16 vCPU, plus memory from ~$1.60/month per 512 MB. Idle containers still bill because Fargate cannot scale to zero. ARM (`arm64`) architecture reduces costs by ~20%. See [managing costs](/managing-costs/overview) for tracking and optimization.

### Worker service vs Lambda function — when should I use each?

Use a worker service for long-running processes, polling loops, or consumers that need warm connections and continuous availability. Use a [Lambda function](/resources/compute/lambda-function) for event-driven work with variable load where per-invocation billing and scale-to-zero matter more than connection warmth. Workers excel at steady throughput; Lambda excels at bursty, unpredictable workloads.

### How do I run database migrations before my worker starts?

Use a `run-on-init` side container. This container must exit with code 0 before the main worker container starts. Point its packaging at your migration scripts or Dockerfile. See the [side containers](#side-containers) section for a working example.

### How do I debug a running worker service?

Start with [`stacktape logs`](/cli/logs) or the [Stacktape Console](/stacktape-console/console-overview) to inspect container output. For interactive debugging, enable `enableRemoteSessions` and use [`stacktape container shell`](/cli/container-session) to open a shell inside the running container. Use [`stacktape metrics`](/cli/metrics) to check CPU and memory utilization.

### What happens when a worker service container crashes?

ECS automatically replaces crashed containers (containers that exit unexpectedly). If you configure an `internalHealthCheck`, ECS also replaces containers that are still running but fail health checks — useful for detecting deadlocked processes that don't exit on their own. The replacement container starts fresh with the same configuration.

### Why is my worker killed mid-task during a deploy or scale-in?

ECS sends `SIGTERM`, waits `stopTimeout` (default 30 seconds), then forces `SIGKILL`. A queue consumer still processing a message when the timeout ends is killed before it finishes. Raise `stopTimeout` (max 120 seconds) to give the worker time to finish the current message, flush telemetry, and release distributed locks after receiving `SIGTERM`. See [graceful shutdown](#graceful-shutdown).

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
