# S3 Bucket

A Stacktape `Bucket` creates an Amazon S3 bucket for files, images, backups, and pipeline data. S3 provides 99.999999999% (eleven nines) durability and bills per GB stored, per request, and for data transfer out, with no minimum commitment.

## When to use

- **User uploads:** profile images, documents, and videos.
- **Application assets:** exports, generated reports, and processed files.
- **Data pipelines:** raw inputs, intermediate files, and outputs.
- **Backups and archives:** database snapshots, audit logs, and compliance data.
- **Frontend build output:** static assets deployed alongside an API.

## When NOT to use

| Use case | Better option |
|---|---|
| Static website or SPA | [HostingBucket](/resources/frontend/static-hosting) (bundles CDN, SPA routing, and index handling) |
| Next.js, Astro, Nuxt, or other SSR apps | [NextjsWeb](/resources/frontend/nextjs), [AstroWeb](/resources/frontend/astro), etc. |
| Structured or queryable data | [RelationalDatabase](/resources/databases/relational-database) or [DynamoDbTable](/resources/databases/dynamodb) |
| Shared POSIX filesystem | [EfsFilesystem](/resources/storage/efs-filesystem) |

## Basic example

All `BucketProps` are optional. An empty config creates a private S3 bucket accessible only via IAM permissions (grant compute access with [`connectTo`](/configuration/connecting-resources)):


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  return {
    resources: {
      uploads
    }
  };
});
```


## Browsing and managing files in the Console

Open any bucket in your stage and switch to the **Objects** tab to manage files directly in the Stacktape Console:

- Browse folders, search file names, and preview images, PDFs, or text files (up to 1 MiB).
- **Download** objects or **Copy 15-minute link** (a temporary signed S3 URL).
- Click **New folder**, **Upload** (or drag and drop), or **Delete** selected files and folders. Browser uploads and inline text edits talk straight to S3 and require a [CORS](#cors) rule allowing the Console origin.


## Uploading files on deploy

`directoryUpload` mirrors a local directory into the bucket on every deploy, deleting remote files that no longer exist locally. Stacktape automatically enables S3 versioning on `directoryUpload` buckets so synced assets can roll back, and adds a 30-day `non-current-version-expiration` lifecycle rule unless you already configured `versioning: true` or your own `non-current-version-expiration` rule.


> **Warning:** `directoryUpload` replaces the bucket's contents on every deploy. Never enable it on buckets that hold user uploads or application-generated files.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const assets = new Bucket({
    directoryUpload: {
      directoryPath: './dist',
      headersPreset: 'single-page-app'
    }
  });

  return {
    resources: {
      assets
    }
  };
});
```


`headersPreset` sets `Cache-Control` headers during upload. CDN-cached files use `public, max-age=0, s-maxage=31536000, must-revalidate` (revalidated by browsers, cached for 1 year at the CDN):

| Preset | Caching behavior | Best for |
|---|---|---|
| `single-page-app` | `**/*.html` CDN-cached / browser-revalidated; `static/**/*` and [framework scripts, styles, and fonts](/resources/frontend/static-hosting#content-presets) immutable for 1 year; other files get no cache header | React, Vue, Angular SPAs |
| `static-website` | [Framework scripts, styles, and fonts](/resources/frontend/static-hosting#content-presets) immutable for 1 year; all others CDN-cached / browser-revalidated | Generic static sites |
| `astro-static-website` | `**/*.html` CDN-cached / browser-revalidated; `_astro/**/*` immutable for 1 year | Astro static builds |
| `sveltekit-static-website` | `**/*.html` and other `_app/**/*` files CDN-cached / browser-revalidated; `_app/immutable/**/*` immutable for 1 year | SvelteKit static builds |
| `nuxt-static-website` | `**/*.html` and `_nuxt/builds/**/*` CDN-cached / browser-revalidated; other `_nuxt/**/*` files immutable for 1 year | Nuxt static builds |
| `gatsby-static-website` | `**/*.html`, `page-data/**/*`, `app-data.json`, `sw.js` CDN-cached / browser-revalidated; `static/**/*`, `**/*.js` (except `sw.js`), `**/*.css` immutable for 1 year | Gatsby builds |

- Use `fileOptions` for custom headers or tags per glob, and `excludeFilesPatterns` to skip files.
- Stacktape enables S3 Transfer Acceleration for `directoryUpload` in supported regions. Set `directoryUpload.disableS3TransferAcceleration: true` to avoid its per-GB surcharge.

## Access control

| `accessibility.accessibilityMode` | Who can read | Who can write | Default |
|---|---|---|---|
| `private` | IAM-permitted resources only | IAM-permitted resources only | Yes |
| `public-read` | Anyone (also allows listing objects) | IAM-permitted resources only | No |
| `public-read-write` | Anyone | Anyone (also allows anonymous deletes) | No |

Keep buckets `private` and issue presigned URLs from your backend for user uploads. Add custom bucket policy statements with `accessibility.accessPolicyStatements`.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const publicAssets = new Bucket({
    accessibility: {
      accessibilityMode: 'public-read'
    }
  });

  return {
    resources: {
      publicAssets
    }
  };
});
```


## CORS

Configure `cors` only when browsers talk directly to S3 (such as presigned uploads or uploading from the Stacktape Console). Server-side code in Lambda or containers does not need CORS.

Setting `cors.enabled: true` without `corsRules` allows `*` origins, `GET`/`PUT`/`HEAD`/`POST`/`DELETE` methods, and standard S3 headers (`Authorization`, `Content-Length`, `Content-Type`, `Content-MD5`, `Date`, `Expect`, `Host`, `x-amz-content-sha256`, `x-amz-date`, `x-amz-security-token`). Restrict origins and methods explicitly in production (rules evaluate in order; first match wins):


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({
    cors: {
      enabled: true,
      corsRules: [
        {
          allowedOrigins: ['https://myapp.com'],
          allowedMethods: ['GET', 'PUT'],
          allowedHeaders: ['*'],
          maxAge: 3600
        }
      ]
    }
  });

  return {
    resources: {
      uploads
    }
  };
});
```


