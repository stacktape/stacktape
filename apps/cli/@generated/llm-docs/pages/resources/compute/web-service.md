# Web Service

A Stacktape web service runs one always-on container with a public HTTPS URL. Use the `WebService` resource for APIs, backend web apps, and internet-facing container services that need TLS, horizontal scaling, and deployment behavior managed through Stacktape instead of hand-wired AWS networking.

<span id="pricing" />

**Pricing context:** The [basic example](#basic-example) (0.5 vCPU, 1 GB, one task) costs about $21/month in us-east-1, plus API requests. Fargate bills for every running task; approximate us-east-1 monthly compute starts around ~$7.29/month per 0.25 vCPU plus ~$1.60/month per 512 MB memory. AWS also charges about $3.60/month for the public IPv4 address of each task in a public subnet. HTTP API Gateway load balancing is about ~$1/million requests; Application Load Balancer starts around ~$23/month, including its two public IPv4 addresses, plus usage.

## When to use

A Stacktape web service is the right default for a single public HTTP container that should stay online all the time. Pick a web service when the workload serves request/response traffic, needs a stable HTTPS URL, and benefits from Stacktape-managed load balancing, TLS certificates, scaling and logs. The default HTTP API mode needs `internalHealthCheck` to check application health.

Common use cases:

- **Public APIs** — REST, GraphQL, JSON-RPC, or framework-based HTTP APIs running in a container
- **Backend web apps** — Express, Fastify, Django, FastAPI, Spring Boot, Go HTTP servers, or similar long-running processes
- **Containerized services with steady traffic** — workloads where keeping at least one instance warm is worth the predictable latency
- **Services needing custom domains or CDN routing** — public endpoints where Stacktape can attach domains, certificates, and optional CloudFront caching

## When NOT to use

- **Scale-to-zero request handling** — use a [Lambda function](/resources/compute/lambda-function) when the workload is event-driven, idle most of the time, or should bill only on invocation.
- **Internal-only services** — use a [private-service](/resources/compute/private-service) when the container should be reachable only from your stack or VPC.
- **Background workers** — use a [worker-service](/resources/compute/worker-service) when the container consumes queues or events without exposing a public endpoint.
- **Multiple tightly-coupled containers** — use a [multi-container-workload](/resources/compute/multi-container-workload) when you need a workload model centered on multiple containers with their own integrations.
- **Jobs that finish and exit** — use a [batch job](/resources/compute/batch-job) for compute that runs to completion instead of serving traffic continuously.

## Basic example

A basic Stacktape web service needs container packaging and compute resources. The default traffic path is `http-api-gateway`, so this example gets a public HTTPS URL without defining a separate load balancer resource.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: { api }
  };
});
```


`entryfilePath` points to the application entry point that `js-bundle` bundles. The `resources` block sets the Fargate task size for the container — `cpu: 0.5` and `memory: 1024` are explicit task-size selections, not implied defaults. Fargate is the default compute engine for web services unless you choose EC2 instance types through the resource configuration. See the [API reference](#api-reference) for the full resources configuration shape. Your server must listen on the port in the `PORT` environment variable, `3000` by default; see [Port](#port) to change it.

## Traffic

A Stacktape web service can receive public traffic through three load balancing modes: `http-api-gateway`, `application-load-balancer`, and `network-load-balancer`. The default is `http-api-gateway`, which is usually the best first choice for HTTP APIs because pricing is request-based and Stacktape can still manage the public HTTPS endpoint.

| Mode | Best for | Tradeoff |
|------|----------|----------|
| `http-api-gateway` | Most HTTP APIs and web apps | Pay-per-request pricing grows with volume; CORS support is available here |
| `application-load-balancer` | WebSockets, gradual deployments, top-level `useFirewall`, and high steady HTTP traffic | Adds a baseline monthly load balancer cost |
| `network-load-balancer` | TCP/TLS protocols such as MQTT, game servers, or custom protocols | Requires explicit `ports`; does not support CDN, top-level firewall, or gradual deployments |

Use `application-load-balancer` when the service needs WebSocket support, [gradual deployments](/deployment-and-lifecycle/gradual-deployments), or a regional [web application firewall](/resources/security/web-application-firewall) attached through top-level `useFirewall`. The ALB health check defaults are path `/`, interval `5` seconds, and timeout `4` seconds, and you can override those in `loadBalancing.properties`. When deploying without the Console, set `customDomains` for ALB mode and for NLB mode with a TLS listener. Without a domain, those deployments stop with `CONFIG_NEEDS_CONSOLE`.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: {
      type: 'application-load-balancer',
      properties: {
        healthcheckPath: '/health',
        healthcheckInterval: 10,
        healthcheckTimeout: 5
      }
    }
  });

  return { resources: { api } };
});
```


