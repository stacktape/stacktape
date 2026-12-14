# CdnBucketOrigin API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CdnBucketOrigin = {
  /** Name of the `bucket` resource to route to. */
  bucketName: string;
  /** Disable clean URL normalization (e.g., `/about` → `/about.html`). */
  disableUrlNormalization?: boolean;
};
```

## Property: `bucketName`

- Required: yes
- Type: `string`

Name of the `bucket` resource to route to.

## Property: `disableUrlNormalization`

- Required: no
- Type: `boolean`
- Default: `false`

Disable clean URL normalization (e.g., `/about` → `/about.html`).
