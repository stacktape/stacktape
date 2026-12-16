# Web Service

By default, a `WebService` runs an always-on ECS container behind a public HTTPS URL. Stacktape wires up the load balancing, TLS certificates, scaling, CloudWatch logs, and rolling deployments for you.

<span id="pricing" />

The [basic example](#basic-example) (0.5 vCPU, 1 GB, one task) costs about $21/month in `us-east-1`, plus API requests. Fargate bills for every running task: in `us-east-1`, compute is about $7.29/month per 0.25 vCPU and $1.60/month per 512 MB of memory, plus about $3.60/month for the public IPv4 address on each task in a public subnet. HTTP API Gateway costs about $1/million requests; Application Load Balancer starts at about $27/month (including its three public IPv4 addresses) plus usage.

## When to use

Use a web service for a single public container that needs to stay running continuously.

- **Public APIs:** REST, GraphQL, or JSON-RPC services running in a container.
- **Backend web apps:** Express, Fastify, Django, FastAPI, Spring Boot, Go, or similar long-running HTTP servers.
- **Steady traffic or predictable latency:** workloads where keeping at least one instance warm beats cold starts.
- **Custom domains, WebSockets, or TCP/TLS:** public services that need TLS, CloudFront caching, or non-HTTP protocols over a load balancer.

With the default `http-api-gateway` load balancing, add an `internalHealthCheck` to check that your app responds during deployment.

## When NOT to use

- **Scale-to-zero request handling:** use a [Lambda function](/resources/compute/lambda-function) when traffic is sporadic or idle most of the time and you want to pay only per invocation.
- **Internal-only services:** use a [private service](/resources/compute/private-service) when the container should be reachable only from inside your stack or VPC.
- **Background workers:** use a [worker service](/resources/compute/worker-service) when the container pulls from queues or runs background loops without a public endpoint.
- **Multiple primary containers:** use a [multi-container workload](/resources/compute/multi-container-workload) when several containers need their own integrations or lifecycles.
- **Jobs that finish and exit:** use a [batch job](/resources/compute/batch-job) for compute that runs to completion instead of serving traffic continuously.

## Basic example

A web service requires two properties: `packaging` and `resources`. Traffic defaults to `http-api-gateway`, so you get a public HTTPS URL without defining a separate load balancer.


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
    resources: {
      api
    }
  };
});
```


The HTTP API gives the service its HTTPS address and spreads requests over the running containers. A CDN in front of it is optional:


> Picture: Visitors reach the web service api through an HTTP API, with CloudFront in front of it when cdn is enabled. The containers of api run in the stack's VPC, as many as scaling sets, and reach the database mainDb and the bucket uploads through connectTo.


`entryfilePath` points to the entry file that `js-bundle` compiles into a container image. `resources.cpu` and `resources.memory` must be set explicitly for Fargate (there is no default task size). Fargate is used unless you set `resources.instanceTypes` for EC2. See the [API reference](#api-reference) for all compute options. With HTTP API Gateway or an ALB, listen on the [port](#port) in the `PORT` environment variable (`3000` by default).

## Traffic

A web service supports three load balancing modes via `loadBalancing`: `http-api-gateway` (default), `application-load-balancer`, and `network-load-balancer`.

| Mode | Best for | Cost and tradeoff |
|------|----------|-------------------|
| `http-api-gateway` (default) | Most HTTP APIs and web apps | Pay-per-request (about $1/million requests); supports `cors`, but has no load-balancer health check |
| `application-load-balancer` | WebSockets, gradual deployments, top-level `useFirewall`, and high steady traffic | Starts at about $27/month plus usage. It can cost less than HTTP API Gateway at high request volume |
| `network-load-balancer` | Raw TCP or TLS protocols such as MQTT, game servers, or custom protocols | Requires explicit `ports`; does not support `cdn`, top-level `useFirewall`, `cors`, or gradual deployments |

An HTTP API bills each request, a load balancer mostly its hours. In `eu-west-1` they cost the same at about 28 million requests a month:


Switch to `application-load-balancer` when you need WebSockets, [gradual deployments](/deployment-and-lifecycle/gradual-deployments), or a regional [web application firewall](/resources/security/web-application-firewall) via `useFirewall`. ALB health checks default to path `/`, interval `5` seconds, and timeout `4` seconds. Override them in `WebServiceAlbLoadBalancing`. When deploying without the Console, set `customDomains` on ALB mode and on NLB mode with a `TLS` listener, or the deploy stops with `CONFIG_NEEDS_CONSOLE` (default `*.stacktape-app.com` domains require the Console). If you also enable a CDN on an ALB without the Console, set `cdn.customDomains` too.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  WebServiceAlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: new WebServiceAlbLoadBalancing({
      healthcheckPath: '/health',
      healthcheckInterval: 10,
      healthcheckTimeout: 5
    })
  });

  return {
    resources: {
      api
    }
  };
});
```


