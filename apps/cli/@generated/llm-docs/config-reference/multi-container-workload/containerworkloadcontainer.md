# ContainerWorkloadContainer API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
import type { BuildpackCwImagePackaging, ContainerDependency, ContainerEfsMount, ContainerHealthCheck, ContainerWorkloadContainerLogging, ContainerWorkloadHttpApiIntegration, ContainerWorkloadInternalIntegration, ContainerWorkloadLoadBalancerIntegration, ContainerWorkloadNetworkLoadBalancerIntegration, ContainerWorkloadServiceConnectIntegration, DockerfileCwImagePackaging, EnvironmentVar, JsBundleCwImagePackaging, LoadBalancerHealthCheck, PrebuiltCwImagePackaging, SecretEnvironmentVar } from 'stacktape';

type ContainerWorkloadContainer = {
  /** Unique container name within this workload. */
  name: string;
  /** How to build or specify the container image. */
  packaging: ContainerWorkloadContainerPackaging;
  /** Start this container only after the listed containers reach a specific state. */
  dependsOn?: Array<ContainerDependency>;
  /** Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** If `true` (default), the entire workload restarts when this container fails. */
  essential?: boolean;
  /** How this container receives traffic (API Gateway, load balancer, or service-connect). */
  events?: Array<ContainerWorkloadContainerEvents>;
  /** Command-based health check. If it fails on an essential container, the workload instance is replaced. */
  internalHealthCheck?: ContainerHealthCheck;
  /** Load balancer health check settings. Only applies when integrated with an ALB or NLB. */
  loadBalancerHealthCheck?: LoadBalancerHealthCheck;
  /** Container logging (stdout/stderr). Sent to CloudWatch, viewable with `stacktape logs`. */
  logging?: ContainerWorkloadContainerLogging;
  /** Sensitive environment variables fetched by ECS instead of stored in the task definition.

Each `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive. */
  secrets?: Array<SecretEnvironmentVar>;
  /** Seconds to wait after SIGTERM before SIGKILL (2-120). */
  stopTimeout?: number;
  /** Mount EFS volumes for persistent, shared storage across containers. */
  volumeMounts?: Array<ContainerEfsMount>;
};

/** Union choices used by the properties above. */
type ContainerWorkloadContainerPackaging =
  | JsBundleCwImagePackaging
  | PrebuiltCwImagePackaging
  | DockerfileCwImagePackaging
  | BuildpackCwImagePackaging;

type ContainerWorkloadContainerEvents =
  | ContainerWorkloadLoadBalancerIntegration
  | ContainerWorkloadHttpApiIntegration
  | ContainerWorkloadInternalIntegration
  | ContainerWorkloadServiceConnectIntegration
  | ContainerWorkloadNetworkLoadBalancerIntegration;
```

## Property: `name`

- Required: yes
- Type: `string`

Unique container name within this workload.

## Property: `packaging`

- Required: yes
- Type: `js-bundle | prebuilt-image | dockerfile | buildpack`

How to build or specify the container image.

Choices:
- `js-bundle` (`JsBundleCwImagePackaging`) — Builds a container image from a bundled JavaScript or TypeScript entry file.. Properties: `requiresGlibcBinaries?: boolean`, `customDockerBuildCommands?: Array<string>`, `runtime?: string: "bun" | "deno" | "node"`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `prebuilt-image` (`PrebuiltCwImagePackaging`) — Uses a pre-built container image.. Properties: `repositoryCredentialsSecretArn?: string`, `entryPoint?: Array<string>`, `image: string`, `command?: Array<string>`.
- `dockerfile` (`DockerfileCwImagePackaging`) — Builds a container image from your own Dockerfile.. Properties: `entryPoint?: Array<string>`, `dockerfilePath?: string`, `buildContextPath: string`, `buildArgs?: Array<DockerBuildArg>`, `command?: Array<string>`.
- `buildpack` (`BuildpackCwImagePackaging`) — Builds a container image from a project directory without a Dockerfile.. Properties: `sourceDirectoryPath?: string`, `startCommand?: string`, `buildCommand?: string`, `installCommand?: string`, `packages?: unknown`, `aptPackages?: Array<string>`, `buildEnvironment?: Array<EnvironmentVar>`, `railpackConfig?: unknown`.

## Property: `dependsOn`

- Required: no
- Type: `Array<ContainerDependency>`

Start this container only after the listed containers reach a specific state.

E.g., wait for a database sidecar to be `HEALTHY` before starting the app container.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values.

## Property: `essential`

- Required: no
- Type: `boolean`

If `true` (default), the entire workload restarts when this container fails.

## Property: `events`

- Required: no
- Type: `Array<application-load-balancer | http-api-gateway | workload-internal | service-connect | network-load-balancer>`

How this container receives traffic (API Gateway, load balancer, or service-connect).

Choices:
- `application-load-balancer` (`ContainerWorkloadLoadBalancerIntegration`) — Triggers a container when a request matches the specified conditions on an Application Load Balancer.. Properties: `containerPort: number`, `loadBalancerName: string`, `listenerPort?: number`, `priority: number`, `paths?: Array<string>`, `methods?: Array<string>`, `hosts?: Array<string>`, `headers?: Array<LbHeaderCondition>`, `queryParams?: Array<LbQueryParamCondition>`, `sourceIps?: Array<string>`.
- `http-api-gateway` (`ContainerWorkloadHttpApiIntegration`) — Triggers a container when an HTTP API Gateway receives a matching request.. Properties: `containerPort: number`, `httpApiGatewayName: string`, `method: string: "*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT"`, `path: string`, `authorizer?: cognito | lambda | aws-iam`, `payloadFormat?: string: "1.0" | "2.0"`.
- `workload-internal` (`ContainerWorkloadInternalIntegration`) — Opens a container port for connections from other containers within the same workload.. Properties: `containerPort: number`.
- `service-connect` (`ContainerWorkloadServiceConnectIntegration`) — Opens a container port for connections from other compute resources in the same stack.. Properties: `containerPort: number`, `alias?: string`, `protocol?: string: "grpc" | "http" | "http2"`.
- `network-load-balancer` (`ContainerWorkloadNetworkLoadBalancerIntegration`) — Triggers a container when a request is made to a Network Load Balancer.. Properties: `containerPort: number`, `loadBalancerName: string`, `listenerPort: number`.

## Property: `internalHealthCheck`

- Required: no
- Type: `ContainerHealthCheck`

Command-based health check. If it fails on an essential container, the workload instance is replaced.

## Property: `loadBalancerHealthCheck`

- Required: no
- Type: `LoadBalancerHealthCheck`

Load balancer health check settings. Only applies when integrated with an ALB or NLB.

## Property: `logging`

- Required: no
- Type: `ContainerWorkloadContainerLogging`

Container logging (stdout/stderr). Sent to CloudWatch, viewable with `stacktape logs`.

## Property: `secrets`

- Required: no
- Type: `Array<SecretEnvironmentVar>`

Sensitive environment variables fetched by ECS instead of stored in the task definition.

Each `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive.

## Property: `stopTimeout`

- Required: no
- Type: `number`
- Default: `30`

Seconds to wait after SIGTERM before SIGKILL (2-120).

A full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy
up to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the
background. Services with a gradual `deployment` (blue/green) default to 2 seconds.

## Property: `volumeMounts`

- Required: no
- Type: `Array<ContainerEfsMount>`

Mount EFS volumes for persistent, shared storage across containers.
