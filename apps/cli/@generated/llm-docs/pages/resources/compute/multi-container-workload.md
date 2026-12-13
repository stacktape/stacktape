# Multi-Container Workload

A `MultiContainerWorkload` runs multiple containers together as one ECS task with shared CPU and memory. Fargate (serverless, `awsvpc` network mode with shared `localhost`) is the default; set `instanceTypes` to run on EC2 instances (`bridge` network mode). Use it when containers must start and stop together, share `localhost` on Fargate, or attach separate containers to different load balancers or API gateways.

**Pricing:** Fargate bills for the shared task (~$9/month for 0.25 vCPU + 512 MB across all containers in `us-east-1`). ARM (`arm64`) tasks cost ~20% less than `x86_64`.

## When to use

Use a multi-container workload when containers must share compute and lifecycle inside one ECS task:

- **Cooperating processes:** an API server and a metrics collector talking over `localhost:9090` on Fargate without a load balancer in between.
- **Init/migration containers:** a container that runs database migrations to completion before the main container starts via `dependsOn`.
- **Multiple traffic paths:** different containers receiving traffic from separate load balancers or API gateways on different ports in the same task.
- **Per-container traffic routing:** when more than one container needs its own load balancer or API gateway integration, which `sideContainers` on [web-service](/resources/compute/web-service), [worker-service](/resources/compute/worker-service), and [private-service](/resources/compute/private-service) do not support.

## When NOT to use

- **Single-container HTTP services:** use [web-service](/resources/compute/web-service), which manages a load balancer, TLS, custom domains, CDN, and CORS for you.
- **Internal-only single-container services:** use [private-service](/resources/compute/private-service) for VPC-only containers.
- **Event-driven background workers:** use [worker-service](/resources/compute/worker-service) for queue and event-driven containers.
- **Short-lived compute:** use a [batch job](/resources/compute/batch-job) for tasks that run to completion.
- **Independent services:** deploy containers that do not share compute or `localhost` as separate resources. If an essential container crashes, ECS replaces the entire task.

## Basic example

This example runs an API server behind an HTTP API Gateway alongside a metrics exporter reachable from the API server on `localhost`. Both containers share `0.5` vCPU and `1024` MB memory, so size `resources` for peak combined usage.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/server.ts'
        }),
        events: [
          {
            type: 'http-api-gateway',
            properties: {
              httpApiGatewayName: 'apiGateway',
              containerPort: 3000,
              method: '*',
              path: '/{proxy+}'
            }
          }
        ]
      },
      {
        name: 'metrics',
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/metrics.ts'
        }),
        events: [
          {
            type: 'workload-internal',
            properties: { containerPort: 9090 }
          }
        ]
      }
    ],
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: { apiGateway, workload }
  };
});
```


After deploying, `apiGateway` exposes a public URL that forwards HTTP requests to `server`. The `metrics` container is not publicly exposed; `workload-internal` opens port `9090` for connections from other containers in the same workload.

## Containers

Every entry in `containers` is a peer with its own packaging, environment variables, health check, and traffic events. Two properties control container lifecycle:

- **`essential`** (default `true`): if an essential container exits unexpectedly, ECS stops and replaces the whole task. Set `essential: false` for one-shot containers such as migrations.
- **`dependsOn`:** controls startup order. A container waits until each listed dependency reaches `START` (started), `COMPLETE` (exited with any code), `SUCCESS` (exited with code 0), or `HEALTHY` (passed its first health check).

This example runs database migrations before the API server starts. Marking `migrate` as non-essential keeps ECS from restarting the task when the migration finishes.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging,
  DockerfilePackaging
} from 'stacktape';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'migrate',
        essential: false,
        packaging: new DockerfilePackaging({
          buildContextPath: './migrations',
          dockerfilePath: './Dockerfile'
        })
      },
      {
        name: 'server',
        dependsOn: [{ containerName: 'migrate', condition: 'SUCCESS' }],
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/server.ts'
        }),
        events: [
          {
            type: 'http-api-gateway',
            properties: {
              httpApiGatewayName: 'apiGateway',
              containerPort: 3000,
              method: '*',
              path: '/{proxy+}'
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { apiGateway, workload } };
});
```


`essential: false` lets `migrate` exit without restarting the task. `condition: 'SUCCESS'` starts `server` only if `migrate` exits with code 0; a non-zero exit fails the task and ECS retries it.

