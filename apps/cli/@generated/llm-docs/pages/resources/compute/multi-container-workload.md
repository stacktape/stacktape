# Multi-Container Workload

A `MultiContainerWorkload` runs multiple containers together inside one ECS task with shared CPU and memory. Fargate (serverless, `awsvpc` networking with shared `localhost`) is the default; set `instanceTypes` to run on EC2 (`bridge` networking).

**Pricing:** Fargate bills for the shared task (~$9/month for 0.25 vCPU + 512 MB across all containers in `us-east-1`). `arm64` tasks cost ~20% less than `x86_64`.

## When to use

- **Cooperating processes:** an API server and a metrics collector talking over `localhost:9090` on Fargate with no load balancer between them.
- **Init/migration containers:** a container that runs migrations to completion before the main container starts via `dependsOn`.
- **Per-container traffic routing:** multiple containers attached to different load balancers or API gateways on different ports (which `sideContainers` on single-container services do not support).

## When NOT to use

| Need | Use instead |
|---|---|
| Single HTTP container with managed load balancer, TLS, domains, and CDN | [Web service](/resources/compute/web-service) |
| Internal-only single container | [Private service](/resources/compute/private-service) |
| Background worker pulling from queues or streams | [Worker service](/resources/compute/worker-service) |
| Finite task that runs to completion and stops | [Batch job](/resources/compute/batch-job) |
| Independent services that should not restart together | Separate resources (if an essential container crashes, ECS replaces the whole task) |

## Basic example

An API server behind an HTTP API Gateway alongside a metrics exporter reachable on `localhost:9090`. Both containers share `0.5` vCPU and `1024` MB, so size `resources` for combined peak usage.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging,
  MultiContainerWorkloadHttpApiIntegration,
  MultiContainerWorkloadInternalIntegration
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
          new MultiContainerWorkloadHttpApiIntegration({
            httpApiGatewayName: apiGateway,
            containerPort: 3000,
            method: '*',
            path: '/{proxy+}'
          })
        ]
      },
      {
        name: 'metrics',
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/metrics.ts'
        }),
        events: [
          new MultiContainerWorkloadInternalIntegration({ containerPort: 9090 })
        ]
      }
    ],
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: {
      apiGateway,
      workload
    }
  };
});
```


`apiGateway` exposes a public URL forwarding to `server:3000`. `workload-internal` opens port `9090` on `metrics` for other containers in the same task without exposing it externally.


> Picture: The HTTP API apiGateway sends every request to the container server on port 3000. server and metrics run in one ECS task and share its 0.5 vCPU and 1024 MB. server reaches metrics on localhost:9090, and nothing outside the task can.


## Containers

Every entry in `containers` has its own packaging, environment variables, health check, and traffic events.

- **`essential`** (default `true`): if an essential container exits, ECS stops and replaces the whole task. Set `essential: false` for one-shot containers such as migrations.
- **`dependsOn`:** waits for each listed container to reach `START`, `COMPLETE` (any exit code), `SUCCESS` (exit code 0), or `HEALTHY` (first health check pass).
- **`stopTimeout`** (max `120`s): wait time between `SIGTERM` and `SIGKILL`. Defaults to `30`s on rolling deploys and `2`s when `deployment` (blue/green) is set.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging,
  DockerfilePackaging,
  MultiContainerWorkloadHttpApiIntegration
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
          new MultiContainerWorkloadHttpApiIntegration({
            httpApiGatewayName: apiGateway,
            containerPort: 3000,
            method: '*',
            path: '/{proxy+}'
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      apiGateway,
      workload
    }
  };
});
```


`essential: false` lets `migrate` exit without restarting the task; `condition: 'SUCCESS'` starts `server` only after `migrate` exits with code 0.

## Traffic

Multi-container workloads do not create a load balancer automatically. Attach each container to a gateway or load balancer through `events`. Two containers in the same workload cannot map the same `containerPort`, though one container can reuse a port across events.

