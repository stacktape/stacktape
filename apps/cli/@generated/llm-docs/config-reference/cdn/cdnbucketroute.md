# CdnBucketRoute API Reference

Serve the matching requests from an S3 bucket.

Resource type: `cdn`

## TypeScript definition

```typescript
import type { CdnBucketOrigin } from 'stacktape';

type CdnBucketRoute = {
  properties: CdnBucketOrigin;
};
```

## Property: `properties`

- Required: yes
- Type: `CdnBucketOrigin`
