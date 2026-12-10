# Private Service

A Stacktape private service runs always-on containers with no public endpoint, reachable only from other resources in your stack or VPC. Use it for internal microservices, gRPC backends, or any service that should never be exposed to the internet. Stacktape handles service discovery and horizontal scaling. Configure `internalHealthCheck` to check the container’s health in the default Service Connect mode.

**Pricing context:** A minimal Fargate task (0.25 vCPU, 512 MB) costs approximately **~$9/month** for compute. The default `service-connect` networking adds approximately **~$0.50/month**. Switching to an Application Load Balancer adds approximately **~$18/month** in base fees.

## When to use

A Stacktape private service is the right choice when your stack has internal components that other workloads call but that should never be reachable from the public internet:

- **Internal microservices** — payment processors, auth validators, or email senders called only by your own services
- **gRPC backends** — low-latency RPC services consumed by other containers in the same stack
- **Data pipelines** — aggregation or transformation services invoked by other workloads
- **Background APIs** — services triggered by other stack resources, not by end users

## When NOT to use

- **Public-facing APIs** — use a [web service](/resources/compute/web-service) for containers that need a public HTTPS endpoint
- **Background workers without inbound calls** — use a [worker service](/resources/compute/worker-service) (no load balancing overhead)
- **Sporadic or event-driven workloads** — use a [Lambda function](/resources/compute/lambda-function) for pay-per-request pricing and scale-to-zero behavior
- **One-off or batch workloads** — use a [batch job](/resources/compute/batch-job) for tasks that run to completion and stop

## Basic example

This example deploys an internal API with [`js-bundle`](/packaging/containers/js-bundle) packaging, which builds a container image from a TypeScript entry file. The service listens on port `3000` by default (injected as the `PORT` environment variable). Other resources that need to call this service add it to their `connectTo` array — see [Connecting to other resources](#connecting-to-other-resources) for a complete wiring example.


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

**Fargate** is the default — serverless containers where you specify `cpu` and `memory` and AWS manages the underlying instances. AWS Fargate supports `cpu` values from `0.25` to `16` vCPU, with memory ranges that depend on the CPU tier (see the [API reference](#api-reference) for allowed combinations). Set `architecture` to `arm64` to use AWS Graviton processors at ~20% lower cost than the default `x86_64`. The `architecture` option applies only to Fargate — it has no effect when `instanceTypes` is set.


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


Fargate bills per vCPU-hour and per GB-hour of memory. As a rough reference, compute costs approximately ~$7.29/month per 0.25 vCPU and ~$1.60/month per 512 MB of memory in us-east-1. A minimal task at 0.25 vCPU + 512 MB runs at approximately ~$9/month. ARM (Graviton) tasks are ~20% less.


> **Info:** Fargate bills for every running task — it cannot scale to zero. You pay for the full `minInstances` floor at all times.


### EC2

**EC2** gives you more control over instance type and can lower cost at sustained scale. Specify `instanceTypes` (e.g., `t3.medium` for a general-purpose burstable instance, or `c6g.large` for a compute-optimized Graviton instance) instead of `cpu`/`memory`. For most internal services, Fargate is the simpler and recommended starting point. Switch to EC2 only when you have concrete cost or capability requirements that Fargate can't meet.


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

Stacktape private service scaling adds or removes container instances horizontally based on CPU and memory utilization. Traffic is automatically distributed across all running instances.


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


`minInstances` sets the always-running floor — because Fargate cannot scale to zero, you pay for at least this many tasks at all times. `maxInstances` caps burst capacity. `keepAvgCpuUtilizationUnder` and `keepAvgMemoryUtilizationUnder` set the average utilization percentage targets that trigger scale-out events — 70% CPU and 80% memory are common starting thresholds that leave headroom for traffic spikes. Adjust these based on your service's actual utilization patterns.


> **Warning:** Setting `minInstances` and `maxInstances` to the same value disables auto-scaling. You pay for all running instances even during low traffic.


## Load balancing

Private service load balancing controls how other resources in your stack reach the service. Two modes are available — `service-connect` (default) and `application-load-balancer` — with different cost and reachability tradeoffs.


## Feature Comparison

| Feature | Service Connect | Application Load Balancer |
| --- | --- | --- |
| Monthly cost | ~$0.50/month | ~$18/month base + usage |
| Default | yes | no |
| Reachable from container workloads | yes | yes |
| Reachable from any VPC resource | no | yes |
| Direct container-to-container | yes | no |


**Service Connect (default)** is the right choice for most teams. At ~$0.50/month it provides direct container-to-container connectivity with built-in load balancing and service discovery. Only container-based workloads in the same stack — web services, private services, worker services, and multi-container workloads — can reach the service.

**Application Load Balancer** is needed when non-container VPC resources must also reach the private service — for example, a Lambda function running inside the VPC, a [bastion host](/resources/security/bastion-host), or EC2 instances. It adds a ~$18/month base fee plus usage charges. For most internal service-to-service calls between containers, paying that base fee is unnecessary.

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


With Service Connect, other containers in the stack can reach this service via built-in service discovery. Use `connectTo` on the calling resource to have Stacktape inject the service address as an environment variable — this is the recommended approach rather than hard-coding addresses or hostnames.

### Using an Application Load Balancer

This mode requires the Console. Without it, the deploy stops with `CONFIG_NEEDS_CONSOLE`.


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


With an ALB, the private service gets a stable internal DNS hostname reachable from any resource in the same VPC. Any workload or script that `connectTo`s this service receives the `ADDRESS` parameter injected as `STP_[RESOURCE_NAME]_ADDRESS`. See [connecting resources](/configuration/connecting-resources) for the full list of resource types that support `connectTo`.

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
    connectTo: [internalApi]
  });

  return { resources: { dataBucket, internalApi, publicApi } };
});
```


In this example, `internalApi` receives `STP_DATA_BUCKET_NAME` and `STP_DATA_BUCKET_ARN` as environment variables from connecting to `dataBucket`. The `publicApi` web service receives `STP_INTERNAL_API_ADDRESS` from connecting to `internalApi`. The address is `host:port` without a scheme, so an HTTP client calls `http://${STP_INTERNAL_API_ADDRESS}`, and a gRPC client uses it as it is. In a config value, build the URL with `$CfFormat('http://{}', $ResourceParam('internalApi', 'address'))`. For permissions not covered by `connectTo` (e.g., accessing AWS Bedrock), add raw IAM statements via `iamRoleStatements`.