Use `network-load-balancer` only when the service is not ordinary HTTP. Each `ports` entry defines the public listener port, the protocol (`TLS` by default, or `TCP`), and optionally a different `containerPort` when the container listens on another port.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const broker = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/broker.ts' }),
    resources: { cpu: 1, memory: 2048 },
    loadBalancing: {
      type: 'network-load-balancer',
      properties: {
        healthCheckProtocol: 'TCP',
        ports: [
          {
            port: 8883,
            protocol: 'TLS',
            containerPort: 1883
          }
        ]
      }
    }
  });

  return { resources: { broker } };
});
```


`healthCheckProtocol: 'TCP'` checks whether the port accepts connections; choose `HTTP` only when the container exposes a health path. `port` is the public Network Load Balancer listener, while `containerPort` is the port inside the container that receives traffic.

## Domains and CORS

<span id="custom-domain-names" />

A Stacktape web service can attach custom domains directly through `customDomains`. For managed DNS, point your registrar's nameservers at the Route 53 hosted zone, run [`stacktape domain add`](/cli/domain-add), and wait for ACM to show **Issued** before deploying. The deploy creates the DNS record. Set `disableDnsRecordCreation` when DNS records are managed outside Stacktape.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    customDomains: [
      {
        domainName: 'api.example.com'
      }
    ]
  });

  return { resources: { api } };
});
```


This minimal form uses the issued certificate from `stacktape domain add` and creates the DNS record at deploy time. Set `disableDnsRecordCreation: true` when you manage DNS records outside Stacktape. Use `customCertificateArn` when you want Stacktape to use an ACM certificate you already manage, such as one with specific certificate requirements. `cors` is available only with the default `http-api-gateway` load balancing mode and overrides CORS headers returned by your application, so prefer application-level CORS when the app needs route-specific behavior.

## CDN

The `cdn` property on a Stacktape web service places a CloudFront CDN in front of the public endpoint for caching and lower latency worldwide. Enable CDN when globally accessed APIs have cacheable responses or when edge routing reduces latency; skip CDN for highly dynamic APIs where every request must reach the container and cache invalidation would add operational work.

The `cdn` path is separate from top-level load balancer configuration. A top-level `useFirewall` attaches a regional firewall to an Application Load Balancer and requires `loadBalancing.type: 'application-load-balancer'`; `cdn.useFirewall` protects the CloudFront distribution and uses a `web-app-firewall` resource with CDN scope.

For most API services, start without `cdn` and add it after measuring latency or origin load. CDN behavior, caching, and CloudFront-specific routing are covered in the [CDN resource](/resources/networking/cdn); the web service page only needs to decide whether the public container endpoint should be fronted by that layer.

## Compute resources

A Stacktape web service uses the same container compute model as other Stacktape container workloads. Fargate is the default serverless compute engine: set `cpu` and `memory`, pay while tasks are running, and avoid managing EC2 instances. EC2 mode is available by specifying `instanceTypes` when you need instance-level control.

Fargate is right for most web services because it keeps operations simple and bills by allocated vCPU and memory while the container is running. AWS Fargate ARM (Graviton) tasks are approximately 20% cheaper than x86 in us-east-1.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return { resources: { api } };
});
```


Use EC2 mode for workloads that need specific instance families, GPU-capable instances, or cost optimization at high sustained utilization. EC2 mode gives more control over instance selection and capacity management.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: {
      instanceTypes: ['c6g.large']
    }
  });

  return { resources: { api } };
});
```


