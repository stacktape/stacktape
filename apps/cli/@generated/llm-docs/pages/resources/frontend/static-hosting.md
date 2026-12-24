# Static Hosting

`hosting-bucket` uploads static frontend files to S3 and serves them through CloudFront. Use it for static sites, SPAs, and prerendered framework builds that output HTML, CSS, JS, and assets with no server process.

## When to use

- **SPAs (Vite, React, Vue, Angular)**: use `hostingContentType: 'single-page-app'` so client-side routes like `/about` serve `index.html`.
- **Static marketing or docs sites**: keep the default `static-website` preset so HTML revalidates after each deploy.
- **Static framework builds (Astro, SvelteKit, Nuxt, Gatsby)**: pick the matching preset for 1-year immutable asset caching and HTML revalidation.
- **Deploy-time frontend config**: use `injectEnvironment` to expose public values (like API URLs) without rebuilding.

## When NOT to use

- **Server-rendered apps**: use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), or [Remix](/resources/frontend/remix).
- **APIs or backends**: use a [web service](/resources/compute/web-service), [Lambda function](/resources/compute/lambda-function), or [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Non-website object storage**: use an [S3 bucket](/resources/storage/s3-bucket).
- **Multi-origin CDN routing**: use a dedicated [CDN](/resources/networking/cdn).

## Basic example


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
    resources: {
      website
    }
  };
});
```


Stacktape runs `build.command` during packaging, uploads `uploadDirectoryPath` on every deploy, and runs `dev.command` during `stacktape dev`.

## Build and dev

`build` runs during packaging and `dev` runs during [`stacktape dev`](/local-development/dev-mode-overview). Both take a `command` (run through the system shell, so chained commands like `npm ci && npm run build` work) and an optional `workingDirectory` (default: project root). When `workingDirectory` contains its own `package.json`, Stacktape installs its dependencies before building.

Skip `build` if an earlier CI step already produces `uploadDirectoryPath`.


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

  return {
    resources: {
      website
    }
  };
});
```


`uploadDirectoryPath` is always resolved relative to the project root, even when `build.workingDirectory` points to a subdirectory.

## Content presets

`hostingContentType` configures caching and routing (default: `static-website`):

| Preset | Best fit | Caching and routing |
|--------|----------|---------------------|
| `static-website` | Multi-page static sites | Browsers revalidate on each use, except framework scripts, styles, and fonts, which they keep for 1 year; shared caches hold up to 1 year. |
| `single-page-app` | React, Vue, Angular, Vite, Webpack SPAs | Serves `index.html` for client-side routes; browsers revalidate HTML; caches `static/**` and framework scripts, styles, and fonts immutable for 1 year; other files get no cache header. |
| `astro-static-website` | Static Astro builds | Caches `_astro/**` immutable for 1 year; browsers revalidate HTML. |
| `sveltekit-static-website` | Static SvelteKit builds | Caches `_app/immutable/**` immutable for 1 year; browsers revalidate HTML and the rest of `_app/`. |
| `nuxt-static-website` | Static Nuxt builds | Caches `_nuxt/**` immutable for 1 year; browsers revalidate HTML and `_nuxt/builds/**`. |
| `gatsby-static-website` | Static Gatsby builds | Revalidates HTML, page data, `app-data.json`, and `sw.js`; caches static assets, JS, and CSS immutable for 1 year. |

Framework scripts, styles, and fonts are the JS, CSS, and font files in `_astro/`, `_next/static/`, `_app/immutable/`, and `_nuxt/`. Their file names change when the content changes. Images and HTML in these folders can keep their name, so the two generic presets leave them out: Astro, for example, names an optimized remote image after its URL and size. `astro-static-website` caches those images for a year too. If you use it and replace such a picture, give it a new URL, or returning visitors keep the old one.

Stacktape doesn't recognize hashed names in other folders, so the JS and CSS that Vite and Angular build get no cache header by default. For Vite, add one `fileOptions` rule for `assets/`:


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const web = new HostingBucket({
    uploadDirectoryPath: './dist',
    hostingContentType: 'single-page-app',
    fileOptions: [
      {
        includePattern: 'assets/**/*',
        headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }]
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


Vite copies `public/assets/` into the same folder without adding a hash. Move those files to another folder first: browsers don't ask for an immutable file again for a year, even after you deploy a new version.

Use `fileOptions` to override HTTP headers (such as `Cache-Control`) on matching glob patterns.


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

  return {
    resources: {
      docs
    }
  };
});
```


- `indexDocument` sets the file served for `/` (default `/index.html`).
- `errorDocument` sets the 404 page (must exist in `uploadDirectoryPath`).
- `disableUrlNormalization: true` disables clean URL rewrites (`/about` → `/about.html`).

To clear cached files manually after a deploy, open **Projects → `<project>` → `<stage>` → `<resource>` → CDN** in the Console and click **Clear cache** (**Everything** or **Some paths**). The same tab shows edge status, served domains, and **Recent cache clears**.

## Custom domains

Attach custom hostnames to CloudFront with `customDomains` (omit `https://`). CloudFront requires an issued ACM certificate in `us-east-1`.

