# Next.js

`nextjs-web` deploys a Next.js app on AWS using OpenNext: Lambda (or Lambda@Edge) for SSR, S3 for static assets and ISR cache, CloudFront for CDN delivery, a dedicated image optimization Lambda, and an SQS queue + DynamoDB table + revalidation functions for ISR.

## When to use

Use `nextjs-web` when your Next.js app uses server rendering, ISR, image optimization, or middleware:

- **Dynamic product apps**: dashboards, marketplaces, portals, and content sites that render on the server.
- **Monorepos**: point `appDirectory` at the Next.js workspace instead of the repo root.
- **ISR-heavy sites**: Stacktape creates the SQS FIFO revalidation queue, DynamoDB tag table, and revalidation functions automatically.
- **Global apps**: enable `useEdgeLambda` when running SSR at CloudFront edge locations is worth slower deploys and the edge feature limits.

## When NOT to use

- **Static exports (`output: 'export'`)**: use [static hosting](/resources/frontend/static-hosting) when you don't need SSR, ISR, middleware, or image optimization.
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service) if you run a custom Node server in a container.
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Streaming + edge SSR together**: `streamingEnabled` and `useEdgeLambda` cannot be combined.

## Basic example

`appDirectory` is required and must point to the directory containing `next.config.ts`, `next.config.js`, `next.config.mjs`, or `next.config.cjs` (or a `package.json` that lists `next` in `dependencies` or `devDependencies`). Use `./` for a single-app repo, or the workspace path in a monorepo.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: { web }
  };
});
```


## Examples

### Production app with custom domain and streaming

This example adds a custom domain, enables SSR response streaming, and asks the warmer to keep two instances ready.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }],
    streamingEnabled: true,
    warmServerInstances: 2,
    serverLambda: {
      memory: 2048,
      timeout: 30
    }
  });

  return { resources: { web } };
});
```


With `useEdgeLambda: true`, Stacktape rejects `streamingEnabled: true` and skips the warmer. The default [custom domain setup](/resources/networking/custom-domains) uses a Route 53 hosted zone and an issued `us-east-1` certificate.

### Next.js connected to a DynamoDB table

Connecting `items` via `connectTo` grants DynamoDB IAM permissions to the SSR function and injects `STP_ITEMS_NAME` and `STP_ITEMS_ARN`.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const items = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'id', type: 'string' } }
  });

  const web = new NextjsWeb({
    appDirectory: './apps/web',
    connectTo: [items]
  });

  return { resources: { items, web } };
});
```


DynamoDB doesn't need VPC access, so `joinDefaultVpc` stays off. For VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility), set `serverLambda.joinDefaultVpc: true`. See [connecting resources](/configuration/connecting-resources) for injected variables per resource type.

## Build and dev

Install and start Docker on the machine that runs `stacktape deploy` or `stacktape package` (including CI). Stacktape uses Docker to install `sharp` binaries for Lambda's `linux/amd64` runtime when OpenNext's image optimizer doesn't already have them.

By default, Stacktape runs `next build` from `appDirectory` and runs `next dev` during `stacktape dev`. Set `buildCommand` when your repo needs a custom script (such as a monorepo filter or prebuild step), and `dev.command` to override the local dev server command.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build',
    dev: {
      command: 'pnpm --filter web dev'
    }
  });

  return { resources: { web } };
});
```


`dev.command` only affects `stacktape dev`, not deployed builds.

## Server Lambda

`serverLambda` configures the SSR function: memory, timeout, runtime, reserved concurrency, VPC access, and logging.