`instanceTypes` selects EC2-based compute instead of Fargate. `c6g.large` is an example ARM (Graviton) instance type; choose instance families that match your container image architecture and workload profile. You can specify multiple instance types for capacity flexibility.

### Spot instances

Fargate Spot runs your containers on spare AWS capacity at a lower price. AWS can take that capacity back at any time:
it stops the instance with a two-minute warning, and ECS starts a replacement on Spot. Nothing falls back to normal
capacity. While no Spot capacity is free, the service runs with fewer instances, and a deploy can stall or fail. Spot
suits development, staging and preview stages, and services that can wait.

- `useSpotInstances: true` runs every instance on Spot. Stacktape allows it only on a stage that is known to be
  non-production: `stackConfig.stageType: 'non-production'`, a stage name such as `dev`, `staging`, `test` or
  `preview`, or a non-production type chosen for the stage in the Stacktape Console. A name like `main` does not count.
  The CLI sees the Console's type only when it deploys with a Stacktape account; `stacktape validate` and deploys
  without an account go by the stage name. Set `stackConfig.stageType` in the config to make the stage type certain
  everywhere.
- `useSpotInstances: { onDemandInstances: 1 }` makes ECS place that many instances on normal capacity first and the
  rest on Spot. It is allowed on every stage. The number must be at least 1 and not more than `scaling.minInstances`.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(({ stage }) => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: {
      cpu: 0.5,
      memory: 1024,
      useSpotInstances: stage === 'dev' || stage === 'staging' ? true : { onDemandInstances: 1 }
    },
    scaling: { minInstances: 2, maxInstances: 4 }
  });

  return { resources: { api } };
});
```


Turning Spot on or off is a normal deploy. The service stays the same: ECS replaces the instances with a rolling
deployment and tries to keep healthy instances running while the new ones start. A Spot instance can still be taken
back during the switch, and a shortage of Spot capacity can stall the deploy. A service that has used Spot keeps a capacity provider setting with
normal capacity only after you turn Spot off, because going back to the original setting would make AWS create a new
service. `stacktape diff` lists the service under "May replace" for this change; the deploy updates it in
place.

Spot works with Fargate only. Stacktape refuses it together with `instanceTypes` (EC2) and with `deployment` (gradual
traffic shifting). The same option exists on worker services, private services and multi-container workloads.

A [preview deploy](/ci-cd-and-gitops/stacks-per-git-branch-pattern#sleep-and-spot-for-previews) sets
`useSpotInstances: true` on every service whose config leaves it out.

## Scaling

A Stacktape web service scales horizontally by running more container instances and distributing traffic across healthy instances. The `scaling` property uses the `ContainerWorkloadScaling` configuration shared by all Stacktape container workloads. Use scaling when request volume changes enough that one fixed instance count is either too expensive during quiet periods or too small during peaks.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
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

  return { resources: { api } };
});
```


`minInstances` is the baseline number of running containers and therefore the baseline cost. `maxInstances` caps scale-out. CPU and memory scaling policies tell Stacktape when to add capacity; keeping both thresholds explicit is useful for web services where either CPU-bound request handling or memory pressure can be the first bottleneck.


> **Warning:** Fargate web services do not scale to zero. Keep `minInstances` low for non-production stages, and use a Lambda function when idle cost matters more than always-warm container latency.


## Packaging

A web service supports the same four container packaging types as other Stacktape container workloads. Start with `js-bundle` for a JavaScript or TypeScript service with one entry file, and with `buildpack` for everything else, including Next.js and other framework builds. Switch only when the container build needs more control.

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. Detects Node.js frameworks, Python, Go, Rust, Java, PHP, Ruby, .NET and more. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the base image, system packages, build steps, entrypoint and command |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Deploy an image already built by another pipeline or stored in a registry |

`js-bundle` images are based on Alpine. Set `requiresGlibcBinaries` only when native dependencies such as `sharp`, `canvas`, `bcrypt` or `puppeteer` need glibc. A `buildpack` web service must listen on the port in the `PORT` environment variable; set `startCommand` if the detected start command does not.

### Port

