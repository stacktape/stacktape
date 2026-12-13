# Remix

`remix-web` deploys a Remix app with streaming SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.

## When to use

Use `remix-web` for Remix apps that use loaders, actions, or server rendering:

- **Server-rendered apps**: dashboards, e-commerce sites, and portals using Remix loaders and actions.
- **Monorepos**: point `appDirectory` at the workspace containing `vite.config.ts` (or `remix.config.js`).
- **Global delivery**: CloudFront serves static assets from edge locations and routes SSR requests to the regional Lambda function.

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting) when your app doesn't need SSR, loaders, or actions.
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service) if you need to run and control a custom Node/Express server in a container.
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).

## Basic example

`appDirectory` defaults to `.` (the Stacktape project root) and should point to the directory containing `vite.config.ts` (or `remix.config.js`). In a monorepo, point it at the Remix workspace:


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: { web }
  };
});
```


## Build and dev

Stacktape runs `@remix-run/dev vite:build` (`remix vite:build`) during deployment and `remix vite:dev` during [`stacktape dev`](/local-development/dev-mode-overview). Set `buildCommand` when your repo wraps builds in a custom script or needs a prebuild step.


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build'
  });

  return { resources: { web } };
});
```


Set `dev.command` to override the local command. `stacktape dev` runs it in `appDirectory`. This setting has no effect on deployed builds.

## Server Lambda

`serverLambda` configures the SSR function's memory, timeout, runtime, reserved concurrency, VPC access, and logging. Defaults: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention.


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 15
    }
  });

  return { resources: { web } };
});
```


Raise `memory` when SSR is CPU-bound or loads large dependencies. Lowering `timeout` fails slow renders sooner.

When connecting to VPC-only resources ([Redis](/resources/databases/redis) or relational databases using `vpc` or `scoping-workloads-in-vpc` accessibility), you must set `serverLambda.joinDefaultVpc: true` alongside `connectTo`, or config validation fails. Joining the VPC removes direct internet access; set `stackConfig.nat` if SSR loaders or actions also call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Static files and CDN

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `assets/**`, `public,max-age=0,s-maxage=31536000,must-revalidate` on other static files, and `defaultTTL: 0` on SSR routes (with CloudFront cache invalidation after every deploy unless `cdn.disableInvalidationAfterDeploy: true`).

Use `fileOptions` to add headers to specific static files. Stacktape applies the `Cache-Control` values above last. Use `cdn` to tune SSR route caching or security headers.

## Domains and firewall

`customDomains` attaches hostnames to the CloudFront distribution, and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) resource whose `scope` must be `cdn`.

For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const web = new RemixWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }],
    useFirewall: 'firewall'
  });

  return { resources: { firewall, web } };
});
```


## Connecting resources

List Stacktape resources in `connectTo` to grant IAM permissions, open security group rules where applicable, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. Use `iamRoleStatements` for AWS permissions outside `connectTo`. See [connecting resources](/configuration/connecting-resources) for the variable names per resource type.


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';

export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

  const web = new RemixWeb({
    appDirectory: './apps/web',
    connectTo: ['mainDatabase']
  });

  return { resources: { mainDatabase, web } };
});
```


Here, the SSR function receives `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and the other [database parameters](/resources/databases/relational-database#connecting-from-workloads). Because `mainDatabase` uses default `internet` accessibility in this snippet, `joinDefaultVpc` isn't needed. If you lock the database to `vpc` or `scoping-workloads-in-vpc` (or connect to [Redis](/resources/databases/redis)), also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

`environment` sets runtime environment variables on the SSR Lambda function (values needed by browser code must be handled by your build). Use it for app settings, feature flags, and values from `$ResourceParam()` or `$Secret()`.


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', API_KEY: "$Secret('my-api-key')" }
  });

  return { resources: { web } };
});
```


Prefer `connectTo` for Stacktape-managed resources so permissions and connection variables stay wired automatically. Store credentials in [secrets](/configuration/secrets) with `$Secret()`.

## Logging

Configure CloudWatch logging under `serverLambda.logging` (default retention: `180` days). View logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview).


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    serverLambda: {
      logging: {
        retentionDays: 30
      }
    }
  });

  return { resources: { web } };
});
```


Lower `retentionDays` to reduce CloudWatch storage costs on high-traffic apps, or configure [log forwarding](/observability/log-forwarding).

## FAQ

### Where should `appDirectory` point?

Point `appDirectory` (default `.`) to the directory containing `vite.config.ts` (or `remix.config.js`). In a monorepo, set it to the Remix workspace (such as `./apps/web`).

### Can I use a custom domain with Remix?

Yes. Add `customDomains`, run `stacktape domain add`, and wait for the `us-east-1` certificate to be issued. Stacktape creates the Route 53 record and attaches that certificate by default. If DNS is managed outside Route 53, set `disableDnsRecordCreation: true` and supply your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### Can I protect a Remix app with AWS WAF?

Yes. Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'`.

### Does the Remix resource expose edge Lambda or response streaming options?

Responses always stream from the regional SSR Lambda, so there is no streaming toggle, and there is no Lambda@Edge option. If you need direct control over a custom server process, use a containerized [web service](/resources/compute/web-service).

### How much does hosting Remix on Lambda and CloudFront cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track deployed spend in [cost dashboards](/managing-costs/dashboards).

### When should I use static hosting instead of the Remix resource?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and doesn't need SSR, loaders, or actions.

## Request routing and security

- **Static files** — prerendered pages, `public/` files and the hashed files in `assets/` are uploaded to S3 and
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


### Definition: `RemixWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/remix-web` with definition name `RemixWebProps`.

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
