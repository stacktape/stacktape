# SvelteKit

A Stacktape SvelteKit resource deploys a SvelteKit SSR app with a Lambda-based server, S3-backed static assets, and a CloudFront CDN. Use `SvelteKitWeb` when you want to keep the SvelteKit app model while Stacktape manages the AWS hosting shape, including custom domains, environment variables, cache controls, and optional CDN-scoped firewall protection.

## When to use

Use a Stacktape SvelteKitWeb resource when your SvelteKit app needs server-side rendering or other runtime behavior that cannot be exported as static files. The resource is shaped around the standard SvelteKit project layout: Stacktape builds the app, uploads static assets, and runs SSR requests through a Lambda server function.

Common use cases:

- **SSR SvelteKit apps** — pages and endpoints that need request-time rendering or server-side data loading
- **Monorepos** — apps where the SvelteKit workspace lives below the Stacktape config and needs `appDirectory`
- **Custom domains** — public sites that need Route 53 DNS records and TLS certificates managed from Stacktape config
- **Protected frontends** — apps that should be protected at the CDN layer by a [web application firewall](/resources/security/web-application-firewall)
- **Apps using other stack resources** — frontends that need `connectTo` access to databases, buckets, queues, or auth pools

## When NOT to use

A Stacktape SvelteKitWeb resource is not the best fit when the app does not need a SvelteKit SSR runtime. Static-only SvelteKit sites should use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'sveltekit-static-website'`, because an SSR Lambda function adds runtime behavior you are not using.

- **Static-only SvelteKit output** — use a `HostingBucket` with `hostingContentType: 'sveltekit-static-website'` via [static hosting](/resources/frontend/static-hosting) instead of deploying a server Lambda.
- **Non-Svelte frontend frameworks** — use the dedicated resource for [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).
- **Custom container servers** — use a [web-service](/resources/compute/web-service) when you want to run your own containerized HTTP server instead of the SvelteKit Lambda adapter path.
- **Backend APIs without a frontend app** — use a [Lambda function](/resources/compute/lambda-function), [web-service](/resources/compute/web-service), or [HTTP API Gateway](/resources/networking/http-api-gateway) depending on the runtime shape.

## Basic example

A minimal Stacktape SvelteKitWeb config points Stacktape at the SvelteKit app's directory, the one with its `package.json` and Vite config. If the Stacktape config file already lives at the SvelteKit app root, omit `appDirectory`; the default is `.`. In a monorepo, set `appDirectory` to the SvelteKit workspace directory.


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

The `appDirectory` property tells Stacktape where the SvelteKit project lives. Stacktape expects that directory to contain the app's `package.json` and Vite config; for monorepos, point `appDirectory` at the package or workspace that owns the SvelteKit app instead of the repository root.

Keep `appDirectory` boring. Most teams should set it once and leave it alone. If your repository has multiple frontend apps, define one frontend resource per app so each Stacktape resource has a clear build directory, custom domain set, and runtime configuration.

## Build commands

Stacktape uses `vite build` for SvelteKitWeb unless you override the build command. Set `buildCommand` when your package manager, workspace tooling, or build pipeline needs a different command, such as a workspace-scoped package script.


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


Set `buildCommand` when the default `vite build` command is not the command your SvelteKit workspace should run. For dev mode, the `dev` property customizes how `stacktape dev` starts the local SvelteKit dev server; when omitted, Stacktape uses `vite dev`.

## Domains

A Stacktape SvelteKitWeb resource can attach custom domains and let Stacktape manage the DNS record and TLS certificate. The domain must have a Route 53 hosted zone in the AWS account, and the domain name should be written without the `https://` protocol prefix.

Set the domain up once before the first deploy that uses it: run `stacktape domain add --region <your region>` and enter the app's full hostname, such as `www.example.com`, unless an issued certificate already covers it. Point your registrar at the Route 53 hosted zone the command creates for the root domain, and run the command again until the certificates are issued. The CDN needs a certificate in `us-east-1`, which the command requests too. Without an issued certificate, the deploy stops with an error.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point a CNAME at the CloudFront domain. [Custom domains](/resources/networking/custom-domains) covers both paths.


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


For most teams, Stacktape-managed certificates are the right default. Use `customCertificateArn` only when you already need a specific ACM certificate, and use `disableDnsRecordCreation` only when another DNS provider or process owns the DNS record.


> **Info:** Custom domains for SvelteKitWeb require a Route 53 hosted zone in the AWS
  account. If your registrar is not Route 53, the registrar still needs to point
  the domain to the Route 53 hosted zone nameservers.


## Caching and headers

SvelteKitWeb uses a CloudFront CDN in front of the SvelteKit app. The `cdn` property controls cache behavior for SSR routes and specific path patterns, while `fileOptions` sets headers such as `Cache-Control` for static files that match a pattern.

| Concern             | Property      | Use it when                                                                 |
| ------------------- | ------------- | --------------------------------------------------------------------------- |
| SSR route caching   | `cdn`         | You need explicit cache controls for rendered routes or path patterns.      |
| Static file headers | `fileOptions` | You need custom headers for uploaded static files, such as `Cache-Control`. |

Most SvelteKit apps should start with the default CDN behavior and add cache rules only after deciding which routes are safe to cache. Be careful with pages that depend on cookies, authorization headers, or user-specific data; caching those responses broadly can expose stale or incorrect content.

