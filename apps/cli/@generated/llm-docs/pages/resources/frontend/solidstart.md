# SolidStart

`solidstart-web` builds a SolidStart app with the Nitro `aws-lambda` preset and deploys it with AWS Lambda for SSR, S3 for static assets, and a CloudFront CDN.

## When to use

- **Server-rendered SolidStart apps**: dashboards, portals, and apps that render pages or run server functions on AWS Lambda.
- **Monorepos**: point `appDirectory` at the SolidStart workspace instead of the repository root.

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting) when your Solid app exports static files and doesn't need SSR.
- **Custom long-lived servers**: use a [web service](/resources/compute/web-service) for a containerized Node server or WebSockets.
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` (the Stacktape project root) and should point to the SolidStart app directory (the one with its `package.json` and Vite config). In a monorepo, set it to the workspace directory:


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: { web }
  };
});
```


## Build and dev

Stacktape runs `vite build` (with `NITRO_PRESET=aws-lambda`) during deployment and `vite dev` during [`stacktape dev`](/local-development/dev-mode-overview). SolidStart 1 apps that still have an `app.config.*` file use `vinxi build` and `vinxi dev` automatically.

Set `buildCommand` or `dev.command` to run a custom script in `appDirectory`.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build',
    dev: {
      command: 'pnpm --filter web dev'
    }
  });

  return { resources: { web } };
});
```


## Server Lambda

`serverLambda` configures the SSR function's memory, timeout, runtime, reserved concurrency, VPC access, and logging. Defaults: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 25
    }
  });

  return { resources: { web } };
});
```


Raise `memory` when SSR is CPU-bound or loads large dependencies, and lower `timeout` to fail slow renders sooner. Set `serverLambda.joinDefaultVpc: true` when connecting to VPC-only resources ([Redis](/resources/databases/redis) or relational databases with `vpc` or `scoping-workloads-in-vpc` accessibility). Joining the VPC removes direct internet access, so set `stackConfig.nat` if SSR code also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

View SSR logs with [`stacktape logs`](/cli/logs) or in the [Stacktape Console](/stacktape-console/console-overview), and configure retention or forwarding under `serverLambda.logging`.

## Custom domains and firewall

`customDomains` attaches hostnames to the CloudFront distribution, and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) resource whose `scope` must be `cdn`.

For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }],
    useFirewall: 'firewall'
  });

  return { resources: { firewall, web } };
});
```


Write `domainName` without `https://`. AWS WAF adds per-web-ACL, per-rule, and per-request charges on top of CloudFront, so enable `useFirewall` on public apps that need edge filtering or rate limiting and skip it on prototypes.

## Static files

By default, Stacktape sets `Cache-Control: public,max-age=31536000,immutable` on `_build/**` and `public,max-age=0,s-maxage=31536000,must-revalidate` on other static files uploaded to S3. Use `fileOptions` to add other headers to files matching `includePattern`. Stacktape applies its `Cache-Control` rules last, so the `assets/**` rule below leaves the default revalidation policy in place.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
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


Use `cdn.pathCachingOverrides` to change how long CloudFront caches a path. Only mark assets as immutable if their URLs change when their contents change.

## CDN

SSR routes default to `defaultTTL: 0` on CloudFront, and Stacktape invalidates the CDN cache after each deploy unless `cdn.disableInvalidationAfterDeploy: true`. Use `cdn` to cache infrequently changing SSR pages at the edge (reducing Lambda invocations at the cost of serving cached content until the TTL expires) or to attach security headers.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    cdn: {
      defaultCachingOptions: {
        defaultTTL: 0,
        maxTTL: 60
      },
      pathCachingOverrides: [
        {
          path: '/marketing/*',
          cachingOptions: {
            defaultTTL: 300,
            maxTTL: 600
          }
        }
      ]
    }
  });

  return { resources: { web } };
});
```


CloudFront uses `defaultTTL` when the response has no `Cache-Control` or `Expires` header. Here, `cdn.pathCachingOverrides` sets that default to 300 seconds for `/marketing/*`. For other SSR routes, `cdn.defaultCachingOptions` sets it to `0`. The maximum TTLs are 600 and 60 seconds respectively.

## Connecting resources

List Stacktape resources in `connectTo` to grant IAM permissions, open security group access where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. See [connecting resources](/configuration/connecting-resources) for the variable names per resource type.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    connectTo: ['mainDatabase']
  });

  return { resources: { mainDatabase, web } };
});
```


With `connectTo: ['mainDatabase']`, the SSR function receives `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and the other database parameters. Because `mainDatabase` uses default `internet` accessibility in this snippet, `joinDefaultVpc` isn't needed. If you restrict the database to `vpc` or `scoping-workloads-in-vpc` (or connect to [Redis](/resources/databases/redis)), also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

Use `environment` for explicit runtime values on the SSR function, including directives such as `$ResourceParam()` and `$Secret()`.


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', PUBLIC_API_URL: 'https://api.example.com' }
  });

  return { resources: { web } };
});
```


Prefer `connectTo` for Stacktape-managed resources so permissions and connection variables stay wired automatically. Store credentials in [secrets](/configuration/secrets) with `$Secret()`.

## FAQ

### Where should `appDirectory` point?

Point `appDirectory` (default `.`) to the SolidStart app directory containing its `package.json` and Vite config (or `app.config.*` for SolidStart 1). In a monorepo, set it to the workspace path (such as `./apps/web`).

### Can I use a custom domain with SolidStart?

Yes. Add `customDomains`, run `stacktape domain add`, and wait for the `us-east-1` certificate to be issued. Stacktape creates the Route 53 DNS record and attaches that certificate by default. If DNS lives outside Route 53, set `disableDnsRecordCreation: true` and provide your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### How do I connect to a database from SolidStart server functions?

Add the [database](/resources/databases/relational-database) to `connectTo`. For `mainDatabase`, read `process.env.STP_MAIN_DATABASE_CONNECTION_STRING` in server functions. Aurora also provides `STP_MAIN_DATABASE_READER_HOST` and `STP_MAIN_DATABASE_READER_CONNECTION_STRING`. If the database uses `vpc` or `scoping-workloads-in-vpc` accessibility, also set `serverLambda.joinDefaultVpc: true`. See [connecting resources](/configuration/connecting-resources).

### How much does hosting SolidStart on Lambda and CloudFront cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track deployed spend in [cost dashboards](/managing-costs/dashboards).

### When should I use static hosting instead of the SolidStart resource?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and needs no SSR or server functions. CloudFront serves the files from S3 without invoking Lambda.

### When should I use a web service instead of the SolidStart resource?

Use a [web service](/resources/compute/web-service) when you need a persistent container server or long-lived WebSockets rather than Lambda-based SSR.

## Request routing and security

- **Static files** — prerendered pages, `public/` files and the hashed files in `_build/` are uploaded to S3 and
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


### Definition: `SolidStartWebProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/solidstart-web` with definition name `SolidStartWebProps`.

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
