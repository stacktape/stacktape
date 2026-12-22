# Nuxt

`nuxt-web` builds a Nuxt app with the Nitro `aws-lambda` preset and deploys AWS Lambda for SSR and Nitro server routes, S3 for static assets, and a CloudFront CDN.


## When to use

- **Server-rendered Nuxt apps**: dynamic pages and Nitro server routes supported by the `aws-lambda` preset.
- **Monorepos**: point `appDirectory` at the workspace containing `nuxt.config.ts`.

## When NOT to use

- **Static-only Nuxt sites**: use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'nuxt-static-website'`.
- **Custom long-lived Node servers**: use a [web service](/resources/compute/web-service).
- **Standalone APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` and should point to the directory containing `nuxt.config.ts`:


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web'
  });

  return {
    resources: {
      web
    }
  };
});
```


## Build and dev

Stacktape runs `nuxt build` (`NITRO_PRESET=aws-lambda`) on deploy and `nuxt dev` during [`stacktape dev`](/local-development/dev-mode-overview). Set `buildCommand` or `dev.command` to override them (`dev.command` runs in `appDirectory` and doesn't affect deployed builds):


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
import { defineConfig, NuxtWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new NuxtWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048
    }
  });

  return {
    resources: {
      web
    }
  };
});
```


Set `serverLambda.joinDefaultVpc: true` when connecting to [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if SSR routes also call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Domains and firewall

`customDomains` attaches hostnames to CloudFront (omit `https://`), and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'`. CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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


## Static files and CDN

By default, `_nuxt/**` gets `Cache-Control: public,max-age=31536000,immutable`, other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`, and SSR routes use `defaultTTL: 0`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.

To clear the cache manually, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).

### File options

Use `fileOptions` to add headers to matching static files (Stacktape applies its `Cache-Control` rules last):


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

  return {
    resources: {
      web
    }
  };
});
```


### CDN caching

Use `cdn.defaultCachingOptions` or `cdn.pathCachingOverrides` to tune edge caching per path (for example, `maxTTL: 0` on `/api/*` so origin cache headers never cache API responses at the edge):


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

  return {
    resources: {
      web
    }
  };
});
```


## Request routing and security

- **Static files**: prerendered pages, `public/`, and `_nuxt/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html` or `about.html`) without invoking Lambda. When a server route shares a directory with static files, CloudFront checks S3 first and falls back to Lambda. Non-`GET`/`HEAD` requests always hit Lambda, and on paths with custom cache policies only files come from S3.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda checks; direct hits to the function URL return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **Runtime and concurrency**: configure `serverLambda.runtime` (default `nodejs24.x`) and `serverLambda.reservedConcurrency`.

## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR Lambda. Use `iamRoleStatements` for AWS permissions outside `connectTo`. See [connecting resources](/configuration/connecting-resources).


Example (TypeScript):

```typescript
import { defineConfig, NuxtWeb, Bucket } from 'stacktape';

export default defineConfig(() => {
  const uploads = new Bucket({});

  const web = new NuxtWeb({
    appDirectory: './apps/web',
    connectTo: [uploads]
  });

  return {
    resources: {
      uploads,
      web
    }
  };
});
```


`connectTo: [uploads]` grants read, write, and delete access on the [S3 bucket](/resources/storage/s3-bucket) and injects `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN`. For VPC-only databases or Redis, also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

Use `environment` for runtime config, [resource parameters](/configuration/referenceable-parameters) such as `uploads.name`, and [`$Secret()`](/configuration/secrets) (create secrets in **Configuration → Secrets → New secret** or via [`stacktape secret set`](/cli/secret-set)):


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

  return {
    resources: {
      web
    }
  };
});
```


## Logging

View SSR logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs). Configure CloudWatch retention (default `180` days), [log forwarding](/observability/log-forwarding), or disabling under `serverLambda.logging`.

## FAQ

### What does Stacktape create for a Nuxt app, and how does SSR run?

Stacktape builds Nuxt with the Nitro `aws-lambda` preset and deploys one SSR Lambda, one S3 bucket for static assets, and a CloudFront CDN in front of both. Track spend under **Costs → AWS spend** (see [cost dashboards](/managing-costs/dashboards)).

### Can I use Nuxt API routes (Nitro server routes)?

Yes. Nitro server routes supported by the `aws-lambda` preset run on the SSR Lambda behind CloudFront. Set `minTTL: 0`, `defaultTTL: 0`, and `maxTTL: 0` in `cdn.pathCachingOverrides` for API paths if responses might carry cache headers.

### When should I use static hosting instead of the Nuxt resource?

Use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'nuxt-static-website'` when the site is fully prerendered and needs no SSR or Nitro server routes.

### Why can't the SSR function reach my database or Redis cache?

The SSR Lambda runs outside the VPC by default, so it cannot reach [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Add `serverLambda.joinDefaultVpc: true` alongside `connectTo`, and enable `stackConfig.nat` if SSR also calls external APIs.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
