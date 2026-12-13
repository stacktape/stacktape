# S3 Bucket

A Stacktape `Bucket` creates an Amazon S3 bucket for storing files, images, backups, and other unstructured data. S3 provides 99.999999999% (eleven nines) durability and bills per GB stored, per request, and for data transfer out, with no minimum commitment.

## When to use

Use a `Bucket` for arbitrary files that do not need database queries:

- **User uploads:** profile images, documents, and videos.
- **Application assets:** exports, generated reports, and processed files.
- **Data pipelines:** raw inputs, intermediate files, and outputs.
- **Backups and archives:** database snapshots, audit logs, and compliance data.
- **Frontend build output:** static assets deployed alongside an API.

## When NOT to use

| Use case | Better option |
|---|---|
| Hosting a static website or SPA | [HostingBucket](/resources/frontend/static-hosting) (bundles CDN, SPA routing, and index handling) |
| Next.js, Astro, Nuxt, or other SSR apps | [NextjsWeb](/resources/frontend/nextjs), [AstroWeb](/resources/frontend/astro), etc. |
| Structured or queryable data | [RelationalDatabase](/resources/databases/relational-database) or [DynamoDbTable](/resources/databases/dynamodb) |
| Shared POSIX filesystem mounted by containers or Lambda | [EfsFilesystem](/resources/storage/efs-filesystem) |

## Basic example

All properties in `BucketProps` are optional. An empty config creates a private S3 bucket:


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  return {
    resources: { uploads }
  };
});
```


This creates a private bucket. Only compute resources and entities with sufficient IAM permissions can access it. Use [`connectTo`](/configuration/connecting-resources) to grant your compute resources access.

## Uploading files on deploy

`directoryUpload` mirrors a local directory into the bucket on every deploy, deleting remote files that no longer exist locally. Stacktape also turns on S3 versioning for `directoryUpload` buckets so synced assets can roll back, and adds a 30-day `non-current-version-expiration` lifecycle rule unless you already set `versioning: true` or a `non-current-version-expiration` rule.


> **Warning:** `directoryUpload` replaces the bucket's contents on every deploy. Do not use it on buckets that store user uploads or application-generated files.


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
    resources: { assets }
  };
});
```


`headersPreset` sets `Cache-Control` headers during upload. Files marked for CDN caching use `public, max-age=0, s-maxage=31536000, must-revalidate`. Browsers must revalidate them, while shared caches can keep them fresh for a year.

| Preset | Caching behavior | Best for |
|---|---|---|
| `single-page-app` | `**/*.html` cached at CDN (`s-maxage=31536000`) and revalidated in browser (`max-age=0`); `static/**/*` cached immutably for 1 year | React, Vue, Angular SPAs |
| `static-website` | All files (`**/*`) cached at CDN (`s-maxage=31536000`) and revalidated in browser (`max-age=0`) | Generic static sites |
| `astro-static-website` | `**/*.html` CDN-cached / browser-revalidated; `_astro/**/*` immutable for 1 year | Astro static builds |
| `sveltekit-static-website` | `**/*.html` CDN-cached / browser-revalidated; `_app/**/*` immutable for 1 year | SvelteKit static builds |
| `nuxt-static-website` | `**/*.html` CDN-cached / browser-revalidated; `_nuxt/**/*` immutable for 1 year | Nuxt static builds |
| `gatsby-static-website` | `**/*.html`, `page-data/**/*`, `app-data.json`, and `sw.js` CDN-cached / browser-revalidated; `static/**/*`, `**/*.js` (except `sw.js`), and `**/*.css` immutable for 1 year | Gatsby builds |

Use `fileOptions` to add custom HTTP headers or tags per glob pattern, and `excludeFilesPatterns` to skip files during sync.

When your deployment region supports S3 Transfer Acceleration, Stacktape enables it on the bucket and uses it for `directoryUpload`. Set `directoryUpload.disableS3TransferAcceleration: true` to upload without Transfer Acceleration and avoid its per-GB surcharge.

## Access control

`accessibility.accessibilityMode` controls public access:

| Mode | Who can read | Who can write | Default |
|---|---|---|---|
| `private` | Only resources with IAM permissions | Only resources with IAM permissions | Yes |
| `public-read` | Anyone on the internet | Only resources with IAM permissions | No |
| `public-read-write` | Anyone on the internet | Anyone on the internet | No |

