# Private Service

A `PrivateService` runs always-on ECS containers with no public endpoint, reachable only from other resources in your stack or VPC. Use it for internal microservices, gRPC backends, or APIs that should never be exposed to the internet. Stacktape configures service discovery and horizontal scaling; add `internalHealthCheck` if you want ECS to check container health in the default Service Connect mode.

**Pricing:** A minimal `x86_64` Fargate task (0.25 vCPU, 512 MB) costs ~$9/month in `us-east-1` (`arm64` is ~20% cheaper). Default `service-connect` networking adds ~$0.50/month; `application-load-balancer` adds ~$18/month in base fees.

## When to use

Use a private service for internal services that other workloads call over HTTP, gRPC, or TCP without exposing a public URL:

- **Internal microservices:** payment processors, auth validators, or email senders called only by your own services.
- **gRPC backends:** low-latency RPC services consumed by other containers in the same stack.
- **Data pipelines:** aggregation or transformation services invoked by other workloads.
- **Internal APIs:** services called by other stack resources rather than end users.

## When NOT to use

- **Public-facing APIs:** use a [web service](/resources/compute/web-service) for a public HTTPS endpoint.
- **Background workers without inbound calls:** use a [worker service](/resources/compute/worker-service) to avoid load balancing overhead.
- **Sporadic or event-driven workloads:** use a [Lambda function](/resources/compute/lambda-function) for scale-to-zero and pay-per-request pricing.
- **One-off or batch workloads:** use a [batch job](/resources/compute/batch-job) for tasks that run to completion and stop.

## Basic example

This example deploys an internal API using [`js-bundle`](/packaging/containers/js-bundle) packaging. Stacktape injects `PORT` (default `3000`) and `HOST=0.0.0.0`. See [how to pass the service address to a caller](#connecting-to-other-resources).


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
    resources: { internalApi }
  };
});
```


## Compute resources

Every private service task runs with a fixed CPU and memory allocation. Stacktape supports two compute engines: Fargate (default) and EC2.

### Fargate

**Fargate** is the default. Set `cpu` (`0.25` to `16` vCPU) and a compatible `memory` tier (see the [API reference](#api-reference) for allowed combinations). Set `architecture: 'arm64'` for AWS Graviton at ~20% lower cost than the default `x86_64`. `architecture` applies only to Fargate and fails validation if set together with `instanceTypes`.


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

  return { resources: { internalApi } };
});
```


Fargate bills per vCPU-hour and per GB-hour (~$7.29/month per 0.25 vCPU plus ~$1.60/month per 512 MB in `us-east-1`, so 0.25 vCPU + 512 MB runs ~$9/month; `arm64` is ~20% less). Stacktape requires `minInstances` of at least `1`, so idle tasks still incur compute charges.

### EC2

Specify `instanceTypes` (for example, `t3.medium` or `c6g.large`) instead of `cpu`/`memory` when you need a specific instance family, GPUs, or sustained-scale EC2 pricing. Start with Fargate unless you have a concrete EC2 requirement.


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

  return { resources: { internalApi } };
});
```


### Spot instances

Set `resources.useSpotInstances` to run instances on Fargate Spot, spare AWS capacity at a lower price that AWS can take back at any time. `true` runs every instance on Spot and is allowed only on a stage known to be non-production; `{ onDemandInstances: 1 }` makes ECS place that many instances on normal capacity first and is allowed on every stage. Nothing falls back to normal capacity when Spot runs out. [How Spot works and when Stacktape allows it](/resources/compute/web-service#spot-instances).

## Scaling

Private services scale horizontally by adding or removing tasks based on average CPU and memory utilization. Defaults are `minInstances: 1`, `maxInstances: 1`, and `80`% for both CPU and memory targets.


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

  return { resources: { internalApi } };
});
```


`minInstances` sets the always-running floor (at least `1`), and `maxInstances` caps scale-out. `keepAvgCpuUtilizationUnder` and `keepAvgMemoryUtilizationUnder` set the target utilization percentages (default `80`); lowering CPU target to `70` leaves headroom for bursts.


> **Warning:** Setting `minInstances` and `maxInstances` to the same value disables auto-scaling. You pay for all running instances even during low traffic.


## Load balancing

Two internal load balancing modes are available: `service-connect` (default) and `application-load-balancer`.


## Feature Comparison

