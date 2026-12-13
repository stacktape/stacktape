# SvelteKit

`sveltekit-web` deploys a SvelteKit app with streaming SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.

## When to use

Use `sveltekit-web` when your SvelteKit app renders pages or handles endpoints on the server:

- **SSR apps and endpoints**: pages, form actions, and `+server.ts` routes that run at request time.
- **Monorepos**: point `appDirectory` at the SvelteKit workspace.
- **Custom domains and WAF**: attach Route 53 domains with managed TLS certificates and a CDN-scoped [web application firewall](/resources/security/web-application-firewall).
- **AWS resource access**: connect the SSR function to databases, buckets, queues, or auth pools with `connectTo`.

## When NOT to use

- **Static-only SvelteKit sites**: use [static hosting](/resources/frontend/static-hosting) (`HostingBucket`) with `hostingContentType: 'sveltekit-static-website'` so you don't deploy an unused SSR Lambda.
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).
- **Custom container servers**: use a [web service](/resources/compute/web-service) if you run your own containerized HTTP server.
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), or [HTTP API Gateway](/resources/networking/http-api-gateway).

## Basic example

`appDirectory` defaults to `.` and should point to the SvelteKit app directory containing `package.json` and the Vite config. In a monorepo, set it to the workspace path:


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';
export default defineConfig(() => {
const frontend = new SvelteKitWeb({
appDirectory: './apps/web'
});

return {
resources: { frontend }
};
});
```


The `frontend` resource builds the SvelteKit app from `./apps/web`, uses S3 for static assets, uses CloudFront as the CDN, and configures a Lambda-based SvelteKit server.

Stacktape's Lambda packaging requires `@sveltejs/adapter-node`. The `@sveltejs/adapter-auto` used by the standard
scaffold does not emit the `build/handler.js` server output Stacktape deploys. Install the Node adapter and select it in
the SvelteKit app. SvelteKit 3 takes its options in the Vite config:

```js title="vite.config.js"
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
});
```

SvelteKit 2 reads them from `svelte.config.js`:

```js title="svelte.config.js"
import adapter from "@sveltejs/adapter-node";

export default {
  kit: {
    adapter: adapter(),
  },
};
```

Stacktape validates the adapter dependency before building and reports the exact configuration requirement when the
server output is missing.

## Project directory

`appDirectory` defaults to `.` and must contain the SvelteKit app's `package.json` and Vite config. In a monorepo, point it at the SvelteKit workspace. If a repo has multiple frontends, define one resource per app.

## Build commands

Stacktape runs `vite build` by default. Set `buildCommand` when your workspace needs a custom script (such as `pnpm build` or a prebuild step).


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';

export default defineConfig(() => {
  const frontend = new SvelteKitWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm build'
  });

return { resources: { frontend } };
});
```


For local development, `dev` overrides the default `vite dev` command used by `stacktape dev`.

## Domains

Attach custom hostnames to the CloudFront distribution with `customDomains` (without `https://`). For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';

export default defineConfig(() => {
  const frontend = new SvelteKitWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }]
  });