Use `network-load-balancer` only when the service is not ordinary HTTP. Each `ports` entry defines the public listener port, the protocol (`TLS` by default, or `TCP`), and optionally a different `containerPort` when the container listens on another port.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  WebServiceNlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const broker = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/broker.ts' }),
    resources: { cpu: 1, memory: 2048 },
    loadBalancing: new WebServiceNlbLoadBalancing({
      healthCheckProtocol: 'TCP',
      ports: [
        {
          port: 8883,
          protocol: 'TLS',
          containerPort: 1883
        }
      ]
    })
  });

  return {
    resources: {
      broker
    }
  };
});
```


`healthCheckProtocol` defaults to `TCP`, which checks whether the port accepts connections; use `HTTP` only when the container exposes a health path (default `/`). `healthcheckInterval` defaults to `5` seconds (5–300) and `healthcheckTimeout` to `4` seconds (2–120). Each `ports` entry maps a public NLB `port` to `containerPort` (defaults to `port`) with `protocol` defaulting to `TLS`.

## Domains and CORS

<span id="custom-domain-names" />

Attach custom domains with `customDomains`. For Stacktape-managed DNS, point your registrar's nameservers at your Route 53 hosted zone, run [`stacktape domain add`](/cli/domain-add), and wait for ACM to show **Issued** before deploying. Stacktape then creates the DNS record during deploy.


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

  return {
    resources: {
      api
    }
  };
});
```


If you manage DNS outside Stacktape, set `disableDnsRecordCreation: true` and provide an issued ACM certificate in `customCertificateArn`. You can also set `customCertificateArn` on its own to use a certificate you already manage.

`cors` works only with the default `http-api-gateway` mode. It overrides CORS headers returned by your application, so handle CORS in application code when you need route-specific rules.

## CDN

Set `cdn: { enabled: true }` to place a CloudFront distribution in front of the service for edge caching and lower latency worldwide. `cdn` works with `http-api-gateway` and `application-load-balancer`, not with `network-load-balancer`. Skip it for dynamic APIs where every response is user-specific and caching adds no benefit.

Firewall attachment depends on which layer you protect: top-level `useFirewall` attaches a regional firewall to an Application Load Balancer (requires `loadBalancing: new WebServiceAlbLoadBalancing()`), while `cdn.useFirewall` attaches a CDN-scoped `web-app-firewall` to CloudFront. See the [CDN resource](/resources/networking/cdn) for caching rules and edge routing.

## Compute resources

Web services run on AWS Fargate by default: you set `cpu` and `memory`, pay while tasks run, and manage no servers. Set `architecture: 'arm64'` under `resources` (default `x86_64`) to run on AWS Graviton, which is about 20% cheaper in `us-east-1` when your dependencies support ARM.

Most of the price is vCPU, so a service that needs memory but little CPU costs less with a smaller `cpu` and more `memory`:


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

  return {
    resources: {
      api
    }
  };
});
```


Switch to EC2 by setting `instanceTypes` when you need specific instance families, GPUs, or lower compute cost at sustained high utilization.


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

  return {
    resources: {
      api
    }
  };
});
```