| Feature | Service Connect | Application Load Balancer |
| --- | --- | --- |
| Monthly cost | ~$0.50/month | ~$18/month base + usage |
| Default | yes | no |
| Reachable from container workloads | yes | yes |
| Stable endpoint for non-container VPC clients | no | yes |
| Direct container-to-container | yes | no |


**Service Connect (default)** costs ~$0.50/month and gives direct container-to-container service discovery and load balancing. Container workloads in the same stack can use the Service Connect name. The security group allows traffic from across the VPC on the service port (the dynamic host port range on EC2). Service discovery alone does not isolate the service.

**Application Load Balancer** provisions an internal HTTP ALB (~$18/month base plus usage) that clients in the same VPC can use, including Lambda functions with `joinDefaultVpc: true`, [bastion hosts](/resources/security/bastion-host), and EC2 instances.

### Using Service Connect


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    loadBalancing: {
      type: 'service-connect'
    }
  });

  return { resources: { internalApi } };
});
```


Set an environment variable on the calling container with `$ResourceParam('internalApi', 'address')`. The CLI rejects a private service as a workload’s `connectTo` target.

### Using an Application Load Balancer


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const internalApi = new PrivateService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/internal-api.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: {
      type: 'application-load-balancer'
    }
  });

  return { resources: { internalApi } };
});
```


In `application-load-balancer` mode, callers need network access to the internal HTTP ALB. The `address` parameter returns the load balancer’s DNS name and listener port (`dnsName:port`).

## Packaging

Stacktape supports four container packaging types. Choose the one that fits your workflow. For detailed configuration, see the [packaging overview](/packaging/overview).

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. Detects Node.js frameworks, Python, Go, Rust, Java, PHP, Ruby, .NET and more. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the base image, system packages, build steps, entrypoint and command |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Deploy an image already built by another pipeline or stored in a registry |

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

  return { resources: { internalApi } };
});
```


The `dockerfilePath` is relative to `buildContextPath`. Set it when the Dockerfile is not at the root of the build context directory.

## Connecting to other resources

Use `connectTo` to give your private service access to other resources in your stack. Stacktape automatically grants IAM permissions, opens network access (security groups for databases and Redis), and injects environment variables with connection details. For the full list of injected variables per resource type, see [connecting resources](/configuration/connecting-resources).

The following example shows a complete wiring pattern: the private service connects to a bucket, and a public-facing [web service](/resources/compute/web-service) connects to the private service.


Example (TypeScript):

```typescript
import {
  defineConfig,
  PrivateService,
  WebService,
  $ResourceParam,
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
    environment: { INTERNAL_API_ADDRESS: $ResourceParam('internalApi', 'address') }
  });

  return { resources: { dataBucket, internalApi, publicApi } };
});
```


In this example, `internalApi` receives `STP_DATA_BUCKET_NAME` and `STP_DATA_BUCKET_ARN` as environment variables from connecting to `dataBucket`. The `publicApi` web service reads the address from `INTERNAL_API_ADDRESS`. The address is `host:port` without a scheme, so an HTTP client calls `http://${INTERNAL_API_ADDRESS}`, and a gRPC client uses it as it is. In a config value, build the URL with `$CfFormat('http://{}', $ResourceParam('internalApi', 'address'))`. For permissions not covered by `connectTo` (e.g., accessing AWS Bedrock), add raw IAM statements via `iamRoleStatements`.

## Health checks

Configure `internalHealthCheck` so ECS runs a command inside the container on an interval and replaces the container after repeated failures, catching hung processes that do not exit on their own.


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

  return { resources: { internalApi } };
});
```


`intervalSeconds` sets how often ECS runs the command (default `30`), `timeoutSeconds` sets how long it waits for a result (default `5`), and `retries` sets how many consecutive failures trigger replacement (default `3`). `startPeriodSeconds` gives the container a startup grace period before failures count.

When `loadBalancing.type` is `application-load-balancer`, the ALB also runs HTTP health checks against the targets. Customize the ALB health check path, interval, or timeout through [overrides](/configuration/overrides-and-escape-hatches) on the target group CloudFormation resource.

## Side containers

Use `sideContainers` to run helper containers alongside the main container in the same ECS task.

### Using run-on-init sidecars

A `run-on-init` sidecar runs to completion before the main container starts (useful for migrations or cache warming). It must exit with code 0; a non-zero exit aborts the task.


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

  return { resources: { internalApi } };
});
```


