# CDN

A Stacktape CDN attaches an AWS CloudFront distribution to a [bucket](/resources/storage/s3-bucket), [HTTP API Gateway](/resources/networking/http-api-gateway), [Application Load Balancer](/resources/networking/application-load-balancer), or [Lambda function](/resources/compute/lambda-function). CloudFront bills per request (~$0.01 per 10,000 requests) plus data transfer out, with no monthly base fee.

A CDN attached to an Application Load Balancer needs its own `cdn.customDomains` when you deploy without the Console; without them, the deploy stops with `CONFIG_NEEDS_CONSOLE`. Bucket, function, and API Gateway CDNs fall back to their CloudFront URL.

## When to use

Add a CDN when users are geographically distributed and you want edge caching, lower latency, multi-origin routing, edge functions, or CloudFront WAF protection:

- **Static sites and SPAs**: HTML, CSS, JS, and images from a bucket. Bucket origins default to a 6-month cache TTL when no `Cache-Control` or `Expires` header is set, and Stacktape invalidates cached files on each deploy.
- **Cacheable API responses**: product catalogs, config endpoints, or public content where CloudFront serves cache hits from the edge.
- **Multi-origin routing**: serve `/api/*` from an API Gateway and `/assets/*` from a bucket under one domain.
- **Edge request hooks**: run [edge functions](/resources/compute/edge-function) to check JWTs, rewrite URLs, or inject headers before requests hit the origin.
- **Edge WAF**: attach a `cdn`-scoped [web application firewall](/resources/security/web-application-firewall) in front of the distribution.

## When NOT to use

- **Fully dynamic, user-specific APIs**: if every response is personalized and uncacheable, CloudFront adds request charges and propagation delay without caching benefit.
- **Development and staging stages**: CloudFront distribution updates and cache invalidations slow down iteration compared to hitting the origin directly.
- **Low-traffic, single-region apps**: when users are near your AWS region, the latency gain is negligible.

## Basic example

CDN is a `cdn` property on a supported parent resource, not a standalone resource. Setting `enabled: true` creates a CloudFront distribution with `PriceClass_All`, automatic Gzip and Brotli compression, and automatic cache invalidation on deploy.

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
    resources: { myApi }
  };
});
```


With CDN enabled on an API Gateway, ALB, or Lambda function, `defaultTTL` is `0`: responses are cached only when your origin returns `Cache-Control` or `Expires` headers, or when you set `cachingOptions.defaultTTL`.

### Bucket-backed CDN

For [bucket](/resources/storage/s3-bucket) origins, `defaultTTL` is 6 months (15,768,000 seconds) when the object has no `Cache-Control` or `Expires` header, and Stacktape invalidates cached files on each deploy.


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
    resources: { staticAssets }
  };
});
```