`c6g.large` is an ARM (Graviton) instance type; make sure your container image architecture matches the instances you choose. You can list multiple instance types for capacity flexibility. Omit `resources.architecture` when you set `resources.instanceTypes`. Stacktape rejects the combination.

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

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: {
      cpu: 0.5,
      memory: 1024,
      useSpotInstances: { onDemandInstances: 1 }
    },
    scaling: { minInstances: 2, maxInstances: 4 }
  });

  return {
    resources: {
      api
    }
  };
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

By default, a web service runs a single fixed container (`minInstances: 1`, `maxInstances: 1`). Set `scaling.maxInstances` above `scaling.minInstances` to add and remove tasks automatically based on average CPU and memory utilization. Both targets in `scaling.scalingPolicy` (`keepAvgCpuUtilizationUnder` and `keepAvgMemoryUtilizationUnder`) default to 80%.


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

  return {
    resources: {
      api
    }
  };
});
```


You pay for the tasks that run, so a service that scales costs less than one sized for its busiest hour:


`minInstances` sets the baseline task count while the stage is awake and must be at least `1`. `maxInstances` caps scale-out. [Sleeping stages](/managing-costs/sleeping-stages#what-stops) can stop idle Fargate services in non-production. Services on EC2 or with gradual deployments keep running.

## Packaging

A web service supports the same four container packaging types as other Stacktape container workloads. Start with `js-bundle` for a JavaScript or TypeScript service with one entry file, and with `buildpack` for everything else, including Next.js and other framework builds. Switch only when the container build needs more control.

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | A JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Build from source without a Dockerfile. Detects Node.js frameworks, Python, Go, Rust, Java, PHP, Ruby, .NET and more. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the base image, system packages, build steps, entrypoint and command. |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Deploy an image already built by another pipeline or stored in a registry. |

`js-bundle` images are based on Alpine. Set `requiresGlibcBinaries` only when native dependencies such as `sharp`, `canvas`, `bcrypt` or `puppeteer` need glibc. A `buildpack` web service must listen on the port in the `PORT` environment variable; set `startCommand` if the detected start command does not.

### Port

Stacktape sets the `PORT` environment variable and routes traffic to that port, `3000` by default. If your application listens on a fixed port, such as `app.listen(8080)` or a Spring Boot service on its default `8080`, set `port` to that number instead of changing the code. `stacktape init` sets it when it finds a fixed port in your project. With `network-load-balancer`, Stacktape skips the automatic `PORT` variable. Set `containerPort` on each entry in the `ports` array passed to `WebServiceNlbLoadBalancing`.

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
    resources: {
      api
    }
  };
});
```


## Connecting to other resources

Add resources from the same stack to `connectTo` to grant IAM permissions, open security groups for databases and caches, and inject `STP_[RESOURCE_NAME]_[PARAM]` environment variables automatically.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  RelationalDatabase,
  RdsEnginePostgres,
  Bucket,
  JsBundleImagePackaging,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const myDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db', 'password') },
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } })
  });

  const uploadsBucket = new Bucket({});

  const api = new WebService({
    connectTo: [myDatabase, uploadsBucket],
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 }
  });

  return {
    resources: {
      myDatabase,
      uploadsBucket,
      api
    }
  };
});
```


In this example, `myDatabase` injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_DATABASE_HOST`, and `STP_MY_DATABASE_PORT`, and `uploadsBucket` injects `STP_UPLOADS_BUCKET_NAME` and `STP_UPLOADS_BUCKET_ARN`. The connection string includes the database password, which anyone who can read the task definition can see. If `connectTo` doesn't inject a value you need, read the [parameter](/configuration/referenceable-parameters) directly from the resource. For additional permissions, add narrowly scoped `iamRoleStatements`. See [connecting resources](/configuration/connecting-resources) for the full variable table.