`stopTimeout` (max `120` seconds) sets how long a container gets after `SIGTERM` to finish in-flight work before ECS sends `SIGKILL`. It defaults to `30` seconds on rolling deployments and `2` seconds when `deployment` (gradual blue/green) is configured.

## Traffic

Unlike [web-service](/resources/compute/web-service), a multi-container workload does not provision a load balancer automatically. Each container attaches to a load balancer or API Gateway defined elsewhere in your config through its `events` array. Two containers in the same workload cannot map the same `containerPort`. The same container can reuse a port across events.

Five event types are supported:

| Type | Description |
|------|-------------|
| `http-api-gateway` | HTTP traffic from an [HTTP API Gateway](/resources/networking/http-api-gateway) resource |
| `application-load-balancer` | HTTP/HTTPS traffic from an [Application Load Balancer](/resources/networking/application-load-balancer) with content-based routing |
| `network-load-balancer` | TCP/TLS traffic from a [Network Load Balancer](/resources/networking/network-load-balancer) |
| `workload-internal` | Opens a container port for connections from other containers within the same workload |
| `service-connect` | Exposes a port for service discovery from other container workloads in the stack |

### HTTP API Gateway

Use `http-api-gateway` for standard HTTP/HTTPS traffic. Both `method` and `path` are required. `httpApiGatewayName` references an `HttpApiGateway` resource defined in your stack. Use `method: '*'` to match any method and `path: '/{proxy+}'` as a catch-all route.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          {
            type: 'http-api-gateway',
            properties: {
              httpApiGatewayName: 'apiGateway',
              containerPort: 3000,
              method: '*',
              path: '/{proxy+}'
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { apiGateway, workload } };
});
```


### Application Load Balancer

Use `application-load-balancer` for WebSockets, content-based routing (path, header, query string, or source IP), or a [web application firewall](/resources/security/web-application-firewall). `loadBalancerName` references an `ApplicationLoadBalancer` resource, and rules evaluate in ascending `priority` order (lower numbers match first).


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  ApplicationLoadBalancer,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const alb = new ApplicationLoadBalancer({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          {
            type: 'application-load-balancer',
            properties: {
              loadBalancerName: 'alb',
              containerPort: 3000,
              priority: 10,
              paths: ['/*']
            }
          }
        ],
        loadBalancerHealthCheck: {
          healthcheckPath: '/health',
          healthcheckInterval: 10,
          healthcheckTimeout: 5
        }
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { alb, workload } };
});
```


ALB rules with lower `priority` numbers run first. Use different values when multiple containers share one listener (for example, `10` for the API and `20` for a dashboard). `loadBalancerHealthCheck` configures ALB health checks for this container: `healthcheckInterval` defaults to `5` seconds and `healthcheckTimeout` defaults to `4` seconds. ALB rules also support `methods`, `hosts`, `headers`, `queryParams`, and `sourceIps` filters.

### Network Load Balancer

Use `network-load-balancer` for non-HTTP protocols (TCP/TLS): MQTT brokers, custom database proxies, game servers, or binary protocols. `listenerPort` specifies which NLB listener forwards traffic (e.g., `8883` for MQTTS); `containerPort` is the port the container actually listens on (e.g., `1883` for plain MQTT). The NLB handles TLS termination between the two ports when configured with a certificate.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  NetworkLoadBalancer,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const nlb = new NetworkLoadBalancer({
    listeners: [{ protocol: 'TCP', port: 8883 }]
  });

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'broker',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/broker.ts' }),
        events: [
          {
            type: 'network-load-balancer',
            properties: {
              loadBalancerName: 'nlb',
              listenerPort: 8883,
              containerPort: 1883
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { nlb, workload } };
});
```


### Internal and service-connect

**`workload-internal`** opens a container port for other containers in the same workload without exposing it externally, as shown in the basic example above.

**`service-connect`** exposes a container port for other container workloads in the same stack over private DNS (`protocol://alias:containerPort`, for example `http://internal-api:3000`). When `alias` is omitted, it defaults to `{workloadName}-{containerName}` (lowercased). Setting `protocol` (`http`, `http2`, or `grpc`) enables protocol-level metrics such as HTTP 5xx counts.


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'api',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/api.ts' }),
        events: [
          {
            type: 'service-connect',
            properties: {
              containerPort: 3000,
              alias: 'internal-api',
              protocol: 'http'
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { workload } };
});
```


Other container workloads in the same stack can now reach this container at `http://internal-api:3000` without provisioning a load balancer.

