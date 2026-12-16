# Private Service

A `PrivateService` runs always-on ECS containers with no public endpoint, reachable only from other resources in your stack or VPC. Use it for internal microservices, gRPC backends, or internal APIs.

**Pricing:** A minimal `x86_64` Fargate task (0.25 vCPU, 512 MB) costs ~$9/month in `us-east-1` (`arm64` is ~20% cheaper). Default `service-connect` adds ~$0.50/month; `application-load-balancer` adds ~$18/month base.

## When to use

- **Internal microservices:** payment processors, auth validators, or email services called only by your own stack.
- **gRPC backends:** low-latency RPC services called by other containers.
- **Internal data APIs:** aggregation or transformation services kept off the public internet.

## When NOT to use

| Need | Use instead |
|---|---|
| Public HTTPS URL, TLS, custom domain, or CDN | [Web service](/resources/compute/web-service) |
| Background worker with no inbound requests | [Worker service](/resources/compute/worker-service) |
| Sporadic or event-driven work with scale-to-zero | [Lambda function](/resources/compute/lambda-function) |
| One-off tasks that run to completion | [Batch job](/resources/compute/batch-job) |

## Basic example

An internal API using [`js-bundle`](/packaging/containers/js-bundle) packaging. Stacktape injects `PORT` (default `3000`) and `HOST=0.0.0.0`. See [passing the service address to a caller](#connecting-to-other-resources).


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    }
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


## Compute resources

Choose **Fargate** (default) or **EC2**.

### Fargate

Set `cpu` (`0.25` to `16` vCPU) and a compatible `memory` tier (see [API Reference](#api-reference)). Set `architecture: 'arm64'` for ~20% lower cost than `'x86_64'` (Fargate-only; fails validation with `instanceTypes`).


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048,
      architecture: 'arm64'
    }
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


In `us-east-1`, `x86_64` Fargate bills ~$7.29/month per 0.25 vCPU plus ~$1.60/month per 512 MB (~$9/month minimum). Because `minInstances` is at least `1`, idle tasks keep billing.

### EC2

Set `instanceTypes` instead of `cpu`/`memory` only when you need GPUs, a specific instance family, or sustained-scale EC2 pricing.


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: {
      instanceTypes: ['t3.medium']
    }
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


### Spot instances

Set `resources.useSpotInstances` to run tasks on Fargate Spot (cheaper spare capacity AWS can reclaim at any time). `true` runs every task on Spot and is allowed only on non-production stages; `{ onDemandInstances: 1 }` keeps that many tasks on normal capacity and is allowed on any stage. Nothing falls back to on-demand when Spot runs out. See [Spot instances](/resources/compute/web-service#spot-instances).

## Scaling

Tasks scale horizontally on average CPU and memory utilization. Defaults: `minInstances: 1`, `maxInstances: 1`, and `80`% targets for both CPU and memory. Setting `minInstances` equal to `maxInstances` disables auto-scaling.


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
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
      internalApi
    }
  };
});
```


Lower `keepAvgCpuUtilizationUnder` (for example, to `70`) to leave burst headroom.

## Load balancing

Choose between `service-connect` (default) and `application-load-balancer`.


> Picture: Service Connect, the default, costs about $0.50 a month; only containers of the same stack can call the service, and it has no health check of its own. An application load balancer costs about $18 a month plus usage; everything in the VPC can call it, including Lambda functions and bastion hosts, and it checks each task over HTTP.


- **Service Connect (default):** direct container-to-container discovery and load balancing for workloads in the same stack. It does not isolate access by itself: the security group allows VPC traffic on the service port (dynamic host port range on EC2).
- **Application Load Balancer:** provisions an internal HTTP ALB reachable from any VPC client, including Lambda functions with `joinDefaultVpc: true`, [bastion hosts](/resources/security/bastion-host), and EC2 instances.

### Using Service Connect


Example (TypeScript):

```typescript
import {
  defineConfig,
  PrivateService,
  JsBundleImagePackaging,
  PrivateServiceServiceConnectLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    loadBalancing: new PrivateServiceServiceConnectLoadBalancing()
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


Pass `internalApi.address` as an environment variable on the calling container. The CLI rejects a private service inside another workload's `connectTo`.

### Using an Application Load Balancer


Example (TypeScript):

```typescript
import {
  defineConfig,
  PrivateService,
  JsBundleImagePackaging,
  PrivateServiceAlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: new PrivateServiceAlbLoadBalancing()
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


In `application-load-balancer` mode, the `address` parameter returns the internal ALB's `dnsName:port`.

## Packaging

See the [packaging overview](/packaging/overview) for full options.

| Type | When to use |
|---|---|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript or TypeScript service with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile (Node.js, Python, Go, Rust, Java, PHP, Ruby, .NET) |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over base image, system packages, and entrypoint |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Existing image from Docker Hub or a private registry |

### Using a Dockerfile


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, DockerfilePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new DockerfilePackaging({
      buildContextPath: '.',
      dockerfilePath: './Dockerfile'
    }),
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


`dockerfilePath` is relative to `buildContextPath`.

## Connecting to other resources

Use `connectTo` on the private service to grant IAM permissions, open security groups (databases, Redis), and inject `STP_[RESOURCE_NAME]_[PARAM]` variables. To call the private service from another workload, pass its `address` parameter via `environment`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  PrivateService,
  WebService,
  Bucket,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const dataBucket = new Bucket({});

  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    connectTo: [dataBucket]
  });

  const publicApi = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/public-api.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    environment: { INTERNAL_API_ADDRESS: internalApi.address }
  });

  return {
    resources: {
      dataBucket,
      internalApi,
      publicApi
    }
  };
});
```


`address` is `host:port` without a scheme, so HTTP clients call `http://${INTERNAL_API_ADDRESS}` (or build it with `$CfFormat('http://{}', internalApi.address)`) and gRPC clients use it directly. Add `iamRoleStatements` for AWS services outside `connectTo`. See [connecting resources](/configuration/connecting-resources).

## Health checks

Add `internalHealthCheck` so ECS replaces hung containers that do not exit on their own (especially useful in the default Service Connect mode, which has no ALB health checks).


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    internalHealthCheck: {
      healthCheckCommand: ['CMD-SHELL', 'curl -f http://localhost:3000/health || exit 1'],
      intervalSeconds: 30,
      timeoutSeconds: 5,
      retries: 3,
      startPeriodSeconds: 60
    }
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


Defaults: `intervalSeconds: 30`, `timeoutSeconds: 5`, `retries: 3`, plus optional `startPeriodSeconds` for startup grace time. In `application-load-balancer` mode, the ALB also runs HTTP health checks (customize them via [overrides](/configuration/overrides-and-escape-hatches) on the target group).

## Side containers

Use `sideContainers` to run helper containers inside the same ECS task.

### Using run-on-init sidecars

Runs to completion before the main container starts (migrations, cache warming). Must exit with code 0; a non-zero exit aborts the task.


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    sideContainers: [
      {
        name: 'migrate',
        containerType: 'run-on-init',
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/migrate.ts'
        })
      }
    ]
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


