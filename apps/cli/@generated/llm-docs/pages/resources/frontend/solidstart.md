# SolidStart

`solidstart-web` builds a SolidStart app with the Nitro `aws-lambda` preset and deploys AWS Lambda for SSR and server functions, S3 for static assets, and a CloudFront CDN.


## When to use

- **Server-rendered SolidStart apps**: dynamic pages and server functions running on AWS Lambda.
- **Monorepos**: point `appDirectory` at the SolidStart workspace.

## When NOT to use

- **Static-only sites**: use [static hosting](/resources/frontend/static-hosting).
- **Custom long-lived servers or WebSockets**: use a [web service](/resources/compute/web-service).
- **Standalone backend APIs**: use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service).
- **Other frameworks**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).

## Basic example

`appDirectory` defaults to `.` and should point to the SolidStart directory containing `package.json` and the Vite config:


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';
export default defineConfig(() => {
  const web = new SolidStartWeb({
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

Stacktape runs `vite build` (`NITRO_PRESET=aws-lambda`) on deploy and `vite dev` during [`stacktape dev`](/local-development/dev-mode-overview). SolidStart 1 apps with an `app.config.*` file use `vinxi build` and `vinxi dev` automatically.

Override with `buildCommand` or `dev.command` (both run in `appDirectory`):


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
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    serverLambda: {
      memory: 2048,
      timeout: 25
    }
  });

  return {
    resources: {
      web
    }
  };
});
```


- Set `serverLambda.joinDefaultVpc: true` when connecting to [Redis](/resources/databases/redis) or databases in `vpc` / `scoping-workloads-in-vpc` mode. Joining the VPC removes direct internet access, so enable `stackConfig.nat` if SSR also calls external APIs (see [VPC and networking](/configuration/connecting-resources#vpc-and-networking)).
- View SSR logs in the Console on the resource's **Logs** tab (or **Observability → Logs**), or run [`stacktape logs`](/cli/logs). Adjust retention or [log forwarding](/observability/log-forwarding) under `serverLambda.logging`.

## Custom domains and firewall

`customDomains` attaches hostnames to CloudFront (omit `https://`), and `useFirewall` attaches a [web application firewall](/resources/security/web-application-firewall) with `scope: 'cdn'` (WAF bills per web ACL, rule, and request). CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the steps to copy records, switch nameservers, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` for Route 53, or pass your own `us-east-1` `customCertificateArn` with `disableDnsRecordCreation: true` for external DNS. See [custom domains](/resources/networking/custom-domains).

If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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


## Static files

By default, `_build/**` gets `Cache-Control: public,max-age=31536000,immutable` and other static files get `public,max-age=0,s-maxage=31536000,must-revalidate`. Use `fileOptions` to add other headers to files matching `includePattern` (Stacktape applies its `Cache-Control` rules last, so the `assets/**` rule below leaves the default revalidation header in place).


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

  return {
    resources: {
      web
    }
  };
});
```


Only mark assets immutable when their URLs change with their contents.

## CDN

SSR routes default to `defaultTTL: 0`, and Stacktape invalidates CloudFront after every deploy unless `cdn.disableInvalidationAfterDeploy: true`. To clear cached files manually, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**).

Use `cdn.defaultCachingOptions` and `cdn.pathCachingOverrides` to cache infrequently changing SSR pages at the edge (CloudFront uses `defaultTTL` when responses omit `Cache-Control`/`Expires`):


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

  return {
    resources: {
      web
    }
  };
});
```


## Request routing and security

- **Static files**: prerendered pages, `public/`, and `_build/` files serve from S3 via CloudFront (`/about` resolves to `about/index.html` or `about.html`) without invoking Lambda. Where a server route shares a directory with static files, CloudFront checks S3 first and falls back to Lambda. Non-`GET`/`HEAD` requests always hit Lambda, and on paths with custom cache policies only files come from S3.
- **Origin lock**: CloudFront sends a per-stack secret header that Lambda checks; direct hits to the function URL return `403`.
- **Security headers and TLS**: set `cdn.securityHeaders: true` for the AWS managed `SecurityHeadersPolicy` (HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) or `cdn.responseHeadersPolicyId` for a custom policy. Custom domains enforce TLS 1.2+ (`TLSv1.2_2021`).
- **Runtime and concurrency**: configure `serverLambda.runtime` (default `nodejs24.x`) and `serverLambda.reservedConcurrency`.

## Connecting resources

Add Stacktape resources to `connectTo` to grant IAM permissions, open security groups where needed, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables into the SSR function (see [connecting resources](/configuration/connecting-resources)).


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


`mainDatabase` uses default `internet` accessibility here; if you switch it to `vpc` or `scoping-workloads-in-vpc` (or connect to [Redis](/resources/databases/redis)), also set `serverLambda.joinDefaultVpc: true`.

## Environment variables

Use `environment` for explicit SSR runtime values, [resource parameters](/configuration/referenceable-parameters) such as `mainDatabase.host`, and [`$Secret()`](/configuration/secrets) (create secrets in **Configuration → Secrets → New secret** or via [`stacktape secret set`](/cli/secret-set)):


Example (TypeScript):

```typescript
import { defineConfig, SolidStartWeb } from 'stacktape';

export default defineConfig(() => {
  const web = new SolidStartWeb({
    appDirectory: './apps/web',
    environment: { APP_ENV: 'production', PUBLIC_API_URL: 'https://api.example.com' }
  });

  return {
    resources: {
      web
    }
  };
});
```


## FAQ

### How do I connect to a database from SolidStart server functions?

Add the [database](/resources/databases/relational-database) to `connectTo` and read `process.env.STP_<RESOURCE_NAME>_CONNECTION_STRING` (Aurora also injects `STP_<RESOURCE_NAME>_READER_HOST` and `STP_<RESOURCE_NAME>_READER_CONNECTION_STRING`). If the database uses `vpc` or `scoping-workloads-in-vpc` accessibility, also set `serverLambda.joinDefaultVpc: true`.

### When should I use static hosting instead of the SolidStart resource?

Use [static hosting](/resources/frontend/static-hosting) when your site exports static files and needs no SSR or server functions. Track deployed AWS spend under **Costs → AWS spend** (see [cost dashboards](/managing-costs/dashboards)).

### When should I use a web service instead of the SolidStart resource?

Use a [web service](/resources/compute/web-service) when you need a persistent container server or long-lived WebSockets rather than Lambda SSR.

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
| `releaseCommand` | no | `ReleaseCommand \| string` | - |
| `serverLambda` | no | `SsrWebServerLambdaConfig` | - |
| `useFirewall` | no | `string` | - |