| Event type | Description |
|---|---|
| `http-api-gateway` | HTTP traffic from an [HTTP API Gateway](/resources/networking/http-api-gateway) |
| `application-load-balancer` | HTTP/HTTPS traffic from an [Application Load Balancer](/resources/networking/application-load-balancer) with content-based routing |
| `network-load-balancer` | TCP/TLS traffic from a [Network Load Balancer](/resources/networking/network-load-balancer) |
| `workload-internal` | Opens a port for other containers in the same task |
| `service-connect` | Exposes a port over private DNS to other container workloads in the stack |

### HTTP API Gateway

Both `method` and `path` are required (`method: '*'` and `path: '/{proxy+}'` act as a catch-all).


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  HttpApiGateway,
  JsBundleImagePackaging,
  MultiContainerWorkloadHttpApiIntegration
} from 'stacktape';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          new MultiContainerWorkloadHttpApiIntegration({
            httpApiGatewayName: apiGateway,
            containerPort: 3000,
            method: '*',
            path: '/{proxy+}'
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      apiGateway,
      workload
    }
  };
});
```


### Application Load Balancer

Use `application-load-balancer` for WebSockets, content-based routing (`paths`, `methods`, `hosts`, `headers`, `queryParams`, `sourceIps`), or a [WAF](/resources/security/web-application-firewall). Lower `priority` values evaluate first.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  ApplicationLoadBalancer,
  JsBundleImagePackaging,
  MultiContainerWorkloadLoadBalancerIntegration
} from 'stacktape';

export default defineConfig(() => {
  const alb = new ApplicationLoadBalancer({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          new MultiContainerWorkloadLoadBalancerIntegration({
            loadBalancerName: alb,
            containerPort: 3000,
            priority: 10,
            paths: ['/*']
          })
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

  return {
    resources: {
      alb,
      workload
    }
  };
});
```


`loadBalancerHealthCheck` defaults to `healthcheckInterval: 5` and `healthcheckTimeout: 4`.

### Network Load Balancer

Use `network-load-balancer` for TCP/TLS protocols (MQTT, database proxies, game servers). `listenerPort` is the NLB port and `containerPort` is the port your container listens on; the NLB can terminate TLS between them.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  NetworkLoadBalancer,
  JsBundleImagePackaging,
  MultiContainerWorkloadNetworkLoadBalancerIntegration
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
          new MultiContainerWorkloadNetworkLoadBalancerIntegration({
            loadBalancerName: nlb,
            listenerPort: 8883,
            containerPort: 1883
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      nlb,
      workload
    }
  };
});
```


### Internal and service-connect

- **`workload-internal`:** opens a port for other containers in the same task (shown in the basic example).
- **`service-connect`:** exposes a port to other container workloads in the stack at `protocol://alias:containerPort` (for example, `http://internal-api:3000`). Omitting `alias` defaults to `{workloadName}-{containerName}` (lowercased). Setting `protocol` (`http`, `http2`, or `grpc`) enables protocol-level metrics such as HTTP 5xx counts.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  JsBundleImagePackaging,
  MultiContainerWorkloadServiceConnectIntegration
} from 'stacktape';

export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'api',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/api.ts' }),
        events: [
          new MultiContainerWorkloadServiceConnectIntegration({
            containerPort: 3000,
            alias: 'internal-api',
            protocol: 'http'
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      workload
    }
  };
});
```


## Compute resources

CPU and memory are shared across all containers in the task. Choose **Fargate** (default) or **EC2**.

**Fargate:** set `cpu` and a compatible `memory` tier. Set `architecture: 'arm64'` for ~20% lower cost than `'x86_64'` (Fargate-only; fails validation with `instanceTypes`).

| vCPU | Memory range | Approx. monthly cost (`us-east-1`, `x86_64`) |
|---|---|---|
| 0.25 | 512–2048 MB | ~$9–$14 |
| 0.5 | 1024–4096 MB | ~$18–$27 |
| 1 | 2048–8192 MB | ~$36–$55 |
| 2 | 4096–16384 MB | ~$71–$110 |
| 4 | 8192–30720 MB | ~$142–$213 |
| 8 | 16384–61440 MB | ~$284–$425 |
| 16 | 32768–122880 MB | ~$569–$851 |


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

  return {
    resources: {
      workload
    }
  };
});
```