## CDN

Enable `cdn` to put Amazon CloudFront in front of browser-facing files for lower latency (skip it for backend-only buckets). For static sites or SPAs, [HostingBucket](/resources/frontend/static-hosting) wraps a bucket, CDN, SPA routing, and custom domains in one resource.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const spa = new Bucket({
    directoryUpload: {
      directoryPath: './dist',
      headersPreset: 'single-page-app'
    },
    cdn: {
      enabled: true,
      rewriteRoutesForSinglePageApp: true
    }
  });

  return {
    resources: {
      spa
    }
  };
});
```


- `rewriteRoutesForSinglePageApp` serves `index.html` for extensionless paths (`/about`, `/dashboard`) while serving files with extensions normally. Leave it off for ordinary file buckets.
- URL normalization is on by default for clean HTML paths; set `disableUrlNormalization: true` only if object keys require exact raw URL paths.
- See [CDN](/resources/networking/cdn) for `customDomains`, caching, forwarding, and `useFirewall`.

## Lifecycle rules

`lifecycleRules` expire objects, transition older files to cheaper storage classes, and clean up failed multipart uploads (each rule accepts optional `prefix` and `tags` filters):

| Rule type | Effect |
|---|---|
| `expiration` | Delete objects after `daysAfterUpload` |
| `non-current-version-expiration` | Delete old versions after `daysAfterVersioned` (requires versioning) |
| `class-transition` | Move objects to a cheaper `storageClass` after `daysAfterUpload` |
| `non-current-version-class-transition` | Move old versions to a cheaper `storageClass` (requires versioning) |
| `abort-incomplete-multipart-upload` | Clean up failed multipart uploads after `daysAfterInitiation` |


Example (TypeScript):

```typescript
import {
  defineConfig,
  Bucket,
  ClassTransitionLifecycleRule,
  ExpirationLifecycleRule,
  AbortIncompleteMultipartUploadLifecycleRule
} from 'stacktape';
export default defineConfig(() => {
  const dataLake = new Bucket({
    lifecycleRules: [
      new ClassTransitionLifecycleRule({
        daysAfterUpload: 30,
        storageClass: 'STANDARD_IA',
        prefix: 'logs/'
      }),
      new ExpirationLifecycleRule({
        daysAfterUpload: 365,
        prefix: 'logs/'
      }),
      new AbortIncompleteMultipartUploadLifecycleRule({
        daysAfterInitiation: 7
      })
    ]
  });

  return {
    resources: {
      dataLake
    }
  };
});
```


With these rules, a log file is in cheaper storage from day 30 and gone after a year, while other files stay as they are:


> Picture: What the rules do to three files uploaded on day 0. A file in logs/ is in the STANDARD class for 30 days, then in STANDARD_IA, and is deleted on day 365. A file in images/ stays in STANDARD. An upload that never finished is deleted on day 7.


Add an `abort-incomplete-multipart-upload` rule (for example, 7 days) to buckets that accept large uploads. Failed multipart uploads leave hidden partial objects that still incur storage charges.

### Storage classes

| Storage class | Access pattern | Retrieval speed | Best for |
|---|---|---|---|
| `STANDARD_IA` | Infrequent access | Instant | Backups and older data queried occasionally |
| `ONEZONE_IA` | Infrequent, single AZ | Instant (lower durability) | Reproducible thumbnails or transcoded media |
| `INTELLIGENT_TIERING` | Unpredictable | Instant (auto-tiered) | Data with changing access patterns |
| `GLACIER` | Archive | Minutes to hours | Compliance archives, old logs |
| `DEEP_ARCHIVE` | Long-term archive | 12+ hours | Multi-year retention rarely restored |

## Versioning and encryption

- **Versioning (`versioning: true`):** keeps overwritten and deleted versions (every retained version adds storage cost). Pair it with `non-current-version-expiration` to cap growth.
- **Encryption (`encryption: true`):** explicitly configures AES-256 (`SSE-S3`), which [S3 already applies by default](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingServerSideEncryption.html). For AWS KMS customer-managed keys, use [overrides](/configuration/overrides-and-escape-hatches) on `AWS::S3::Bucket`.


Example (TypeScript):

```typescript
import { defineConfig, Bucket, NonCurrentVersionExpirationLifecycleRule } from 'stacktape';
export default defineConfig(() => {
  const secureBucket = new Bucket({
    versioning: true,
    encryption: true,
    lifecycleRules: [
      new NonCurrentVersionExpirationLifecycleRule({
        daysAfterVersioned: 30
      })
    ]
  });

  return {
    resources: {
      secureBucket
    }
  };
});
```


## Event-driven workflows

- **[S3 event triggers](/resources/triggers/s3-events):** invoke a [Lambda function](/resources/compute/lambda-function) directly on object-created, object-removed, object-restore, replication, or reduced-redundancy lost-object events (configured on the Lambda function). Simplest for single-consumer tasks like image resizing.
- **EventBridge (`enableEventBusNotifications: true`, default `false`):** send bucket events to [EventBridge](/resources/messaging/event-bus) when multiple consumers or content-based rules need the same event.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({
    enableEventBusNotifications: true
  });

  return {
    resources: {
      uploads
    }
  };
});
```