## Compute resources

CPU and memory are allocated at the task level and shared across all containers. Two compute engines are supported: **Fargate** (default) and **EC2**.

**Fargate:** set `cpu` and `memory`. Allowed `cpu` values are `0.25`, `0.5`, `1`, `2`, `4`, `8`, and `16` vCPU, paired with a compatible memory tier: 0.25 → 512–2048 MB, 0.5 → 1024–4096 MB, 1 → 2048–8192 MB, 2 → 4096–16384 MB, 4 → 8192–30720 MB, 8 → 16384–61440 MB, 16 → 32768–122880 MB. Set `architecture: 'arm64'` for Graviton at ~20% lower cost (default is `'x86_64'`). `architecture` is Fargate-only and fails validation if combined with `instanceTypes`.


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' })
      }
    ],
    resources: {
      cpu: 1,
      memory: 2048,
      architecture: 'arm64'
    }
  });

  return { resources: { workload } };
});
```


**EC2:** specify `instanceTypes` (for example, `['t3.medium']`) instead of `cpu`/`memory`. EC2 Auto Scaling tries instance types in the order listed. ECS runs tasks in `bridge` mode, so containers do not share `localhost` and Stacktape skips the tracing collector sidecar. Use EC2 for GPU workloads (`p3`, `g4dn`) or sustained high utilization where Reserved Instances or specific instance families save money.

With exactly one entry in `instanceTypes`, set `enableWarmPool: true` to pre-initialize EC2 instances for faster scale-out. Stacktape sets the [warm pool](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-warm-pools.html) to `Stopped`. You pay for EBS storage while instances are stopped. Stacktape sets the total prepared capacity to `scaling.maxInstances`. The pool can be empty if the active group already uses that capacity.


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' })
      }
    ],
    resources: {
      instanceTypes: ['c6g.large'],
      enableWarmPool: true
    }
  });

  return { resources: { workload } };
});
```


Approximate monthly `us-east-1` list prices for a single always-running `x86_64` Fargate task (ARM tasks cost ~20% less). Plan for peak combined usage across all containers in the task:

| vCPU | Memory range | Approximate monthly cost |
|------|-------------|------------------------|
| 0.25 | 512–2048 MB | ~$9–$14 |
| 0.5 | 1024–4096 MB | ~$18–$27 |
| 1 | 2048–8192 MB | ~$36–$55 |
| 2 | 4096–16384 MB | ~$71–$110 |
| 4 | 8192–30720 MB | ~$142–$213 |
| 8 | 16384–61440 MB | ~$284–$425 |
| 16 | 32768–122880 MB | ~$569–$851 |

### Spot instances

Set `resources.useSpotInstances` to run instances on Fargate Spot, spare AWS capacity at a lower price that AWS can take back at any time. `true` runs every instance on Spot and is allowed only on a stage known to be non-production; `{ onDemandInstances: 1 }` makes ECS place that many instances on normal capacity first and is allowed on every stage. Nothing falls back to normal capacity when Spot runs out. [How Spot works and when Stacktape allows it](/resources/compute/web-service#spot-instances).

## Scaling

Multi-container workloads scale horizontally by adding or removing whole tasks, so all containers in the task scale together. The example below keeps at least 2 tasks running and scales up to 10, setting `keepAvgCpuUtilizationUnder: 70` (below the default of 80) to leave burst headroom.


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' })
      }
    ],
    resources: { cpu: 0.5, memory: 1024 },
    scaling: {
      minInstances: 2,
      maxInstances: 10,
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 70,
        keepAvgMemoryUtilizationUnder: 80
      }
    }
  });

  return { resources: { workload } };
});
```


| Property | Default | Description |
|----------|---------|-------------|
| `minInstances` | 1 | Stacktape requires at least one task on both Fargate and EC2. |
| `maxInstances` | 1 | Maximum running instances. |
| `scalingPolicy.keepAvgCpuUtilizationUnder` | 80 | Scale out when avg CPU across the task exceeds this %. |
| `scalingPolicy.keepAvgMemoryUtilizationUnder` | 80 | Scale out when avg memory across the task exceeds this %. |


> **Warning:** Setting `minInstances` and `maxInstances` to the same value disables auto-scaling. You pay for all running instances even during low traffic.


## Packaging

Stacktape multi-container-workload containers independently specify their packaging type. Containers in the same workload can use different types. For example, an init container can use `dockerfile` while the API container uses `js-bundle`. For detailed configuration, see the [packaging overview](/packaging/overview).

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript container with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. The language, framework and start command are detected. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the container environment |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Use an existing image from Docker Hub or a private registry |

## Connecting to other resources

Stacktape multi-container-workloads use `connectTo` to give all containers access to other stack resources. Stacktape automatically grants IAM permissions, opens security group rules (for databases and Redis), and injects environment variables with connection details into every container. For the full list of injected variables per resource type, see [connecting resources](/configuration/connecting-resources).


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  RelationalDatabase,
  RdsEnginePostgres,
  Bucket,
  $Secret,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const myDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });
  const myBucket = new Bucket({});

  const workload = new MultiContainerWorkload({
    connectTo: [myDatabase, myBucket],
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' })
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { myDatabase, myBucket, workload } };
});
```