1. **Console (Route 53 or external DNS)**: open **Configuration → Domains**, click **Add domain**, and choose **Move DNS to Route 53** (follow the setup steps to copy records, switch nameservers at your registrar, and click **Request certificates**) or **Keep DNS where it is**.
2. **CLI alternative**: run `stacktape domain add --region <your region>` and enter the hostname to set up the Route 53 zone and request certificates; for external DNS, provide your own `us-east-1` `customCertificateArn` and set `disableDnsRecordCreation: true`.

See [custom domains](/resources/networking/custom-domains) for full DNS and certificate steps. If you don't own a domain yet, you can [buy one through Route 53 in the Console](/resources/networking/custom-domains#buy-a-domain).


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

  return {
    resources: {
      website
    }
  };
});
```


## Environment injection

Pass deploy-time values (such as API URLs or Cognito User Pool IDs) to frontend code without rebuilding:

- `injectEnvironment`: injects a `<script>` tag into uploaded HTML files defining `window.STP_INJECTED_ENV.VARIABLE_NAME`. **Put only public values here** because visitors can read them in the HTML.
- `writeDotenvFilesTo`: writes resolved `injectEnvironment` values to `.env.<stage>` locally after upload (merging with existing keys).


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

  return {
    resources: {
      website
    }
  };
});
```


During `stacktape dev`:

- Stacktape resolves the values in `injectEnvironment` and passes them to `dev.command` as environment variables. For a function or container named `api`, `api.url` points at its local dev URL.
- It also writes a managed block (`# >>> stacktape dev` … `# <<< stacktape dev <<<`) into `.env.local` in the dev `workingDirectory`, preserving your own lines. If another stage's dev session already owns that block, the second session passes its values as environment variables only.
- Prefix variables as your bundler expects (for example `VITE_API_URL: api.url` for Vite's `import.meta.env.VITE_API_URL`). A hosting bucket has no `connectTo`, so it never receives database credentials automatically.

## Routing

`routeRewrites` forwards matching URL patterns (such as `/api/*`) to another origin like an HTTP API Gateway or Lambda function. Rules evaluate in order (first match wins); unmatched paths go to the S3 bucket. See `CdnRouteRewrite` in the [API reference](#api-reference).

The site and its API then share one domain, so the browser needs no CORS:


> Picture: Visitors open www.acme-shop.com, which CloudFront serves. Requests for /api/* go to the HTTP API and its Lambda function api. Every other request gets a file from the site's S3 bucket.


## Edge functions

`edgeFunctions` attaches [edge Lambda functions](/resources/compute/edge-function) to `onRequest` (before cache lookup) and `onResponse` (before returning to the viewer) for URL rewrites, auth checks, A/B testing, or header changes. Keep application logic in regular [Lambda functions](/resources/compute/lambda-function). See `EdgeFunctionsConfig` in the [API reference](#api-reference).

## Firewall

Set `useFirewall` to the name of a [web application firewall](/resources/security/web-application-firewall) resource with `scope: 'cdn'` to filter traffic at the CloudFront edge.

## File uploads

`excludeFilesPatterns` skips matching paths relative to `uploadDirectoryPath` during upload (such as sourcemaps or `.DS_Store`). Uploaded files are served publicly through CloudFront, so never place secrets in `uploadDirectoryPath`.


Example (TypeScript):

```typescript
import { defineConfig, HostingBucket } from 'stacktape';

export default defineConfig(() => {
  const website = new HostingBucket({
    uploadDirectoryPath: './dist',
    excludeFilesPatterns: ['**/*.map', '**/.DS_Store']
  });

  return {
    resources: {
      website
    }
  };
});
```


## FAQ

### Which hostingContentType should I choose?

Use `single-page-app` for client-routed SPAs (React, Vue, Angular, Vite, Webpack) so refreshes on routes like `/about` serve `index.html`. Keep the default `static-website` for multi-page static sites, or pick the preset matching static Astro, SvelteKit, Nuxt, or Gatsby output.

### Can static hosting inject environment variables without rebuilding?

Yes. `injectEnvironment` adds `window.STP_INJECTED_ENV.VARIABLE_NAME` to uploaded HTML files, and `writeDotenvFilesTo` writes `.env.<stage>` locally. Only pass public client-side values; keep private credentials in [secrets](/configuration/secrets).

### Static hosting vs S3 bucket: which should I use?

Use `hosting-bucket` for websites that need builds, CloudFront, caching presets, SPA routing, custom domains, or env injection. Use an [S3 bucket](/resources/storage/s3-bucket) for general object storage such as user uploads, backups, or private files.

### Can I route API requests from a static site?

Yes. Add `routeRewrites` entries to forward paths like `/api/*` to an HTTP API Gateway, Lambda function, or other origin (first matching rule wins; everything else goes to the bucket).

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