Keep buckets `private` by default and use [`connectTo`](/configuration/connecting-resources) to grant compute resources read, write, and delete permissions. `public-read` also lets anyone list objects. `public-read-write` allows anonymous deletes as well as uploads. For user uploads, issue presigned URLs from your backend.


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
    resources: { publicAssets }
  };
});
```


For custom bucket policy statements, use `accessibility.accessPolicyStatements`.

## CORS

Configure CORS when browsers talk directly to the bucket (for example, uploading through presigned URLs). Server-side code in Lambda functions or containers does not need CORS.

Setting `cors.enabled: true` without `corsRules` applies a default rule allowing `*` origins, `GET`/`PUT`/`HEAD`/`POST`/`DELETE` methods, and standard S3 headers (`Authorization`, `Content-Length`, `Content-Type`, `Content-MD5`, `Date`, `Expect`, `Host`, `x-amz-content-sha256`, `x-amz-date`, `x-amz-security-token`). For production, add `corsRules` to restrict origins and methods explicitly.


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
    resources: { uploads }
  };
});
```


Each rule in `corsRules` can set `allowedOrigins`, `allowedMethods` (`GET`, `POST`, `PUT`, `DELETE`, or `HEAD`), `allowedHeaders`, `exposedResponseHeaders`, and `maxAge` (preflight cache duration in seconds). Rules are evaluated in order and the first match wins.

## CDN

Adding Amazon CloudFront via `cdn` can lower download latency by caching popular files at the edge. Compare CloudFront request and transfer fees with direct S3 downloads for your traffic.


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
    resources: { spa }
  };
});
```


`rewriteRoutesForSinglePageApp` serves `index.html` for extensionless paths (such as `/about` or `/dashboard`) while serving files with extensions (`.js`, `.css`, `.png`) normally. Leave it disabled for ordinary file buckets where extensionless keys should resolve to stored objects.

URL normalization is enabled on bucket CDNs by default for clean HTML paths. Set `disableUrlNormalization: true` only when object keys rely on exact raw URL paths.

Enable a CDN when browsers fetch files directly from the bucket; skip it for backend-only buckets read by Lambda or containers. See the [CDN resource page](/resources/networking/cdn) for shared CDN options (`customDomains`, caching, forwarding, and `useFirewall`). If you are deploying a static site or SPA, [HostingBucket](/resources/frontend/static-hosting) wraps a bucket, CDN, SPA routing, and custom domains in one resource.

## Lifecycle rules

`lifecycleRules` automate expiring objects, moving older files to cheaper storage classes, and cleaning up failed multipart uploads:

| Rule type | What it does |
|---|---|
| `expiration` | Delete objects after a set number of days since upload |
| `non-current-version-expiration` | Delete old object versions after a set number of days (requires versioning) |
| `class-transition` | Move objects to a cheaper storage class after a set number of days |
| `non-current-version-class-transition` | Move old versions to a cheaper storage class after they become non-current; requires versioning |
| `abort-incomplete-multipart-upload` | Clean up incomplete multipart uploads after a set number of days |


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const dataLake = new Bucket({
    lifecycleRules: [
      {
        type: 'class-transition',
        properties: {
          daysAfterUpload: 30,
          storageClass: 'STANDARD_IA',
          prefix: 'logs/'
        }
      },
      {
        type: 'expiration',
        properties: {
          daysAfterUpload: 365,
          prefix: 'logs/'
        }
      },
      {
        type: 'abort-incomplete-multipart-upload',
        properties: {
          daysAfterInitiation: 7
        }
      }
    ]
  });

  return {
    resources: { dataLake }
  };
});
```


This example moves log files to cheaper storage after 30 days, deletes them after a year, and cleans up failed multipart uploads after 7 days. Each rule supports optional `prefix` and `tags` filters to target specific objects.

### Storage classes

The `storageClass` property in transition rules determines where objects move. Cheaper classes have higher retrieval costs or latency:

| Storage class | Access pattern | Retrieval speed | Best for |
|---|---|---|---|
| `STANDARD_IA` | Infrequent access | Instant | Backups, older data you still query occasionally |
| `ONEZONE_IA` | Infrequent, single AZ | Instant (less durable than multi-AZ) | Reproducible data like thumbnails or transcoded media |
| `INTELLIGENT_TIERING` | Unknown or changing | Instant (auto-tiered by AWS) | Data with unpredictable access patterns |
| `GLACIER` | Archive | Minutes to hours | Compliance archives, old logs |
| `DEEP_ARCHIVE` | Long-term archive | 12+ hours | Data you rarely need but must retain for years |


> **Tip:** Add an `abort-incomplete-multipart-upload` rule to every bucket. Large file uploads that fail midway leave invisible partial objects that accumulate storage charges. A 7-day cleanup rule prevents this waste.


## Versioning and encryption

