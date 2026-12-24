# CDN

Attaches an AWS CloudFront distribution to a [bucket](/resources/storage/s3-bucket), [HTTP API Gateway](/resources/networking/http-api-gateway), [Application Load Balancer](/resources/networking/application-load-balancer), or [Lambda function](/resources/compute/lambda-function). CloudFront has no monthly base fee: you pay per request (~$0.01 per 10,000 requests) plus data transfer out.

## When to use

- **Static sites and SPAs**: serve HTML, CSS, JS, and images from a bucket (6-month default TTL when objects have no cache headers; invalidated automatically on deploy).
- **Cacheable API responses**: serve catalogs, configs, or public content from the edge.
- **Multi-origin routing**: serve `/api/*` from an API Gateway and `/assets/*` from a bucket under one domain.
- **Edge hooks and WAF**: run [edge functions](/resources/compute/edge-function) before requests reach your origin, or attach a `cdn`-scoped [web application firewall](/resources/security/web-application-firewall).

## When NOT to use

- **Fully personalized APIs**: uncacheable per-user responses pay CloudFront request charges and add propagation delay with no cache benefit.
- **Dev and staging stages**: distribution updates and invalidations slow down deploys compared to calling the origin directly.
- **Single-region, low-traffic apps**: users near your AWS region see little latency gain.

## Basic example

CDN is a `cdn` property on a supported parent resource, not a standalone resource. Setting `enabled: true` turns on `PriceClass_All`, Gzip and Brotli compression, and automatic cache invalidation on deploy.

### API-backed CDN


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


Dynamic origins (API Gateway, ALB, Lambda function, custom origin) default to `defaultTTL: 0`: CloudFront caches responses only when your origin returns `Cache-Control` or `Expires` headers, or when you set `cachingOptions.defaultTTL`.

### Bucket-backed CDN

[Bucket](/resources/storage/s3-bucket) origins default to a 6-month TTL (15,768,000s) when no `Cache-Control` or `Expires` header is set, and Stacktape invalidates cached files on every deploy.


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const staticAssets = new Bucket({
    cdn: {
      enabled: true,
      cloudfrontPriceClass: 'PriceClass_100'
    }
  });

  return {
    resources: {
      staticAssets
    }
  };
});
```


Reference the URL through the parent resource with `staticAssets.cdnUrl`, or check it on the stage overview in the Console or via [`stacktape param get`](/cli/param-get).

## Examples

### Static site with custom domain


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const frontend = new Bucket({
    cdn: {
      enabled: true,
      cloudfrontPriceClass: 'PriceClass_100',
      customDomains: [{ domainName: 'app.example.com' }]
    }
  });

  return {
    resources: {
      frontend
    },
    stackConfig: {
      outputs: [{ name: 'siteUrl', value: frontend.cdnCanonicalUrl }]
    }
  };
});
```


### Multi-origin API with WAF

Routes `/assets/*` to a bucket (24-hour default TTL) and all other paths to the API Gateway behind a `cdn`-scoped firewall:


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  Bucket,
  WebAppFirewall,
  CdnBucketRoute
} from 'stacktape';

export default defineConfig(() => {
  const assets = new Bucket({});

  const waf = new WebAppFirewall({
    scope: 'cdn'
  });

  const api = new HttpApiGateway({
    cdn: {
      enabled: true,
      useFirewall: waf,
      routeRewrites: [
        {
          path: '/assets/*',
          routeTo: new CdnBucketRoute({ bucketName: assets }),
          cachingOptions: { defaultTTL: 86400 }
        }
      ]
    }
  });

  return {
    resources: {
      assets,
      waf,
      api
    }
  };
});
```


## Caching

Default TTLs depend on the origin:

- **Bucket origins**: `defaultTTL` is 6 months (15,768,000s), `maxTTL` is 1 year, `minTTL` is `0`.
- **Dynamic origins** (API Gateway, ALB, Lambda, custom origin): `defaultTTL` is `0` (respects `Cache-Control` / `Expires` headers unless overridden).


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      cachingOptions: {
        defaultTTL: 300,
        maxTTL: 86400,
        minTTL: 60,
        cacheMethods: ['GET', 'HEAD', 'OPTIONS']
      }
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


- `defaultTTL` applies when the origin omits `Cache-Control` or `Expires`; `minTTL` and `maxTTL` clamp origin headers.
- `maxTTL: 0` turns CDN caching off for the resource or route rewrite. The cache key then has no effect, compression at the CDN is off, and your origin gets what [`forwardingOptions`](#forwarding) allow. By default, that is everything except `Host` for dynamic origins. If you limit the forwarded headers, `Authorization` no longer reaches your origin.
- Default `cacheMethods` are `GET`, `HEAD`, and `OPTIONS`.
- Gzip and Brotli compression are on by default (`disableCompression: true` turns them off). Pass `cachePolicyId` to reuse an existing CloudFront cache policy.

### Cache key

With compression enabled (default), CloudFront includes normalized `Accept-Encoding` in the cache key. Beyond that:

- **Bucket origins**: URL path only (ignores cookies and query strings).
- **Dynamic origins**: URL path, all query strings, and the `Authorization` header (no cookies).

Everything in the cache key is also forwarded to the origin. Adding per-request values lowers your cache hit ratio.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      cachingOptions: {
        defaultTTL: 600,
        cacheKeyParameters: {
          queryString: { whitelist: ['page', 'limit'] },
          headers: { whitelist: ['Accept-Language'] },
          cookies: { none: true }
        }
      }
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


Supported values: cookies (`none`, `all`, `whitelist`, `allExcept`), headers (`none`, `whitelist`), query strings (`none`, `all`, `whitelist`). Leave cookies and `Authorization` out only for responses safe to share across users.

## Route rewrites

Route different path patterns (such as `/assets/*` or `/api/*`) to different origins on one distribution. Rewrites match in order, first match wins, and unmatched paths go to the parent resource. Each rewrite can override `cachingOptions`, `forwardingOptions`, and `edgeFunctions`.


> Picture: One CloudFront distribution in front of myApi. Requests for /assets/* go to the bucket assetsBucket, requests for /blog/* go to an external site, and everything else goes to the HTTP API myApi.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway, Bucket, CdnBucketRoute } from 'stacktape';

export default defineConfig(() => {
  const assetsBucket = new Bucket({});

  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      routeRewrites: [
        {
          path: '/assets/*',
          routeTo: new CdnBucketRoute({ bucketName: assetsBucket }),
          cachingOptions: {
            defaultTTL: 86400
          }
        }
      ]
    }
  });

  return {
    resources: {
      assetsBucket,
      myApi
    }
  };
});
```


For `bucketName`, `httpApiGatewayName`, `loadBalancerName`, and `functionName`, pass the resource variable in TypeScript or its key in `resources` in YAML.

| Origin type | YAML `type` | Notes |
|---|---|---|
| S3 bucket | `bucket` | Optional `disableUrlNormalization` (default `false`) |
| HTTP API Gateway | `http-api-gateway` | Stacktape resource name |
| Application Load Balancer | `application-load-balancer` | Optional `listenerPort` and `originDomainName` |
| Lambda function | `function` | Requires `url.enabled: true` on the function |
| External domain | `custom-origin` | `domainName`, optional `protocol` (default `HTTPS`) and `port` |

### Route prefixes

Set `routePrefix` on a rewrite (or `defaultRoutePrefix` on the CDN) to prepend a path before forwarding to the origin. For example, `routePrefix: '/v2'` forwards `/users` as `/v2/users`.

## Forwarding

Controls which headers, cookies, and query strings CloudFront sends to your origin:

- **Dynamic origins**: forwards all cookies, all query strings, and all viewer headers except `Host`.
- **Bucket origins**: forwards no cookies or query strings, and only `if-match`, `if-none-match`, and `if-modified-since`.

CloudFront also forwards anything included in the cache key.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      forwardingOptions: {
        cookies: { none: true },
        headers: { whitelist: ['Accept', 'Accept-Language'] },
        queryString: { all: true },
        customRequestHeaders: [{ headerName: 'X-Forwarded-By', value: 'cdn' }]
      }
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


> **Warning:** If your origin checks `Authorization`, keep it in the cache key or disable caching. [Forwarding the header without keying on it](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html) can serve one user's cached response to another user.


- **Options**: cookies (`none`, `whitelist`, `all`), query strings (`all`, `none`, `whitelist`), headers (`none`, `whitelist`, `allViewer`, `allViewerAndWhitelistCloudFront`, `allExcept`).
- **Allowed methods**: bucket origins default to `GET`, `HEAD`, `OPTIONS`; dynamic origins also allow `PUT`, `PATCH`, `POST`, `DELETE`. Restrict with `allowedMethods`, or pass `originRequestPolicyId` to reuse an existing policy.

## Custom domains

Add your root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI) and wait until its status shows **Ready** before deploying. Without `cdn.customDomains`, Stacktape serves the CDN on its default URL (without a Stacktape account, an ALB CDN requires `cdn.customDomains`; see [Without an account](/without-an-account/overview)).


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      customDomains: [{ domainName: 'api.example.com' }]
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


CloudFront viewer certificates must live in ACM `us-east-1`, regardless of your stack's deploy region. Domains share one distribution when they share the same apex domain, certificate, and `disableDnsRecordCreation` setting. For external DNS, set both `disableDnsRecordCreation: true` and a `us-east-1` `customCertificateArn` (see [Custom domains](/resources/networking/custom-domains#external-dns)).

## Edge functions

Attach [edge Lambda functions](/resources/compute/edge-function) to CloudFront request/response hooks (top-level or per `routeRewrites` entry). Keep them lightweight (JWT checks, rewrites, security headers) because edge functions replicate globally and deploy slower than origin code.

| Hook | Typical use |
|---|---|
| `onRequest` | Auth checks, URL rewrites, early `401` responses |
| `onOriginRequest` | Rewrite the origin path or headers |
| `onOriginResponse` | Modify the response before it is cached |
| `onResponse` | Security headers, cookies (skipped on a 400+ origin error or an early `onRequest` response) |


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  EdgeLambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const authAtEdge = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge/auth.ts'
    })
  });

  const securityHeaders = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge/headers.ts'
    })
  });

  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      edgeFunctions: {
        onRequest: authAtEdge,
        onResponse: securityHeaders
      }
    }
  });

  return {
    resources: {
      authAtEdge,
      securityHeaders,
      myApi
    }
  };
});
```


On bucket origins, a custom `onOriginRequest` replaces Stacktape's built-in handler for clean URL normalization and SPA rewrites, so your handler must cover any of that behavior you still need.

## Price class

Choose `PriceClass_100` if your users are mainly in North America and Europe:

| Price class | Regions covered | Relative cost |
|---|---|---|
| `PriceClass_100` | North America + Europe | Lowest |
| `PriceClass_200` | + Asia, Middle East, Africa | Mid-range |
| `PriceClass_All` (default) | All regions worldwide | Highest |


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      cloudfrontPriceClass: 'PriceClass_100'
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


## Firewall

Attach a `cdn`-scoped [web application firewall](/resources/security/web-application-firewall) via `useFirewall`. AWS WAF bills monthly per web ACL and per rule plus per-request fees, so skip it on dev stages.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const myFirewall = new WebAppFirewall({
    scope: 'cdn'
  });

  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      useFirewall: myFirewall
    }
  });

  return {
    resources: {
      myFirewall,
      myApi
    }
  };
});
```


## Cache invalidation

Stacktape invalidates all cached CDN paths on every deploy (propagated asynchronously). Set `disableInvalidationAfterDeploy: true` if your build outputs content-hashed filenames.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      disableInvalidationAfterDeploy: true
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


## Document defaults

On bucket origins, `/` serves `index.html`, and 404 responses serve `/404.html` unless you set `errorDocument` or `rewriteRoutesForSinglePageApp: true` (which serves `/index.html`). Other origins use `indexDocument` and `errorDocument` only when explicitly set.

## Referenceable parameters

Read these parameters from the parent resource. For example, use `myApi.cdnUrl` in TypeScript or `$ResourceParam('myApi', 'cdnUrl')` in YAML.

| Parameter | Description |
|---|---|
| `cdnDomain` | Default CDN hostname (or first distribution's AWS hostname when using custom domains) |
| `cdnUrl` | Default CDN URL when no custom domains are configured |
| `cdnCustomDomains` | Configured custom domain hostname(s) |
| `cdnCustomDomainUrls` | Configured custom domain URL(s) |
| `cdnCanonicalDomain` | CloudFront distribution hostname(s) for DNS records |
| `cdnCanonicalUrl` | CloudFront distribution URL(s) |

## API Reference

The `cdn` property uses `CdnConfiguration` on the parent resource.


### Definition: `CdnConfiguration`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/cdn` with definition name `CdnConfiguration`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `enabled` | yes | `boolean` | `false` |
| `cachingOptions` | no | `CdnCachingOptions` | - |
| `cloudfrontPriceClass` | no | `string: "PriceClass_100" \| "PriceClass_200" \| "PriceClass_All"` | `PriceClass_All` |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `defaultRoutePrefix` | no | `string` | - |
| `disableInvalidationAfterDeploy` | no | `boolean` | `false` |
| `edgeFunctions` | no | `EdgeFunctionsConfig` | - |
| `errorDocument` | no | `string` | `/404.html` |
| `forwardingOptions` | no | `CdnForwardingOptions` | - |
| `indexDocument` | no | `string` | `/index.html` |
| `routeRewrites` | no | `Array<CdnRouteRewrite>` | - |
| `useFirewall` | no | `string` | - |


## FAQ

### Why isn't my API or ALB response being cached?

Dynamic origins default to `defaultTTL: 0`, so CloudFront caches only when your origin returns `Cache-Control` or `Expires` headers or you set `cachingOptions.defaultTTL`. Dynamic origins also include query strings and `Authorization` in the default cache key.

### What happens to the CDN cache when I deploy?

Stacktape invalidates all cached paths automatically after each deploy. Set `disableInvalidationAfterDeploy: true` if your assets use content-hashed filenames.

### Can I route different paths to different backends under one domain?

Yes. Add `routeRewrites` matching path wildcards (such as `/assets/*`) to a bucket, HTTP API Gateway, ALB, Lambda function (`url.enabled: true`), or external `custom-origin`. Rewrites evaluate in order and can each override caching, forwarding, and edge functions.

### Why did my custom domain certificate fail to attach?

CloudFront requires certificates to be in ACM `us-east-1`, regardless of your stack's deploy region. Check that `customCertificateArn` is in `us-east-1`, or that the domain shows **Ready** under **Configuration → Domains** in the Console.
