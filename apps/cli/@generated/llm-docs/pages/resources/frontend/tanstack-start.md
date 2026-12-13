# TanStack Start

`tanstack-web` builds a TanStack Start app with the Nitro `aws-lambda` preset and deploys it with AWS Lambda for SSR and server functions, S3 for static assets, and a CloudFront CDN.

## When to use

- **Server-rendered TanStack Start apps**: dashboards, portals, and apps using SSR or server functions.
- **Monorepos**: point `appDirectory` at the TanStack Start workspace instead of the repo root.
- **Managed CDN, custom domains, and WAF**: configure all three on one resource.

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting) when the app exports static files and needs no SSR or server functions.
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service) for a containerized Node server.
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Nuxt](/resources/frontend/nuxt), [Astro](/resources/frontend/astro), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` (the Stacktape project root) and should point to the directory containing `package.json` and the Vite config. In a monorepo, set it to the workspace path:


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: { web }
  };
});
```


Stacktape runs `vite build` with `NITRO_PRESET=aws-lambda` by default (`vinxi build` for older apps that still have an `app.config.*` file), deploys the server bundle to Lambda, uploads static assets to S3, and serves both through CloudFront.

## Build and dev

Set `buildCommand` when your workspace needs a custom script (such as `pnpm --filter web build` or a prebuild step). Leave it unset when the default build works from `appDirectory`.


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build'
  });

  return { resources: { web } };
});
```


`dev` configures how [`stacktape dev`](/cli/dev) starts the local dev server; it defaults to `vite dev` (`vinxi dev` for older apps with an `app.config.*` file) and doesn't affect deployed builds.

## Server Lambda

`serverLambda` configures the SSR function's memory, timeout, runtime, reserved concurrency, VPC access, and logging. Defaults: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention.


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

  return { resources: { web } };
});
```


Raise `memory` when SSR is CPU-bound or loads large dependencies (Lambda scales CPU with memory). Lower `timeout` to fail slow renders sooner.

Use `serverLambda.logging` to adjust CloudWatch `retentionDays` (default `180`), add log forwarding, or disable logging (`disabled: true`). View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).

### VPC connectivity

Set `serverLambda.joinDefaultVpc: true` when the SSR function connects to VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility). Joining the VPC removes direct internet access, so set `stackConfig.nat` if server code also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Connecting resources

List Stacktape resources in `connectTo` to grant IAM permissions, open security group rules where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. See [connecting resources](/configuration/connecting-resources) for the variable names per resource type.


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const web = new TanStackWeb({
    appDirectory: './apps/web',
    connectTo: ['mainDatabase'],
    serverLambda: {
      joinDefaultVpc: true
    }
  });

  return { resources: { mainDatabase, web } };
});
```


With `connectTo: ['mainDatabase']`, the SSR function receives `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and the other database parameters. Setting `joinDefaultVpc: true` puts the SSR Lambda in the stack VPC so it stays reachable when you lock the database down to `vpc` or `scoping-workloads-in-vpc` mode.

Use `iamRoleStatements` for AWS permissions outside `connectTo` (such as Bedrock or Rekognition).

## Environment variables

Use `environment` for explicit SSR runtime values, including directives like `$ResourceParam()` and `$Secret()`.


Example (TypeScript):

```typescript
import { defineConfig, TanStackWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new TanStackWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', API_KEY: "$Secret('api', 'key')" }
  });

  return { resources: { web } };
});
```


Prefer `connectTo` for Stacktape-managed resources so permissions and connection variables stay wired automatically. Store credentials in [secrets](/configuration/secrets) with `$Secret()`.

## CDN and static assets

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `assets/**` (`_build/**` for older Vinxi apps), `public,max-age=0,s-maxage=31536000,must-revalidate` on other static files, and `defaultTTL: 0` on SSR routes (with CDN cache invalidation after each deploy unless `cdn.disableInvalidationAfterDeploy: true`).

Use `fileOptions` to add headers to files matching `includePattern`, and `cdn` to configure SSR route caching or security headers. Stacktape applies its `Cache-Control` rules last. For Vite builds, the example matches the default for `assets/**`.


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

  return { resources: { web } };
});
```


## Custom domains and firewall

`customDomains` attaches hostnames to the CloudFront distribution, and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) resource whose `scope` must be `cdn`.

For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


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
    useFirewall: 'firewall'
  });

  return { resources: { firewall, web } };
});
```


## FAQ

### What does Stacktape create for a TanStack Start app?

`tanstack-web` builds with the Nitro `aws-lambda` preset and creates one Lambda function for SSR and server functions, one S3 bucket for static assets, and a CloudFront CDN in front of both.

### Where should `appDirectory` point?

Point `appDirectory` (default `.`) to the TanStack Start app directory containing `package.json` and the Vite config (or `app.config.*` for older Vinxi apps). In a monorepo, set it to the workspace path (such as `./apps/web`).

### How do I connect a database to a TanStack Start app?

Add the [database](/resources/databases/relational-database) to `connectTo`. Stacktape injects `STP_<RESOURCE_NAME>_CONNECTION_STRING` and the other database parameters as environment variables. If the database uses `vpc` or `scoping-workloads-in-vpc` accessibility or you connect to [Redis](/resources/databases/redis), also set `serverLambda.joinDefaultVpc: true`. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if server functions also call external APIs. See [connecting resources](/configuration/connecting-resources).

### How much does hosting TanStack Start on Lambda and CloudFront cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track deployed spend in [cost dashboards](/managing-costs/dashboards).

### How do Lambda cold starts affect TanStack Start SSR?

The first request after an idle period can incur a Lambda cold start, which depends on bundle size and memory allocation. Raising `serverLambda.memory` can speed up CPU-bound initialization because Lambda scales CPU with memory, and CloudFront caching (`cdn.defaultCachingOptions` or `cdn.pathCachingOverrides`) serves cached pages without invoking Lambda. See [Lambda functions](/resources/compute/lambda-function).

### How do I prerender pages?

Prerender with Nitro's `prerender` option. TanStack Start's own `prerender` option fails with the AWS Lambda build
preset that Stacktape sets (`Failed to fetch /`).

```ts title="vite.config.ts"
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackStart(), nitro({ prerender: { routes: ["/", "/about"] } }), viteReact()],
});
```

### When should I use static hosting instead of TanStack Start?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and doesn't need SSR or server functions.

## Request routing and security

- **Static files** — prerendered pages, `public/` files and the hashed files in `assets/` are uploaded to S3 and
  cached by CloudFront; a request for `/about` is served from `about/index.html` or `about.html`, as the page was built. The Lambda function is not invoked for
  them. When a server route shares a directory with static files, CloudFront asks S3 first and falls back to the
  function. Every request other than `GET` or `HEAD` goes to the function. On paths that use your own cache policy, only files come from S3 and pages are rendered by the function.
- **The function only answers the CDN** — CloudFront sends a secret header that the function checks, so requests sent
  straight to the function URL get `403`. The secret is generated per stack at the first deployment; nothing needs to
  be configured.
- **Security headers** — set `cdn.securityHeaders: true` to add the AWS managed `SecurityHeadersPolicy` (HSTS,
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) to every response, or `cdn.responseHeadersPolicyId`
  to attach your own CloudFront response headers policy. On custom domains the CDN accepts TLS 1.2 or newer (`TLSv1.2_2021`).
- **Runtime and concurrency** — `serverLambda.runtime` selects the Node.js version (default `nodejs24.x`), and
  `serverLambda.reservedConcurrency` caps how many requests the function handles at once.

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
| `releaseCommand` | no | `ReleaseCommand \| option-2` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
