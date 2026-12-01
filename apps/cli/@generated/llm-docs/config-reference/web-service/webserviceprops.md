# WebServiceProps API Reference

Resource type: `web-service`

## TypeScript definition

```typescript
import type { ApplicationLoadBalancerAlarm, BuildpackCwImagePackaging, CdnConfiguration, ContainerEfsMount, ContainerHealthCheck, ContainerWorkloadContainerLogging, ContainerWorkloadDeploymentConfig, ContainerWorkloadResourcesConfig, ContainerWorkloadScaling, DockerfileCwImagePackaging, DomainConfiguration, EnvironmentVar, HttpApiCorsConfig, HttpApiGatewayAlarm, JsBundleCwImagePackaging, PrebuiltCwImagePackaging, ReleaseCommand, SecretEnvironmentVar, ServiceHelperContainer, StpIamRoleStatement, TracingOptions, WebServiceAlbLoadBalancing, WebServiceHttpApiGatewayLoadBalancing, WebServiceNlbLoadBalancing } from 'stacktape';

type WebServiceProps = {
  /** Configures the container image for the service. */
  packaging: WebServicePackaging;
  /** CPU, memory, and compute engine for the container. */
  resources: ContainerWorkloadResourcesConfig;
  /** Alarms for this service (merged with global alarms from the Stacktape Console). */
  alarms?: Array<WebServiceAlarms>;
  /** Put a CDN (CloudFront) in front of this service for caching and lower latency worldwide. */
  cdn?: CdnConfiguration;
  /** Update code inside running containers when eligible. Off by default, including production.

Supports Node.js js-bundle and Python requirements.txt buildpack web services, on x86 Fargate behind an HTTP API
or an application load balancer, without configured health checks or side containers. The application must honor
PORT. Behind a load balancer, new code must pass its health check path before and after the switch.
Each service opts in separately. Autoscaling maximum plus deployment surge must fit within 10 tasks per service.
All changed services use images if any cannot swap. Python requires hash-locked requirements without local dependencies
or custom build/install steps; other Python packaging uses images.

Old and new processes share task memory during the switch. A sudden memory increase can
fail in-flight requests. A kernel peak-memory screen rejects risky swaps and uses an image deploy.
Dependency, environment, runtime and configuration changes also use image deploys.
See [https://docs.stacktape.com/deployment-and-lifecycle/code-swap/](https://docs.stacktape.com/deployment-and-lifecycle/code-swap/) for limits and recovery. */
  codeSwap?: boolean;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** CORS settings. Overrides any CORS headers from your application. */
  cors?: HttpApiCorsConfig;
  /** Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Gradual traffic shifting for safe deployments (canary, linear, or all-at-once). */
  deployment?: ContainerWorkloadDeploymentConfig;
  /** Global alarm names to exclude from this service. */
  disabledGlobalAlarms?: Array<string>;
  /** Allow SSH-like access to running containers for debugging. */
  enableRemoteSessions?: boolean;
  /** Environment variables injected into the container at runtime. */
  environment?: Array<EnvironmentVar>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Health check that auto-replaces unhealthy containers. */
  internalHealthCheck?: ContainerHealthCheck;
  /** How traffic reaches your containers. Affects pricing, features, and protocol support. */
  loadBalancing?: WebServiceLoadBalancing;
  /** Logging configuration. */
  logging?: ContainerWorkloadContainerLogging;
  /** Port your application listens on. Injected as the `PORT` env var, and traffic is routed to it. */
  port?: number;
  /** Run a command once on each deploy, in the deployed image, before any workload gets the new code. */
  releaseCommand?: WebServiceReleaseCommand;
  /** Auto-scaling: add/remove container instances based on demand. */
  scaling?: ContainerWorkloadScaling;
  /** Sensitive environment variables fetched by the container runtime.

Values must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for
secrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features
are useful.

**Example (TypeScript):**
import { $Secret, $SsmParam, JsBundleImagePackaging, WebService, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    secrets: [
      { name: 'DATABASE_PASSWORD', valueFrom: $SsmParam('/my-app/production/database-password') },
      { name: 'ROTATING_API_KEY', valueFrom: $Secret('rotating-api-key') }
    ]
  });

  return { resources: { api } };
}); */
  secrets?: Array<SecretEnvironmentVar>;
  /** Helper containers that run alongside the main container. */
  sideContainers?: Array<ServiceHelperContainer>;
  /** Seconds to wait for graceful shutdown before force-killing the container. */
  stopTimeout?: number;
  /** Distributed tracing for this service. */
  tracing?: WebServiceTracing;
  /** Name of a `web-app-firewall` resource to protect this service from common web exploits. */
  useFirewall?: string;
  /** Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT. */
  usePrivateSubnetsWithNAT?: boolean;
  /** Persistent EFS volumes shared across containers and restarts. */
  volumeMounts?: Array<ContainerEfsMount>;
};

/** Union choices used by the properties above. */
type WebServicePackaging =
  | JsBundleCwImagePackaging
  | PrebuiltCwImagePackaging
  | DockerfileCwImagePackaging
  | BuildpackCwImagePackaging;

type WebServiceAlarms =
  | ApplicationLoadBalancerAlarm
  | HttpApiGatewayAlarm;

type WebServiceLoadBalancing =
  | WebServiceHttpApiGatewayLoadBalancing
  | WebServiceAlbLoadBalancing
  | WebServiceNlbLoadBalancing;

type WebServiceReleaseCommand =
  | ReleaseCommand
  | "option-2";

type WebServiceTracing =
  | TracingOptions
  | "option-2";
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | prebuilt-image | dockerfile | buildpack`

