# Astro

`astro-web` deploys an Astro SSR app with a Lambda function for server rendering, an S3 bucket for static assets, and a CloudFront CDN.

## When to use

Use `astro-web` when your Astro project renders routes on the server:

- **SSR sites and apps**: content sites, portals, and apps with on-demand routes or Astro Actions.
- **Monorepos**: point `appDirectory` at the Astro workspace instead of the repository root.
- **Custom domains**: attach Route 53 domains with managed DNS records and `us-east-1` TLS certificates.
- **AWS backend access**: use `connectTo` to give the SSR function permissions and connection variables for databases, buckets, queues, and other Stacktape resources.

## When NOT to use

- **Static-only Astro sites**: use [static hosting](/resources/frontend/static-hosting) (`hosting-bucket`) with `hostingContentType: 'astro-static-website'` so you don't deploy an unused SSR Lambda.
- **Non-Astro containerized web apps**: use a [web service](/resources/compute/web-service) for an always-on container.
- **Standalone APIs or event handlers**: use a [Lambda function](/resources/compute/lambda-function).
- **Other frontend frameworks**: use [Next.js](/resources/frontend/nextjs), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

This example deploys the Astro app in the Stacktape project root (`appDirectory: '.'`).


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';
export default defineConfig(() => {
const site = new AstroWeb({
appDirectory: '.'
});

return {
resources: { site }
};
});
```


Set `appDirectory` when `astro.config.mjs` lives in a subdirectory, such as a monorepo workspace. Set `buildCommand` only when you need to override the default `astro build` command.

`astro-web` requires `@astrojs/node` in `middleware` or `standalone` mode. Install it and configure `astro.config.mjs`:

```js title="astro.config.mjs"
import node from "@astrojs/node";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "middleware" }),
});
```

`output: "static"` with on-demand routes (`export const prerender = false`) works too: prerendered pages are served from S3 and on-demand routes run on Lambda. Packaging fails early if `@astrojs/node` is missing. For fully static sites, use a [hosting bucket](/resources/frontend/static-hosting) with `hostingContentType: 'astro-static-website'`.

### How requests are served

- **Static files** — prerendered pages, `public/` files and the hashed files in `_astro/` are uploaded to S3 and
  cached by CloudFront. A request for `/about` is served from `about/index.html` (or `about.html` with
  `build.format: "file"`), as the page was built. The Lambda function is not invoked for them.
- **On-demand routes** — everything else, and every request other than `GET` or `HEAD` (form posts, Actions), goes to
  the Lambda function. When an on-demand route shares a directory with prerendered pages, CloudFront asks S3 first and
  falls back to the function. On paths that use your own cache policy, only files come from S3 and pages are
  rendered by the function.
- **Responses stream** — the function streams HTML as Astro renders it, so a response can exceed Lambda's 6 MB limit.
  An app deployed before streaming existed switches over in its next deployment; requests that arrive in the few
  seconds between the function update and the function URL update can fail.
- **The function only answers the CDN** — CloudFront sends a secret header that the function checks, so requests sent
  straight to the function URL get `403`. The secret is generated per stack at the first deployment; nothing needs to
  be configured. This keeps the firewall and CDN settings from being bypassed.

`Astro.url` uses the viewer's host only for hosts listed in Astro's
[`security.allowedDomains`](https://docs.astro.build/en/reference/configuration-reference/#securityalloweddomains);
for other hosts Astro falls back to `localhost`. List your domains there when pages build absolute URLs from
`Astro.url`.

The Lambda package contains only what the server output imports at run time, plus the prerendered error pages and the
source images the `/_image` endpoint reads. Build tools such as Vite, Rolldown and esbuild are left out even when an
integration depends on them.

## Project directory

`appDirectory` defaults to `.`. In a monorepo, point it at the workspace containing `astro.config.mjs`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';

export default defineConfig(() => {
  const site = new AstroWeb({
    appDirectory: './apps/marketing',
    buildCommand: 'pnpm build'
  });

return { resources: { site } };
});
```


`buildCommand` overrides the default `astro build`. Leave it unset unless your repo wraps builds in a script such as `pnpm build`.

## Server Lambda

`serverLambda` configures the SSR function's memory, timeout, Node.js runtime, reserved concurrency, VPC access, and logging. Defaults: `1024` MB memory (`128`–`10240`), `30` s timeout (max `30` s), `nodejs24.x` runtime (`nodejs22.x`, `nodejs24.x`, or `nodejs26.x`), and `180`-day CloudWatch log retention.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';

export default defineConfig(() => {
  const site = new AstroWeb({
    serverLambda: {
      memory: 2048,
      timeout: 20,
      runtime: 'nodejs24.x',
      reservedConcurrency: 50
    }
  });

return { resources: { site } };
});
```


`reservedConcurrency` caps simultaneous invocations and reserves that capacity from your account's concurrency quota. Requests above the cap fail with HTTP `429` from Lambda (CloudFront returns `502` or `503` to viewers).

Increase `memory` when SSR routes are CPU-bound: Lambda CPU scales with memory (`1,769` MB = 1 vCPU). Lowering `timeout` fails slow renders sooner.

Set `joinDefaultVpc: true` when the SSR function connects to VPC-only resources such as [Redis](/resources/databases/redis) or relational databases using `vpc` or `scoping-workloads-in-vpc` accessibility. Joining the VPC removes direct internet access; if SSR routes also call external APIs, set `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Custom domains

