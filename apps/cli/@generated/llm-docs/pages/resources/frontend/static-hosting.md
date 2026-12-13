# Static Hosting

`hosting-bucket` uploads static frontend files to S3 and serves them through a CloudFront CDN. Use it for static sites, SPAs, and prerendered framework builds that produce a directory of HTML, CSS, JS, and assets with no server process.

## When to use

Stacktape runs your optional build command, uploads `uploadDirectoryPath` on every deploy, and applies the selected caching and routing preset.

- **Vite, React, Vue, or Angular SPAs**: use `hostingContentType: 'single-page-app'` so client-side routes like `/about` serve `index.html`.
- **Static marketing or docs sites**: keep the default `static-website` preset so HTML stays fresh after each deploy.
- **Static Astro, SvelteKit, Nuxt, or Gatsby builds**: use the framework preset for long-lived asset caching and HTML revalidation.
- **Deploy-time frontend config**: use `injectEnvironment` to expose public values such as API URLs without a second build. Add `writeDotenvFilesTo` if you also want a local file.

## When NOT to use

- **Server-rendered apps**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).
- **APIs or backend services**: use a [web service](/resources/compute/web-service), [Lambda function](/resources/compute/lambda-function), or [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Object storage without a website**: use an [S3 bucket](/resources/storage/s3-bucket).
- **Multi-origin CDN routing**: use a dedicated [CDN](/resources/networking/cdn) when routing multiple origins is the main job.

## Basic example

This builds a Vite-style SPA, uploads `./dist`, and enables `single-page-app` routing so refreshes on client-side routes work.


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';
export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './dist',
    build: {
      command: 'npm run build'
    },
    dev: {
      command: 'npm run dev'
    },
    hostingContentType: 'single-page-app'
  });

  return {
    resources: { website }
  };
});
```


`uploadDirectoryPath` is uploaded on every deploy. `build.command` runs during packaging, and `dev.command` is used by `stacktape dev`.

## Build and dev

`build` runs during deployment packaging and `dev` runs during `stacktape dev`. Both take a required `command` and an optional `workingDirectory` (default: project root). Commands run through the system shell, so chained commands like `npm ci && npm run build` work as written. When `workingDirectory` has its own `package.json`, Stacktape installs its dependencies before running the build.

Skip `build` if `uploadDirectoryPath` is already built before Stacktape runs (for example, by an earlier CI step).


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './apps/site/dist',
    build: {
      command: 'npm run build',
      workingDirectory: './apps/site'
    },
    dev: {
      command: 'npm run dev',
      workingDirectory: './apps/site'
    }
  });

  return { resources: { website } };
});
```


Set `uploadDirectoryPath` relative to the project root even if the build runs in a different `workingDirectory`.

## Content presets

`hostingContentType` selects caching and routing behavior (default: `static-website`):

| Preset | Best fit | Behavior |
|--------|----------|----------|
| `static-website` | Multi-page static sites | Browsers revalidate files on each use. Shared caches can keep them for up to a year. |
| `single-page-app` | React, Vue, Angular, Vite, Webpack SPAs | Serves `index.html` for client-side routes. Browsers revalidate HTML and cache `static/**` as immutable for a year. |
| `astro-static-website` | Static Astro output | Caches `_astro/**` as immutable for a year. Browsers revalidate HTML. |
| `sveltekit-static-website` | Static SvelteKit output | Caches `_app/**` as immutable for a year. Browsers revalidate HTML. |
| `nuxt-static-website` | Static Nuxt output | Caches `_nuxt/**` as immutable for a year. Browsers revalidate HTML. |
| `gatsby-static-website` | Gatsby static output | Browsers revalidate HTML, page data, `app-data.json`, and `sw.js`. Static assets, other JavaScript, and CSS get a one-year immutable cache policy. |