When you connect to a relational database, every container in the workload receives `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_DATABASE_HOST`, and `STP_MY_DATABASE_PORT` automatically. For permissions not covered by `connectTo` (e.g., Bedrock, Rekognition), use `iamRoleStatements`.

## Health checks

Each container can configure two independent health checks:

- **Load balancer health check (`loadBalancerHealthCheck`):** active only when the container has an ALB or NLB event. The load balancer stops routing traffic to unhealthy containers. Defaults: path `/`, interval `5s`, timeout `4s`. For NLB containers, the default protocol is `TCP`; set `healthCheckProtocol: 'HTTP'` for HTTP path checks.
- **Internal container health check (`internalHealthCheck`):** ECS runs a command inside the container and replaces the whole task if an essential container fails repeatedly.


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        internalHealthCheck: {
          healthCheckCommand: ['CMD-SHELL', 'curl -f http://localhost:3000/health || exit 1'],
          intervalSeconds: 30,
          timeoutSeconds: 5,
          retries: 3,
          startPeriodSeconds: 60
        }
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { workload } };
});
```


Internal health check defaults: `intervalSeconds` `30` (range 5–300), `timeoutSeconds` `5` (range 2–60), `retries` `3` (range 1–10). The `startPeriodSeconds` grace period (0–300) prevents failures from counting during container startup.

## EFS storage

Containers in a workload can mount an [EFS filesystem](/resources/storage/efs-filesystem) for persistent storage that survives task replacement, or to share files across containers in the same task (for example, user uploads or model weights shared between an inference container and a preprocessing sidecar). Skip EFS for ephemeral data or files better stored in S3: EFS adds separate storage and throughput charges on top of Fargate, plus network I/O latency.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  EfsFilesystem,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const uploads = new EfsFilesystem({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        volumeMounts: [
          {
            type: 'efs',
            properties: {
              efsFilesystemName: 'uploads',
              mountPath: '/data/uploads',
              rootDirectory: '/uploads'
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { uploads, workload } };
});
```


`mountPath` is the absolute path inside the container where the volume appears. `rootDirectory` restricts the mount to a subdirectory of the EFS filesystem (default `/`). Data stored in EFS volumes persists even when containers are replaced. Multiple containers can mount the same filesystem to share files across processes within the task.

## Gradual deployments

Set `deployment.strategy` to choose how CodeDeploy shifts traffic to the new version.

- At least one `application-load-balancer` event is required. All such events must use the same container, container port, and listener port.
- Stacktape rejects `deployment` with `service-connect` or `resources.useSpotInstances`.
- The default container `stopTimeout` drops to `2` seconds unless set explicitly.

