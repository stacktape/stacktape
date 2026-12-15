# BucketProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { AbortIncompleteMultipartUpload, BucketAccessibility, BucketCdnConfiguration, BucketCorsConfig, ClassTransition, DirectoryUpload, Expiration, NonCurrentVersionClassTransition, NonCurrentVersionExpiration } from 'stacktape';

type BucketProps = {
  /** Who can read/write to this bucket: `private` (default), `public-read`, or `public-read-write`. */
  accessibility?: BucketAccessibility;
  /** Put a CDN (CloudFront) in front of this bucket for faster downloads and lower bandwidth costs. */
  cdn?: BucketCdnConfiguration;
  /** CORS settings for browser-based access to the bucket. */
  cors?: BucketCorsConfig;
  /** Sync a local directory to this bucket on every deploy. */
  directoryUpload?: DirectoryUpload;
  /** Send events (object created, deleted, etc.) to EventBridge for event-driven workflows. */
  enableEventBusNotifications?: boolean;
  /** Encrypt stored objects at rest (AES-256). */
  encryption?: boolean;
  /** Auto-delete or move objects to cheaper storage classes over time. */
  lifecycleRules?: Array<BucketLifecycleRules>;
  /** Keep previous versions of overwritten/deleted objects. Helps recover from mistakes. */
  versioning?: boolean;
};

/** Union choices used by the properties above. */
type BucketLifecycleRules =
  | Expiration
  | NonCurrentVersionExpiration
  | ClassTransition
  | NonCurrentVersionClassTransition
  | AbortIncompleteMultipartUpload;
```

## Property: `accessibility`

- Required: no
- Type: `BucketAccessibility`

Who can read/write to this bucket: `private` (default), `public-read`, or `public-read-write`.

## Property: `cdn`

- Required: no
- Type: `BucketCdnConfiguration`

Put a CDN (CloudFront) in front of this bucket for faster downloads and lower bandwidth costs.

## Property: `cors`

- Required: no
- Type: `BucketCorsConfig`

CORS settings for browser-based access to the bucket.

## Property: `directoryUpload`

- Required: no
- Type: `DirectoryUpload`

Sync a local directory to this bucket on every deploy.

**Warning:** Replaces all existing bucket contents. Don't use for buckets
with user-uploaded or application-generated files.

## Property: `enableEventBusNotifications`

- Required: no
- Type: `boolean`
- Default: `false`

Send events (object created, deleted, etc.) to EventBridge for event-driven workflows.

## Property: `encryption`

- Required: no
- Type: `boolean`

Encrypt stored objects at rest (AES-256).

## Property: `lifecycleRules`

- Required: no
- Type: `Array<expiration | non-current-version-expiration | class-transition | non-current-version-class-transition | abort-incomplete-multipart-upload>`

Auto-delete or move objects to cheaper storage classes over time.

Use to control storage costs: expire old files, archive infrequently accessed data,
or clean up incomplete uploads.

Choices:
- `expiration` (`Expiration`) — Delete objects a number of days after upload.. Properties: `daysAfterUpload: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `non-current-version-expiration` (`NonCurrentVersionExpiration`) — Delete old object versions a number of days after they become non-current.. Properties: `daysAfterVersioned: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `class-transition` (`ClassTransition`) — Move objects to a cheaper storage class a number of days after upload.. Properties: `daysAfterUpload: number`, `storageClass: string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `non-current-version-class-transition` (`NonCurrentVersionClassTransition`) — Move old object versions to a cheaper storage class after they become non-current.. Properties: `daysAfterVersioned: number`, `storageClass: string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `abort-incomplete-multipart-upload` (`AbortIncompleteMultipartUpload`) — Clean up multipart uploads that were never finished.. Properties: `daysAfterInitiation: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.

## Property: `versioning`

- Required: no
- Type: `boolean`

Keep previous versions of overwritten/deleted objects. Helps recover from mistakes.