Stacktape sets the `PORT` environment variable and routes traffic to that port, `3000` by default. If your application listens on a fixed port, such as `app.listen(8080)` or a Spring Boot service on its default `8080`, set `port` to that number instead of changing the code. `stacktape init` sets it when it finds a fixed port in your project. With `network-load-balancer`, `loadBalancing.properties.ports[].containerPort` sets the container port instead.

Changing `port` on a deployed service replaces the resources that route to the old port, so in-flight requests can fail during that update.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    port: 8080,
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: { api }
  };
});
```


## Connecting to other resources

A Stacktape web service can use `connectTo` to access other resources in the same stack. Stacktape grants IAM permissions where relevant, opens security group access for supported network resources, and injects environment variables with connection details following the `STP_[RESOURCE_NAME]_[PARAM]` naming pattern.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  RelationalDatabase,
  RdsEnginePostgres,
  Bucket,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const myDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: "$Secret('db', 'password')" },
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } })
  });

  const uploadsBucket = new Bucket({});

  const api = new WebService({
    connectTo: [myDatabase, uploadsBucket],
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 }
  });

  return { resources: { myDatabase, uploadsBucket, api } };
});
```


The example uses the `RdsEnginePostgres` class to construct a Postgres database. The `stacktape` package also exports `RdsEngineMysql`, `RdsEngineMariadb`, and Aurora engine variants for other database types. For `connectTo` on this web service, Stacktape follows the `STP_[RESOURCE_NAME]_[PARAM]` naming pattern: `myDatabase` provides `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_DATABASE_HOST`, and `STP_MY_DATABASE_PORT`; `uploadsBucket` provides `STP_UPLOADS_BUCKET_NAME` and `STP_UPLOADS_BUCKET_ARN`. Use `$ResourceParam()` for parameters not in the connectTo injection table. For the full resource-by-resource list, see [connecting resources](/configuration/connecting-resources). For permissions outside `connectTo`, add narrowly scoped `iamRoleStatements`.

For user-defined runtime configuration, use the `environment` property to pass static values, [secrets](/configuration/secrets) via `$Secret()`, or [resource parameters](/configuration/directives) via `$ResourceParam()` directly into the container. Variables from `connectTo` are merged automatically alongside any `environment` entries you define.

## Health checks

A Stacktape web service has two health-check layers. When using `application-load-balancer` or `network-load-balancer` load balancing, the load balancer health check determines whether traffic should be sent to a container. Separately, `internalHealthCheck` is a container-level health check that lets ECS auto-replace a container that is still running but no longer healthy.

For Application Load Balancer mode, configure load balancer health checks under `loadBalancing.properties`. For Network Load Balancer mode, health checks can use `TCP` or `HTTP`; `healthcheckPath` only applies when `healthCheckProtocol` is `HTTP`, and the health check port defaults to the traffic port.

