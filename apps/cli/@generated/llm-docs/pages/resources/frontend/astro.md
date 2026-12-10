# Astro

A Stacktape Astro resource deploys an Astro SSR app with Lambda for server rendering, S3 for static assets, and a CloudFront CDN. Use it when your Astro project needs server-rendered routes on AWS while keeping static assets handled separately from the SSR function.

## When to use

An Astro resource is the right fit when the Astro app uses server-side rendering and should be deployed as one Stacktape-managed frontend resource. Stacktape deploys an Astro SSR app with Lambda for server rendering, S3 for static assets, and a CloudFront CDN.

Common use cases:

- **Astro SSR websites** — content sites, portals, and apps that render some routes on the server
- **Monorepos** — set `appDirectory` to the Astro workspace instead of the Stacktape config directory
- **Custom frontend domains** — attach one or more Route 53-backed domains with managed DNS records and TLS certificates
- **Frontend apps with AWS dependencies** — use `connectTo` when the SSR function needs access to databases, buckets, queues, or other Stacktape resources

## When NOT to use

- **Static-only Astro sites** — use a [hosting bucket](/resources/frontend/static-hosting) with `hostingContentType: 'astro-static-website'` instead of an Astro SSR resource. The Astro source explicitly names this as the correct path for static output.
- **General containerized web apps** — use a [web service](/resources/compute/web-service) when the app is not an Astro project and needs an always-on container.
- **Single API handlers or event-driven compute** — use a [Lambda function](/resources/compute/lambda-function) when there is no Astro build output, static asset upload, or frontend routing concern.
- **Frontend frameworks with dedicated resources** — use [Next.js](/resources/frontend/nextjs), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix) for those framework-specific builds.

## Basic example

This example deploys an Astro SSR app from the repository root. The default app directory is `.`, so the resource expects `astro.config.mjs` in the same workspace as the Stacktape config unless `appDirectory` is changed.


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


Use `appDirectory` when `astro.config.mjs` lives outside the default `.` app directory, such as an Astro workspace in a monorepo. Use `buildCommand` only when the project should not run the default Astro build command, for example when a package manager script wraps the build.

Stacktape's Astro resource needs Astro's Node adapter, in `middleware` or `standalone` mode. Install `@astrojs/node`,
then configure the app itself:

```js title="astro.config.mjs"
import node from "@astrojs/node";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "middleware" }),
});
```

`output: "static"` with some on-demand routes (`export const prerender = false`) works too: prerendered pages are
served from S3 and the on-demand routes from the Lambda function. Packaging fails early with an actionable error when
the adapter is not declared, instead of producing an unusable Lambda artifact. Fully static Astro projects should use
the hosting-bucket path described above.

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

The Astro resource uses `appDirectory` to find the Astro application directory. For a single-package project, the default `.` is usually the best choice. In a monorepo, point `appDirectory` at the package that contains `astro.config.mjs` so builds run against the right workspace.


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


`buildCommand` overrides the default `astro build` command. Keep the default unless the Astro app already standardizes builds through a script such as `pnpm build`, or the monorepo needs package-manager-specific behavior before Astro runs.

## Server Lambda

The Astro resource renders SSR routes with a Lambda function that can be tuned through `serverLambda`: memory, timeout, Node.js runtime, reserved concurrency, VPC joining and logging. Default memory is `1024` MB, default timeout is `30` seconds, the timeout cannot exceed `30` seconds, and the default runtime is `nodejs24.x`.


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


`reservedConcurrency` caps how many requests the function handles at once, which also caps what a traffic spike can
cost. Requests above the cap are throttled with `429`.

Increase `memory` when SSR routes do meaningful server-side work, because Lambda CPU scales with memory and the source notes that `1,769` MB corresponds to `1` vCPU. Lowering `timeout` can fail slow requests earlier; leave it at the default `30` seconds when routes may need the full allowed execution window.

Set `joinDefaultVpc` only when the SSR function must connect to VPC resources such as databases or Redis. Joining the VPC removes direct internet access from the function, so keep the default for public APIs, third-party HTTP calls, and sites that only need public outbound traffic. If the SSR function needs both VPC resources and outbound internet, set `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Custom domains

Astro custom domains attach your own hostnames to the CloudFront-backed app with Stacktape-managed DNS records and TLS certificates. A Route 53 hosted zone for the domain must already exist in your AWS account, and the domain registrar's nameservers must point to that hosted zone so that DNS resolution reaches Route 53. If DNS is managed outside Route 53 (for example, through Cloudflare), set `disableDnsRecordCreation` and a `customCertificateArn` from `us-east-1` on the domain entry instead, and Stacktape will not create DNS records. Use custom domains for production hostnames; skip custom domains for preview stages unless those stages need stable branded hostnames.

Set the domain up once before the first deploy that uses it: run `stacktape domain add --region <your region>` and enter the app's full hostname, such as `www.example.com`, unless an issued certificate already covers it. Point your registrar at the Route 53 hosted zone the command creates for the root domain, and run the command again until the certificates are issued. The CDN needs a certificate in `us-east-1`, which the command requests too. Without an issued certificate, the deploy stops with an error.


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


`domainName` must not include `https://`. By default, Stacktape creates the DNS record and uses the `us-east-1` certificate that `stacktape domain add` requested. Set `customCertificateArn` only when you need to use your own ACM certificate (for example, an EV or OV certificate).

## CDN and firewall

The Astro resource includes CDN controls for SSR routes and specific path patterns, plus static-file header controls through `fileOptions`. Use these settings when the default caching or headers do not match how the Astro app serves assets and SSR responses. Keep the defaults for small apps until cache behavior becomes a real performance or correctness concern.