Configures the container image for the service.

Choices:
- `js-bundle` (`JsBundleCwImagePackaging`) — Builds a container image from a bundled JavaScript or TypeScript entry file.. Properties: `requiresGlibcBinaries?: boolean`, `customDockerBuildCommands?: Array<string>`, `runtime?: string: "bun" | "deno" | "node"`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `prebuilt-image` (`PrebuiltCwImagePackaging`) — Uses a pre-built container image.. Properties: `repositoryCredentialsSecretArn?: string`, `entryPoint?: Array<string>`, `image: string`, `command?: Array<string>`.
- `dockerfile` (`DockerfileCwImagePackaging`) — Builds a container image from your own Dockerfile.. Properties: `entryPoint?: Array<string>`, `dockerfilePath?: string`, `buildContextPath: string`, `buildArgs?: Array<DockerBuildArg>`, `command?: Array<string>`.
- `buildpack` (`BuildpackCwImagePackaging`) — Builds a container image from a project directory without a Dockerfile.. Properties: `sourceDirectoryPath?: string`, `startCommand?: string`, `buildCommand?: string`, `installCommand?: string`, `packages?: unknown`, `aptPackages?: Array<string>`, `buildEnvironment?: Array<EnvironmentVar>`, `railpackConfig?: unknown`.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 }
  });

  return { resources: { api } };
});
```

## Property: `resources`

- Required: yes
- Type: `ContainerWorkloadResourcesConfig`

CPU, memory, and compute engine for the container.

Two compute engines:

**Fargate** (default): Serverless — just specify `cpu` and `memory`.
**EC2**: Specify `instanceTypes` for more control and potentially lower cost.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 1
        memory: 2048
        architecture: arm64
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 1, memory: 2048, architecture: 'arm64' }
  });

  return { resources: { api } };
});
```

## Property: `alarms`

- Required: no
- Type: `Array<ApplicationLoadBalancerAlarm | HttpApiGatewayAlarm>`

Alarms for this service (merged with global alarms from the Stacktape Console).

Choices:
- `ApplicationLoadBalancerAlarm` (`ApplicationLoadBalancerAlarm`). Properties: `trigger: application-load-balancer-custom | application-load-balancer-error-rate | application-load-balancer-unhealthy-targets`, `evaluation?: AlarmEvaluation`, `notificationChannels?: Array<slack | slack-app | ms-teams | email | discord | webhook | console-channel>`, `includeInHistory?: boolean`, `description?: string`.
- `HttpApiGatewayAlarm` (`HttpApiGatewayAlarm`). Properties: `trigger: http-api-gateway-error-rate | http-api-gateway-latency`, `evaluation?: AlarmEvaluation`, `notificationChannels?: Array<slack | slack-app | ms-teams | email | discord | webhook | console-channel>`, `includeInHistory?: boolean`, `description?: string`.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      alarms:
        - trigger:
            type: http-api-gateway-error-rate
            properties:
              thresholdPercent: 5
          notificationChannels:
            - type: email
              properties:
                sender: alerts@example.com
                recipient: oncall@example.com
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    alarms: [
      {
        trigger: {
          type: 'http-api-gateway-error-rate',
          properties: {
            thresholdPercent: 5
          }
        },
        notificationChannels: [
          {
            type: 'email',
            properties: {
              sender: 'alerts@example.com',
              recipient: 'oncall@example.com'
            }
          }
        ]
      }
    ]
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `cdn`