Use an internal health check when the process can be alive while the application is broken, such as a server with a failed database pool or stuck event loop. If a container fails the internal health check, ECS treats the container as unhealthy and replaces it. Keep the health check command cheap and local to the container; checks that depend on slow external services can cause unnecessary replacement during transient dependency issues. See the [API reference](#api-reference) for the full `internalHealthCheck` configuration shape.

The default `http-api-gateway` mode has no health check. Stacktape can tell that a new task is running and registered for routing, but cannot tell whether the application works. A one-line `internalHealthCheck` enables application failure detection and automatic rollback when the check fails during deployment. For example, a Node.js service listening on port 3000 can use `internalHealthCheck: { healthCheckCommand: ['CMD', 'node', '-e', "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"] }`. Use a command available in your image and an endpoint that returns success only when your app is ready.


## How deploys replace containers

A deploy starts the new containers next to the old ones. Once the new containers are ready, the old
containers stop receiving new requests, get 30 seconds to finish the requests they are handling, and shut down: ECS
sends `SIGTERM` and, if the process is still running after `stopTimeout` (default 30 seconds), `SIGKILL`. Handle
`SIGTERM` in your app so an old container exits once its requests are done. An app that ignores the signal keeps a full
deploy waiting for the whole `stopTimeout`.

A full deployment finishes after the old containers have stopped, because CloudFormation waits for that. A
[fast deployment](/deployment-and-lifecycle/deploying-stacks#fast-deployments), which Stacktape uses when only your code
changed, lets the old containers drain and shut down in the background. When it finishes depends on your health checks
and load balancing:

- **Default `http-api-gateway`, no `internalHealthCheck`:** the deploy finishes once every new task is `RUNNING` and
  API Gateway can route to it, plus 4 seconds. Only tasks from the new deployment count; an old task still draining
  cannot satisfy this check. API Gateway sends requests to a new container within about 2 seconds of its start, even
  before your app listens. This confirms that the containers started, not that your app works: an app that stays
  running without listening, or returns errors, can still count as deployed.
- **Default `http-api-gateway` with `internalHealthCheck`:** the deploy finishes 4 seconds after every new container
  has passed its check and API Gateway can route to it. A failing check stops the deploy and rolls it back. In our
  measurements, the first request reached the new containers at most 2.2 seconds after they became routable, and ECS
  removed the old containers from Cloud Map 8 to 22 seconds after the new ones passed the check.
- **Behind an `application-load-balancer` or `network-load-balancer`:** the deploy finishes 4 seconds after the load
  balancer reports every new container healthy in each of its target groups. The load balancer starts sending
  requests a few seconds after that: 1 to 3 seconds for an application load balancer in our measurements; we have not
  measured network load balancers. Old containers keep receiving part of the requests until ECS removes them from the
  load balancer. Without an `internalHealthCheck`, that happens about 50 seconds after the deploy finishes, because ECS
  counts a new container healthy only after it has run for 40 seconds. With one, it happened 15 to 40 seconds after the
  new containers turned healthy.
- **First deploy with Stacktape v4 (`http-api-gateway`):** v4 protects old containers behind API Gateway while they
  shut down (see below). The first deployment that adds this protection still retires old containers without it. Keep
  an application shutdown delay for that one deployment, or deploy in a maintenance window.
- **With [gradual deployments](#gradual-deployments):** the deploy follows the CodeDeploy traffic-shifting strategy
  instead, and containers keep a 5-second drain and a 2-second default `stopTimeout`.

Stacktape does not check that requests already reach the new containers when a fast deployment finishes; no AWS API
shows that moment. The 4 seconds are an allowance for routing to catch up.

### Old containers behind API Gateway

With the default `http-api-gateway` load balancing, API Gateway finds containers through AWS Cloud Map and has no
health check of its own. It sends requests to the containers Cloud Map returns: the healthy ones or, while none is
healthy, all of them. Without an `internalHealthCheck`, ECS registers a new container as healthy as soon as it starts.
With one, ECS registers it as unhealthy and marks it healthy once the check passes, and Cloud Map applies that change
seconds to a minute later. Once ECS removes the old containers from Cloud Map, it returns only the new ones.

API Gateway can keep routing requests to an old container after ECS removes it from Cloud Map. To cover that, Stacktape
adds a small `stp-cloudmap-drain` container to tasks behind an HTTP API:

- ECS stops this container first. It waits 35 seconds before ECS signals your application containers, so your app can
  then close its server on `SIGTERM` and use its own `stopTimeout` to finish in-flight work.
- Code-only deploys keep their completion timing: this delay runs in the background and does not add a readiness check.
  Full CloudFormation deploys, scale-in and deletion take about 36 seconds longer per stopped task; tasks stopped in
  parallel wait in parallel.
- The delay is 35 seconds. To raise it, use task definition `overrides` to change the drain container's command and
  raise its `StopTimeout` above the new delay.
- The container is non-essential. If it exits unexpectedly, your app keeps running but loses this protection.
- It uses a digest-pinned BusyBox image that Stacktape copies once into the stack's private ECR repository, for both
  amd64 and arm64, without Docker. Later deploys reuse the cached images, and task starts pull only from private ECR.
- The privileged Console connection role already allows this copy. Restricted deployer roles need
  `ecr:BatchGetImage`, `ecr:BatchCheckLayerAvailability`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`,
  `ecr:CompleteLayerUpload` and `ecr:PutImage` on the stack's deployment repository, even when all application images
  are prebuilt.
- Upgrade the CLI for your whole team and on Console runners before you deploy with this helper. Older CLIs can delete
  its cached images during image retention.

## In-place code swap

Set `codeSwap: true` (`properties.codeSwap` in YAML) to opt into [in-place code swaps](/deployment-and-lifecycle/code-swap). It supports Node.js and Python on x86 Fargate behind an HTTP API or an application load balancer, including production. The autoscaling maximum plus deployment surge must fit within 10 tasks. Old and new processes share memory; a sudden increase can fail in-flight requests. Unsupported services and failed memory screens use image deploys.

Node.js services need `js-bundle` packaging. Python services need `buildpack` packaging with a hash-locked `requirements.txt`. The app must listen on the port in `PORT`. A service with an `internalHealthCheck` or side containers always uses image deploys.

## Side containers

A Stacktape web service can run helper containers alongside the main container through `sideContainers`. Each side container has a `containerType` of either `run-on-init` or `always-running`. Use `run-on-init` for setup work that every task needs before it starts — the helper must exit with code 0 before the main container starts. Use `always-running` for agents or companion processes that run for the entire task lifecycle; they can reach the main container via `localhost`, and if they crash, the whole task fails.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  DockerfilePackaging
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    sideContainers: [
      {
        name: 'setup',
        containerType: 'run-on-init',
        packaging: new DockerfilePackaging({
          buildContextPath: './setup',
          dockerfilePath: './Dockerfile'
        })
      }
    ]
  });

  return { resources: { api } };
});
```


The example above shows a `run-on-init` side container for a setup step. A `run-on-init` container runs each time a task starts, including when the service scales out. For database migrations, use [`releaseCommand`](/deployment-and-lifecycle/release-commands) instead: it runs in one separate task during the deploy, not in every task. For an `always-running` side container such as a log forwarder or monitoring agent, set `containerType: 'always-running'` instead — the container runs for the entire task lifetime and shares the network namespace (`localhost`) with the main container. Choose `run-on-init` when the helper is a setup step each task needs before it starts; choose `always-running` when the helper must stay up alongside the main process.

Use the built-in web service side-container model when one main public container owns the endpoint and helpers are secondary. Use a [multi-container-workload](/resources/compute/multi-container-workload) instead when you need a workload model centered on multiple containers with their own integrations and lifecycle configuration.

## EFS storage

`volumeMounts`, `rootDirectory` and `readOnly` configure the deployed ECS task. `stacktape dev` does not automatically mount or emulate EFS volumes. Use explicit local test storage when needed, and verify EFS persistence, directory isolation and read-only enforcement in a deployed stage.

A Stacktape web service can mount an [EFS filesystem](/resources/storage/efs-filesystem) when data must survive container replacement. EFS is useful for shared uploads, generated files, or model artifacts that are too large or slow to fetch repeatedly; skip EFS when data can live in S3, a database, memory, or the container filesystem.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  EfsFilesystem,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const uploads = new EfsFilesystem({});

  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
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
  });

  return { resources: { uploads, api } };
});
```


`mountPath` is the absolute path where the EFS volume appears inside the container. `rootDirectory` limits the mounted view to a subdirectory of the filesystem. EFS adds network storage cost and latency, so prefer object storage for files that do not need a mounted filesystem interface.

## Gradual deployments

A Stacktape web service can shift traffic gradually during deployment with the `deployment` property, but only when `loadBalancing.type` is `application-load-balancer`. Use gradual deployments for production services where a bad release should reach only a small portion of traffic before full rollout; skip them for low-risk stages where faster deployment matters more.

The deployment configuration supports canary, linear, or all-at-once gradual traffic shifting strategies. Configure a strategy through the `deployment` property to control how traffic shifts between the old and new version during a deploy. See [gradual deployments](/deployment-and-lifecycle/gradual-deployments) for the full list of strategies and their behavior.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: { type: 'application-load-balancer' },
    deployment: { strategy: 'Linear10PercentEvery3Minutes' }
  });

  return { resources: { api } };
});
```