Use gradual deployments on production services where catching errors early justifies slower deploys (`Canary10Percent5Minutes` waits 5 minutes, `Canary10Percent15Minutes` waits 15 minutes, `Linear10PercentEvery1Minutes` takes ~10 minutes, `Linear10PercentEvery3Minutes` takes ~30 minutes). Skip them on dev/staging stages. See [gradual deployments](/deployment-and-lifecycle/gradual-deployments) for the full lifecycle.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  ApplicationLoadBalancer,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const alb = new ApplicationLoadBalancer({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          {
            type: 'application-load-balancer',
            properties: {
              loadBalancerName: 'alb',
              containerPort: 3000,
              priority: 10,
              paths: ['/*']
            }
          }
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 },
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return { resources: { alb, workload } };
});
```


Available strategies: `Canary10Percent5Minutes`, `Canary10Percent15Minutes`, `Linear10PercentEvery1Minutes`, `Linear10PercentEvery3Minutes`, and `AllAtOnce`. Use `AllAtOnce` for non-production stages or services that need to deploy as fast as possible. Optionally set `beforeAllowTrafficFunction` and `afterTrafficShiftFunction` to run Lambda-based validation hooks before and after the traffic shift.

## Private subnets

By default, containers run in public subnets with direct outbound internet access. Keep the default if your workload only calls AWS services or public APIs that do not require IP allowlisting.

Set `usePrivateSubnetsWithNAT: true` to run containers in private subnets without public IPs, routing outbound traffic through the stack's NAT (`stackConfig.nat`) so external APIs see static Elastic IPs.


> **Warning:** `usePrivateSubnetsWithNAT` requires `stackConfig.nat`: `ec2` (one Stacktape-managed NAT instance, ~$7/month, no failover), `ha-ec2` (one per availability zone, ~$7/month per zone), or `gateway` (AWS NAT Gateways, ~$32/month per zone plus data processing fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically with 90-day default retention. Each container has its own `logging` config (retention, `disabled: true`, or [log forwarding](/observability/log-forwarding)). View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).

## Remote sessions

Set `enableRemoteSessions: true` to turn on ECS Exec for the service and grant the task role the required SSM permissions. Open a shell with [`stacktape container shell`](/cli/container-session).

## FAQ

### What's the difference between multi-container-workload and web-service?

A [web-service](/resources/compute/web-service) is built for a single HTTP container and manages the load balancer, TLS, custom domains, CDN, and CORS for you. A multi-container workload runs multiple peer containers that attach to load balancers or gateways you define separately. Use it when multiple containers need independent traffic routing or peer-level configuration.

### Does a multi-container-workload scale to zero?

No. `minInstances` must be at least `1`, so at least one task always runs and bills. For scale-to-zero, use a [Lambda function](/resources/compute/lambda-function).

### How do containers in the same workload communicate?

On Fargate (`awsvpc` mode), all containers in a task share one network namespace and talk over `localhost` on any port a container listens on. Use `workload-internal` to declare a port without exposing it externally. On EC2 (`instanceTypes`), tasks run in `bridge` mode and do not share `localhost`.

### How much does a Fargate multi-container task cost?

Fargate bills per vCPU-hour and GB-hour for the task as a whole, not per container. A `0.5 vCPU / 1 GB` task in `us-east-1` costs ~$18/month running 24/7 (`arm64` is ~20% cheaper). Adding containers to the same task does not add per-task charges, but every container draws from the shared CPU and memory budget.

### How do I run database migrations before the main container starts?

Add a migration container to `containers` with `essential: false`, then add a `dependsOn` entry on your main container with `condition: 'SUCCESS'`. ECS waits for the migration container to exit with code 0 before starting the main container; a non-zero exit fails the task and triggers a retry.

### Can I give each container different CPU/memory limits?

No. CPU and memory are allocated at the task level and shared by all containers. Size `resources.cpu` and `resources.memory` for peak combined usage.

### What happens when one container in the workload crashes?

If `essential` is `true` (the default), ECS stops the whole task and starts a replacement, restarting every container in the task. If `essential` is `false`, the container can exit without affecting the rest of the task. Failed `internalHealthCheck` checks on an essential container also trigger full task replacement.

## API Reference


### Definition: `ContainerWorkloadProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/multi-container-workload` with definition name `ContainerWorkloadProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `containers` | yes | `Array<ContainerWorkloadContainer>` | - |
| `resources` | yes | `ContainerWorkloadResourcesConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `deployment` | no | `ContainerWorkloadDeploymentConfig` | - |
| `enableRemoteSessions` | no | `boolean` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `tracing` | no | `TracingOptions \| option-2` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |


## Referenceable parameters


## Referenceable Parameters: `multi-container-workload`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