## Environment and access

SvelteKitWeb environment variables are passed to the SSR Lambda function. Use `environment` for explicit runtime configuration, and use `connectTo` when the SvelteKit server needs access to other Stacktape resources such as databases, buckets, queues, topics, or auth pools.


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


When `connectTo` references another resource, Stacktape grants the needed IAM permissions, opens supported network access for databases and Redis, and injects connection variables using the `STP_[RESOURCE_NAME]_[PARAM]` pattern. For example, a connected relational database named `mainDatabase` injects `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, and `STP_MAIN_DATABASE_PORT`; see [connecting resources](/configuration/connecting-resources) for the full matrix.

When `connectTo` does not cover the AWS service you need — for example, calling Amazon Rekognition, Textract, or Bedrock — use `iamRoleStatements` to attach raw IAM policy statements to the SSR Lambda function's execution role. These statements are added alongside any permissions generated by `connectTo`.

## Server Lambda

The `serverLambda` property customizes the Lambda function that handles SvelteKit SSR requests. Use it when the server side of the app needs different memory, timeout, VPC, or logging configuration than the default generated function. The SSR function inherits memory, CPU, timeout, and VPC behavior from [Lambda functions](/resources/compute/lambda-function).

Reach for `serverLambda` only when you have a concrete runtime reason: slow SSR routes, larger server-side dependencies, VPC-only dependencies, or logging requirements. Keep the default for small sites and early stages, because changing Lambda runtime settings adds operational surface without changing the SvelteKit programming model.

## Security

SvelteKitWeb can attach a [web application firewall](/resources/security/web-application-firewall) at the CDN layer with `useFirewall`. `useFirewall` is the name of a separately defined `web-app-firewall` resource, not an inline firewall configuration. The referenced firewall must have `scope: 'cdn'`, because SvelteKitWeb traffic is protected through CloudFront rather than an Application Load Balancer.

Use a CDN-scoped firewall for public production apps that need request filtering before traffic reaches the SSR Lambda function. Skip it for internal previews, low-risk prototypes, or apps already protected by another access layer; firewall rules add configuration and can block legitimate requests if they are too broad.

## Dev mode

The `dev` property configures how [`stacktape dev`](/cli/dev) starts the local SvelteKit dev server. When omitted, Stacktape defaults to `vite dev`. Override `dev` when your project uses a different dev command — for example, a workspace-scoped script or a custom Vite configuration path. Environment variables from `connectTo` and `environment` are injected into the dev server process, so server-side code can reach deployed databases and other resources during local development. See [dev mode](/local-development/dev-mode-overview) for the broader local development workflow.

## FAQ

### When should I use static hosting instead of SvelteKitWeb?

Use SvelteKitWeb when your app needs server-side rendering or runtime endpoints; it deploys a Lambda-based SvelteKit server, S3 static assets, and a CloudFront CDN. If your app can be exported as static files, use [static hosting](/resources/frontend/static-hosting) with `hostingContentType: 'sveltekit-static-website'` instead, which avoids deploying a server Lambda for behavior the site does not use.

### Why does my custom domain fail to provision?

Custom domains for SvelteKitWeb require a Route 53 hosted zone in the AWS account. If your registrar is not Route 53, the registrar must still point the domain at the Route 53 hosted zone nameservers. Write `domainName` without the `https://` prefix; Run `stacktape domain add` first and wait for the `us-east-1` certificate to be issued; Stacktape then creates the DNS record and uses that certificate. See [custom domains](/resources/networking/custom-domains) for the broader model.

### How do SvelteKit environment variables and database access work?

Use `environment` for explicit variables passed to the SSR Lambda function. Use `connectTo` when the SvelteKit server needs access to another Stacktape resource; a database named `mainDatabase` gets variables such as `STP_MAIN_DATABASE_CONNECTION_STRING`. See [connecting resources](/configuration/connecting-resources) for the injected variable pattern.

### How do I protect a SvelteKit app with AWS WAF?

Set `useFirewall` to the name of a separately defined [web application firewall](/resources/security/web-application-firewall) resource. `useFirewall` takes a resource name, not an inline firewall config, and the referenced firewall must have `scope: 'cdn'` because SvelteKitWeb traffic is filtered through CloudFront rather than an Application Load Balancer.

### How much does SvelteKit hosting on AWS cost?

A SvelteKitWeb app uses Lambda for SSR execution, S3 for static asset storage, and CloudFront for CDN delivery. AWS billing therefore depends on server invocation volume and duration, stored assets, request counts, and data transfer. Use [managing costs](/managing-costs/overview) to track deployed stack spend.

### Should I use SvelteKitWeb or a web-service?

Use SvelteKitWeb when you want Stacktape to deploy the SvelteKit SSR app through the Lambda, S3, and CloudFront path described by the resource. Use a [web-service](/resources/compute/web-service) when you want to run a custom containerized HTTP server and control the server process directly.

### How do I configure SvelteKitWeb in a monorepo?

Set `appDirectory` to the SvelteKit app's directory, such as `./apps/web`. Keep framework-specific build scripts inside that workspace, then override `buildCommand` only when the default `vite build` command is not the right command for that workspace.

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
