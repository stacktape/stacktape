# SsrWebPathCachingOverride API Reference

## TypeScript definition

```typescript
import type { CdnCachingOptions } from 'stacktape';

type SsrWebPathCachingOverride = {
  /** Caching behavior override for this path pattern. */
  cachingOptions: CdnCachingOptions;
  /** URL path pattern to match (e.g., `/api/*`, `/_server-islands/*`). */
  path: string;
};
```

## Property: `cachingOptions`

- Required: yes
- Type: `CdnCachingOptions`

Caching behavior override for this path pattern.

## Property: `path`

- Required: yes
- Type: `string`

URL path pattern to match (e.g., `/api/*`, `/_server-islands/*`).