- Required: no
- Type: `CdnConfiguration`

Put a CDN (CloudFront) in front of this service for caching and lower latency worldwide.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      cdn:
        enabled: true
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    cdn: {
      enabled: true
    }
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `codeSwap`

- Required: no
- Type: `boolean`
- Default: `false`

Update code inside running containers when eligible. Off by default, including production.

Supports Node.js js-bundle and Python requirements.txt buildpack web services, on x86 Fargate behind an HTTP API
or an application load balancer, without configured health checks or side containers. The application must honor
PORT. Behind a load balancer, new code must pass its health check path before and after the switch.
Each service opts in separately. Autoscaling maximum plus deployment surge must fit within 10 tasks per service.
All changed services use images if any cannot swap. Python requires hash-locked requirements without local dependencies
or custom build/install steps; other Python packaging uses images.

Old and new processes share task memory during the switch. A sudden memory increase can
fail in-flight requests. A kernel peak-memory screen rejects risky swaps and uses an image deploy.
Dependency, environment, runtime and configuration changes also use image deploys.
See [https://docs.stacktape.com/deployment-and-lifecycle/code-swap/](https://docs.stacktape.com/deployment-and-lifecycle/code-swap/) for limits and recovery.

## Property: `connectTo`

- Required: no
- Type: `Array<string>`

Give this resource access to other resources in your stack.

List the names of resources this workload needs to communicate with. Stacktape automatically:

**Grants IAM permissions** (e.g., S3 read/write, SQS send/receive)
**Opens network access** (security group rules for databases, Redis)
**Injects environment variables** with connection details: `STP_[RESOURCE_NAME]_[PARAM]`

Example: `connectTo: ["myDatabase", "myBucket"]` gives this workload full access to both
resources and injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_BUCKET_NAME`, etc.

 What each resource type provides:

**`Bucket`** — read/write/delete objects → `NAME`, `ARN`

**`DynamoDbTable`** — CRUD + scan/query → `NAME`, `ARN`, `STREAM_ARN`

**`RelationalDatabase`** — network access + connection details → `CONNECTION_STRING`, `HOST`, `PORT`.
Aurora also gets `READER_CONNECTION_STRING`, `READER_HOST`.

**`MongoDbAtlasCluster`** — temporary credential-less access → `CONNECTION_STRING`

**`Redis`** — network access → `HOST`, `READER_HOST`, `PORT`

**`Function`** — invoke permission → `ARN`

**`BatchJob`** — submit/list/terminate → `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`

**`EventBus`** — publish events → `ARN`

**`UserAuthPool`** — full control → `ID`, `CLIENT_ID`, `ARN`

**`SqsQueue`** — send/receive/delete → `ARN`, `NAME`, `URL`

**`SnsTopic`** — publish/subscribe → `ARN`, `NAME`

**`UpstashRedis`** → `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`

**`PrivateService`** → `ADDRESS`

**`EmailSender`** — scoped SES sending permission → `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
      connectTo:
        - mainDb
        - uploads
  mainDb:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('db-password')
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
  uploads:
    type: bucket
    properties: {}
```

### Example 2 (typescript)

```typescript
import { WebService, RelationalDatabase, Bucket, RdsEnginePostgres, $Secret, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } })
  });
  const uploads = new Bucket({});
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    connectTo: [mainDb, uploads]
  });

  return { resources: { api, mainDb, uploads } };
});
```

## Property: `cors`

- Required: no
- Type: `HttpApiCorsConfig`

CORS settings. Overrides any CORS headers from your application.

Only works with `http-api-gateway` load balancing (the default).

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      cors:
        enabled: true
        allowedOrigins:
          - https://app.example.com
        allowedMethods:
          - GET
          - POST
        allowCredentials: true
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    cors: {
      enabled: true,
      allowedOrigins: ['https://app.example.com'],
      allowedMethods: ['GET', 'POST'],
      allowCredentials: true
    }
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates.

Your domain must be added as a Route53 hosted zone in your AWS account first.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      customDomains:
        - domainName: api.example.com
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    customDomains: [{ domainName: 'api.example.com' }]
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `deployment`

- Required: no
- Type: `ContainerWorkloadDeploymentConfig`

Gradual traffic shifting for safe deployments (canary, linear, or all-at-once).

Requires `loadBalancing` type `application-load-balancer`.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      loadBalancing:
        type: application-load-balancer
      deployment:
        strategy: Canary10Percent5Minutes
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    loadBalancing: {
      type: 'application-load-balancer'
    },
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this service.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      disabledGlobalAlarms:
        - high-error-rate
        - high-latency
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    disabledGlobalAlarms: ['high-error-rate', 'high-latency']
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `enableRemoteSessions`

- Required: no
- Type: `boolean`
- Default: `false`

Allow SSH-like access to running containers for debugging.

Enables `stacktape container shell` to open an interactive shell inside the container.
Adds a small SSM agent that uses minimal CPU/memory.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      enableRemoteSessions: true
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    enableRemoteSessions: true
  });

  return { resources: { api } };
});
```

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables injected into the container at runtime.