## Health checks

A Stacktape private service supports an internal container health check configured via `internalHealthCheck`. ECS runs a command inside the container on a regular interval and replaces the container if it fails repeatedly — catching cases where the process is alive but not functioning correctly.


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


`intervalSeconds` controls how often the check runs (30 seconds here), `timeoutSeconds` is how long to wait for a response before marking the check as failed, and `retries` is the number of consecutive failures before ECS replaces the container. `startPeriodSeconds` gives the container a grace period before health check failures start counting against the retry limit — set it long enough for your service's initialization (60 seconds in this example). See the [API reference](#api-reference) for the full set of supported properties and their defaults.

When `loadBalancing.type` is `application-load-balancer`, the ALB also performs its own HTTP health checks against the container targets — separate from the ECS-level `internalHealthCheck` above. ALB health check path, interval, and timeout can be customized via [overrides](/configuration/overrides-and-escape-hatches) on the target group's CloudFormation resource.

## Side containers

A Stacktape private service can include side containers that run alongside the main container within the same ECS task. Two modes are available, each with distinct lifecycle behavior.

### Using run-on-init sidecars

A `run-on-init` sidecar runs to completion before the main container starts. Use this for database migrations, cache warming, or any setup that must succeed before your service handles traffic. The container must exit with code 0; a non-zero exit aborts the entire task.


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

An `always-running` sidecar runs for the entire lifetime of the task alongside the main container. Use this for log forwarders, monitoring agents, or sidecar proxies. The sidecar can communicate with the main container via `localhost`. The example below uses the OpenTelemetry Collector (`otel/opentelemetry-collector`) as a prebuilt image — a common choice for forwarding traces and metrics from your service to observability backends.