Defaults: `memory` is `1024` MB (`128`–`10240` MB; `1769` MB = 1 vCPU), `timeout` is `30` seconds (max `30` s), and `runtime` is `nodejs24.x` for regional SSR (`nodejs22.x` when `useEdgeLambda: true`, where `nodejs26.x` is not supported).


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 30
    }
  });

  return { resources: { web } };
});
```


Increase `memory` when SSR is CPU-bound or loads large dependencies. Set `joinDefaultVpc: true` when the SSR function must reach VPC-only resources ([Redis](/resources/databases/redis) or relational databases using `vpc` or `scoping-workloads-in-vpc` mode). Joining the VPC removes direct internet access, though the Next.js cache bucket and DynamoDB table stay reachable through VPC endpoints. Set `stackConfig.nat` if your SSR code also calls external APIs. `joinDefaultVpc` cannot be combined with `useEdgeLambda: true`.

## Cold starts

Set `warmServerInstances` above `0` to deploy a warmer Lambda. Every 5 minutes it invokes the regional SSR function at the requested concurrency to reduce cold starts. The default is `0`. Stacktape skips the warmer with `useEdgeLambda: true`.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    warmServerInstances: 2
  });

  return { resources: { web } };
});
```


## Edge and streaming

Use regional SSR if you need response streaming. Stacktape rejects `streamingEnabled: true` with `useEdgeLambda: true`.

- `useEdgeLambda: true` runs SSR on Lambda@Edge at CloudFront edge locations for lower worldwide latency. Tradeoffs: slower deploys, no `warmServerInstances`, no `streamingEnabled`, no `serverLambda.joinDefaultVpc`, no `serverLambda.reservedConcurrency`, and `serverLambda.runtime` defaults to `nodejs22.x` (`nodejs26.x` is rejected). Keep regional SSR unless latency measurements show edge execution is needed.
- `streamingEnabled: true` sends HTML as it renders, so the browser can start displaying the page sooner. [Lambda response streaming](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html) also lets a response exceed the `6 MB` buffered limit.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    useEdgeLambda: true
  });

  return { resources: { web } };
});
```


Enable streaming when pages benefit from progressive rendering or return responses larger than `6 MB`:


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    streamingEnabled: true
  });

  return { resources: { web } };
});
```


## Domains and firewall

`customDomains` attaches hostnames to the CloudFront distribution, and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) resource whose `scope` must be `cdn`.

