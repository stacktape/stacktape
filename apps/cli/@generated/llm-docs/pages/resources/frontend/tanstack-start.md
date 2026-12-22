# TanStack Start

`tanstack-web` builds a TanStack Start app with the Nitro `aws-lambda` preset and deploys AWS Lambda for SSR and server functions, S3 for static assets, and a CloudFront CDN.


## When to use

- **Server-rendered TanStack Start apps**: SSR routes and server functions on AWS Lambda.
- **Monorepos**: point `appDirectory` at the TanStack Start workspace.

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting).
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service).
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Nuxt](/resources/frontend/nuxt), [Astro](/resources/frontend/astro), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` and should point to the directory containing `package.json` and the Vite config:


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: {
      web
    }
  };
});
```


Stacktape runs `vite build` with `NITRO_PRESET=aws-lambda` by default (`vinxi build` for older apps with an `app.config.*` file).

## Build and dev

Override the default build with `buildCommand` and the default [`stacktape dev`](/cli/dev) command (`vite dev`, or `vinxi dev` for older Vinxi apps) with `dev.command`:


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build'
  });

  return {
    resources: {
      web
    }
  };
});
```


## Server Lambda

Defaults for `serverLambda`: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention.


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 25,
      logging: {
        retentionDays: 30
      }
    }
  });

  return {
    resources: {
      web
    }
  };
});
```


View SSR logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs). Configure retention, [log forwarding](/observability/log-forwarding), or `disabled: true` under `serverLambda.logging`.

### VPC connectivity

Set `serverLambda.joinDefaultVpc: true` when connecting to [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if server code also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function (see [connecting resources](/configuration/connecting-resources)). Use `iamRoleStatements` for AWS permissions outside `connectTo`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  TanStackWeb,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const web = new TanStackWeb({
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


## Environment variables

Use `environment` for explicit SSR runtime values, [resource parameters](/configuration/referenceable-parameters) such as `mainDatabase.host`, and [`$Secret()`](/configuration/secrets) (create secrets in **Configuration → Secrets → New secret** or via [`stacktape secret set`](/cli/secret-set)):


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb, $Secret } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', API_KEY: $Secret('api', 'key') }
  });

  return {
    resources: {
      web
    }
  };
});
```


## CDN and static assets

By default, `assets/**` (`_build/**` on older Vinxi apps) gets `Cache-Control: public,max-age=31536000,immutable`, other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`, and SSR routes use `defaultTTL: 0`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.

To clear cached files manually, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).

Use `fileOptions` to add headers to matching static files (Stacktape applies its `Cache-Control` rules last) and `cdn` for SSR caching or security headers:


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    fileOptions: [
      {
        includePattern: 'assets/**',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
      }
    ]
  });

  return {
    resources: {
      web
    }
  };
});
```


## Custom domains and firewall

`customDomains` attaches hostnames to CloudFront (omit `https://`), and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'`. CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const web = new TanStackWeb({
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


## Request routing and security

- **Static files**: prerendered pages, `public/`, and `assets/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html` or `about.html`) without invoking Lambda. Where a server route shares a directory with static files, CloudFront checks S3 first and falls back to Lambda. Non-`GET`/`HEAD` requests always hit Lambda, and on paths with custom cache policies only files come from S3.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda verifies; direct hits to the function URL return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **Runtime and concurrency**: configure `serverLambda.runtime` (default `nodejs24.x`) and `serverLambda.reservedConcurrency`.

## FAQ

### How do I prerender pages?

Prerender with Nitro's `prerender` option; TanStack Start's own `prerender` option fails under the AWS Lambda preset (`Failed to fetch /`).

```ts title="vite.config.ts" configExample="fragment"
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackStart(), nitro({ prerender: { routes: ["/", "/about"] } }), viteReact()],
});
```

### How do I connect a database to a TanStack Start app?

Add the [database](/resources/databases/relational-database) to `connectTo` so Stacktape injects `STP_<RESOURCE_NAME>_CONNECTION_STRING` and related variables. For `vpc` / `scoping-workloads-in-vpc` databases or [Redis](/resources/databases/redis), also set `serverLambda.joinDefaultVpc: true` (and `stackConfig.nat` if server code calls external APIs).

### How do Lambda cold starts affect TanStack Start SSR?

The first request after an idle period can hit a cold start whose duration scales with bundle size and memory. Raising `serverLambda.memory` allocates more CPU for initialization, and caching public routes via `cdn.pathCachingOverrides` serves them from CloudFront without invoking Lambda.

### When should I use static hosting instead of TanStack Start?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and needs no SSR or server functions. Track deployed AWS spend under **Costs → AWS spend** (see [cost dashboards](/managing-costs/dashboards)).

## API Reference


### Definition: `TanStackWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/tanstack-web` with definition name `TanStackWebProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `appDirectory` | no | `string` | `.` |
| `buildCommand` | no | `string` | - |
| `cdn` | no | `SsrWebCdnConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `dev` | no | `SsrWebDevConfig` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `fileOptions` | no | `Array<DirectoryUploadFilter>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