Attach custom hostnames to the CloudFront distribution with `customDomains`. For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS outside Route 53 (for example on Cloudflare), request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both setups.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';

export default defineConfig(() => {
  const site = new AstroWeb({
    customDomains: [
      {
        domainName: 'www.example.com'
      }
    ]
  });

return { resources: { site } };
});
```


Write `domainName` without `https://`. By default, Stacktape creates the Route 53 DNS record and uses the `us-east-1` certificate from `stacktape domain add`. Set `customCertificateArn` only to supply your own ACM certificate (such as an EV or OV certificate).

## CDN and firewall

Use `cdn` to tune SSR route caching, security headers, or deploy-time cache invalidation (enabled by default; disable with `cdn.disableInvalidationAfterDeploy: true`). Use `fileOptions` to add HTTP headers to static files.

Attach a [web application firewall](/resources/security/web-application-firewall) at the CloudFront layer with `useFirewall`. The referenced firewall must have `scope: 'cdn'`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

const site = new AstroWeb({
useFirewall: 'firewall'
});

return { resources: { firewall, site } };
});
```


Set `cdn.securityHeaders: true` to add the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`,
`X-Frame-Options`, `Referrer-Policy`) to every response, or `cdn.responseHeadersPolicyId` to attach your own CloudFront
response headers policy, for example one with a `Content-Security-Policy`. On custom domains the CDN accepts TLS 1.2
or newer (`TLSv1.2_2021`). The distribution's own `*.cloudfront.net` address uses CloudFront's default certificate,
whose TLS policy can't be changed.

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `_astro/**` and `public,max-age=0,s-maxage=31536000,must-revalidate` on other uploaded static files. Add `fileOptions` entries (each with `includePattern`, optional `excludePattern`, and `headers`) to set headers such as `Content-Disposition`. Stacktape applies its `Cache-Control` values last, so they take precedence over matching `fileOptions` entries. Use `cdn` for SSR route caching and path-specific cache overrides.

## Connecting resources

List other Stacktape resources in `connectTo` to grant IAM permissions, open security group access where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. See [connecting resources](/configuration/connecting-resources) for the variable names per resource type.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb, Bucket } from 'stacktape';

export default defineConfig(() => {
  const mediaBucket = new Bucket({});

const site = new AstroWeb({
connectTo: ['mediaBucket'],
environment: { PUBLIC_SITE_NAME: 'Docs Portal' }
});

return { resources: { mediaBucket, site } };
});
```


In this example, the SSR function receives `STP_MEDIA_BUCKET_NAME` and `STP_MEDIA_BUCKET_ARN`. Use `environment` for application config and directives like `$Secret()` or `$ResourceParam()`, and `iamRoleStatements` for AWS permissions outside `connectTo`.

When connecting to VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility), also set `serverLambda.joinDefaultVpc: true`. Joining the VPC removes direct internet access, so set `stackConfig.nat` if the SSR function also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Dev mode

[`stacktape dev`](/cli/dev) runs `astro dev` in `appDirectory` by default. Override `dev.command` for a wrapper script. The CLI uses `appDirectory` even if you set `dev.workingDirectory`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';

export default defineConfig(() => {
  const site = new AstroWeb({
    appDirectory: './apps/marketing',
    dev: {
      command: 'pnpm dev',
      workingDirectory: './apps/marketing'
    }
  });

return { resources: { site } };
});
```


## Logging

Astro SSR logs go to CloudWatch with a default retention of `180` days. Use `serverLambda.logging` to change retention, forward logs, or disable logging. View logs with [`stacktape logs`](/cli/logs), in the Stacktape Console, or in CloudWatch.

## FAQ

### Should I use the Astro resource or a hosting bucket?

Use `astro-web` only when your app renders routes on the server. For static-only Astro builds, use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'astro-static-website'` instead.

### Can I use a custom domain with Astro?

Yes. Add `customDomains`, run `stacktape domain add`, and wait for the `us-east-1` certificate to be issued. Stacktape creates the Route 53 record and attaches that certificate by default. If DNS lives outside Route 53, set `disableDnsRecordCreation: true` and provide your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### Can I protect an Astro app with AWS WAF?

Yes. Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'`.

### How do I connect Astro SSR to a database?

Add the database to `connectTo`. Stacktape injects `STP_<RESOURCE_NAME>_CONNECTION_STRING` and the other database parameters as environment variables and adds a security group rule in `scoping-workloads-in-vpc` mode. If the database uses `vpc` or `scoping-workloads-in-vpc` accessibility, also set `serverLambda.joinDefaultVpc: true`. See [connecting resources](/configuration/connecting-resources).

### Why can't my Astro SSR function reach the internet after connecting to a database?

Setting `serverLambda.joinDefaultVpc: true` removes direct internet access from the Lambda function. If SSR routes also call external HTTP APIs, enable `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

### How much does an Astro SSR app cost on AWS?

AWS bills Lambda invocations and duration for SSR routes, S3 storage and requests for static assets, and CloudFront requests and data transfer. There is no fixed always-on compute charge. Track deployed spend in [managing costs](/managing-costs/overview).

### When should I use Astro instead of Next.js?

Pick based on your application framework: `astro-web` for Astro SSR apps and [`nextjs-web`](/resources/frontend/nextjs) for Next.js apps (which also adds ISR revalidation and Next.js image optimization).

## API Reference


### Definition: `AstroWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/astro-web` with definition name `AstroWebProps`.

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