Use `useFirewall` to attach a [web application firewall](/resources/security/web-application-firewall) to the Astro app. The referenced firewall must have `scope: 'cdn'`, because the Astro resource is protected at the CloudFront/CDN layer. Enable a firewall for public production apps that need request filtering; skip it for internal previews or low-risk sites where added policy management is not worth the complexity.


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

The `fileOptions` array sets custom HTTP headers for static files whose path matches an `includePattern` glob (for example, `assets/**`). Each entry accepts `includePattern`, an optional `excludePattern`, and a `headers` array of key-value pairs. Use `fileOptions` to set `Cache-Control` or other headers on fingerprinted build assets. For SSR route caching and path-specific CDN cache behavior, use the separate `cdn` property. See the API reference below for the exact shape of each entry.

## Connecting resources

Use `connectTo` to give the Astro resource access to other resources in your stack. The `connectTo` contract grants IAM permissions, opens network access for resources that require security group rules (such as relational databases and Redis), and injects `STP_[RESOURCE_NAME]_[PARAM]` environment variables for supported resource types. For the full list of injected variables per resource type, see [connecting resources](/configuration/connecting-resources).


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


With the `mediaBucket` resource name shown above, the Astro SSR function receives `STP_MEDIA_BUCKET_NAME` and `STP_MEDIA_BUCKET_ARN` as environment variables. Use `environment` for application settings and directives such as `$Secret()` or `$ResourceParam()`, and use `iamRoleStatements` only for AWS permissions not covered by `connectTo`.

When connecting to VPC resources such as relational databases or Redis, enable `serverLambda.joinDefaultVpc` on the Astro resource so the SSR function can reach those resources over the private network. Note that joining the VPC removes direct internet access from the function — if the SSR function also needs outbound internet, set `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Dev mode

Astro dev mode configuration controls how `stacktape dev` starts the local Astro development server. The default command is `astro dev`, which is enough for simple projects. Override the command or working directory when the repository uses package-manager scripts or the Astro app lives inside a monorepo workspace.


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


Keep `dev.command` aligned with how the team runs Astro locally outside Stacktape. `dev.workingDirectory` is relative to the project root, so it is useful when the command must run from the Astro package directory rather than the repository root. See [`stacktape dev`](/cli/dev) for the CLI command reference.

## Logging

Astro SSR logs are sent to CloudWatch. Configure Lambda logging through the `serverLambda.logging` property. Use the [`stacktape logs`](/cli/logs) command to inspect SSR runtime output from the CLI, or view logs directly in the AWS console.

The source exposes logging under `serverLambda`, not as a top-level Astro property. Keep that distinction clear when configuring the app: static asset delivery and CDN behavior are separate from Lambda runtime logging for SSR requests.

## FAQ

### Should I use the Astro resource or a hosting bucket?

Use the Astro resource only for SSR apps that render routes on the server. For static-only Astro output, use a [hosting bucket](/resources/frontend/static-hosting) with `hostingContentType: 'astro-static-website'` instead — that is the documented path for static builds and avoids running an SSR Lambda you do not need.

### Can I use a custom domain with Astro?

Yes. Add `customDomains` to the Astro resource and provide a domain name backed by a Route 53 hosted zone in your AWS account, with the domain registrar's nameservers pointing to that hosted zone. Run `stacktape domain add` first and wait for the certificates to be issued. By default, Stacktape then creates the DNS record and uses the `us-east-1` certificate that `stacktape domain add` requested. Provide `customCertificateArn` only when you need your own ACM certificate. If DNS is managed outside Route 53, set `disableDnsRecordCreation` and a `customCertificateArn` from `us-east-1`, so Stacktape uses your certificate without creating DNS records. See [custom domains](/resources/networking/custom-domains) for the broader domain model.

### Can I protect an Astro app with AWS WAF?

Yes. Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource. The firewall must have `scope: 'cdn'` — the Astro app is protected at the CloudFront/CDN layer, so a firewall with any other scope will not attach.

### How do I connect Astro SSR to a database?

Add the database resource name to `connectTo` on the Astro resource and enable `serverLambda.joinDefaultVpc` so the SSR function can reach VPC resources. The `connectTo` contract handles IAM permissions, network access for resources that need security group rules, and environment variable injection using the `STP_[RESOURCE_NAME]_[PARAM]` pattern. See [connecting resources](/configuration/connecting-resources) for the complete injected-variable table.

### Why can't my Astro SSR function reach the internet after connecting to a database?

Enabling `serverLambda.joinDefaultVpc` (required to reach VPC resources like databases or Redis) removes the function's direct internet access. If the SSR routes also make outbound HTTP calls to third-party APIs, set `stackConfig.nat` (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)). Leave `joinDefaultVpc` off for sites that only need public outbound traffic.

### How much does an Astro SSR app cost on AWS?

An Astro SSR app accrues Lambda invocation and duration costs for server-rendered routes, S3 storage and request costs for static assets, and CloudFront data transfer and request costs for CDN traffic. There are no fixed always-on charges. Use [managing costs](/managing-costs/overview) to track deployed stack spend.

### When should I use Astro instead of Next.js?

Use the Stacktape Astro resource when the project is an Astro app and you want Astro's content-focused SSR model. Use [Next.js](/resources/frontend/nextjs) when the project depends on Next.js routing, rendering, or framework conventions. Stacktape has dedicated resources for both frameworks, so choose based on the application framework, not the AWS plumbing.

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
