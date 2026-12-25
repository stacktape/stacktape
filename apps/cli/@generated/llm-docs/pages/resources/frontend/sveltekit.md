# SvelteKit

`sveltekit-web` deploys a SvelteKit app with streaming SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.


## When to use

- **SSR SvelteKit apps**: server-rendered pages, form actions, and `+server.ts` endpoints.
- **Monorepos**: point `appDirectory` at the SvelteKit workspace.
- **AWS backend access**: connect to databases, buckets, queues, or auth pools with `connectTo`.

## When NOT to use

- **Static-only SvelteKit sites**: use [static hosting](/resources/frontend/static-hosting) (`HostingBucket`) with `hostingContentType: 'sveltekit-static-website'` to skip deploying an SSR Lambda.
- **Custom container servers**: use a [web service](/resources/compute/web-service).
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), or [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` and should point to the SvelteKit directory containing `package.json` and the Vite config:


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';
export default defineConfig(() => {
  const frontend = new SvelteKitWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: {
      frontend
    }
  };
});
```


**Adapter requirement**: install `@sveltejs/adapter-node` (`@sveltejs/adapter-auto` does not emit the `build/handler.js` output Stacktape packages; validation fails early if it's missing).

SvelteKit 3 (`vite.config.js`):

```js title="vite.config.js"
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
});
```

SvelteKit 2 (`svelte.config.js`):

```js title="svelte.config.js"
import adapter from "@sveltejs/adapter-node";

export default {
  kit: {
    adapter: adapter(),
  },
};
```

## Project directory

`appDirectory` defaults to `.` and must contain `package.json` and the Vite config. Define one `SvelteKitWeb` resource per app in a multi-app monorepo.

## Build commands

Stacktape runs `vite build` on deploy and `vite dev` during [`stacktape dev`](/cli/dev). Override with `buildCommand` or `dev.command`:


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';

export default defineConfig(() => {
  const frontend = new SvelteKitWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm build'
  });

  return {
    resources: {
      frontend
    }
  };
});
```


## Domains

Attach custom hostnames to CloudFront with `customDomains` (omit `https://`). CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


Example (TypeScript):

```typescript
import { defineConfig, SvelteKitWeb } from 'stacktape';

export default defineConfig(() => {
  const frontend = new SvelteKitWeb({
    appDirectory: './apps/web',
    customDomains: [{ domainName: 'www.example.com' }]
  });

  return {
    resources: {
      frontend
    }
  };
});
```


## Caching and headers

By default, `_app/**` gets `Cache-Control: public,max-age=31536000,immutable`, other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`, and SSR routes use `defaultTTL: 0`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.

To clear cached files manually, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).

| Concern | Property | Use it when |
| --- | --- | --- |
| SSR route caching | `cdn` | Custom cache TTLs for rendered routes or path patterns, or security headers. |
| Static file headers | `fileOptions` | Extra headers on matching static files (Stacktape applies its `Cache-Control` rules last). |

The default SSR cache key includes `Authorization` but no cookies. Do not cache responses that depend on a cookie, such as a session: users would share them.

## Request routing and security

- **Static files**: prerendered pages, `public/`, and `_app/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html` or `about.html`) without invoking Lambda. Where a server route shares a directory with static files, CloudFront checks S3 first and falls back to Lambda. Non-`GET`/`HEAD` requests always hit Lambda, and on paths with custom cache policies only files come from S3.
- **Response streaming**: Lambda streams HTML as it renders, supporting responses larger than Lambda's 6 MB buffered limit.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda verifies; direct hits to the function URL return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).

## Environment and access

`environment` sets runtime variables on the SSR Lambda (create secrets in **Configuration → Secrets → New secret** or via [`stacktape secret set`](/cli/secret-set) and reference with `$Secret()`). `connectTo` grants IAM permissions, opens security groups where needed, and injects `STP_<RESOURCE_NAME>_<PARAM>` variables (see [connecting resources](/configuration/connecting-resources)). Use `iamRoleStatements` for AWS permissions outside `connectTo`.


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
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase,
      frontend
    }
  };
});
```


When connecting to [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode, you must also set `serverLambda.joinDefaultVpc: true`, or validation fails.

## Server Lambda

Defaults for `serverLambda`: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime, and `180`-day CloudWatch log retention. Set `reservedConcurrency` to cap concurrent executions.

Joining the VPC via `serverLambda.joinDefaultVpc: true` removes direct internet access, so enable `stackConfig.nat` if SSR routes also call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

View logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs).

## Security

Attach a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'` using `useFirewall`.

## Dev mode

[`stacktape dev`](/cli/dev) runs `vite dev` in `appDirectory` by default (override with `dev.command`) and injects `connectTo` and `environment` variables into the local server process. See [dev mode](/local-development/dev-mode-overview).

## FAQ

### When should I use static hosting instead of SvelteKitWeb?

Use `SvelteKitWeb` when your app needs SSR, form actions, or `+server` endpoints. For static-only exports, use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'sveltekit-static-website'`.

### How do SvelteKit environment variables and database access work?

Use `environment` for explicit SSR variables and `connectTo` for Stacktape resources (a database named `mainDatabase` injects `STP_MAIN_DATABASE_CONNECTION_STRING` and related parameters). For VPC-only databases or Redis, also set `serverLambda.joinDefaultVpc: true`.

### Should I use SvelteKitWeb or a web-service?

Use `SvelteKitWeb` for serverless Lambda + S3 + CloudFront hosting. Use a [web service](/resources/compute/web-service) when you need a persistent container server.

### How much does SvelteKit hosting on AWS cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track spend under **Costs → AWS spend** (see [managing costs](/managing-costs/overview)).

## Referenceable parameters


## Referenceable Parameters: `sveltekit-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
