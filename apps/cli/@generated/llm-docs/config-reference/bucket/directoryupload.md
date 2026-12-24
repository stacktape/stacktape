# DirectoryUpload API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { DirectoryUploadFilter } from 'stacktape';

type DirectoryUpload = {
  /** Path to the local directory to upload (relative to project root). */
  directoryPath: string;
  /** Disable faster uploads via S3 Transfer Acceleration. Saves a small per-GB cost. */
  disableS3TransferAcceleration?: boolean;
  /** Glob patterns for files to skip during upload (relative to `directoryPath`). */
  excludeFilesPatterns?: Array<string>;
  /** Set HTTP headers or tags on files matching specific patterns. */
  fileOptions?: Array<DirectoryUploadFilter>;
  /** Preset for HTTP caching headers, optimized for your frontend framework. */
  headersPreset?: "astro-static-website" | "gatsby-static-website" | "nuxt-static-website" | "single-page-app" | "static-website" | "sveltekit-static-website";
};
```

## Property: `directoryPath`

- Required: yes
- Type: `string`

Path to the local directory to upload (relative to project root).

The bucket will mirror this directory exactly — existing files not in the directory are deleted.

## Property: `disableS3TransferAcceleration`

- Required: no
- Type: `boolean`
- Default: `false`

Disable faster uploads via S3 Transfer Acceleration. Saves a small per-GB cost.

## Property: `excludeFilesPatterns`

- Required: no
- Type: `Array<string>`

Glob patterns for files to skip during upload (relative to `directoryPath`).

## Property: `fileOptions`

- Required: no
- Type: `Array<DirectoryUploadFilter>`

Set HTTP headers or tags on files matching specific patterns.

## Property: `headersPreset`

- Required: no
- Type: `string: "astro-static-website" | "gatsby-static-website" | "nuxt-static-website" | "single-page-app" | "static-website" | "sveltekit-static-website"`

Preset for HTTP caching headers, optimized for your frontend framework.

**`single-page-app`**: Browsers check HTML on each use and keep `static/` and framework scripts, styles and
fonts for a year. Other files, such as Vite's `assets/`, get no cache header. For React/Vue/Angular SPAs.
**`static-website`**: CDN-cached; browsers check everything on each use except the scripts, styles and fonts in
framework folders (`_astro/`, `_nuxt/`, `_next/static/`). For generic static sites.
**`astro-static-website`** / **`sveltekit-static-website`** / **`nuxt-static-website`**: Framework-specific
caching (hashed build assets cached forever, HTML always fresh).

Override individual files with `fileOptions`.