Use `fileOptions` to override HTTP headers (such as `Cache-Control`) on specific glob patterns while keeping the preset for everything else.


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const docs = new HostingBucket({
    uploadDirectoryPath: './public',
    hostingContentType: 'static-website',
    indexDocument: '/index.html',
    errorDocument: '/404.html'
  });

  return { resources: { docs } };
});
```


`indexDocument` sets the file served for `/` (default: `/index.html`). `errorDocument` sets the file served for 404 responses (must exist in `uploadDirectoryPath`). Set `disableUrlNormalization: true` to turn off clean URL rewrites like `/about` → `/about.html`.

## Custom domains

Attach custom hostnames to the CloudFront distribution with `customDomains` (without `https://`). For Route 53, run `stacktape domain add --region <your region>` and enter the full hostname (such as `www.example.com`) before deploying. If the command creates a hosted zone, copy any existing DNS records there before changing the nameservers at your registrar. Once DNS resolves through Route 53, rerun the command to request any missing certificates. CloudFront needs an issued certificate in `us-east-1` before the deploy can proceed.

To keep DNS at another provider, request an ACM certificate in `us-east-1` yourself, set `customCertificateArn` and `disableDnsRecordCreation: true`, and point your subdomain at CloudFront with a CNAME. For a root domain, use an alias or CNAME flattening if your provider supports it. See [custom domains](/resources/networking/custom-domains) for both paths.


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './dist',
    customDomains: [
      {
        domainName: 'www.example.com'
      }
    ]
  });

  return { resources: { website } };
});
```


## Environment injection

Expose deploy-time values (such as API URLs or Cognito User Pool IDs) to frontend code without a second build:

- `injectEnvironment` injects a `<script>` tag into uploaded HTML files defining `window.STP_INJECTED_ENV.VARIABLE_NAME`.
- `writeDotenvFilesTo` writes the resolved `injectEnvironment` values to `.env.<stage>` (for example `.env.production`) in the specified directory, merging with existing keys if the file already exists.


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './dist',
    injectEnvironment: {
      PUBLIC_API_URL: 'https://api.example.com'
    },
    writeDotenvFilesTo: './dist'
  });

  return { resources: { website } };
});
```


Stacktape writes `.env.<stage>` locally after the upload. Only put public values in `injectEnvironment` because visitors can read them in the HTML.

In dev mode, `stacktape dev` resolves `injectEnvironment` and passes the values to the `dev.command` server as environment variables. A `$ResourceParam` of a function or container resolves to the URL that dev mode runs it at. The values are also written to `.env.local` in the dev `workingDirectory` (the project root by default), inside a block between `# >>> stacktape dev` and `# <<< stacktape dev <<<` marker lines. Each start rewrites only that block, so your own lines in the file stay. The block names the stage that wrote it: while that stage's dev session runs the app, a dev session of another stage in the same directory leaves the block unchanged and passes its own values only as environment variables. A hosting bucket has no `connectTo`, so it doesn't automatically receive database credentials.

Bundlers expose only prefixed variables to browser code, for example `VITE_` in Vite. Name the variables accordingly, such as `VITE_API_URL: $ResourceParam('api', 'url')`, and read them with `import.meta.env.VITE_API_URL`.

## Routing

