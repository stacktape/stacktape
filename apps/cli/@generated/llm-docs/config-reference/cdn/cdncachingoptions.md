# CdnCachingOptions API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
import type { CdnCacheKey } from 'stacktape';

type CdnCachingOptions = {
  /** Which headers, cookies, and query params make responses unique in the cache. */
  cacheKeyParameters?: CdnCacheKey;
  /** HTTP methods to cache. Use `['GET', 'HEAD', 'OPTIONS']` if your API uses CORS preflight. */
  cacheMethods?: Array<"GET" | "HEAD" | "OPTIONS">;
  /** Use a pre-existing AWS cache policy ID instead of configuring TTL and cache key options here. */
  cachePolicyId?: string;
  /** Default cache time (seconds). Used when the origin response has no `Cache-Control` or `Expires` header. */
  defaultTTL?: number;
  /** Disable automatic Gzip/Brotli compression. Compression is on by default and reduces transfer size/cost. */
  disableCompression?: boolean;
  /** Maximum cache time (seconds). Caps how long the CDN caches content, even if the origin says longer. */
  maxTTL?: number;
  /** Minimum cache time (seconds). Overrides `Cache-Control: max-age` if the origin sets a lower value. */
  minTTL?: number;
};
```

## Property: `cacheKeyParameters`

- Required: no
- Type: `CdnCacheKey`

Which headers, cookies, and query params make responses unique in the cache.

Defaults: **Bucket** = URL path only. **API/ALB** = URL path + query string.
Values included in the cache key are always forwarded to the origin.

For a product catalog that varies by language, include `lang` in the cache key so
`/products?lang=en` and `/products?lang=fr` can be cached separately.

## Property: `cacheMethods`

- Required: no
- Type: `Array<string: "GET" | "HEAD" | "OPTIONS">`

HTTP methods to cache. Use `['GET', 'HEAD', 'OPTIONS']` if your API uses CORS preflight.

## Property: `cachePolicyId`

- Required: no
- Type: `string`

Use a pre-existing AWS cache policy ID instead of configuring TTL and cache key options here.

## Property: `defaultTTL`

- Required: no
- Type: `number`

Default cache time (seconds). Used when the origin response has no `Cache-Control` or `Expires` header.

## Property: `disableCompression`

- Required: no
- Type: `boolean`
- Default: `false`

Disable automatic Gzip/Brotli compression. Compression is on by default and reduces transfer size/cost.

## Property: `maxTTL`

- Required: no
- Type: `number`

Maximum cache time (seconds). Caps how long the CDN caches content, even if the origin says longer.

## Property: `minTTL`

- Required: no
- Type: `number`

Minimum cache time (seconds). Overrides `Cache-Control: max-age` if the origin sets a lower value.