Pass non-sensitive runtime values in `environment` (merged with `connectTo` variables). For API keys and other credentials, use [`secrets`](/configuration/secrets#native-secret-injection-for-containers) with `$Secret()` or `$SsmParam()` (for `SecureString` parameters) so ECS fetches them at container start instead of storing them in the task definition.

## Health checks

Web services have two health-check layers:

- **Load balancer health checks** (`application-load-balancer` and `network-load-balancer`) decide whether the load balancer routes traffic to a task. Configure them in `WebServiceAlbLoadBalancing` or `WebServiceNlbLoadBalancing`. For NLB, `healthCheckProtocol` defaults to `TCP`; `healthcheckPath` applies only when it is `HTTP`, and the port defaults to the traffic port.
- **Container health checks (`internalHealthCheck`)** run a command inside the container so ECS replaces tasks whose process is alive but broken (such as a dead database pool or stuck event loop). Defaults are `intervalSeconds: 30`, `timeoutSeconds: 5`, and `retries: 3`, with an optional `startPeriodSeconds` grace period (0–300). Keep the command cheap and local so a slow upstream dependency does not trigger cascading restarts.

The default `http-api-gateway` mode has no load balancer health check. Without `internalHealthCheck`, Stacktape knows a task started and registered, but not whether your app responds. If you configure a check and it fails during rollout, Stacktape rolls back the deployment. A Node.js service on port 3000 can use this check.

`internalHealthCheck: { healthCheckCommand: ['CMD', 'node', '-e', "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"] }`

Use a binary installed in your image and an endpoint that succeeds only when the app is ready. See the [API reference](#api-reference) for all `internalHealthCheck` options.

## How deploys replace containers

A deploy starts the new containers next to the old ones. Once the new containers are ready, the old
containers stop receiving new requests, get 30 seconds to finish the requests they are handling, and shut down: ECS
sends `SIGTERM` and, if the process is still running after `stopTimeout` (default 30 seconds), `SIGKILL`. Handle
`SIGTERM` in your app so an old container exits once its requests are done. An app that ignores the signal keeps a full
deploy waiting for the whole `stopTimeout`.

With the default `http-api-gateway` and an `internalHealthCheck`, one container is replaced in this order:


> Picture: The new container starts and passes its health check, then takes requests. A fast deployment finishes 4 seconds after that. The old container leaves the routing about 15 seconds after the new one is healthy, answers late requests for 35 more seconds, and then gets SIGTERM and up to 30 seconds to exit. A full deployment finishes only when it has stopped.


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

Run helper containers alongside the main container with `sideContainers`. Each side container has a `containerType`:

- `run-on-init`: runs to completion before the main container starts (must exit with code `0`). Runs every time a task starts, including on scale-out.
- `always-running`: stays up for the entire task lifetime (such as a log forwarder or monitoring agent), shares `localhost` with the main container, and fails the whole task if it crashes.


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

  return {
    resources: {
      api
    }
  };
});
```


Do not use `run-on-init` for database migrations: it runs on every task start, including scale-out. Use [`releaseCommand`](/deployment-and-lifecycle/release-commands) instead, which runs once per deploy in a separate task. If multiple containers need their own integrations or lifecycle settings, use a [multi-container workload](/resources/compute/multi-container-workload).

## EFS storage

Mount an [EFS filesystem](/resources/storage/efs-filesystem) with `volumeMounts` when files must survive container replacement, such as shared uploads, generated files, or large model artifacts. Skip EFS when data fits better in S3 or a database.

`stacktape dev` does not mount or emulate EFS volumes locally. Use local test storage during development and verify EFS persistence, `rootDirectory` isolation, and `readOnly` behavior in a deployed stage.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  EfsFilesystem,
  JsBundleImagePackaging,
  ContainerEfsMount
} from 'stacktape';

export default defineConfig(() => {
  const uploads = new EfsFilesystem({});

  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    volumeMounts: [
      new ContainerEfsMount({
        efsFilesystemName: uploads,
        mountPath: '/data/uploads',
        rootDirectory: '/uploads'
      })
    ]
  });

  return {
    resources: {
      uploads,
      api
    }
  };
});
```