The `deployment` property enables gradual traffic shifting when `loadBalancing.type` is `application-load-balancer`. Configure specific strategy fields (canary, linear, or all-at-once) as documented in [gradual deployments](/deployment-and-lifecycle/gradual-deployments).

## Private subnets

A Stacktape web service runs in the default networking mode unless you set `usePrivateSubnetsWithNAT: true`. Private subnets with NAT remove the container's public IP and route outbound traffic through the stack's NAT, which is useful when external APIs require fixed allowlisted IP addresses. The flag requires `stackConfig.nat`, which picks the NAT: `ec2` or `ha-ec2` (small Stacktape-managed instances, about $7 a month per zone) or `gateway` (managed NAT Gateways, about $32 a month per zone plus a per-GB fee); see [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    usePrivateSubnetsWithNAT: true
  });

  return {
    resources: { api },
    stackConfig: { nat: 'ha-ec2' }
  };
});
```


With `ha-ec2` and `gateway`, `stackConfig.nat.availabilityZones` controls whether two or three availability zones get their own NAT; the default is `2`. NAT Gateways add approximately ~$32/month each plus data processing fees, so keep the default networking mode unless static outbound IPs or private subnet placement are real requirements.

## Logging

Container output (`stdout` and `stderr`) is automatically sent to CloudWatch Logs and retained for 90 days by default. The `logging` property controls the logging configuration. Use [log forwarding](/observability/log-forwarding) when logs need to reach external observability tools.

Logs are a core operating path for always-on containers. Keep application logs structured enough to debug request failures, startup errors, and health-check failures, then view them through the Stacktape Console or the [`stacktape logs`](/cli/logs) CLI command:

```bash
stacktape logs api --stage prod \
  --region eu-west-1
