# Worker Service

A `WorkerService` runs an always-on ECS Fargate (or EC2) container inside your VPC with no public URL and no load balancer. Use it for queue consumers, stream processors, polling loops, and background workers that keep persistent connections to databases or queues.

**Pricing:** In `us-east-1`, `x86_64` Fargate runs from ~$7.29/month (0.25 vCPU) to ~$466/month (16 vCPU), plus ~$1.60/month per 512 MB of memory (`arm64` is ~20% cheaper). At least one task runs 24/7.

## When to use

Use a worker service for continuous background processes that benefit from warm connections and take no inbound HTTP requests: SQS or Kinesis consumers, database sync loops, background job runners, and interval pollers.

## When NOT to use

| Scenario | Use instead |
|---|---|
| Needs a public HTTPS URL, TLS, custom domain, or CDN | [Web service](/resources/compute/web-service) |
| Called over the network by other stack resources (request/response) | [Private service](/resources/compute/private-service) |
| Finite jobs that run to completion and stop | [Batch job](/resources/compute/batch-job) |
| Bursty or infrequent work where scale-to-zero saves money | [Lambda function](/resources/compute/lambda-function) |
| Multiple peer containers with independent routing or startup ordering | [Multi-container workload](/resources/compute/multi-container-workload) |

## Basic example

A minimal worker needs only `packaging` and `resources`.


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
    resources: {
      worker
    }
  };
});
```


`JsBundleImagePackaging` bundles the entry file into a container image, running on `0.5` vCPU and `1024` MB of Fargate compute.

## Compute resources

Choose **Fargate** (default) or **EC2**. Start with Fargate unless you need GPUs or a specific EC2 instance family.

### Fargate

Set `cpu` and a compatible `memory` tier. Set `architecture: 'arm64'` for ~20% lower cost than `'x86_64'` (Fargate-only; fails validation with `instanceTypes`).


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

  return {
    resources: {
      worker
    }
  };
});
```


| vCPU | Memory range |
|---|---|
| 0.25 | 512–2048 MB |
| 0.5 | 1024–4096 MB |
| 1 | 2048–8192 MB |
| 2 | 4096–16384 MB |
| 4 | 8192–30720 MB |
| 8 | 16384–61440 MB |
| 16 | 32768–122880 MB |

Right-size tasks after watching actual CPU and memory on the worker's **Metrics** tab in the Console (or via [`stacktape metrics`](/cli/metrics)).

### EC2

Set `instanceTypes` instead of `cpu`/`memory` (Auto Scaling prefers types in order). With one instance type, `enableWarmPool: true` keeps pre-initialized `Stopped` instances (billed for EBS storage) up to `scaling.maxInstances` for faster scale-out.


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

  return {
    resources: {
      worker
    }
  };
});
```


## Feature Comparison

| Feature | Fargate | EC2 |
| --- | --- | --- |
| Configuration | Set cpu + memory | Set instanceTypes |
| Server management | None (serverless) | Auto-managed instances |
| ARM support | architecture: 'arm64' | Use ARM instance type (e.g. c6g) |
| Warm pool | no | yes |
| Best for | Most workers | Sustained compute, GPUs, specific instance needs |


### Spot instances

Set `resources.useSpotInstances` to run workers on Fargate Spot (cheaper spare capacity AWS can reclaim at any time). `true` runs every task on Spot and is allowed only on non-production stages; `{ onDemandInstances: 1 }` keeps that many tasks on normal capacity and is allowed on any stage. Nothing falls back to on-demand when Spot runs out. See [Spot instances](/resources/compute/web-service#spot-instances).

## Scaling

Both `minInstances` and `maxInstances` default to `1`. Raise `maxInstances` and configure `scalingPolicy` to scale on average CPU or memory utilization (both targets default to `80`%).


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

  return {
    resources: {
      worker
    }
  };
});
```


ECS scales out when average utilization passes a target and scales in when both policies allow it. Note that CPU-based scaling will not add workers if a queue backs up while CPU stays low. Keep `minInstances` conservative so you do not pay for idle containers or overload downstream databases.

## Packaging

Start with `js-bundle` for JS/TS or `buildpack` for other languages; use `dockerfile` when you need system packages (such as `ffmpeg` or `puppeteer`) or `prebuilt-image` for images built elsewhere. See the [packaging overview](/packaging/overview).

| Type | When to use |
|---|---|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript or TypeScript worker with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile (Node.js, Python, Go, Rust, Java, PHP, Ruby, .NET) |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over base image, system packages, and entrypoint |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Existing image from Docker Hub or a private registry |

## Connecting resources

`connectTo` grants IAM permissions, opens security-group rules for databases and Redis, and injects `STP_[RESOURCE_NAME]_[PARAM]` variables (see [connecting resources](/configuration/connecting-resources)).


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  SqsQueue,
  RelationalDatabase,
  RdsEnginePostgres,
  JsBundleImagePackaging,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const jobsQueue = new SqsQueue({});
  const mainDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('my-db-password') },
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

  return {
    resources: {
      jobsQueue,
      mainDatabase,
      worker
    }
  };
});
```


This injects `STP_JOBS_QUEUE_ARN`, `STP_JOBS_QUEUE_NAME`, `STP_JOBS_QUEUE_URL`, `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, and `STP_MAIN_DATABASE_PORT`. Use `iamRoleStatements` for AWS services outside `connectTo`.

## Health checks