`PriceClass_100` limits edge locations to North America and Europe (lowest per-request cost). See [Price class](#price-class) for all three options.

Reference the CDN URL through the parent resource name with `$ResourceParam('staticAssets', 'cdnUrl')`, or read it after deploy with [`stacktape param get`](/cli/param-get). See [Referenceable parameters](#referenceable-parameters) for all CDN parameters.

## Examples

### Static site with custom domain

A bucket-backed CDN with a custom domain and `PriceClass_100` for a static site or SPA:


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
    resources: { frontend },
    stackConfig: {
      outputs: [{ name: 'siteUrl', value: "$ResourceParam('frontend', 'cdnCanonicalUrl')" }]
    }
  };
});
```


The custom domain needs an issued `us-east-1` certificate; set up a Route 53 hosted zone and certificates with [`stacktape domain add`](/cli/domain-add), or see [Custom domains](#custom-domains) for external DNS.

### Multi-origin API with WAF

An HTTP API Gateway CDN that serves `/assets/*` from a bucket and attaches a `cdn`-scoped firewall:


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway, Bucket, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const assets = new Bucket({});

  const waf = new WebAppFirewall({
    scope: 'cdn'
  });

  const api = new HttpApiGateway({
    cdn: {
      enabled: true,
      useFirewall: 'waf',
      routeRewrites: [
        {
          path: '/assets/*',
          routeTo: {
            type: 'bucket',
            properties: { bucketName: 'assets' }
          },
          cachingOptions: { defaultTTL: 86400 }
        }
      ]
    }
  });

  return {
    resources: { assets, waf, api }
  };
});
```


Requests to `/assets/*` come from the bucket with a 24-hour default TTL. Other requests go to API Gateway with a default TTL of zero. See [Web application firewall](/resources/security/web-application-firewall) for WAF rules and [Route rewrites](#route-rewrites) for all origin types.

## Caching

Default caching depends on the origin type:

- **Bucket origins**: `defaultTTL` is 6 months (15,768,000 seconds) when the object has no `Cache-Control` or `Expires` header. `maxTTL` is 1 year and `minTTL` is `0`. Stacktape invalidates cached files on every deploy.
- **API Gateway, ALB, Lambda function, and custom origins**: `defaultTTL` is `0` (not cached unless your origin sends `Cache-Control` or `Expires` headers, or you set `cachingOptions.defaultTTL`).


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
    resources: { myApi }
  };
});
```


`defaultTTL` (seconds) applies when the origin sends no `Cache-Control` or `Expires` header. `maxTTL` caps caching even if the origin sends a higher `max-age`, and `minTTL` raises it if the origin sends a lower one. The default `cacheMethods` includes `GET`, `HEAD`, and `OPTIONS`, so preflight responses are eligible for caching.

Gzip and Brotli compression are on by default; set `disableCompression: true` only if your origin compresses responses itself. To reuse an existing CloudFront cache policy instead of configuring TTL and cache key options, set `cachePolicyId`.

### Cache key

The cache key decides which requests share a cached response. With compression enabled (the default), CloudFront includes the normalized `Accept-Encoding` header when present. The rest of the key depends on the origin.

- **Bucket origins** use the URL path and ignore cookies and query strings.
- **Dynamic origins** (API Gateway, ALB, Lambda function, custom-origin) key on URL path, all query strings, and the `Authorization` header (no cookies).

CloudFront forwards all headers, cookies, and query parameters in the cache key to the origin. Include values that affect the response. Adding values that differ on every request reduces cache hits.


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
    resources: { myApi }
  };
});
```


This example caches public responses by path, `page`, `limit`, and `Accept-Language`, with separate entries for supported encodings. It leaves out cookies and `Authorization`, so use it only for content that can be shared across users.

Supported options: cookies accept `none`, `all`, `whitelist`, or `allExcept`; headers accept `none` or `whitelist`; query strings accept `none`, `all`, or `whitelist`.

## Route rewrites

Route rewrites let one CDN distribution route different path patterns (wildcards such as `/api/*`, `*.jpg`, or `/docs/v2/*`) to different origins. Rewrites are evaluated in order and the first match wins; unmatched requests go to the parent resource.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway, Bucket } from 'stacktape';
export default defineConfig(() => {
  const assetsBucket = new Bucket({});

  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      routeRewrites: [
        {
          path: '/assets/*',
          routeTo: {
            type: 'bucket',
            properties: { bucketName: 'assetsBucket' }
          },
          cachingOptions: {
            defaultTTL: 86400
          }
        }
      ]
    }
  });

  return {
    resources: { assetsBucket, myApi }
  };
});
```


Requests to `/assets/*` are served from the `assetsBucket` bucket with a 24-hour default cache TTL, while all other requests go to the API gateway. This is a common pattern for SPAs: serve static assets from a bucket and proxy API calls to a backend through the same domain.

In `routeTo.properties`, the names `bucketName`, `httpApiGatewayName`, `loadBalancerName`, and `functionName` refer to Stacktape resource names defined in `resources`, not generated AWS physical names. The name must match the key used when returning the resource from `defineConfig`.

Each route rewrite can independently override `cachingOptions`, `forwardingOptions`, and `edgeFunctions`, so you can cache static assets aggressively while passing API requests through uncached.

Route rewrites support five origin types:

| Origin type | `type` value | Routes to |
|---|---|---|
| S3 bucket | `bucket` | A `bucket` resource in your stack |
| HTTP API Gateway | `http-api-gateway` | An `http-api-gateway` resource |
| Application Load Balancer | `application-load-balancer` | An `application-load-balancer` resource |
| Lambda function | `function` | A `function` resource (must have `url.enabled: true`) |
| External domain | `custom-origin` | Any external domain (e.g., `api.example.com`) |

For the `custom-origin` type, you specify a `domainName`, optional `protocol` (`HTTP` or `HTTPS`, default `HTTPS`), and optional `port`. This is useful for routing part of your traffic to a legacy API or third-party service while keeping everything behind one CDN domain.

Bucket route targets support `disableUrlNormalization` (disables clean URL normalization like `/about` to `/about.html`, defaults to `false`). ALB route targets support `listenerPort` (for custom listener setups) and `originDomainName` (when the ALB has no custom domains and uses `customCertificateArns`).

### Route prefixes

A `routePrefix` on a rewrite prepends a path prefix before forwarding to the origin. For example, with `routePrefix: '/v2'`, a request for `/users` is forwarded to the origin as `/v2/users`.

The top-level `defaultRoutePrefix` prepends a path prefix to all requests forwarded to the default origin. This is useful for versioned APIs or when your origin serves content from a sub-path. For example, setting `defaultRoutePrefix: '/v2'` on the CDN forwards all unmatched requests with `/v2` prepended to the path.

## Forwarding

Forwarding options control which headers, cookies, and query parameters CloudFront passes to your origin. Defaults depend on the origin type:

- **Dynamic origins** (API Gateway, ALB, Lambda function, custom-origin): forwards all cookies, all query strings, and all headers except `Host`.
- **Bucket origins**: the origin request policy forwards no cookies or query strings and selects only `if-match`, `if-none-match`, and `if-modified-since` from viewer headers.

CloudFront also forwards values in the cache key, even if the origin request policy leaves them out.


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
    resources: { myApi }
  };
});
```


This configuration strips cookies, forwards `Accept`, `Accept-Language`, and all query parameters, and adds `X-Forwarded-By: cdn`. The default dynamic cache key still forwards `Authorization` and the normalized `Accept-Encoding` header when present.


> **Warning:** If your origin uses `Authorization` to control access, keep it in the cache key or disable caching. [Forwarding the header alone](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html) can let CloudFront serve one user's cached response to another user.


Cookie forwarding supports `none`, `whitelist`, and `all`. Query string forwarding supports `all`, `none`, and `whitelist`. Header forwarding supports `none`, `whitelist`, `allViewer`, `allViewerAndWhitelistCloudFront` (viewer headers plus selected CloudFront headers such as `CloudFront-Viewer-Country`), and `allExcept`.

By default, bucket origins allow `GET`, `HEAD`, and `OPTIONS`. Other origins also allow `PUT`, `PATCH`, `POST`, and `DELETE`. Restrict them with `allowedMethods` (for example, `['GET', 'HEAD']` for read-only content). To reuse an existing CloudFront origin request policy, set `originRequestPolicyId`.

## Custom domains

Attach your own domain (such as `app.example.com`) with `cdn.customDomains`. For Route 53 DNS, run [`stacktape domain add`](/cli/domain-add) before the first deploy, then run it again after your nameservers point to Route 53 and wait until the `us-east-1` certificate shows **Issued** in ACM. Without an issued certificate in `us-east-1`, the deploy stops with an error.

Without `cdn.customDomains`, use the URL Stacktape prints after deployment. An ALB CDN requires `cdn.customDomains` when you deploy without the Console.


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
    resources: { myApi }
  };
});
```


Domains share a distribution when they have the same apex domain, certificate, and `disableDnsRecordCreation` setting. For DNS managed outside Route 53, set both `disableDnsRecordCreation: true` and `customCertificateArn` (pointing to an ACM certificate in `us-east-1`). Setting `disableDnsRecordCreation: true` alone only skips creating the Route 53 record; it still requires an issued certificate from Route 53 setup.


> **Warning:** CloudFront requires viewer certificates to be in ACM `us-east-1`, regardless of your stack's deploy region. Any `customCertificateArn` you pass must be from `us-east-1`.


Custom domain URLs are exposed as `$ResourceParam('myApi', 'cdnCustomDomainUrls')`. See [Custom domains](/resources/networking/custom-domains) for the full external DNS steps.

## Edge functions

Edge functions run [edge Lambda functions](/resources/compute/edge-function) at CloudFront hook points on requests and responses. Reference them by resource name in `edgeFunctions`.

Use edge functions for lightweight checks that must happen before hitting the origin (JWT verification, URL rewrites, security headers, A/B routing). Keep business logic and database calls in your origin, because edge functions replicate globally, deploy slower, and are harder to debug.

Four hook points are available:

| Hook | Runs when | Common use cases |
|---|---|---|
| `onRequest` | CDN receives request (before cache lookup) | Auth checks, URL rewrites, A/B testing, early responses |
| `onResponse` | Before returning response to client (does not run if origin returned 400+ error or `onRequest` already generated a response) | Modify response headers, add security headers, set cookies |
| `onOriginRequest` | Before forwarding to origin (after cache miss) | Modify origin request path or headers |
| `onOriginResponse` | After origin responds (before caching) | Modify response before it enters cache |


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
        onRequest: 'authAtEdge',
        onResponse: 'securityHeaders'
      }
    }
  });

  return {
    resources: { authAtEdge, securityHeaders, myApi }
  };
});
```


`onRequest` runs before the cache lookup, so it can return early (such as a `401`) without hitting the cache or origin. `onResponse` runs before returning to the client (useful for response headers or cookies).


> **Warning:** For bucket origins, a custom `onOriginRequest` replaces Stacktape's handler for URL normalization and single-page app rewrites. Your handler must implement any of that behavior you still need.


You can also set `edgeFunctions` per entry in `routeRewrites`.

## Price class

`cloudfrontPriceClass` controls which CloudFront edge regions serve your content and determines per-request and transfer rates:

| Price class | Regions covered | Relative cost |
|---|---|---|
| `PriceClass_100` | North America + Europe | Lowest |
| `PriceClass_200` | + Asia, Middle East, Africa | Mid-range |
| `PriceClass_All` (default) | All regions worldwide, including South America and Oceania | Highest |

If your users are mainly in North America and Europe, start with `PriceClass_100` and move up only as traffic grows in other regions.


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
    resources: { myApi }
  };
});
```


## Firewall

Set `useFirewall` to the resource name of a `cdn`-scoped [web application firewall](/resources/security/web-application-firewall) to attach it to the CloudFront distribution. AWS WAF bills a monthly fee per web ACL and per rule plus per-request inspection charges, so skip it on dev stages and internal tools.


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
      useFirewall: 'myFirewall'
    }
  });

  return {
    resources: { myFirewall, myApi }
  };
});
```


## Cache invalidation

By default, Stacktape invalidates all cached CDN paths on every deploy and CloudFront propagates the invalidation asynchronously. Set `disableInvalidationAfterDeploy: true` if your build uses content-hashed filenames and you want to skip invalidation between deploys.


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
    resources: { myApi }
  };
});
```


## Document defaults

For a bucket-backed distribution, `/` serves `index.html` by default. A 404 response uses `/404.html` unless you set `errorDocument` or enable `rewriteRoutesForSinglePageApp`, which uses `/index.html`. Other origins use `indexDocument` and `errorDocument` only when you set them explicitly.

## Referenceable parameters

Access CDN parameters through the parent resource name with `$ResourceParam()` (for example, `$ResourceParam('myApi', 'cdnUrl')`):

| Parameter | Description |
|---|---|
| `cdnDomain` | Default CDN hostname, or the first distribution's AWS hostname when using custom domains |
| `cdnUrl` | Default CDN URL when no custom domains are configured |
| `cdnCustomDomains` | Custom domain value(s) for the CDN |
| `cdnCustomDomainUrls` | Custom domain URL value(s) for the CDN |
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

### How much does a CloudFront CDN cost?

CloudFront has no monthly base fee. You pay per request (~$0.01 per 10,000 requests) and per GB of data transferred out, with rates varying by region. `cloudfrontPriceClass` controls which regions serve traffic: `PriceClass_100` (North America and Europe) is cheapest, `PriceClass_200` adds Asia, Middle East, and Africa, and `PriceClass_All` (default) covers all regions.

### When should I add a CDN to my API?

Add a CDN when your API serves cacheable public data, needs lower global latency, or shares one domain with a static frontend through `routeRewrites`. Skip it for fully dynamic, user-specific APIs and dev stages.

### Why isn't my API or ALB content being cached?

Dynamic origins (API Gateway, ALB, Lambda function, custom-origin) default to `defaultTTL: 0`, so CloudFront caches only when the origin sends `Cache-Control` or `Expires` headers or you set `cachingOptions.defaultTTL`. (Bucket origins default to 6 months when no `Cache-Control` or `Expires` header is present.) Dynamic origins also include all query strings and the `Authorization` header in the default cache key. Only remove values from `cacheKeyParameters` if the response is safe to share across those requests.

### What happens to the CDN cache when I deploy?

By default, Stacktape invalidates all cached content on every deploy (CloudFront invalidations propagate asynchronously over a short delay). Set `disableInvalidationAfterDeploy: true` if you use content-hashed filenames.

### Can I route different URL paths to different backends?

Yes, with `routeRewrites`. Each rewrite matches a path pattern (wildcards supported) and targets a bucket, HTTP API Gateway, ALB, Lambda function (`url.enabled: true`), or external `custom-origin`. Rewrites run in order, first match wins, and unmatched requests fall through to the parent resource. Each rewrite can override `cachingOptions`, `forwardingOptions`, and `edgeFunctions`.

### Why does my custom domain certificate fail to attach?

CloudFront requires the viewer certificate to be in ACM `us-east-1`, regardless of where your stack deploys. If you pass `customCertificateArn`, make sure it is in `us-east-1`. If you use [`stacktape domain add`](/cli/domain-add), verify the domain has a [Route 53 hosted zone](/resources/networking/custom-domains) and the `us-east-1` certificate shows **Issued** before deploying.