```

To keep logs for a different period, set `logging: { retentionDays: 30 }`.

## Alarms

Set `alarms` on the service, for example `alarms: [{ trigger: { type: 'http-api-gateway-error-rate', properties: { thresholdPercent: 5 } } }]`. The default HTTP API supports error rate and latency triggers. With `application-load-balancer`, use the Application Load Balancer triggers; a trigger that doesn't match the load balancing fails validation. Legacy organization-wide alarm rules from the Stacktape Console also apply; list the ones to skip by their Console name in `disabledGlobalAlarms`. See [alarms](/observability/alarms).

## Remote sessions

A Stacktape web service can enable interactive container access by setting `enableRemoteSessions` to `true` (defaults to `false`). Remote sessions provide interactive shell access through the [`stacktape container shell`](/cli/container-session) CLI command. Enabling this feature adds a small SSM agent that uses minimal CPU and memory.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    enableRemoteSessions: true
  });

  return { resources: { api } };
});
```


Keep remote sessions disabled by default for routine services and enable them deliberately when production debugging requires shell access. Prefer logs, metrics, and repeatable diagnostic scripts first; an interactive session is strongest for inspecting a live process, filesystem state, or network reachability that cannot be reproduced locally.

## Overrides

When you need an AWS setting the web service doesn't expose, use `overrides` to change it on a CloudFormation resource that Stacktape creates for the service. [Overrides and escape hatches](/configuration/overrides-and-escape-hatches) shows how to find those resources and what to override.

## FAQ

### Does a Stacktape web service scale to zero?

No. A Stacktape web service is always-on container compute, and Fargate bills while tasks are running, so `minInstances` is your baseline cost even during idle periods. Use a [Lambda function](/resources/compute/lambda-function) when scale-to-zero billing is more important than keeping a container warm.

### Which load balancing mode should I choose?

Use the default `http-api-gateway` mode for most HTTP APIs and web apps. Choose `application-load-balancer` for WebSockets, gradual deployments, top-level `useFirewall`, or high steady request volume. Choose `network-load-balancer` only for TCP/TLS protocols that are not ordinary HTTP; see [Application Load Balancer](/resources/networking/application-load-balancer) and [Network Load Balancer](/resources/networking/network-load-balancer).

### Why isn't my custom domain working?