**EC2:** set `instanceTypes` instead of `cpu`/`memory` (Auto Scaling tries types in order). Tasks run in `bridge` mode, so containers do not share `localhost` and Stacktape skips the tracing sidecar. Use EC2 for GPUs (`p3`, `g4dn`) or sustained high utilization.

With a single entry in `instanceTypes`, `enableWarmPool: true` keeps pre-initialized `Stopped` instances (billed for EBS storage) up to `scaling.maxInstances` for faster scale-out.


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

  return {
    resources: {
      workload
    }
  };
});
```


### Spot instances

Set `resources.useSpotInstances` to run tasks on Fargate Spot (cheaper spare capacity that AWS can reclaim at any time). `true` runs every task on Spot and is allowed only on non-production stages; `{ onDemandInstances: 1 }` keeps that many tasks on normal capacity and is allowed on any stage. Nothing falls back to on-demand when Spot runs out. See [Spot instances](/resources/compute/web-service#spot-instances).

## Scaling

Tasks scale horizontally as a unit (every container in the task scales together).

| Property | Default | Description |
|---|---|---|
| `minInstances` | `1` | Always-running floor (minimum `1` on Fargate and EC2) |
| `maxInstances` | `1` | Maximum running tasks (equal to `minInstances` disables auto-scaling) |
| `scalingPolicy.keepAvgCpuUtilizationUnder` | `80` | Target average CPU % across the task |
| `scalingPolicy.keepAvgMemoryUtilizationUnder` | `80` | Target average memory % across the task |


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

  return {
    resources: {
      workload
    }
  };
});
```


## Packaging

Each container sets its own packaging type (for example, `dockerfile` for migrations and `js-bundle` for the API). See the [packaging overview](/packaging/overview).

| Type | When to use |
|---|---|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript or TypeScript service with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile (language and start command auto-detected) |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over base image, system packages, and build steps |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Existing image from Docker Hub or a private registry |

## Connecting to other resources

`connectTo` grants IAM permissions, opens security-group rules (for databases and Redis), and injects `STP_[RESOURCE_NAME]_[PARAM]` environment variables into every container in the workload. See [connecting resources](/configuration/connecting-resources).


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

  return {
    resources: {
      myDatabase,
      myBucket,
      workload
    }
  };
});
```


Every container receives `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_DATABASE_HOST`, and `STP_MY_DATABASE_PORT`. Use `iamRoleStatements` for AWS services outside `connectTo` (such as Bedrock or Rekognition).

## Health checks

Each container supports two health checks:

- **`loadBalancerHealthCheck`:** active on containers with an ALB or NLB event. Defaults: path `/`, interval `5`s, timeout `4`s (NLB defaults to `TCP`; set `healthCheckProtocol: 'HTTP'` for HTTP path checks).
- **`internalHealthCheck`:** ECS runs a command inside the container and replaces the whole task if an essential container fails repeatedly. Defaults: `intervalSeconds: 30` (5–300), `timeoutSeconds: 5` (2–60), `retries: 3` (1–10), optional `startPeriodSeconds` (0–300).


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

  return {
    resources: {
      workload
    }
  };
});
```


## EFS storage

Mount an [EFS filesystem](/resources/storage/efs-filesystem) when files must survive task replacement or be shared across containers in the task. Skip EFS for files that fit in S3 because EFS adds separate storage charges and network I/O latency.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  EfsFilesystem,
  JsBundleImagePackaging,
  ContainerEfsMount
} from 'stacktape';

