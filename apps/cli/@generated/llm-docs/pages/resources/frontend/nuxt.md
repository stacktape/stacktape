# Nuxt

`nuxt-web` builds a Nuxt app with the Nitro `aws-lambda` preset and deploys it with AWS Lambda for SSR and Nitro server routes, S3 for static assets, and a CloudFront CDN.

## When to use

Use `nuxt-web` when your Nuxt app needs server rendering or Nitro server routes:

- **Server-rendered apps**: dashboards, portals, and content sites with dynamic pages.
- **Monorepos**: point `appDirectory` at the workspace containing `nuxt.config.ts`.
- **Nitro server routes**: API endpoints and other Nitro features supported by the `aws-lambda` preset run on the same SSR Lambda.
- **Global delivery**: CloudFront serves static assets from edge locations by default.

## When NOT to use

- **Static-only Nuxt sites**: use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'nuxt-static-website'` when everything is prerendered.
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service) for a containerized Node server.
- **Standalone APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` (the Stacktape project root) and should point to the directory containing `nuxt.config.ts`. In a monorepo, set it to the Nuxt workspace:


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: { web }
  };
});
```


## Build and dev

Stacktape runs `nuxt build` (with `NITRO_PRESET=aws-lambda`) during deployment and `nuxt dev` during [`stacktape dev`](/local-development/dev-mode-overview). Set `buildCommand` or `dev.command` when your repository wraps them in package scripts or needs a prebuild step.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build',
    dev: {
      command: 'pnpm --filter web dev'
    }
  });

  return { resources: { web } };
});
```


`stacktape dev` runs `dev.command` in `appDirectory`. Changing the dev command leaves the deployment build unchanged.

## Server Lambda

`serverLambda` configures the SSR Lambda function. Defaults: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention. See [Lambda functions](/resources/compute/lambda-function) for general Lambda behavior.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048
    }
  });

  return { resources: { web } };
});
```


Raise `memory` when SSR is CPU-bound or loads large dependencies.

When the SSR function connects to VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` mode), set `serverLambda.joinDefaultVpc: true`. Joining the VPC removes direct internet access; if SSR routes also call external APIs, set `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Domains and firewall

`customDomains` attaches hostnames to the CloudFront distribution, and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) resource whose `scope` must be `cdn`.

For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const web = new NuxtWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }],
    useFirewall: 'firewall'
  });

  return { resources: { firewall, web } };
});
```


## Static files and CDN

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `_nuxt/**`, `public,max-age=0,s-maxage=31536000,must-revalidate` on other uploaded static files, and `defaultTTL: 0` on SSR routes (with CDN cache invalidation after every deploy unless `cdn.disableInvalidationAfterDeploy: true`).

### File options

Use `fileOptions` to add headers to files matching an `includePattern` glob, optionally narrowing it with `excludePattern`. Stacktape applies its `Cache-Control` rules last. The example below matches the built-in policy for `_nuxt/**`.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    fileOptions: [
      {
        includePattern: '_nuxt/**',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
      }
    ]
  });

  return { resources: { web } };
});
```


### CDN caching

Use `cdn.defaultCachingOptions` or `cdn.pathCachingOverrides` when specific routes need different cache TTLs than the defaults (for example, keeping `maxTTL: 0` on `/api/*` so origin `Cache-Control` headers can't cache responses at the edge).


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    cdn: {
      pathCachingOverrides: [
        {
          path: '/api/*',
          cachingOptions: {
            defaultTTL: 0,
            maxTTL: 0
          }
        }
      ]
    }
  });

  return { resources: { web } };
});
```


## Connecting resources

List Stacktape resources in `connectTo` to grant IAM permissions, open security group access where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. Use `iamRoleStatements` for AWS permissions outside `connectTo`. See [connecting resources](/configuration/connecting-resources) for the variable names per resource type.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb, Bucket } from 'stacktape';

export default defineConfig(() => {
  const uploads = new Bucket({});

  const web = new NuxtWeb({
    appDirectory: './apps/web',
    connectTo: [uploads]
  });

  return { resources: { uploads, web } };
});
```


Here, `connectTo: [uploads]` grants read, write, and delete permissions on the [S3 bucket](/resources/storage/s3-bucket) and injects `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN`. When connecting to VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility), also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

Use `environment` for app settings, feature flags, external API URLs, and values from `$ResourceParam()` or `$Secret()`.


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb, $Secret } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    environment: {
      APP_ENV: 'production',
      STRIPE_KEY: $Secret('stripe-key')
    }
  });

  return { resources: { web } };
});
```


Prefer `connectTo` for Stacktape-managed resources so permissions and connection variables stay wired automatically. Store credentials in [secrets](/configuration/secrets) via `$Secret()`.

## Logging

Configure CloudWatch logging under `serverLambda.logging` (default retention: `180` days). View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).

## FAQ

### What does Stacktape create for a Nuxt app, and how does SSR run?

Stacktape builds Nuxt with the Nitro `aws-lambda` preset and deploys one Lambda function for SSR and server routes, one S3 bucket for static assets, and a CloudFront CDN in front of both.

### Where should `appDirectory` point?

Point `appDirectory` (default `.`) to the directory containing `nuxt.config.ts`. In a monorepo, set it to the Nuxt workspace (such as `./apps/web`).

### Can I use a custom domain with Nuxt?

Yes. Add `customDomains`, run `stacktape domain add`, and wait for the `us-east-1` certificate to be issued. Stacktape then creates the Route 53 DNS record and attaches that certificate. If DNS is managed outside Route 53, set `disableDnsRecordCreation: true` and provide your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### Can I use Nuxt API routes (Nitro server routes)?

Yes. Nitro server routes supported by the `aws-lambda` preset run on the SSR Lambda behind CloudFront. Use `cdn.pathCachingOverrides` with `minTTL: 0`, `defaultTTL: 0`, and `maxTTL: 0` if you want to ensure API paths are never cached even if responses carry cache headers.

### How much does hosting Nuxt on Lambda and CloudFront cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track deployed spend in [cost dashboards](/managing-costs/dashboards).

### When should I use static hosting instead of the Nuxt resource?

Use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'nuxt-static-website'` when the site is fully prerendered and needs no SSR or Nitro server routes.

### Why can't the SSR function reach my database or Redis cache?

The SSR Lambda runs outside the VPC by default, so it cannot reach [Redis](/resources/databases/redis) or relational databases using `vpc` or `scoping-workloads-in-vpc` accessibility. Set `serverLambda.joinDefaultVpc: true` alongside `connectTo`. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if your SSR code also calls external APIs.

## Request routing and security

- **Static files** — prerendered pages, `public/` files and the hashed files in `_nuxt/` are uploaded to S3 and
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


### Definition: `NuxtWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/nuxt-web` with definition name `NuxtWebProps`.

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