> **Warning:** If an always-running sidecar crashes, ECS terminates the entire task — including the main container. Ensure always-running sidecars are stable; use a resilient base image or process supervisor for anything that could exit unexpectedly.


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

By default, private service containers run in public subnets with direct internet access for outbound calls. Set `usePrivateSubnetsWithNAT: true` to deploy in private subnets where all outbound traffic routes through a NAT Gateway. This gives you a static outbound IP that external services can whitelist.


> **Warning:** `usePrivateSubnetsWithNAT` requires `stackConfig.nat`: `ec2` or `ha-ec2` (Stacktape-managed NAT instances, about $7/month per zone) or `gateway` (NAT Gateways, about $32/month per zone plus data processing fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


Leave `usePrivateSubnetsWithNAT` unset for ordinary services that only need outbound internet access. Enable it when an external API, partner, or compliance rule requires a fixed egress IP for whitelisting.

## Logging

Container output (`stdout`/`stderr`) is automatically sent to CloudWatch Logs and retained for 90 days by default. View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview). You can also set up [log forwarding](/observability/log-forwarding) to external services like Datadog.

Set the top-level `protocol` property on the private service (not nested inside `logging`) to `http`, `http2`, or `grpc` to enable protocol-specific CloudWatch metrics — for example, HTTP 5xx error rate tracking for HTTP services.

## Remote sessions

Set `enableRemoteSessions: true` to allow interactive shell access to running containers via [`stacktape container shell`](/cli/container-session). This adds a small SSM agent sidecar that uses minimal CPU and memory. Useful for debugging production issues without needing a public endpoint, but disabled by default to minimize attack surface.

## FAQ

### When should I use `application-load-balancer` vs `service-connect`?

Use `service-connect` (the default, ~$0.50/month) when only container-based workloads in the same stack need to reach the service. Switch to `application-load-balancer` (~$18/month base fee) when non-container VPC resources also need access — such as a Lambda function running inside the VPC, a [bastion host](/resources/security/bastion-host), or EC2 instances. The cost difference makes `service-connect` the right default for most teams.

### Does a private service scale to zero?

No. Like all Fargate-based Stacktape workloads, a private service requires at least one running task. Fargate cannot scale to zero — you pay for compute at all times. If the service is called infrequently, a [Lambda function](/resources/compute/lambda-function) scales to zero and charges only on invocation.

### How much does a private service cost to run?

The main costs are Fargate compute and networking. Compute runs approximately ~$7.29/month per 0.25 vCPU and ~$1.60/month per 512 MB of memory (us-east-1 list prices). A minimal 0.25 vCPU / 512 MB task costs ~$9/month total. The default `service-connect` networking adds ~$0.50/month. Switching to an Application Load Balancer adds ~$18/month in base fees. ARM (Graviton) tasks cut Fargate compute costs by ~20%.

### Can I run a gRPC server as a private service?

Yes. Set `port` to your gRPC server's listening port (e.g., `50051`) and set the top-level `protocol: 'grpc'` to enable protocol-specific CloudWatch metrics. Other containers in the stack connect using `connectTo` to receive the injected `ADDRESS` environment variable. To build a gRPC server in any language without a Dockerfile, use [`buildpack`](/packaging/containers/buildpack) packaging.

### Private service vs worker service — which should I use?

Use a **private service** when other parts of your stack need to actively call it over HTTP, gRPC, or TCP — it accepts and routes inbound connections. Use a [worker service](/resources/compute/worker-service) when the workload only consumes messages from a queue, stream, or event source and never needs to respond to inbound requests. Worker services have no load balancing cost at all.

### How do I run database migrations before the main container starts?

Use a `sideContainers` entry with `containerType: 'run-on-init'`. The init container runs to completion (exit code 0) before the main container starts, making it safe to run schema migrations, seed scripts, or cache warming without the main application processing requests simultaneously.

### Can I expose a private service to the public internet later?

Not directly — there is no property on a private service that adds a public endpoint. To give a service a public URL, use a [web service](/resources/compute/web-service) instead, which is the same container model with public load balancing added. If you are unsure whether a service will eventually need a public endpoint, start with a web service and restrict access at the application layer.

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
