# SsrWebCdnConfig API Reference

CDN configuration shared by all SSR web resources

## TypeScript definition

```typescript
import type { CdnCachingOptions, SsrWebPathCachingOverride } from 'stacktape';

type SsrWebCdnConfig = {
  /** Override default SSR caching behavior for all routes handled by the server. */
  defaultCachingOptions?: CdnCachingOptions;
  /** Skip clearing the CDN cache after each deploy. */
  disableInvalidationAfterDeploy?: boolean;
  /** Override caching for specific CDN path patterns. */
  pathCachingOverrides?: Array<SsrWebPathCachingOverride>;
  /** ID of a CloudFront response headers policy to attach to every response. */
  responseHeadersPolicyId?: string;
  /** Add common security headers to every response. */
  securityHeaders?: boolean;
};
```

## Property: `defaultCachingOptions`

- Required: no
- Type: `CdnCachingOptions`

Override default SSR caching behavior for all routes handled by the server.

Useful when you want to cache SSR responses longer than the framework defaults.

## Property: `disableInvalidationAfterDeploy`

- Required: no
- Type: `boolean`
- Default: `false`

Skip clearing the CDN cache after each deploy.

By default, all cached content is flushed on every deploy so users see the latest version.
Set to `true` if you manage cache invalidation yourself or want to keep cached content between deploys.

## Property: `pathCachingOverrides`

- Required: no
- Type: `Array<SsrWebPathCachingOverride>`

Override caching for specific CDN path patterns.

Matches existing framework-managed paths (e.g. `_astro/*`, `_next/data/*`) or adds
new server-path caching rules (e.g. `/_server-islands/*`) while preserving managed routing.

## Property: `responseHeadersPolicyId`

- Required: no
- Type: `string`

ID of a CloudFront response headers policy to attach to every response.

Use a policy you created, or an AWS managed policy such as `e61eb60c-9c35-4d20-a928-2b84e02af89c`
(`CORS-and-SecurityHeadersPolicy`). Can't be combined with `securityHeaders`.

## Property: `securityHeaders`

- Required: no
- Type: `boolean`
- Default: `false`

Add common security headers to every response.

Attaches the AWS managed `SecurityHeadersPolicy` to the CDN: `Strict-Transport-Security` (one year),
`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`
and `X-XSS-Protection: 1; mode=block`. Headers your app already sets are kept. `X-Frame-Options` stops other sites
from embedding your pages in a frame. Use `responseHeadersPolicyId` instead for your own policy, for example one
with a `Content-Security-Policy`.