Use for configuration like API keys, feature flags, or secrets.
Variables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      environment:
        - name: LOG_LEVEL
          value: info
        - name: DATABASE_URL
          value: $ResourceParam('mainDb', 'connectionString')
      connectTo:
        - mainDb
  mainDb:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('db-password')
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
```

### Example 2 (typescript)

```typescript
import { WebService, RelationalDatabase, RdsEnginePostgres, $ResourceParam, $Secret, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } })
  });
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    environment: {
      LOG_LEVEL: 'info',
      DATABASE_URL: $ResourceParam('mainDb', 'connectionString')
    },
    connectTo: [mainDb]
  });

  return { resources: { api, mainDb } };
});
```

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

### Example 1 (yaml)

```yaml
resources:
  processor:
    type: batch-job
    properties:
      container:
        packaging:
          type: js-bundle
          properties:
            entryfilePath: src/job.ts
      resources:
        cpu: 1
        memory: 2048
      iamRoleStatements:
        - Effect: Allow
          Action:
            - textract:AnalyzeDocument
          Resource:
            - '*'
```

### Example 2 (typescript)

```typescript
import { BatchJob, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const processor = new BatchJob({
    container: { packaging: new JsBundleImagePackaging({ entryfilePath: 'src/job.ts' }) },
    resources: { cpu: 1, memory: 2048 },
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['textract:AnalyzeDocument'],
        Resource: ['*']
      }
    ]
  });

  return { resources: { processor } };
});
```

## Property: `internalHealthCheck`

- Required: no
- Type: `ContainerHealthCheck`

Health check that auto-replaces unhealthy containers.

If a container fails the health check, it's terminated and replaced automatically.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      internalHealthCheck:
        healthCheckCommand:
          - CMD-SHELL
          - curl -f http://localhost:3000/health || exit 1
        intervalSeconds: 30
        retries: 3
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    internalHealthCheck: {
      healthCheckCommand: ['CMD-SHELL', 'curl -f http://localhost:3000/health || exit 1'],
      intervalSeconds: 30,
      retries: 3
    }
  });

  return { resources: { api } };
});
```

## Property: `loadBalancing`

- Required: no
- Type: `http-api-gateway | application-load-balancer | network-load-balancer`

How traffic reaches your containers. Affects pricing, features, and protocol support.

**`http-api-gateway`** (default): Pay-per-request (~$1/million requests). Best for most apps.
Cheapest at low traffic, but costs grow with volume.

**`application-load-balancer`**: Flat ~$18/month + usage. Required for gradual deployments
(`deployment`), top-level firewalls (`useFirewall`), and WebSocket support.
More cost-effective above ~500k requests/day. AWS Free Tier eligible.

