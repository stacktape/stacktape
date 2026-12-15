# ConvexStorageConfig API Reference

Storage defaults applied to all five Convex S3 buckets.

## TypeScript definition

```typescript
import type { AbortIncompleteMultipartUpload, ClassTransition, Expiration, NonCurrentVersionClassTransition, NonCurrentVersionExpiration } from 'stacktape';

type ConvexStorageConfig = {
  /** Encrypt stored objects at rest (AES-256). */
  encryption?: boolean;
  /** Auto-delete or move objects to cheaper storage classes over time. */
  lifecycleRules?: Array<ConvexStorageConfigLifecycleRules>;
  /** Keep previous versions of overwritten/deleted objects. Useful for recovery; increases storage cost. */
  versioning?: boolean;
};

/** Union choices used by the properties above. */
type ConvexStorageConfigLifecycleRules =
  | Expiration
  | NonCurrentVersionExpiration
  | ClassTransition
  | NonCurrentVersionClassTransition
  | AbortIncompleteMultipartUpload;
```

## Property: `encryption`

- Required: no
- Type: `boolean`
- Default: `true`

Encrypt stored objects at rest (AES-256).

## Property: `lifecycleRules`

- Required: no
- Type: `Array<expiration | non-current-version-expiration | class-transition | non-current-version-class-transition | abort-incomplete-multipart-upload>`

Auto-delete or move objects to cheaper storage classes over time.

Applied to all five buckets. Most useful for the `exports` bucket if you don't want old
snapshot exports accumulating indefinitely.

Choices:
- `expiration` (`Expiration`) — Delete objects a number of days after upload.. Properties: `daysAfterUpload: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `non-current-version-expiration` (`NonCurrentVersionExpiration`) — Delete old object versions a number of days after they become non-current.. Properties: `daysAfterVersioned: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `class-transition` (`ClassTransition`) — Move objects to a cheaper storage class a number of days after upload.. Properties: `daysAfterUpload: number`, `storageClass: string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `non-current-version-class-transition` (`NonCurrentVersionClassTransition`) — Move old object versions to a cheaper storage class after they become non-current.. Properties: `daysAfterVersioned: number`, `storageClass: string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`, `prefix?: string`, `tags?: Array<KeyValuePair>`.
- `abort-incomplete-multipart-upload` (`AbortIncompleteMultipartUpload`) — Clean up multipart uploads that were never finished.. Properties: `daysAfterInitiation: number`, `prefix?: string`, `tags?: Array<KeyValuePair>`.

## Property: `versioning`

- Required: no
- Type: `boolean`
- Default: `false`

Keep previous versions of overwritten/deleted objects. Useful for recovery; increases storage cost.