### Using always-running sidecars

Runs alongside the main container for the task's lifetime (log forwarders, monitoring agents) over `localhost` on Fargate. Always-running sidecars are essential: if one crashes, ECS replaces the entire task.


Example (TypeScript):

```typescript
import {
  defineConfig,
  PrivateService,
  PrebuiltImagePackaging,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    sideContainers: [
      {
        name: 'otel-collector',
        containerType: 'always-running',
        packaging: new PrebuiltImagePackaging({
          image: 'otel/opentelemetry-collector:latest'
        })
      }
    ]
  });

  return {
    resources: {
      internalApi
    }
  };
});
```


## Private subnets

By default, tasks run in public subnets with direct internet egress (still with no inbound public endpoint). Set `usePrivateSubnetsWithNAT: true` only if external APIs require static egress IPs or security policy forbids public IPs on containers.


> **Warning:** `usePrivateSubnetsWithNAT` requires `stackConfig.nat`: `ec2` (~$7/month, no failover), `ha-ec2` (~$7/month per AZ), or `gateway` (~$36/month per AZ plus per-GB fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically (90-day default retention), or to other tools with [log forwarding](/observability/log-forwarding).

In the Console, open the service to inspect:

- **Logs** tab: search **History** or stream **Live tail**.
- **Tasks** tab: check running task health and stopped-task crash reasons.
- **Metrics** tab: CPU and memory utilization.

From the CLI, use [`stacktape logs`](/cli/logs) and [`stacktape metrics`](/cli/metrics).

## Remote sessions

Remote sessions are off by default. Set `enableRemoteSessions: true` and deploy to turn on ECS Exec.

In the Console, open the service's **Shell** tab, pick a **Task** and **Container**, and click **Connect**. From the CLI, run [`stacktape container shell`](/cli/container-session).

## FAQ

### When should I use `application-load-balancer` vs `service-connect`?

Use `service-connect` (default, ~$0.50/month) when only containers in the same stack call the service. Switch to `application-load-balancer` (~$18/month base) when non-container VPC clients need to reach it (VPC Lambdas, bastion hosts, EC2).

### Does a private service scale to zero?

No. `minInstances` must be at least `1`, so at least one task runs and bills continuously. Use a [Lambda function](/resources/compute/lambda-function) for scale-to-zero.

### Can I run a gRPC server as a private service?

Yes. Set `port` (for example, `50051`) and top-level `protocol: 'grpc'` (in `service-connect` mode) for protocol metrics, then pass `internalApi.address` to callers as `host:port`.

### Private service vs worker service: which should I use?

Use a **private service** when other resources send it inbound HTTP, gRPC, or TCP requests. Use a [worker service](/resources/compute/worker-service) when the container only pulls work from queues, streams, or schedules.

## EFS in local development

EFS `volumeMounts`, `rootDirectory`, and `readOnly` apply to deployed ECS tasks; `stacktape dev` does not mount or emulate them. Test persistence and directory isolation in a deployed stage. See [EFS storage](/resources/compute/web-service#efs-storage).

## API Reference


### Definition: `PrivateServiceProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/private-service` with definition name `PrivateServiceProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| prebuilt-image \| dockerfile \| buildpack` | - |
| `resources` | yes | `ContainerWorkloadResourcesConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `enableRemoteSessions` | no | `boolean` | `false` |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `internalHealthCheck` | no | `ContainerHealthCheck` | - |
| `loadBalancing` | no | `PrivateServiceLoadBalancing` | `service-connect` |
| `logging` | no | `ContainerWorkloadContainerLogging` | - |
| `port` | no | `number` | `3000` |
| `protocol` | no | `string: "grpc" \| "http" \| "http2"` | - |
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| boolean` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |
| `volumeMounts` | no | `Array<ContainerEfsMount>` | - |


## Referenceable parameters


## Referenceable Parameters: `private-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `address` | service `host:port` pair accessible only to other resources of stack([web-services](/resources/compute/web-service/), [multi-container-workloads](/resources/compute/multi-container-workload/)) | `$ResourceParam("<<resource-name>>", "address")` |