For managed DNS, check that your nameservers point to the Route 53 hosted zone, you have run `stacktape domain add`, and ACM shows the certificate as **Issued**. If you manage DNS elsewhere, set `disableDnsRecordCreation: true`, supply an issued ACM certificate via `customCertificateArn`, and point the DNS record yourself. See [custom domains](/resources/networking/custom-domains).

### Why are my `cors` settings being ignored?

The `cors` property only takes effect with the default `http-api-gateway` load balancing mode; it does nothing under `application-load-balancer` or `network-load-balancer`. It also overrides CORS headers your application returns, so for route-specific behavior prefer handling CORS in your application code instead.

### How much does an ECS Fargate web service cost?

Fargate bills by allocated vCPU and memory for each running task, so idle web service instances still cost money. A task in a public subnet also pays for its public IPv4 address. See the [us-east-1 estimate](#pricing) at the top of this page; ARM tasks are about 20% cheaper for compute. For cost monitoring, see [Managing Costs](/managing-costs/overview).

### Web service vs Lambda function: which should I use?

Use a web service when your application is already a long-running container, needs stable always-on latency, uses protocols or libraries better suited to servers, or needs container-level control. Use a [Lambda function](/resources/compute/lambda-function) for event-driven work, sporadic traffic, or workloads where scale-to-zero billing is the main goal. If the container should not be reachable from the internet at all, use a [private-service](/resources/compute/private-service) instead.

### How do I run database migrations for a web service?

Set [`releaseCommand`](/deployment-and-lifecycle/release-commands), for example `releaseCommand: { command: 'npx prisma migrate deploy', runWhenChanged: ['prisma/migrations'] }`. Stacktape runs the command in a separate task with the service's environment and network access before the service gets the new code. If the command fails, Stacktape stops the deploy and leaves the current tasks running. Without `runWhenChanged`, the command runs only when the service image changes, and a `js-bundle` image can stay the same when only migration files change. Keep each migration compatible with the running version, which uses the database until the rollout finishes. Don't use a `run-on-init` side container for migrations: it runs each time a task starts, including scale-out. For more complex multi-container lifecycle and traffic routing, use a [multi-container-workload](/resources/compute/multi-container-workload). For broader deployment automation, see [deployment scripts and hooks](/deployment-and-lifecycle/deployment-scripts-and-hooks).

### Can I protect a web service with AWS WAF?

Yes, but the attachment path matters. Top-level `useFirewall` attaches a regional firewall directly to the web service's Application Load Balancer and requires `loadBalancing.type: 'application-load-balancer'`; CDN protection is configured separately through `cdn.useFirewall` with a CDN-scoped firewall. See [web application firewall](/resources/security/web-application-firewall).

## API Reference


### Definition: `WebServiceProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/web-service` with definition name `WebServiceProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| prebuilt-image \| dockerfile \| buildpack` | - |
| `resources` | yes | `ContainerWorkloadResourcesConfig` | - |
| `alarms` | no | `Array<ApplicationLoadBalancerAlarm \| HttpApiGatewayAlarm>` | - |
| `cdn` | no | `CdnConfiguration` | - |
| `codeSwap` | no | `boolean` | `false` |
| `connectTo` | no | `Array<string>` | - |
| `cors` | no | `HttpApiCorsConfig` | - |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `deployment` | no | `ContainerWorkloadDeploymentConfig` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `enableRemoteSessions` | no | `boolean` | `false` |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `internalHealthCheck` | no | `ContainerHealthCheck` | - |
| `loadBalancing` | no | `http-api-gateway \| application-load-balancer \| network-load-balancer` | - |
| `logging` | no | `ContainerWorkloadContainerLogging` | - |
| `port` | no | `number` | `3000` |
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| option-2` | - |
| `useFirewall` | no | `string` | - |
| `usePrivateSubnetsWithNAT` | no | `boolean` | `false` |
| `volumeMounts` | no | `Array<ContainerEfsMount>` | - |


## Referenceable parameters


## Referenceable Parameters: `web-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | Web service default domain name | `$ResourceParam("<<resource-name>>", "domain")` |
| `url` | Web service default URL | `$ResourceParam("<<resource-name>>", "url")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Web Service (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `customDomainUrls` | Comma-separated list of custom domain name URLs (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrls")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |
