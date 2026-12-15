# CdnRouteRewrite API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
import type { CdnBucketRoute, CdnCachingOptions, CdnCustomDomainRoute, CdnForwardingOptions, CdnHttpApiGatewayRoute, CdnLambdaFunctionRoute, CdnLoadBalancerRoute, EdgeFunctionsConfig } from 'stacktape';

type CdnRouteRewrite = {
  /** URL path pattern to match (e.g., `/api/*`, `*.jpg`, `/docs/v2/*`). Wildcards supported. */
  path: string;
  /** Override caching behavior for requests matching this route. */
  cachingOptions?: CdnCachingOptions;
  /** Run edge functions on requests/responses matching this route. */
  edgeFunctions?: EdgeFunctionsConfig;
  /** Override which headers, cookies, and query params are forwarded for this route. */
  forwardingOptions?: CdnForwardingOptions;
  /** Prepend a path prefix to requests before forwarding to the origin. */
  routePrefix?: string;
  /** Where to send matching requests. Can be a bucket, API Gateway, load balancer, Lambda, or external domain. */
  routeTo?: CdnRouteRewriteRouteTo;
};

/** Union choices used by the properties above. */
type CdnRouteRewriteRouteTo =
  | CdnLoadBalancerRoute
  | CdnHttpApiGatewayRoute
  | CdnLambdaFunctionRoute
  | CdnCustomDomainRoute
  | CdnBucketRoute;
```

## Property: `path`

- Required: yes
- Type: `string`

URL path pattern to match (e.g., `/api/*`, `*.jpg`, `/docs/v2/*`). Wildcards supported.

## Property: `cachingOptions`

- Required: no
- Type: `CdnCachingOptions`

Override caching behavior for requests matching this route.

## Property: `edgeFunctions`

- Required: no
- Type: `EdgeFunctionsConfig`

Run edge functions on requests/responses matching this route.

## Property: `forwardingOptions`

- Required: no
- Type: `CdnForwardingOptions`

Override which headers, cookies, and query params are forwarded for this route.

## Property: `routePrefix`

- Required: no
- Type: `string`

Prepend a path prefix to requests before forwarding to the origin.

E.g., with prefix `/v2`, a request for `/users` is forwarded as `/v2/users`.

## Property: `routeTo`

- Required: no
- Type: `application-load-balancer | http-api-gateway | function | custom-origin | bucket`

Where to send matching requests. Can be a bucket, API Gateway, load balancer, Lambda, or external domain.

If not set, requests go to the default origin (the resource this CDN is attached to).

Choices:
- `application-load-balancer` (`CdnLoadBalancerRoute`) — Serve the matching requests from an Application Load Balancer.. Properties: `loadBalancerName: string`, `listenerPort?: number`, `originDomainName?: string`.
- `http-api-gateway` (`CdnHttpApiGatewayRoute`) — Serve the matching requests from an HTTP API Gateway.. Properties: `httpApiGatewayName: string`.
- `function` (`CdnLambdaFunctionRoute`) — Serve the matching requests from a Lambda function with an enabled function URL.. Properties: `functionName: string`.
- `custom-origin` (`CdnCustomDomainRoute`) — Serve the matching requests from any other domain.. Properties: `domainName: string`, `protocol?: string: "HTTP" | "HTTPS"`, `port?: number`.
- `bucket` (`CdnBucketRoute`) — Serve the matching requests from an S3 bucket.. Properties: `bucketName: string`, `disableUrlNormalization?: boolean`.