export default defineConfig(() => {
  const uploads = new EfsFilesystem({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        volumeMounts: [
          new ContainerEfsMount({
            efsFilesystemName: uploads,
            mountPath: '/data/uploads',
            rootDirectory: '/uploads'
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      uploads,
      workload
    }
  };
});
```


`mountPath` is the absolute path inside the container; `rootDirectory` restricts the mount to a subdirectory (default `/`).

## Gradual deployments

Set `deployment.strategy` to roll traffic to new tasks through CodeDeploy.

- Requires at least one `application-load-balancer` event (all ALB events must target the same container, container port, and listener port).
- Cannot be combined with `service-connect` or `resources.useSpotInstances`.
- Lowers the default container `stopTimeout` to `2` seconds unless set explicitly.

Available strategies: `Canary10Percent5Minutes`, `Canary10Percent15Minutes`, `Linear10PercentEvery1Minutes`, `Linear10PercentEvery3Minutes`, and `AllAtOnce`. Optional `beforeAllowTrafficFunction` and `afterTrafficShiftFunction` run Lambda validation hooks. See [gradual deployments](/deployment-and-lifecycle/gradual-deployments).


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  ApplicationLoadBalancer,
  JsBundleImagePackaging,
  MultiContainerWorkloadLoadBalancerIntegration
} from 'stacktape';

export default defineConfig(() => {
  const alb = new ApplicationLoadBalancer({});

  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'server',
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
        events: [
          new MultiContainerWorkloadLoadBalancerIntegration({
            loadBalancerName: alb,
            containerPort: 3000,
            priority: 10,
            paths: ['/*']
          })
        ]
      }
    ],
    resources: { cpu: 0.5, memory: 1024 },
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return {
    resources: {
      alb,
      workload
    }
  };
});
```


## Private subnets

Containers run in public subnets by default with direct internet egress. Set `usePrivateSubnetsWithNAT: true` only when external APIs require static egress IPs or your security policy forbids public IPs on tasks.


> **Warning:** `usePrivateSubnetsWithNAT` requires `stackConfig.nat`: `ec2` (~$7/month, no failover), `ha-ec2` (~$7/month per AZ), or `gateway` (~$36/month per AZ plus per-GB fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically (90-day default retention). Each container has its own `logging` setting (`retentionDays`, `disabled: true`, or [log forwarding](/observability/log-forwarding)).

In the Console, open the workload and use:

- **Logs** tab: pick a container in the **Source** selector and switch between **History** and **Live tail**.
- **Tasks** tab: inspect running tasks and crash reasons, with links to logs around stopped tasks.
- **Metrics** tab: view task CPU and memory utilization.

From the CLI, use [`stacktape logs`](/cli/logs) and [`stacktape metrics`](/cli/metrics).

## Remote sessions

Set `enableRemoteSessions: true` and deploy to enable ECS Exec and SSM permissions for the workload.

In the Console, open the workload's **Shell** tab, pick the **Task** and **Container**, and click **Connect** to open an interactive terminal in the browser. Each session is recorded in the audit log.

From the CLI, run [`stacktape container shell`](/cli/container-session).

## FAQ

### What's the difference between multi-container-workload and web-service?

A [web service](/resources/compute/web-service) runs a single HTTP container and manages the load balancer, TLS, custom domains, CDN, and CORS for you. A multi-container workload runs multiple peer containers that attach to load balancers or gateways you define separately.

### Does a multi-container-workload scale to zero?

No. `minInstances` must be at least `1`, so at least one task runs and bills continuously. Use a [Lambda function](/resources/compute/lambda-function) for scale-to-zero.

### How do containers in the same workload communicate?

On Fargate (`awsvpc` mode), containers in a task share `localhost` and reach each other on any port they listen on (use `workload-internal` to declare internal ports). On EC2 (`instanceTypes`), tasks use `bridge` mode and do not share `localhost`.

### What happens when one container in the workload crashes?

If `essential` is `true` (default), ECS stops and replaces the entire task, restarting every container. If `essential` is `false`, that container can exit without affecting the rest of the task.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `tracing` | no | `TracingOptions \| boolean` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |


## Referenceable parameters


## Referenceable Parameters: `multi-container-workload`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