return { resources: { frontend } };
});
```


## Caching and headers

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `_app/**`, `public,max-age=0,s-maxage=31536000,must-revalidate` on other static files, and `defaultTTL: 0` on SSR routes (with CDN cache invalidation after each deploy unless `cdn.disableInvalidationAfterDeploy: true`).

| Concern | Property | Use it when |
| --- | --- | --- |
| SSR route caching | `cdn` | You want custom cache TTLs for rendered routes or path patterns, or security headers. |
| Static file headers | `fileOptions` | Add headers to matching files. Stacktape applies its `Cache-Control` rules last. |

Avoid caching personalized SSR responses. By default, the SSR cache key excludes cookies and the `Authorization` header, so users can share a cached response.

## Environment and access

`environment` passes runtime variables to the SSR Lambda function, and `connectTo` connects it to other Stacktape resources such as databases, buckets, queues, topics, or auth pools.


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';

export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

const frontend = new SvelteKitWeb({
appDirectory: './apps/web',
environment: { INTERNAL_API_BASE_URL: 'https://api.example.com', FEATURE_SEARCH_ENABLED: true },
connectTo: ['mainDatabase']
});

return { resources: { mainDatabase, frontend } };
});
```


`connectTo` grants IAM permissions, opens security group rules where needed, and injects `STP_<RESOURCE_NAME>_<PARAM>` environment variables (for example, `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and the other database parameters; see [connecting resources](/configuration/connecting-resources)).

Because `mainDatabase` uses default `internet` accessibility in this snippet, `joinDefaultVpc` isn't needed. When connecting to VPC-only resources ([Redis](/resources/databases/redis) or relational databases using `vpc` or `scoping-workloads-in-vpc` accessibility), you must also set `serverLambda.joinDefaultVpc: true`, or config validation fails.

Use `iamRoleStatements` for AWS permissions outside `connectTo` (such as Amazon Rekognition, Textract, or Bedrock).

## Server Lambda

`serverLambda` configures the SSR function's memory, timeout, runtime, reserved concurrency, VPC access, and logging. Defaults: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention.

Joining the VPC via `serverLambda.joinDefaultVpc: true` removes direct internet access from the function; set `stackConfig.nat` if SSR routes also call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)). View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).

## Security

Attach a [web application firewall](/resources/security/web-application-firewall) at the CloudFront layer with `useFirewall` (passing the resource name of a `web-app-firewall` whose `scope` is `cdn`).

## Dev mode

`dev` configures how [`stacktape dev`](/cli/dev) starts the local SvelteKit server (default: `vite dev`). Set `dev.command` to run a workspace script in `appDirectory`. Stacktape injects `connectTo` and `environment` variables into the local dev server process so server code can reach local or deployed stack resources. See [dev mode](/local-development/dev-mode-overview).

## FAQ

### When should I use static hosting instead of SvelteKitWeb?

Use `SvelteKitWeb` when your app needs SSR, form actions, or `+server` endpoints. For static-only exports, use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'sveltekit-static-website'`.

### Why does my custom domain fail to provision?

For Route 53 domains, the domain must have a Route 53 hosted zone with your registrar's nameservers pointing to it, and an issued certificate in `us-east-1` from `stacktape domain add`. Write `domainName` without `https://`. If DNS is managed outside Route 53, set `disableDnsRecordCreation: true` and provide your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### How do SvelteKit environment variables and database access work?

Use `environment` for explicit SSR variables and `connectTo` for Stacktape resources (a database named `mainDatabase` injects `STP_MAIN_DATABASE_CONNECTION_STRING` and the other database parameters). For VPC-only databases (`vpc` or `scoping-workloads-in-vpc`) or Redis, also set `serverLambda.joinDefaultVpc: true`. See [connecting resources](/configuration/connecting-resources).

### How do I protect a SvelteKit app with AWS WAF?

Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'`.

### How much does SvelteKit hosting on AWS cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track deployed spend in [managing costs](/managing-costs/overview).

### Should I use SvelteKitWeb or a web-service?

Use `SvelteKitWeb` for Lambda + S3 + CloudFront SSR hosting. Use a [web service](/resources/compute/web-service) if you need a persistent container server.

### How do I configure SvelteKitWeb in a monorepo?

Set `appDirectory` to the SvelteKit workspace (such as `./apps/web`), and set `buildCommand` only if you need to override the default `vite build`.

## Referenceable parameters


## Referenceable Parameters: `sveltekit-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


## Request routing and security

- **Static files** — prerendered pages, `public/` files and the hashed files in `_app/` are uploaded to S3 and
  cached by CloudFront; a request for `/about` is served from `about/index.html` or `about.html`, as the page was built. The Lambda function is not invoked for
  them. When a server route shares a directory with static files, CloudFront asks S3 first and falls back to the
  function. Every request other than `GET` or `HEAD` goes to the function. On paths that use your own cache policy, only files come from S3 and pages are rendered by the function.
- **Responses stream** — the function streams HTML as it renders, so a response can exceed Lambda's 6 MB limit.
- **The function only answers the CDN** — CloudFront sends a secret header that the function checks, so requests sent
  straight to the function URL get `403`. The secret is generated per stack at the first deployment; nothing needs to
  be configured.
- **Security headers** — set `cdn.securityHeaders: true` to add the AWS managed `SecurityHeadersPolicy` (HSTS,
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) to every response, or `cdn.responseHeadersPolicyId`
  to attach your own CloudFront response headers policy. On custom domains the CDN accepts TLS 1.2 or newer (`TLSv1.2_2021`).
- **Runtime and concurrency** — `serverLambda.runtime` selects the Node.js version (default `nodejs24.x`), and
  `serverLambda.reservedConcurrency` caps how many requests the function handles at once.

## API Reference


### Definition: `SvelteKitWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/sveltekit-web` with definition name `SvelteKitWebProps`.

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
