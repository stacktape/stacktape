# Remix

`remix-web` deploys a Remix app with streaming SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.


## When to use

- **Server-rendered Remix apps**: loaders, actions, and SSR routes on AWS Lambda.
- **Monorepos**: point `appDirectory` at the workspace containing `vite.config.ts` (or `remix.config.js`).

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting).
- **Custom long-lived Node/Express servers**: use a [web service](/resources/compute/web-service).
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).

## Basic example

`appDirectory` defaults to `.` and should point to the directory containing `vite.config.ts` (or `remix.config.js`):


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new RemixWeb({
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

Stacktape runs `remix vite:build` (`@remix-run/dev vite:build`) on deploy and `remix vite:dev` during [`stacktape dev`](/local-development/dev-mode-overview). Override with `buildCommand` or `dev.command` (`dev.command` runs in `appDirectory` and doesn't affect deployed builds):


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    buildCommand: 'pnpm --filter web build'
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
import { defineConfig, RemixWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 15
    }
  });

  return {
    resources: {
      web
    }
  };
});
```


When connecting to [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode, you must also set `serverLambda.joinDefaultVpc: true`, or validation fails. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if loaders or actions call external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).

## Static files and CDN

By default, `assets/**` gets `Cache-Control: public,max-age=31536000,immutable`, other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`, and SSR routes use `defaultTTL: 0`. Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`.

To clear cached files manually, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).

Use `fileOptions` for extra headers on static files (Stacktape applies its `Cache-Control` rules last) and `cdn` for SSR caching or security headers.

## Domains and firewall

`customDomains` attaches hostnames to CloudFront (omit `https://`), and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'`. CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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


## Request routing and security

- **Static files**: prerendered pages, `public/`, and `assets/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html` or `about.html`) without invoking Lambda. Where a server route shares a directory with static files, CloudFront checks S3 first and falls back to Lambda. Non-`GET`/`HEAD` requests always hit Lambda, and on paths with custom cache policies only files come from S3.
- **Response streaming**: Lambda streams HTML as it renders, supporting responses larger than Lambda's 6 MB buffered limit.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda checks; direct hits to the function URL return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **Runtime and concurrency**: configure `serverLambda.runtime` (default `nodejs24.x`) and `serverLambda.reservedConcurrency`.

## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function. Use `iamRoleStatements` for AWS permissions outside `connectTo`. See [connecting resources](/configuration/connecting-resources).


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
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase,
      web
    }
  };
});
```


Here, the SSR function receives `STP_MAIN_DATABASE_CONNECTION_STRING` and the other [database parameters](/resources/databases/relational-database#connecting-from-workloads). If you lock the database to `vpc` or `scoping-workloads-in-vpc` (or connect to [Redis](/resources/databases/redis)), also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

`environment` sets runtime variables on the SSR Lambda (browser values must be handled by your build). Create secrets in **Configuration → Secrets → New secret** or via [`stacktape secret set`](/cli/secret-set) and reference with [`$Secret()`](/configuration/secrets):


Example (TypeScript):

```typescript
import { defineConfig, RemixWeb, $Secret } from 'stacktape';

export default defineConfig(() => {
  const web = new RemixWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', API_KEY: $Secret('my-api-key') }
  });

  return {
    resources: {
      web
    }
  };
});
```


## Logging

View SSR logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs). Configure CloudWatch retention (default `180` days) or [log forwarding](/observability/log-forwarding) under `serverLambda.logging`:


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

  return {
    resources: {
      web
    }
  };
});
```


## FAQ

### Does the Remix resource expose edge Lambda or response streaming options?

Responses always stream from the regional SSR Lambda (no toggle needed), and there is no Lambda@Edge option. If you need a custom long-lived server process, use a [web service](/resources/compute/web-service).

### How much does hosting Remix on Lambda and CloudFront cost?

AWS bills Lambda invocations and duration for SSR, S3 storage and requests for static assets, and CloudFront requests and data transfer. Track spend under **Costs → AWS spend** (see [cost dashboards](/managing-costs/dashboards)).

### When should I use static hosting instead of the Remix resource?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and doesn't need SSR, loaders, or actions.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