Add `internalHealthCheck` when a worker can hang or deadlock without exiting. Skip it if your process already exits on errors, because ECS replaces crashed containers automatically.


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

  return {
    resources: {
      worker
    }
  };
});
```


Exit code `0` means healthy. Defaults: `intervalSeconds: 30` (5–300), `timeoutSeconds: 5` (2–60), `retries: 3` (1–10), plus optional `startPeriodSeconds` (0–300) for startup grace time.

## Graceful shutdown

`stopTimeout` (2–120 seconds, default `30`) sets how long ECS waits between `SIGTERM` and `SIGKILL`. Handle `SIGTERM` by stopping queue polling, finishing the current job, and exiting cleanly.

- **Full deploy:** waits until old workers finish stopping.
- **[Fast deployment](/deployment-and-lifecycle/deploying-stacks#fast-deployments) (code-only change):** finishes once new workers pass `internalHealthCheck` (or 40 seconds after starting if no health check is set), letting old workers drain in the background.


> Picture: ECS sends SIGTERM to a worker that has 18 seconds of work left. A worker that handles the signal finishes the job and exits after 18 seconds. A job that needs 45 more seconds is killed at 30 seconds, the default stopTimeout, and its work is lost. With stopTimeout: 60 the same job finishes.


This worker gets a minute to finish:


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    stopTimeout: 60
  });

  return {
    resources: {
      worker
    }
  };
});
```


## Side containers

Run helper containers inside the same task with `sideContainers` (all containers share the task's `resources` budget):

- **`run-on-init`:** runs to completion (must exit `0`) before the main container starts (migrations, setup). Non-essential.
- **`always-running`:** runs alongside the main container over `localhost` on Fargate (log forwarders, monitoring agents). Marked essential, so a crash replaces the entire task.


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

  return {
    resources: {
      worker
    }
  };
});
```


## EFS storage

Mount an [EFS filesystem](/resources/storage/efs-filesystem) when files must survive container replacement or be shared across worker instances. Skip EFS when state fits in a database, queue, or S3 bucket because EFS adds latency and storage charges.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WorkerService,
  EfsFilesystem,
  JsBundleImagePackaging,
  ContainerEfsMount
} from 'stacktape';

export default defineConfig(() => {
  const sharedData = new EfsFilesystem({});

  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    connectTo: [sharedData],
    volumeMounts: [
      new ContainerEfsMount({
        efsFilesystemName: sharedData,
        mountPath: '/mnt/shared',
        rootDirectory: '/workers'
      })
    ]
  });

  return {
    resources: {
      sharedData,
      worker
    }
  };
});
```


`mountPath` is the path inside the container; `rootDirectory` (default `'/'`) scopes the mount to a subdirectory.

## Private subnets with NAT

By default, workers run in public subnets with direct outbound internet access and no NAT fees. Set `usePrivateSubnetsWithNAT: true` only when external APIs need static allowlisted egress IPs or security policy forbids public IPs on containers.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    usePrivateSubnetsWithNAT: true
  });

  return {
    resources: {
      worker
    }
  };
});
```


**Cost:** requires `stackConfig.nat`: `ec2` (~$7/month, no failover), `ha-ec2` (~$7/month per AZ, ~1 minute outage on instance loss), or `gateway` (~$36/month per AZ plus per-GB fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).

## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically (90-day default retention). Set `logging.retentionDays`, `logging.disabled: true`, or [log forwarding](/observability/log-forwarding) to customize.

In the Console, open the worker to inspect:

- **Logs** tab: search **History** or stream **Live tail**.
- **Metrics** tab: track CPU and memory utilization to right-size tasks and scaling targets.
- **Tasks** tab: inspect running containers and crash reasons.

From the CLI, use [`stacktape logs`](/cli/logs) and [`stacktape metrics`](/cli/metrics).

## Remote sessions

Remote sessions are off by default. Set `enableRemoteSessions: true` and deploy to enable ECS Exec.


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    enableRemoteSessions: true
  });

  return {
    resources: {
      worker
    }
  };
});
```


In the Console, open the worker's **Shell** tab, pick a **Task** and **Container**, and click **Connect**. From the CLI, run [`stacktape container shell`](/cli/container-session).

## FAQ

### Can a worker service scale to zero?

No. `minInstances` must be at least `1`, so at least one task bills continuously. Use a [Lambda function](/resources/compute/lambda-function) for scale-to-zero.

### Worker service vs Lambda function: when should I use each?

Use a worker service for long-running processes, polling loops, or steady queue consumers that benefit from warm connections. Use a [Lambda function](/resources/compute/lambda-function) for bursty or infrequent work where scale-to-zero matters more.

### How do I debug a running worker service?

Open the worker in the Console to check **Logs**, **Metrics**, and **Tasks**, or open a terminal in the **Shell** tab (with `enableRemoteSessions: true`). From the CLI, use [`stacktape logs`](/cli/logs), [`stacktape metrics`](/cli/metrics), and [`stacktape container shell`](/cli/container-session).

### Why is my worker killed mid-task during a deploy or scale-in?

ECS sends `SIGTERM`, waits `stopTimeout` (default `30`s, max `120`s), then sends `SIGKILL`. Raise `stopTimeout` and handle `SIGTERM` so your worker stops taking new jobs and finishes the current one before exiting.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| boolean` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |
| `volumeMounts` | no | `Array<ContainerEfsMount>` | - |


## Referenceable parameters


## Referenceable Parameters: `worker-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
