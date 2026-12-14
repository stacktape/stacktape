# BucketCdnConfiguration API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { CdnCachingOptions, CdnForwardingOptions, CdnRouteRewrite, DomainConfiguration, EdgeFunctionsConfig } from 'stacktape';

type BucketCdnConfiguration = {
  /** Enable CDN (CloudFront) for faster global delivery and lower bandwidth costs. */
  enabled: boolean;
  /** Control how long and what gets cached at the CDN edge. */
  cachingOptions?: CdnCachingOptions;
  /** Which regions the CDN serves from. Fewer regions = lower cost, but slower for distant users. */
  cloudfrontPriceClass?: "PriceClass_100" | "PriceClass_200" | "PriceClass_All";
  /** Custom domains (e.g., `cdn.example.com`). Stacktape auto-creates DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Prepend a path prefix to all requests forwarded to the origin. */
  defaultRoutePrefix?: string;
  /** Skip clearing the CDN cache after each deploy. */
  disableInvalidationAfterDeploy?: boolean;
  /** Disables URL normalization. */
  disableUrlNormalization?: boolean;
  /** Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing). */
  edgeFunctions?: EdgeFunctionsConfig;
  /** Page to show for 404 errors (e.g., `/error.html`). */
  errorDocument?: string;
  /** Control which headers, cookies, and query params are forwarded to your origin. */
  forwardingOptions?: CdnForwardingOptions;
  /** Page served for requests to `/`. */
  indexDocument?: string;
  /** Rewrites incoming requests to work for a single-page application. */
  rewriteRoutesForSinglePageApp?: boolean;
  /** Route specific URL patterns to different origins (e.g., `/api/*` → Lambda, `/assets/*` → S3). */
  routeRewrites?: Array<CdnRouteRewrite>;
  /** Name of a `web-app-firewall` resource to protect this CDN from common web exploits. */
  useFirewall?: string;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`
- Default: `false`

Enable CDN (CloudFront) for faster global delivery and lower bandwidth costs.

Caches responses at edge locations worldwide so users get content from the nearest server.
The CDN itself has no monthly fee — you pay per request (~$0.01/10k) and per GB transferred.

## Property: `cachingOptions`

- Required: no
- Type: `CdnCachingOptions`

Control how long and what gets cached at the CDN edge.

When the origin response has no `Cache-Control` header, defaults apply:

**Bucket origins**: cached for 6 months (or until invalidated on deploy).
**API Gateway / Load Balancer origins**: not cached.

## Property: `cloudfrontPriceClass`

- Required: no
- Type: `string: "PriceClass_100" | "PriceClass_200" | "PriceClass_All"`
- Default: `PriceClass_All`

Which regions the CDN serves from. Fewer regions = lower cost, but slower for distant users.

**`PriceClass_100`**: North America + Europe. Cheapest option. Good if your users are in the US/EU.
**`PriceClass_200`**: Adds Asia, Middle East, Africa.
**`PriceClass_All`** (default): All regions worldwide, including South America and Oceania.

The CDN itself has no monthly base cost - you only pay per request and per GB transferred.
The price class controls which edge locations are used, and some regions cost more per request.

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Custom domains (e.g., `cdn.example.com`). Stacktape auto-creates DNS records and TLS certificates.

Your domain must be added as a Route53 hosted zone in your AWS account first.

## Property: `defaultRoutePrefix`

- Required: no
- Type: `string`

Prepend a path prefix to all requests forwarded to the origin.

E.g., with prefix `/v2`, a request for `/users` is forwarded to the origin as `/v2/users`.

## Property: `disableInvalidationAfterDeploy`

- Required: no
- Type: `boolean`
- Default: `false`

Skip clearing the CDN cache after each deploy.

By default, all cached content is flushed on every deploy so users see the latest version.
Set to `true` if you manage cache invalidation yourself or want to keep cached content between deploys.

## Property: `disableUrlNormalization`

- Required: no
- Type: `boolean`
- Default: `false`

Disables URL normalization.

URL normalization is enabled by default and is useful for serving HTML files from the bucket with clean URLs.

## Property: `edgeFunctions`

- Required: no
- Type: `EdgeFunctionsConfig`

Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing).

`onRequest`: Before cache lookup — modify the request, add auth, or return early.
`onResponse`: Before returning to the client — modify headers, add cookies.

## Property: `errorDocument`

- Required: no
- Type: `string`
- Default: `/404.html`

Page to show for 404 errors (e.g., `/error.html`).

## Property: `forwardingOptions`

- Required: no
- Type: `CdnForwardingOptions`

Control which headers, cookies, and query params are forwarded to your origin.

By default, all headers/cookies/query params are forwarded. Use this to restrict
what reaches your app (e.g., strip cookies for static content).

## Property: `indexDocument`

- Required: no
- Type: `string`
- Default: `/index.html`

Page served for requests to `/`.

## Property: `rewriteRoutesForSinglePageApp`

- Required: no
- Type: `boolean`

Rewrites incoming requests to work for a single-page application.

The routing works as follows:

If the path has an extension (e.g., `.css`, `.js`, `.png`), the request is not rewritten, and the appropriate file is returned.
If the path does not have an extension, the request is routed to `index.html`.

This allows single-page applications to handle routing on the client side.

## Property: `routeRewrites`

- Required: no
- Type: `Array<CdnRouteRewrite>`

Route specific URL patterns to different origins (e.g., `/api/*` → Lambda, `/assets/*` → S3).

Evaluated in order; first match wins. Unmatched requests go to the default origin.
Each route can have its own caching and forwarding settings.

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this CDN from common web exploits.