### Using always-running sidecars

An `always-running` sidecar runs alongside the main container for the lifetime of the task (for log forwarders, monitoring agents, or sidecar proxies) and communicates over `localhost` on Fargate.


> **Warning:** Always-running sidecars are marked essential. If one crashes, ECS stops and replaces the entire task, including the main container.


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

  return { resources: { internalApi } };
});
```


## Private subnets

By default, private service containers run in public subnets with direct outbound internet access (they still have no inbound public endpoint). Set `usePrivateSubnetsWithNAT: true` to run containers in private subnets without public IPs and route outbound traffic through the stack's NAT (`stackConfig.nat`) so external APIs see static egress IPs.


> **Warning:** `usePrivateSubnetsWithNAT` requires `stackConfig.nat`: `ec2` (one Stacktape-managed NAT instance, ~$7/month, no failover), `ha-ec2` (one per availability zone, ~$7/month per zone), or `gateway` (AWS NAT Gateways, ~$32/month per zone plus data processing fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


Leave `usePrivateSubnetsWithNAT` unset unless an external API requires IP allowlisting or your security policy forbids public IPs on containers.

## Logging

Container `stdout` and `stderr` go to CloudWatch Logs automatically with 90-day default retention. View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview), or configure [log forwarding](/observability/log-forwarding).

In `service-connect` mode, set the top-level `protocol` property (`http`, `http2`, or `grpc`) to enable protocol-specific Service Connect metrics such as HTTP 5xx counts.

## Remote sessions

Set `enableRemoteSessions: true` to turn on ECS Exec for the service and grant the task role the SSM permissions needed by [`stacktape container shell`](/cli/container-session). Remote sessions are disabled by default.

## FAQ

### When should I use `application-load-balancer` vs `service-connect`?

Use `service-connect` (default, ~$0.50/month) when only container workloads in the same stack call the service. Switch to `application-load-balancer` (~$18/month base) when non-container VPC resources also need to reach it, such as VPC Lambda functions, a [bastion host](/resources/security/bastion-host), or EC2 instances.

### Does a private service scale to zero?

No. `minInstances` must be at least `1`, so at least one task always runs and bills. For infrequently called internal work, a [Lambda function](/resources/compute/lambda-function) scales to zero.

### How much does a private service cost to run?

In `us-east-1`, `x86_64` Fargate compute costs ~$7.29/month per 0.25 vCPU plus ~$1.60/month per 512 MB (~$9/month for a minimal 0.25 vCPU / 512 MB task; `arm64` is ~20% less). Default `service-connect` adds ~$0.50/month; `application-load-balancer` adds ~$18/month base plus usage.

### Can I run a gRPC server as a private service?

Yes. Set `port` to your gRPC port (for example, `50051`) and set top-level `protocol: 'grpc'` (in `service-connect` mode) for protocol-level metrics. Pass `$ResourceParam('internalApi', 'address')` to the calling container and use the returned `host:port` directly.

### Private service vs worker service — which should I use?

Use a **private service** when other resources send it inbound requests over HTTP, gRPC, or TCP. Use a [worker service](/resources/compute/worker-service) when the container only pulls work from a queue, stream, or schedule and accepts no inbound connections.

### How do I run database migrations before the main container starts?

Add a `sideContainers` entry with `containerType: 'run-on-init'`. It runs to completion (exit code 0) before the main container starts.

### Can I expose a private service to the public internet later?

Not on the same resource: a private service has no public endpoint option. Use a [web service](/resources/compute/web-service) if the service needs a public URL.

## EFS in local development

EFS `volumeMounts`, `rootDirectory` and `readOnly` configure the deployed ECS task. `stacktape dev` does not automatically mount or emulate them. Use explicit local test storage and verify persistence, directory isolation and read-only enforcement in a deployed stage. See [EFS storage](/resources/compute/web-service#efs-storage).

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
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| option-2` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |
| `volumeMounts` | no | `Array<ContainerEfsMount>` | - |


## Referenceable parameters


## Referenceable Parameters: `private-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `address` | service `host:port` pair accessible only to other resources of stack([web-services](/resources/compute/web-service/), [multi-container-workloads](/resources/compute/multi-container-workload/)) | `$ResourceParam("<<resource-name>>", "address")` |