`mountPath` is the absolute path inside the container. `rootDirectory` restricts the mount to a subdirectory of the filesystem. Because EFS adds network storage cost and latency, use S3 when you do not need a POSIX filesystem.

## Gradual deployments

Use a canary or linear deployment to send a small share of production traffic to the new version before a full rollout. The `deployment` property uses AWS CodeDeploy, which also supports all-at-once cutovers. It requires `loadBalancing: new WebServiceAlbLoadBalancing()` and can't be combined with Spot capacity.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  WebServiceAlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: new WebServiceAlbLoadBalancing(),
    deployment: { strategy: 'Linear10PercentEvery3Minutes' }
  });

  return {
    resources: {
      api
    }
  };
});
```


With gradual deployments enabled, containers use a 5-second drain and a 2-second default `stopTimeout`. See [gradual deployments](/deployment-and-lifecycle/gradual-deployments) for the full strategy list and rollback behavior.

## Private subnets

Set `usePrivateSubnetsWithNAT: true` to remove the container's public IP and route outbound traffic through the stack's NAT, for example when external APIs require allowlisted IPs. This requires `stackConfig.nat`: `ec2` (one Stacktape-managed instance, about $7/month, no failover), `ha-ec2` (one instance per availability zone with automatic failover, about $7/month per zone), or `gateway` (AWS NAT Gateways, about $36/month per zone plus per-GB data fees). See [VPC and networking](/configuration/connecting-resources#vpc-and-networking).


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
    resources: {
      api
    },
    stackConfig: { nat: 'ha-ec2' }
  };
});
```


With `ha-ec2` and `gateway`, `stackConfig.nat.availabilityZones` sets whether `2` (default) or `3` availability zones get their own NAT. Keep default public subnets unless you need static outbound IPs or private subnet placement.

## Logging

Container `stdout` and `stderr` stream to CloudWatch Logs automatically with 90 days of retention by default. Change retention with `logging: { retentionDays: 30 }`, disable logging with `logging: { disabled: true }`, or stream logs to an external service with [log forwarding](/observability/log-forwarding). View logs in the Console or from the terminal with [`stacktape logs`](/cli/logs):

```bash
stacktape logs api --stage prod \
  --region eu-west-1
```

For rarely inspected logs on a new service or stage, `logging: { logClass: 'infrequent-access' }` lowers CloudWatch ingestion cost, at the trade-off of disabling live tail, error tracking, and log forwarding.

## Alarms

