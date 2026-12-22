# Astro

`astro-web` deploys an Astro SSR app with a streaming AWS Lambda function for server rendering, an S3 bucket for static assets, and a CloudFront CDN.


## When to use

- **SSR Astro apps**: on-demand routes, server endpoints, or Astro Actions.
- **Monorepos**: point `appDirectory` at the Astro workspace.
- **AWS backend access**: wire databases, buckets, or queues to the SSR function with `connectTo`.

## When NOT to use

- **Static-only Astro sites**: use [static hosting](/resources/frontend/static-hosting) (`hosting-bucket`) with `hostingContentType: 'astro-static-website'` to skip deploying an SSR Lambda.
- **Containerized web apps**: use a [web service](/resources/compute/web-service).
- **Standalone APIs**: use a [Lambda function](/resources/compute/lambda-function).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';
export default defineConfig(() => {
  const site = new AstroWeb({
    appDirectory: '.'
  });

  return {
    resources: {
      site
    }
  };
});
```


`astro-web` requires `@astrojs/node` in `middleware` or `standalone` mode (packaging fails early if it's missing):

```js title="astro.config.mjs"
import node from "@astrojs/node";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "middleware" }),
});
```

`output: "static"` with on-demand routes (`export const prerender = false`) works too: prerendered pages serve from S3 and on-demand routes run on Lambda.

### How requests are served

- **Static files**: prerendered pages, `public/`, and hashed `_astro/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html`, or `about.html` with `build.format: "file"`) without invoking Lambda.
- **On-demand routes**: everything else, including every non-`GET`/`HEAD` request (form posts, Actions), goes to Lambda. Where an on-demand route shares a directory with prerendered pages, CloudFront checks S3 first and falls back to Lambda. On paths with a custom cache policy, only files come from S3 and pages render on Lambda.
- **Response streaming**: Lambda streams HTML as Astro renders it, bypassing Lambda's 6 MB buffered limit. Upgrading an older non-streaming deployment switches over on the next deploy, with a brief window where in-flight requests can fail between the function and function URL updates.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda verifies; direct requests to the function URL return `403`.
- **Packaging**: the Lambda bundle keeps only runtime imports, prerendered error pages, and source images used by `/_image`, stripping build tools like Vite, Rolldown, and esbuild.

List your production domains in Astro's [`security.allowedDomains`](https://docs.astro.build/en/reference/configuration-reference/#securityalloweddomains) if your pages build absolute URLs from `Astro.url`; otherwise Astro falls back to `localhost`.

## Project directory

`appDirectory` defaults to `.` and should point to the workspace containing `astro.config.mjs`. Set `buildCommand` only to override the default `astro build`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb } from 'stacktape';

export default defineConfig(() => {
  const site = new AstroWeb({
    appDirectory: './apps/marketing',
    buildCommand: 'pnpm build'
  });

  return {
    resources: {
      site
    }
  };
});
```


## Server Lambda

Defaults for `serverLambda`: `1024` MB memory (`128`–`10240` MB; `1769` MB = 1 vCPU), `30` s timeout (max `30` s), `nodejs24.x` runtime (`nodejs22.x`, `nodejs24.x`, or `nodejs26.x`), and `180`-day CloudWatch log retention.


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

  return {
    resources: {
      site
    }
  };
});
```


- `reservedConcurrency` caps concurrent executions from your account quota; requests over the cap get `429` from Lambda (CloudFront returns `502`/`503`).
- Set `joinDefaultVpc: true` to reach [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if SSR also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Custom domains

Attach hostnames to CloudFront with `customDomains` (omit `https://`). CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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

  return {
    resources: {
      site
    }
  };
});
```


## CDN and firewall

- **Caching defaults**: `_astro/**` gets `Cache-Control: public,max-age=31536000,immutable`; other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.
- **Manual cache clearing**: open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).
- **Custom headers & TLS**: use `fileOptions` for static-file headers (Stacktape applies its `Cache-Control` rules last). Set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **WAF**: attach a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'` via `useFirewall`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const site = new AstroWeb({
    useFirewall: firewall
  });

  return {
    resources: {
      firewall,
      site
    }
  };
});
```


## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function (see [connecting resources](/configuration/connecting-resources)). Use `environment` for app config and [`$Secret()`](/configuration/secrets), and `iamRoleStatements` for AWS permissions outside `connectTo`.


Example (TypeScript):

```typescript
import { defineConfig, AstroWeb, Bucket } from 'stacktape';

export default defineConfig(() => {
  const mediaBucket = new Bucket({});

  const site = new AstroWeb({
    connectTo: [mediaBucket],
    environment: { PUBLIC_SITE_NAME: 'Docs Portal' }
  });

  return {
    resources: {
      mediaBucket,
      site
    }
  };
});
```


Here, the SSR function receives `STP_MEDIA_BUCKET_NAME` and `STP_MEDIA_BUCKET_ARN`. For VPC-only databases or Redis, also set `serverLambda.joinDefaultVpc: true`.

## Dev mode

[`stacktape dev`](/cli/dev) runs `astro dev` in `appDirectory` by default. Set `dev.command` to override it (the CLI always uses `appDirectory` even if `dev.workingDirectory` is set).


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

  return {
    resources: {
      site
    }
  };
});
```


## Logging

View SSR logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs). Default CloudWatch retention is `180` days; adjust retention, add [log forwarding](/observability/log-forwarding), or disable logging under `serverLambda.logging`.

## FAQ

### Should I use the Astro resource or a hosting bucket?

Use `astro-web` only when your app renders routes on the server or uses Astro Actions. For static-only Astro builds, use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'astro-static-website'`.

### How do I connect Astro SSR to a database?

Add the database to `connectTo` so Stacktape injects `STP_<RESOURCE_NAME>_CONNECTION_STRING` and configures security group access in `scoping-workloads-in-vpc` mode. If the database uses `vpc` or `scoping-workloads-in-vpc` accessibility, also set `serverLambda.joinDefaultVpc: true`.

### Why can't my Astro SSR function reach the internet after connecting to a database?

Setting `serverLambda.joinDefaultVpc: true` removes direct internet access from the Lambda function. Enable `stackConfig.nat` if SSR routes also call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

### How much does an Astro SSR app cost on AWS?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer, with no fixed always-on compute charge. Track spend under **Costs → AWS spend** (see [managing costs](/managing-costs/overview)).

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