For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const web = new NextjsWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }],
    useFirewall: 'firewall'
  });

  return { resources: { firewall, web } };
});
```


## Static files and CDN

By default, Stacktape serves `_next/**` static assets from S3 with `Cache-Control: public,max-age=31536000,immutable`, other static assets with `public,max-age=0,s-maxage=31536000,must-revalidate`, and SSR routes through CloudFront with `defaultTTL: 0` (invalidated on every deploy unless `cdn.disableInvalidationAfterDeploy: true`).

Use `fileOptions` for additional headers on static files. Match uploaded paths under `_assets/`. Stacktape applies the `Cache-Control` rules above last. For SSR routes, set `cdn.defaultCachingOptions` or `cdn.pathCachingOverrides` to change the cache TTLs.

## Connecting resources

List Stacktape resources in `connectTo` to grant IAM permissions, open security group access where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. For VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility), also set `serverLambda.joinDefaultVpc: true`. Use `iamRoleStatements` for AWS permissions outside `connectTo`.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

  const web = new NextjsWeb({
    appDirectory: './apps/web',
    connectTo: [mainDatabase],
    serverLambda: {
      joinDefaultVpc: true
    }
  });

  return { resources: { mainDatabase, web } };
});
```


With `mainDatabase` in `connectTo`, the SSR function receives `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and the other database parameters (see [connecting resources](/configuration/connecting-resources)). Setting `joinDefaultVpc: true` puts the SSR Lambda in the stack VPC so it works even when you lock the database down to `vpc` or `scoping-workloads-in-vpc` mode.

## Environment variables

Use `environment` for app settings, feature flags, and external API URLs. Reference [secrets](/configuration/secrets) with `$Secret()` and other resource values with [`$ResourceParam()`](/configuration/directives). Prefer `connectTo` for Stacktape-managed resources so permissions and connection variables stay in sync.

## Logging

Configure CloudWatch logging for the Next.js functions under `serverLambda.logging`. By default, logs are kept for `180` days on the server and image optimization functions and `3` days on the revalidation and warmer functions; setting `serverLambda.logging.retentionDays` overrides retention for all of them. View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).

## FAQ

### What does Stacktape create for a Next.js app, and does it support ISR?

`nextjs-web` builds with OpenNext and creates a server Lambda (or Lambda@Edge), an image optimization Lambda, an S3 bucket for static assets and ISR cache, a CloudFront CDN, and ISR revalidation resources (an SQS FIFO queue, DynamoDB tag table, revalidation Lambda, and tag-seeding Lambda).

### Where should `appDirectory` point?

Point `appDirectory` (required) to the [Next.js app directory](#basic-example). Use `./` in single-app repos and the workspace path (like `./apps/web`) in monorepos.

### Can I protect a Next.js app with AWS WAF?

Yes. Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'`.

### Why can't my Next.js app reach its database or Redis?

The SSR Lambda runs outside the VPC by default, so it cannot reach [Redis](/resources/databases/redis) or relational databases set to `vpc` or `scoping-workloads-in-vpc` mode. Add `serverLambda.joinDefaultVpc: true` alongside `connectTo`. Joining the VPC removes direct internet access (S3 and DynamoDB stay reachable via VPC endpoints); set `stackConfig.nat` if SSR code also calls external APIs. `joinDefaultVpc` cannot be used with `useEdgeLambda: true`.

### Should I use edge Lambda for Next.js SSR?

Only when global latency data justifies slower deploys and giving up `streamingEnabled`, `warmServerInstances`, `serverLambda.joinDefaultVpc`, and `serverLambda.reservedConcurrency`. Most apps should keep regional SSR.

### How does response streaming help Next.js SSR?

`streamingEnabled: true` lets the browser receive HTML before rendering finishes and supports responses larger than `6 MB`. It cannot be combined with `useEdgeLambda: true`.

### How much does hosting Next.js on Lambda and CloudFront cost?

AWS bills each service by use: Lambda invocations and duration (SSR, image optimization, revalidation, and optional warmer), S3 storage and requests, CloudFront requests and data transfer, plus SQS and DynamoDB for ISR. Check deployed spend in [cost dashboards](/managing-costs/dashboards).

### When should I use static hosting instead of Next.js?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files (`output: 'export'`) and doesn't need SSR, middleware, ISR, or image optimization at runtime.

## Request routing and security

- **The functions only answer the CDN** — CloudFront sends a secret header that the server and image functions check,
  so requests sent straight to their function URLs get `403`. The secret is generated per stack at the first
  deployment; nothing needs to be configured.
- **Streaming** — with `streamingEnabled`, the server function URL streams responses.
- **Security headers** — set `cdn.securityHeaders: true` to add the AWS managed `SecurityHeadersPolicy` (HSTS,
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) to every response, or `cdn.responseHeadersPolicyId`
  to attach your own CloudFront response headers policy. On custom domains the CDN accepts TLS 1.2 or newer (`TLSv1.2_2021`).
- **Runtime and concurrency** — `serverLambda.runtime` selects the Node.js version of the regional server function
  (default `nodejs24.x`), and `serverLambda.reservedConcurrency` caps how many requests it handles at once.

## API Reference


### Definition: `NextjsWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/nextjs-web` with definition name `NextjsWebProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `appDirectory` | yes | `string` | - |
| `buildCommand` | no | `string` | - |
| `cdn` | no | `SsrWebCdnConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `dev` | no | `unknown` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `fileOptions` | no | `Array<DirectoryUploadFilter>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `serverLambda` | no | `NextjsServerLambdaProperties` | - |
| `streamingEnabled` | no | `boolean` | `false` |
| `useEdgeLambda` | no | `boolean` | `false` |
| `useFirewall` | no | `string` | - |
| `warmServerInstances` | no | `number` | `0` |