`routeRewrites` forwards specific URL patterns to other origins, such as `/api/*` to an HTTP API Gateway or Lambda function. Rules are evaluated in order (first match wins), and unmatched requests go to the bucket. See the [API reference](#api-reference) for `CdnRouteRewrite` fields.

Use `routeRewrites` when a static site needs a few backend paths under the same hostname. For larger APIs, give the backend its own domain or use an SSR framework resource.

## Edge functions

`edgeFunctions` attaches [edge Lambda functions](/resources/compute/edge-function) to CDN requests (`onRequest`, before cache lookup and bucket forwarding) and responses (`onResponse`, before returning to the viewer) for URL rewrites, auth checks, A/B testing, or header modifications. Keep general application logic in regular [Lambda functions](/resources/compute/lambda-function) or backend services where debugging and dependencies are simpler. See the [API reference](#api-reference) for `EdgeFunctionsConfig`.

## Firewall

Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'` to filter traffic at the CloudFront edge (especially useful when the same hostname also proxies API paths via `routeRewrites`).

## File uploads

`excludeFilesPatterns` skips files relative to `uploadDirectoryPath` during upload (for example, sourcemaps or `.DS_Store`).


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './dist',
    excludeFilesPatterns: ['**/*.map', '**/.DS_Store']
  });

  return { resources: { website } };
});
```


Uploaded files are served publicly through CloudFront, so never store secrets inside `uploadDirectoryPath`.

## FAQ

### Which build output directory should I upload?

Point `uploadDirectoryPath` at your build output folder (such as `./dist`, `./build`, or `./out`), relative to the project root. If your build runs in a subdirectory via `build.workingDirectory`, `uploadDirectoryPath` still points from the project root to that output folder.

### Which hostingContentType should I choose?

Use `single-page-app` for client-routed SPAs (React, Vue, Angular, Vite, Webpack) so direct visits and refreshes on routes like `/about` serve `index.html` and files under `static/` are cached for a year. Keep the default `static-website` for multi-page static sites, or pick the matching preset for static Astro, SvelteKit, Nuxt, or Gatsby builds.

### Why does my custom domain fail to provision?

For Route 53 domains, the domain must have a Route 53 hosted zone in your AWS account with an issued `us-east-1` certificate: run `stacktape domain add` and wait for **Issued** before deploying. If DNS lives outside Route 53, set `disableDnsRecordCreation: true` and pass your own `us-east-1` `customCertificateArn`. See [custom domains](/resources/networking/custom-domains).

### Can static hosting inject environment variables without rebuilding?

Yes. `injectEnvironment` writes values into uploaded HTML as `window.STP_INJECTED_ENV.VARIABLE_NAME`, and `writeDotenvFilesTo` writes those `injectEnvironment` values to `.env.<stage>` in the target directory (merging with existing keys). Only pass public client-side config here; keep backend secrets in [secrets](/configuration/secrets).

### How much does S3 and CloudFront static hosting cost?

AWS bills S3 storage and requests plus CloudFront requests and data transfer by usage, with no fixed server fee. Track deployed spend in [cost dashboards](/managing-costs/dashboards).

### Static hosting vs S3 bucket: which should I use?

Use [static hosting](/resources/frontend/static-hosting) for websites (build command, CDN, caching presets, SPA routing, custom domains, env injection). Use an [S3 bucket](/resources/storage/s3-bucket) for general object storage such as user uploads, backups, or private files.

### Can I route API requests from a static site?

Yes. Add `routeRewrites` entries to forward paths like `/api/*` to an HTTP API Gateway, Lambda function, or other origin (evaluated in order; unmatched paths go to the bucket). See the [API reference](#api-reference) for `CdnRouteRewrite` fields.

## API Reference


### Definition: `HostingBucketProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/hosting-bucket` with definition name `HostingBucketProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `uploadDirectoryPath` | yes | `string` | - |
| `build` | no | `HostingBucketBuild` | - |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `dev` | no | `HostingBucketBuild` | - |
| `disableUrlNormalization` | no | `boolean` | `false` |
| `edgeFunctions` | no | `EdgeFunctionsConfig` | - |
| `errorDocument` | no | `string` | - |
| `excludeFilesPatterns` | no | `Array<string>` | - |
| `fileOptions` | no | `Array<DirectoryUploadFilter>` | - |
| `hostingContentType` | no | `string: "astro-static-website" \| "gatsby-static-website" \| "nuxt-static-website" \| "single-page-app" \| "static-website" \| "sveltekit-static-website"` | `static-website` |
| `indexDocument` | no | `string` | `/index.html` |
| `injectEnvironment` | no | `Array<EnvironmentVar>` | - |
| `routeRewrites` | no | `Array<CdnRouteRewrite>` | - |
| `useFirewall` | no | `string` | - |
| `writeDotenvFilesTo` | no | `string` | - |


## Referenceable parameters


## Referenceable Parameters: `hosting-bucket`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the bucket | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the bucket | `$ResourceParam("<<resource-name>>", "arn")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |
