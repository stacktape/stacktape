# HostingBucketProps API Reference

Resource type: `hosting-bucket`

## TypeScript definition

```typescript
import type { CdnRouteRewrite, DirectoryUploadFilter, DomainConfiguration, EdgeFunctionsConfig, EnvironmentVar, HostingBucketBuild } from 'stacktape';

type HostingBucketProps = {
  /** Path to the build output directory (e.g., `dist`, `build`, `out`). */
  uploadDirectoryPath: string;
  /** Build command that produces the files to upload (e.g., `npm run build`). */
  build?: HostingBucketBuild;
  /** Custom domains (e.g., `www.example.com`). Stacktape auto-creates DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Dev server command for local development (e.g., `npm run dev`, `vite`). */
  dev?: HostingBucketBuild;
  /** Disable clean URL normalization (e.g., `/about` → `/about.html`). */
  disableUrlNormalization?: boolean;
  /** Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing). */
  edgeFunctions?: EdgeFunctionsConfig;
  /** Page to show for 404 errors (e.g., `/error.html`). */
  errorDocument?: string;
  /** Glob patterns for files to skip during upload (relative to `uploadDirectoryPath`). */
  excludeFilesPatterns?: Array<string>;
  /** Set HTTP headers (e.g., `Cache-Control`) for files matching specific patterns. */
  fileOptions?: Array<DirectoryUploadFilter>;
  /** Optimizes caching and routing for your type of frontend app. */
  hostingContentType?: "astro-static-website" | "gatsby-static-website" | "nuxt-static-website" | "single-page-app" | "static-website" | "sveltekit-static-website";
  /** Page served for requests to `/`. */
  indexDocument?: string;
  /** Inject deploy-time values into HTML files as `window.STP_INJECTED_ENV.VARIABLE_NAME`. */
  injectEnvironment?: Array<EnvironmentVar>;
  /** Route specific URL patterns to different origins (e.g., `/api/*` → a Lambda function). */
  routeRewrites?: Array<CdnRouteRewrite>;
  /** Name of a `web-app-firewall` resource to protect this site. Must have `scope: cdn`. */
  useFirewall?: string;
  /** Write deploy-time values to a `.env` file in the specified directory. */
  writeDotenvFilesTo?: string;
};
```

## Property: `uploadDirectoryPath`

- Required: yes
- Type: `string`

Path to the build output directory (e.g., `dist`, `build`, `out`).

This folder's contents are uploaded to the bucket on every deploy.

## Property: `build`

- Required: no
- Type: `HostingBucketBuild`

Build command that produces the files to upload (e.g., `npm run build`).

Runs during the packaging phase, in parallel with other resources. Bundle size is shown in deploy logs.

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Custom domains (e.g., `www.example.com`). Stacktape auto-creates DNS records and TLS certificates.

Your domain must be added as a Route53 hosted zone in your AWS account first.

## Property: `dev`

- Required: no
- Type: `HostingBucketBuild`

Dev server command for local development (e.g., `npm run dev`, `vite`).

Used by `stacktape dev`.

## Property: `disableUrlNormalization`

- Required: no
- Type: `boolean`
- Default: `false`

Disable clean URL normalization (e.g., `/about` → `/about.html`).

## Property: `edgeFunctions`

- Required: no
- Type: `EdgeFunctionsConfig`

Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing).

`onRequest`: Before cache lookup and before forwarding to the bucket.
`onResponse`: Before returning the response to the client.

## Property: `errorDocument`

- Required: no
- Type: `string`

Page to show for 404 errors (e.g., `/error.html`).

## Property: `excludeFilesPatterns`

- Required: no
- Type: `Array<string>`

Glob patterns for files to skip during upload (relative to `uploadDirectoryPath`).

## Property: `fileOptions`

- Required: no
- Type: `Array<DirectoryUploadFilter>`

Set HTTP headers (e.g., `Cache-Control`) for files matching specific patterns.

## Property: `hostingContentType`

- Required: no
- Type: `string: "astro-static-website" | "gatsby-static-website" | "nuxt-static-website" | "single-page-app" | "static-website" | "sveltekit-static-website"`
- Default: `static-website`

Optimizes caching and routing for your type of frontend app.

**`single-page-app`**: For React, Vue, Angular, or any SPA built with Vite/Webpack.
Enables client-side routing (e.g., `/about` serves `index.html`). Browsers check HTML on each
use and keep `static/` for a year. Files in other folders, such as Vite's `assets/`, get no cache header:
add a `fileOptions` rule for them.

**`static-website`** (default): For multi-page static sites. All files are CDN-cached, and browsers check for a
new version on each use, so users always see the latest content after a deploy. Only the
scripts, styles and fonts in framework folders (`_astro/`, `_nuxt/`, `_next/static/`) are browser-cached for a year.

**`astro-static-website`** / **`sveltekit-static-website`** / **`nuxt-static-website`**:
Framework-specific presets that cache hashed build assets (`_astro/`, `_app/immutable/`, `_nuxt/`)
indefinitely while keeping HTML fresh.

**`gatsby-static-website`**: Gatsby-specific caching following their recommendations.

You can override any preset's behavior using `fileOptions`. If every file in a folder gets a new name when its
content changes, mark the folder as `immutable` there.

## Property: `indexDocument`

- Required: no
- Type: `string`
- Default: `/index.html`

Page served for requests to `/`.

## Property: `injectEnvironment`

- Required: no
- Type: `Array<EnvironmentVar>`

Inject deploy-time values into HTML files as `window.STP_INJECTED_ENV.VARIABLE_NAME`.

Useful for making API URLs, User Pool IDs, and other dynamic values
available to your frontend JavaScript without rebuilding.

For example, the browser can read an injected `API_URL` with `window.STP_INJECTED_ENV.API_URL`.
These values are public because they are written into the HTML.

## Property: `routeRewrites`

- Required: no
- Type: `Array<CdnRouteRewrite>`

Route specific URL patterns to different origins (e.g., `/api/*` → a Lambda function).

Evaluated in order; first match wins. Unmatched requests go to the bucket.

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this site. Must have `scope: cdn`.

## Property: `writeDotenvFilesTo`

- Required: no
- Type: `string`

Write deploy-time values to a `.env` file in the specified directory.

Merges with existing `.env` content if the file already exists.