**`network-load-balancer`**: For non-HTTP traffic (TCP/TLS) like MQTT, game servers, or custom protocols.
Requires explicit `ports` configuration. Does not support CDN, top-level firewall, or gradual deployments.

Choices:
- `http-api-gateway` (`WebServiceHttpApiGatewayLoadBalancing`)
- `application-load-balancer` (`WebServiceAlbLoadBalancing`). Properties: `healthcheckPath?: string`, `healthcheckInterval?: number`, `healthcheckTimeout?: number`.
- `network-load-balancer` (`WebServiceNlbLoadBalancing`). Properties: `healthcheckPath?: string`, `healthcheckInterval?: number`, `healthcheckTimeout?: number`, `healthCheckProtocol?: string: "HTTP" | "TCP"`, `healthCheckPort?: number`, `ports: Array<WebServiceNlbLoadBalancingPort>`.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      loadBalancing:
        type: application-load-balancer
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    loadBalancing: {
      type: 'application-load-balancer'
    }
  });

  return {
    resources: { apiService }
  };
});
```

## Property: `logging`

- Required: no
- Type: `ContainerWorkloadContainerLogging`

Logging configuration.

Container output (`stdout`/`stderr`) is automatically sent to CloudWatch and retained for 90 days.
View logs with `stacktape logs` or in the Stacktape Console.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      logging:
        retentionDays: 30
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    logging: { retentionDays: 30 }
  });

  return { resources: { api } };
});
```

## Property: `port`

- Required: no
- Type: `number`
- Default: `3000`

Port your application listens on. Injected as the `PORT` env var, and traffic is routed to it.

Set it when your app listens on a fixed port (for example `app.listen(8080)` or a Spring Boot default) instead
of reading `PORT`. Not used with `network-load-balancer`, whose `ports[].containerPort` sets the container port.

Changing it on a deployed service replaces the load balancer target group (or the API gateway integration),
which briefly interrupts traffic during the update.

### Example 1 (yaml)

```yaml
resources:
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      port: 8080
      resources:
        cpu: 0.5
        memory: 1024
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    port: 8080,
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return { resources: { apiService } };
});
```

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, in the deployed image, before any workload gets the new code.

Use it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment
variables, secrets, IAM role and network access as this service. The deploy waits for the task, prints its logs, and
stops if the command fails, so the running version keeps serving.

The old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

### Example 1 (yaml)

```yaml
releaseCommand: npx prisma migrate deploy
```

### Example 2 (typescript)

```typescript
releaseCommand: {
  command: 'npx prisma migrate deploy',
  runWhenChanged: ['prisma/migrations']
}
```

## Property: `scaling`

- Required: no
- Type: `ContainerWorkloadScaling`

Auto-scaling: add/remove container instances based on demand.

Traffic is automatically distributed across all running containers.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
      scaling:
        minInstances: 2
        maxInstances: 10
        scalingPolicy:
          keepAvgCpuUtilizationUnder: 70
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    scaling: {
      minInstances: 2,
      maxInstances: 10,
      scalingPolicy: { keepAvgCpuUtilizationUnder: 70 }
    }
  });

  return { resources: { api } };
});
```

## Property: `secrets`

- Required: no
- Type: `Array<SecretEnvironmentVar>`

Sensitive environment variables fetched by the container runtime.

Values must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for
secrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features
are useful.

**Example (TypeScript):**
import { $Secret, $SsmParam, JsBundleImagePackaging, WebService, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    secrets: [
      { name: 'DATABASE_PASSWORD', valueFrom: $SsmParam('/my-app/production/database-password') },
      { name: 'ROTATING_API_KEY', valueFrom: $Secret('rotating-api-key') }
    ]
  });

  return { resources: { api } };
});

## Property: `sideContainers`

- Required: no
- Type: `Array<ServiceHelperContainer>`

Helper containers that run alongside the main container.

**`run-on-init`**: Runs to completion before the main container starts (e.g., database migrations).
**`always-running`**: Runs for the entire lifecycle (e.g., log forwarders, monitoring agents).
Can reach the main container via `localhost`.

## Property: `stopTimeout`

- Required: no
- Type: `number`
- Default: `30`

Seconds to wait for graceful shutdown before force-killing the container.

The container receives `SIGTERM` first, then `SIGKILL` after this timeout. Must be 2-120.

A full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy
up to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the
background. Services with a gradual `deployment` (blue/green) default to 2 seconds.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      stopTimeout: 60
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    stopTimeout: 60
  });

  return { resources: { api } };
});
```

