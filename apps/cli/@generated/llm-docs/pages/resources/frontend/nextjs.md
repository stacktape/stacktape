# Next.js

`nextjs-web` deploys a Next.js app on AWS using OpenNext: Lambda (or Lambda@Edge) for SSR, S3 for static assets and ISR cache, CloudFront for CDN delivery, a dedicated image optimization Lambda, and an SQS FIFO queue, DynamoDB tag table, and revalidation Lambdas for ISR.


## When to use

- **Dynamic Next.js apps**: SSR, ISR, middleware, or Next.js image optimization.
- **Monorepos**: point `appDirectory` at the Next.js workspace.
- **Global low-latency SSR**: set `useEdgeLambda: true` when edge latency justifies slower deploys and edge limits.

## When NOT to use

- **Static exports (`output: 'export'`)**: use [static hosting](/resources/frontend/static-hosting).
- **Custom long-lived Node servers**: use a [web service](/resources/compute/web-service).
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Streaming + edge SSR together**: `streamingEnabled` and `useEdgeLambda` cannot be combined.

## Basic example

`appDirectory` is required and must point to the directory containing `next.config.*` (or a `package.json` with `next`). Use `./` for a single-app repo, or the workspace path in a monorepo.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: {
      web
    }
  };
});
```


## Examples

### Production app with custom domain and streaming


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

  return {
    resources: {
      web
    }
  };
});
```


With `useEdgeLambda: true`, Stacktape rejects `streamingEnabled: true` and skips the warmer.

### Next.js connected to a DynamoDB table

Adding `items` to `connectTo` grants DynamoDB IAM permissions to the SSR Lambda and injects `STP_ITEMS_NAME` and `STP_ITEMS_ARN`. DynamoDB requires no VPC; for VPC-only resources, set `serverLambda.joinDefaultVpc: true`.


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

  return {
    resources: {
      items,
      web
    }
  };
});
```


## Build and dev

**Docker must be installed and running** on the machine running `stacktape deploy` or `stacktape package` (including CI): Stacktape uses Docker to install `sharp` binaries for Lambda's `linux/amd64` runtime when OpenNext's image optimizer doesn't already have them.

Defaults: `next build` on deploy and `next dev` during `stacktape dev`. Override with `buildCommand` or `dev.command` (`dev.command` affects `stacktape dev` only):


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

  return {
    resources: {
      web
    }
  };
});
```


## Server Lambda

Defaults for `serverLambda`:

| Setting | Default | Notes |
|---------|---------|-------|
| `memory` | `1024` MB | Range `128`–`10240` MB (`1769` MB = 1 vCPU). |
| `timeout` | `30` s | Max `30` s. |
| `runtime` | `nodejs24.x` (regional) | `nodejs22.x` when `useEdgeLambda: true` (`nodejs26.x` not supported on edge). |
| `logging.retentionDays` | `180` days (server & image) | `3` days for revalidation and warmer Lambdas. |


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

  return {
    resources: {
      web
    }
  };
});
```


Set `joinDefaultVpc: true` when SSR connects to [Redis](/resources/databases/redis) or relational databases in `vpc` or `scoping-workloads-in-vpc` mode. Joining the VPC removes direct internet access (the Next.js cache bucket and DynamoDB table remain reachable via VPC endpoints), so set `stackConfig.nat` if SSR also calls external APIs. `joinDefaultVpc` cannot be combined with `useEdgeLambda: true`.

## Cold starts

Set `warmServerInstances` above `0` (default `0`) to deploy a warmer Lambda that pings the regional SSR function every 5 minutes at the requested concurrency. Skipped when `useEdgeLambda: true`.


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    warmServerInstances: 2
  });

  return {
    resources: {
      web
    }
  };
});
```


## Edge and streaming

Stacktape rejects `streamingEnabled: true` combined with `useEdgeLambda: true`.