The default HTTP API supports error rate and latency triggers. This example sets a 5% error rate threshold on the service.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  Alarm,
  HttpApiGatewayErrorRateTrigger
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    alarms: [
      new Alarm({ trigger: new HttpApiGatewayErrorRateTrigger({ thresholdPercent: 5 }) })
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


With `application-load-balancer`, use the Application Load Balancer triggers; a trigger that doesn't match the load balancing fails validation. Legacy organization-wide alarm rules from the Stacktape Console also apply; list the ones to skip by their Console name in `disabledGlobalAlarms`. See [alarms](/observability/alarms).

## Remote sessions

Set `enableRemoteSessions: true` (default `false`) to allow interactive shell access via [`stacktape container shell`](/cli/container-session) and one-off commands via [`stacktape container exec`](/cli/container-exec). ECS runs a small SSM agent inside the task with minimal CPU and memory overhead.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    enableRemoteSessions: true
  });

  return {
    resources: {
      api
    }
  };
});
```


Start with logs and metrics. Enable remote sessions when you need to inspect a running process, its filesystem, or network access from inside the container.

## Overrides

When you need an AWS setting the web service doesn't expose, use `overrides` to change it on a CloudFormation resource that Stacktape creates for the service. [Overrides and escape hatches](/configuration/overrides-and-escape-hatches) shows how to find those resources and what to override.

## FAQ

### Does a Stacktape web service scale to zero?

No. `minInstances` cannot be `0`, and Fargate bills for every running task even while idle. In non-production, [sleeping stages](/managing-costs/sleeping-stages#what-stops) can stop Fargate tasks that use rolling deployments. For scale-to-zero production workloads, use a [Lambda function](/resources/compute/lambda-function).

### Which load balancing mode should I choose?

Start with the default `http-api-gateway` for most HTTP APIs and web apps. Switch to `application-load-balancer` for WebSockets, gradual deployments, top-level `useFirewall`, or high steady request volume. Use `network-load-balancer` only for non-HTTP TCP/TLS traffic; see [Application Load Balancer](/resources/networking/application-load-balancer) and [Network Load Balancer](/resources/networking/network-load-balancer).

### Why isn't my custom domain working?

For managed DNS, verify that your nameservers point to the Route 53 hosted zone, you ran `stacktape domain add`, and ACM shows the certificate as **Issued**. If you manage DNS elsewhere, set `disableDnsRecordCreation: true`, provide an issued ACM certificate in `customCertificateArn`, and create the DNS record yourself. See [custom domains](/resources/networking/custom-domains).

### Why are my `cors` settings being ignored?

`cors` applies only to the default `http-api-gateway` mode; it has no effect under `application-load-balancer` or `network-load-balancer`. It also overrides CORS headers returned by your app, so handle CORS in application code when you need per-route behavior.

### How much does an ECS Fargate web service cost?

Fargate bills by allocated vCPU and memory per running task, plus about $3.60/month per public IPv4 address in a public subnet. See the [`us-east-1` breakdown](#pricing) at the top of this page; `architecture: 'arm64'` cuts Fargate compute by about 20%. See [Managing Costs](/managing-costs/overview) for monitoring spend.

### Web service vs Lambda function: which should I use?

Use a web service for a long-running container, steady traffic, always-warm latency, WebSockets, or non-HTTP protocols. Use a [Lambda function](/resources/compute/lambda-function) for event-driven work, sporadic traffic, or scale-to-zero billing. If the container should not be reachable from the internet, use a [private service](/resources/compute/private-service).

### How do I run database migrations for a web service?

Set [`releaseCommand`](/deployment-and-lifecycle/release-commands), for example `releaseCommand: { command: 'npx prisma migrate deploy', runWhenChanged: ['prisma/migrations'] }`. Stacktape runs the command in a separate task with the service's environment and network access before the service gets the new code. If the command fails, Stacktape stops the deploy and leaves the current tasks running. Without `runWhenChanged`, the command runs only when the service image changes, and a `js-bundle` image can stay the same when only migration files change. Keep each migration compatible with the running version, which uses the database until the rollout finishes. Don't use a `run-on-init` side container for migrations: it runs each time a task starts, including scale-out. For more complex multi-container lifecycle and traffic routing, use a [multi-container-workload](/resources/compute/multi-container-workload). For broader deployment automation, see [deployment scripts and hooks](/deployment-and-lifecycle/deployment-scripts-and-hooks).

### Can I protect a web service with AWS WAF?

Yes, but the attachment path matters. Top-level `useFirewall` attaches a regional firewall directly to the web service's Application Load Balancer and requires `loadBalancing: new WebServiceAlbLoadBalancing()`; CDN protection is configured separately through `cdn.useFirewall` with a CDN-scoped firewall. See [web application firewall](/resources/security/web-application-firewall).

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `scaling` | no | `ContainerWorkloadScaling` | - |
| `secrets` | no | `Array<SecretEnvironmentVar>` | - |
| `sideContainers` | no | `Array<ServiceHelperContainer>` | - |
| `stopTimeout` | no | `number` | `30` |
| `tracing` | no | `TracingOptions \| boolean` | - |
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