## Property: `tracing`

- Required: no
- Type: `TracingOptions | option-2`

Distributed tracing for this service.

Overrides the stack-wide `stackConfig.tracing` setting: `false` opts this service out, `true`
opts it in with the stack-wide sampling, an object opts it in with its own settings.

When enabled, Stacktape runs an OpenTelemetry collector as a sidecar container and points the
service's OpenTelemetry SDK at it (`http://localhost:4318`) through standard `OTEL_*`
environment variables. The service needs the OpenTelemetry SDK in the application (any
language) — spans it emits are picked up without further configuration.

Traces are stored in your AWS account via X-Ray Transaction Search; see `stackConfig.tracing`
for the account-level effects.

Choices:
- `TracingOptions` (`TracingOptions`). Properties: `enabled?: boolean`, `samplingRate?: number`.
- `option-2`

### Example 1 (yaml)

```yaml
stackConfig:
  tracing:
    enabled: true
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
      tracing:
        samplingRate: 0.5
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/server.ts' } },
    resources: { cpu: 0.5, memory: 1024 },
    tracing: { samplingRate: 0.5 }
  });
  return { stackConfig: { tracing: { enabled: true } }, resources: { api } };
});
```

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this service from common web exploits.

Attaches a regional firewall directly to the service's application load balancer.
Requires `loadBalancing` type `application-load-balancer`.

To protect a CDN-enabled service at CloudFront instead, use `cdn.useFirewall`
with a `web-app-firewall` resource whose `scope` is `cdn`.

### Example 1 (yaml)

```yaml
resources:
  serviceFirewall:
    type: web-app-firewall
    properties:
      scope: regional
  apiService:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/main.ts
      resources:
        cpu: 1
        memory: 2048
      loadBalancing:
        type: application-load-balancer
      useFirewall: serviceFirewall
```

### Example 2 (typescript)

```typescript
import { defineConfig, WebService, WebAppFirewall, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const serviceFirewall = new WebAppFirewall({
    scope: 'regional'
  });

  const apiService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/main.ts'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    },
    loadBalancing: {
      type: 'application-load-balancer'
    },
    useFirewall: 'serviceFirewall'
  });

  return {
    resources: { serviceFirewall, apiService }
  };
});
```

## Property: `usePrivateSubnetsWithNAT`

- Required: no
- Type: `boolean`
- Default: `false`

Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT.

What you get: the container has no public IP, and all of its outbound internet traffic leaves through the stack's
NAT with one static Elastic IP per availability zone (useful when a third party allowlists your IPs).

Requires `stackConfig.nat` (`ec2`, `ha-ec2` or `gateway`); the cost depends on that choice, and `gateway` adds a
per-GB processing fee on top. Workloads that only talk to AWS services and other stack resources do not need it.

### Example 1 (yaml)

```yaml
stackConfig:
  nat: ha-ec2
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      usePrivateSubnetsWithNAT: true
```

### Example 2 (typescript)

```typescript
import { WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    usePrivateSubnetsWithNAT: true
  });

  return { stackConfig: { nat: 'ha-ec2' }, resources: { api } };
});
```

## Property: `volumeMounts`

- Required: no
- Type: `Array<ContainerEfsMount>`

Persistent EFS volumes shared across containers and restarts.

Data stored in EFS volumes persists even when containers are replaced.
Multiple containers can mount the same volume. All data is encrypted in transit.

### Example 1 (yaml)

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
      volumeMounts:
        - type: efs
          properties:
            efsFilesystemName: sharedData
            mountPath: /data
  sharedData:
    type: efs-filesystem
    properties: {}
```

### Example 2 (typescript)

```typescript
import { WebService, EfsFilesystem, ContainerEfsMount, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const sharedData = new EfsFilesystem({});
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    volumeMounts: [
      new ContainerEfsMount({ efsFilesystemName: 'sharedData', mountPath: '/data' })
    ]
  });

  return { resources: { api, sharedData } };
});
```