- `useEdgeLambda: true`: runs SSR on Lambda@Edge for lower global latency, at the cost of slower deploys and no `streamingEnabled`, `warmServerInstances`, `serverLambda.joinDefaultVpc`, `serverLambda.reservedConcurrency`, or `nodejs26.x`. Keep regional SSR unless latency measurements justify edge execution.
- `streamingEnabled: true`: streams HTML as it renders and lifts Lambda's `6 MB` buffered response limit via [Lambda response streaming](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html).


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    useEdgeLambda: true
  });

  return {
    resources: {
      web
    }
  };
});
```


Example (TypeScript):

```typescript
import { defineConfig, NextjsWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NextjsWeb({
    appDirectory: './apps/web',
    streamingEnabled: true
  });

  return {
    resources: {
      web
    }
  };
});
```


## Domains and firewall

`customDomains` attaches hostnames to CloudFront (omit `https://`), and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'`. CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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
    useFirewall: firewall
  });

  return {
    resources: {
      firewall,
      web
    }
  };
});
```


## Static files and CDN

- **Default caching**: `_next/**` assets get `Cache-Control: public,max-age=31536000,immutable`; other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`; SSR routes use `defaultTTL: 0`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.
- **Overrides**: use `fileOptions` (matching uploaded paths under `_assets/`) for extra headers; Stacktape applies its `Cache-Control` rules last. Use `cdn.defaultCachingOptions` or `cdn.pathCachingOverrides` for SSR TTLs.
- **Manual cache clearing**: open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**) or inspect **Recent cache clears**.


## Request routing and security

- **Origin lock**: CloudFront sends a stack-generated secret header that both the server and image Lambdas verify; direct hits to their function URLs return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **Trailing slashes on API routes**: up to Next.js 16.4, routes under `/api/` answer with and without a slash at the end of the URL, so middleware that compares exact paths must check both `/api/admin` and `/api/admin/`. From Next.js 16.5, and always below a `basePath`, the other form redirects with a 308, as in `next start`: give webhook senders the exact URL, because many don't follow redirects.
- **Concurrency**: set `serverLambda.reservedConcurrency` on regional SSR to cap concurrent executions.

## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` variables into the SSR Lambda. Use `iamRoleStatements` for AWS permissions outside `connectTo`. See [connecting resources](/configuration/connecting-resources).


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

  return {
    resources: {
      mainDatabase,
      web
    }
  };
});
```


Setting `joinDefaultVpc: true` keeps the SSR Lambda able to reach `mainDatabase` even when locked down to `vpc` or `scoping-workloads-in-vpc` mode.

## Environment variables

Use `environment` for app settings, feature flags, external URLs, [`$Secret()`](/configuration/secrets), and [resource parameters](/configuration/referenceable-parameters) such as `mainDatabase.host`. Create secrets in **Configuration → Secrets → New secret** (or [`stacktape secret set`](/cli/secret-set)). Prefer `connectTo` for Stacktape resources so permissions stay in sync.

## Logging

View logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs).

Configure retention, forwarding, or disabling under `serverLambda.logging`. Default retention is `180` days for the server and image Lambdas and `3` days for revalidation and warmer Lambdas; setting `serverLambda.logging.retentionDays` overrides all of them.

## FAQ

### What does Stacktape create for a Next.js app, and does it support ISR?

`nextjs-web` builds with OpenNext and deploys a server Lambda (or Lambda@Edge), an image optimization Lambda, an S3 bucket for static assets and ISR cache, a CloudFront CDN, and ISR revalidation resources (SQS FIFO queue, DynamoDB tag table, revalidation Lambda, and tag-seeding Lambda). Track spend under **Costs → AWS spend** (see [cost dashboards](/managing-costs/dashboards)).

### Why can't my Next.js app reach its database or Redis?

The SSR Lambda runs outside the VPC by default, so it cannot reach [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Add `serverLambda.joinDefaultVpc: true` alongside `connectTo`, and enable `stackConfig.nat` if SSR also calls external APIs (`joinDefaultVpc` cannot be combined with `useEdgeLambda: true`).

### Should I use edge Lambda for Next.js SSR?

Only when global latency data justifies slower deploys and giving up `streamingEnabled`, `warmServerInstances`, `serverLambda.joinDefaultVpc`, and `serverLambda.reservedConcurrency`. Most apps should use regional SSR.

### When should I use static hosting instead of Next.js?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files (`output: 'export'`) and needs no SSR, middleware, ISR, or image optimization.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `NextjsServerLambdaProperties` | - |
| `streamingEnabled` | no | `boolean` | `false` |
| `useEdgeLambda` | no | `boolean` | `false` |
| `useFirewall` | no | `string` | - |
| `warmServerInstances` | no | `number` | `0` |