- **Versioning (`versioning: true`):** keeps previous versions of overwritten or deleted objects. Both non-current version rules require versioning. Every retained version adds to storage costs. For `directoryUpload` buckets, see [Uploading files on deploy](#uploading-files-on-deploy) for the automatic expiration rule and its exceptions.
- **Encryption (`encryption: true`):** explicitly sets AES-256 (`SSE-S3`), which [S3 already uses by default](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingServerSideEncryption.html) for new objects. If you need AWS KMS customer-managed keys, apply [overrides](/configuration/overrides-and-escape-hatches) to the underlying `AWS::S3::Bucket` resource.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const secureBucket = new Bucket({
    versioning: true,
    encryption: true,
    lifecycleRules: [
      {
        type: 'non-current-version-expiration',
        properties: {
          daysAfterVersioned: 30
        }
      }
    ]
  });

  return {
    resources: { secureBucket }
  };
});
```


When versioning is enabled, pair it with a `non-current-version-expiration` rule to automatically clean up old versions and avoid unbounded storage growth. In this example, old versions are deleted 30 days after they become non-current (i.e., after a newer version replaces them).

## Event-driven workflows

Two ways to react to object changes:

- **[S3 event triggers](/resources/triggers/s3-events):** invoke a [Lambda function](/resources/compute/lambda-function) directly on object-created, object-removed, object-restore, replication, or reduced-redundancy lost-object events. Configured on the Lambda function side, and simplest for single-consumer tasks like resizing uploads or parsing CSVs.
- **EventBridge notifications (`enableEventBusNotifications: true`, defaults to `false`):** send bucket events to [EventBridge](/resources/messaging/event-bus) when multiple consumers or content-based routing rules need the same event.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({
    enableEventBusNotifications: true
  });

  return {
    resources: { uploads }
  };
});
```


## Connecting to a bucket

Use [`connectTo`](/configuration/connecting-resources) to grant a compute resource ([Lambda function](/resources/compute/lambda-function), container workload, batch job) access to a bucket. `connectTo` grants bucket read, write, and delete object permissions, and injects environment variables with the bucket's name and ARN.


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
    resources: { uploads, processor }
  };
});
```


The `processor` function receives these environment variables at runtime:

| Variable | Description |
|---|---|
| `STP_UPLOADS_NAME` | The S3 bucket name |
| `STP_UPLOADS_ARN` | The S3 bucket ARN |

Use the bucket name with any AWS S3 SDK to read and write objects:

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

Use [`$ResourceParam`](/configuration/referenceable-parameters) to reference bucket properties (such as `name`, `arn`, or CDN URLs when `cdn` is enabled) elsewhere in your config.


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

### How do I upload files to an S3 bucket from my application code?

Use the AWS S3 SDK with the `STP_<RESOURCE_NAME>_NAME` environment variable injected by [`connectTo`](/configuration/connecting-resources) (for example, `STP_UPLOADS_NAME` for a bucket named `uploads`). For browser uploads, generate a presigned URL on your server so the client uploads straight to S3, and enable [CORS](#cors) on the bucket.

### How much does S3 storage cost, and how do I keep it down?

S3 bills for storage, requests, and data transfer out. Use [lifecycle rules](#lifecycle-rules) to move cold data to `STANDARD_IA` after at least 30 days or archive it in `GLACIER` or `DEEP_ARCHIVE`. Expire old logs and abort incomplete multipart uploads. For unpredictable access patterns, consider `INTELLIGENT_TIERING`. See [Managing Costs](/managing-costs/overview) for spend monitoring.

### When should I use a Bucket vs a HostingBucket?

Use [HostingBucket](/resources/frontend/static-hosting) for static sites and SPAs: it bundles a CDN, SPA routing, and framework caching headers in one resource. Use `Bucket` for backend storage (uploads, backups, data pipelines) or when you want direct control over bucket and CDN settings.

### Can I attach a custom domain to a bucket?

Not directly on `BucketProps`. Enable `cdn` and configure `cdn.customDomains` (see [CDN](/resources/networking/cdn) and [custom domains](/resources/networking/custom-domains)). For static sites with a custom domain, [HostingBucket](/resources/frontend/static-hosting) is simpler.

### How do I trigger a Lambda function when a file is uploaded?

Add an [S3 event trigger](/resources/triggers/s3-events) to your [Lambda function](/resources/compute/lambda-function), optionally filtered by key prefix and suffix. If multiple consumers need the same upload event, set `enableEventBusNotifications: true` and subscribe through [EventBridge](/resources/messaging/event-bus).

### S3 vs EFS — when should I use each?

Use S3 for object storage accessed through the AWS SDK. Use [EFS](/resources/storage/efs-filesystem) when containers or Lambda functions need a mounted POSIX directory (`fs.readFile`, `open()`). S3 is cheaper per GB (~$0.023 vs ~$0.30/GB/month) and needs no VPC mount targets.

### Is data in S3 encrypted?

Use HTTPS for data in transit. S3 encrypts new objects at rest by default. Setting `encryption: true` explicitly configures SSE-S3. If you need AWS KMS customer-managed keys, apply [overrides](/configuration/overrides-and-escape-hatches) to the generated `AWS::S3::Bucket` resource.