## Connecting to a bucket

Add the bucket to a workload's [`connectTo`](/configuration/connecting-resources) list to grant read, write, and delete permissions and inject `STP_<NAME>_NAME` and `STP_<NAME>_ARN`:


Example (TypeScript):

```typescript
import { defineConfig, Bucket, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    connectTo: [uploads]
  });

  return {
    resources: {
      uploads,
      processor
    }
  };
});
```


For a bucket named `uploads`, read `STP_UPLOADS_NAME` with the AWS SDK:

```typescript
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({});

export default async () => {
  await s3.send(new PutObjectCommand({
    Bucket: process.env.STP_UPLOADS_NAME,
    Key: 'example.txt',
    Body: 'Hello from Stacktape'
  }));

  return { statusCode: 200, body: JSON.stringify({ message: 'Uploaded' }) };
};
```

## Referenceable parameters


## Referenceable Parameters: `bucket`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the bucket | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the bucket | `$ResourceParam("<<resource-name>>", "arn")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


## API Reference


### Definition: `BucketProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/bucket` with definition name `BucketProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `accessibility` | no | `BucketAccessibility` | - |
| `cdn` | no | `BucketCdnConfiguration` | - |
| `cors` | no | `BucketCorsConfig` | - |
| `directoryUpload` | no | `DirectoryUpload` | - |
| `enableEventBusNotifications` | no | `boolean` | `false` |
| `encryption` | no | `boolean` | - |
| `lifecycleRules` | no | `Array<expiration \| non-current-version-expiration \| class-transition \| non-current-version-class-transition \| abort-incomplete-multipart-upload>` | - |
| `versioning` | no | `boolean` | - |


## FAQ

### How much does S3 storage cost, and how do I keep it down?

S3 bills for storage, requests, and outbound transfer. Use [lifecycle rules](#lifecycle-rules) to move cold files to `STANDARD_IA` or `GLACIER`, expire old logs, and abort incomplete multipart uploads. Track bucket size on the resource's **Metrics** tab and spend under **Costs** → **AWS spend** in the Console.

### When should I use a Bucket vs a HostingBucket?

Use [HostingBucket](/resources/frontend/static-hosting) for static sites and SPAs. It bundles a CDN, SPA routing, and framework caching headers in one resource. Use `Bucket` for backend storage (uploads, backups, pipelines) or direct control over bucket settings.

### Can I attach a custom domain to a bucket?

Not directly on `BucketProps`. Add your domain under **Configuration** → **Domains** in the Stacktape Console, then enable `cdn` and configure `cdn.customDomains` (see [CDN](/resources/networking/cdn)).

### S3 vs EFS — when should I use each?

Use S3 for object storage accessed via the AWS SDK or presigned URLs. Use [EFS](/resources/storage/efs-filesystem) when containers or Lambda functions require a mounted POSIX directory (`fs.readFile`, `open()`).
