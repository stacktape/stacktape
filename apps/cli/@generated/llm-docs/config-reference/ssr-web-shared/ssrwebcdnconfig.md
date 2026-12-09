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

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      cdn:
        defaultCachingOptions:
          minTTL: 0
          defaultTTL: 60
          maxTTL: 3600
          cacheKeyParameters:
            queryString:
              all: true
            cookies:
              none: true
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    cdn: {
      defaultCachingOptions: {
        minTTL: 0,
        defaultTTL: 60,
        maxTTL: 3600,
        cacheKeyParameters: {
          queryString: { all: true },
          cookies: { none: true }
        }
      }
    }
  });

  return { resources: { webApp } };
});
```

## Property: `disableInvalidationAfterDeploy`

- Required: no
- Type: `boolean`
- Default: `false`

Skip clearing the CDN cache after each deploy.

By default, all cached content is flushed on every deploy so users see the latest version.
Set to `true` if you manage cache invalidation yourself or want to keep cached content between deploys.

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      cdn:
        disableInvalidationAfterDeploy: true
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    cdn: {
      disableInvalidationAfterDeploy: true
    }
  });

  return { resources: { webApp } };
});
```

## Property: `pathCachingOverrides`

- Required: no
- Type: `Array<SsrWebPathCachingOverride>`

Override caching for specific CDN path patterns.

Matches existing framework-managed paths (e.g. `_astro/*`, `_next/data/*`) or adds
new server-path caching rules (e.g. `/_server-islands/*`) while preserving managed routing.

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      cdn:
        pathCachingOverrides:
          - path: /_server-islands/*
            cachingOptions:
              minTTL: 0
              defaultTTL: 0
              maxTTL: 0
          - path: /api/*
            cachingOptions:
              cacheMethods:
                - GET
                - HEAD
                - OPTIONS
              defaultTTL: 30
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    cdn: {
      pathCachingOverrides: [
        {
          path: '/_server-islands/*',
          cachingOptions: { minTTL: 0, defaultTTL: 0, maxTTL: 0 }
        },
        {
          path: '/api/*',
          cachingOptions: { cacheMethods: ['GET', 'HEAD', 'OPTIONS'], defaultTTL: 30 }
        }
      ]
    }
  });

  return { resources: { webApp } };
});
```

## Property: `responseHeadersPolicyId`

- Required: no
- Type: `string`

ID of a CloudFront response headers policy to attach to every response.

Use a policy you created, or an AWS managed policy such as `e61eb60c-9c35-4d20-a928-2b84e02af89c`
(`CORS-and-SecurityHeadersPolicy`). Can't be combined with `securityHeaders`.

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      cdn:
        responseHeadersPolicyId: e61eb60c-9c35-4d20-a928-2b84e02af89c
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    cdn: {
      responseHeadersPolicyId: 'e61eb60c-9c35-4d20-a928-2b84e02af89c'
    }
  });

  return { resources: { webApp } };
});
```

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

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      cdn:
        securityHeaders: true
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    cdn: {
      securityHeaders: true
    }
  });

  return { resources: { webApp } };
});
```
