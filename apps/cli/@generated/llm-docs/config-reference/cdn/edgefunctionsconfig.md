# EdgeFunctionsConfig API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type EdgeFunctionsConfig = {
  /** Name of an `edge-lambda-function` to run before forwarding to the origin (after cache miss). */
  onOriginRequest?: string;
  /** Name of an `edge-lambda-function` to run after the origin responds (before caching). */
  onOriginResponse?: string;
  /** Name of an `edge-lambda-function` to run when the CDN receives a request (before cache lookup). */
  onRequest?: string;
  /** Name of an `edge-lambda-function` to run before returning the response to the client. */
  onResponse?: string;
};
```

## Property: `onOriginRequest`

- Required: no
- Type: `string`

Name of an `edge-lambda-function` to run before forwarding to the origin (after cache miss).

Only runs on cache misses. Use to modify the request before it reaches your origin.

**Warning:** Stacktape uses this trigger internally for bucket/web-service/API Gateway CDN setups.
Overriding it may break default behavior. Only use if you know what you're doing.

## Property: `onOriginResponse`

- Required: no
- Type: `string`

Name of an `edge-lambda-function` to run after the origin responds (before caching).

Modify the response before it's cached and returned. Changes are cached as if they came from the origin.

## Property: `onRequest`

- Required: no
- Type: `string`

Name of an `edge-lambda-function` to run when the CDN receives a request (before cache lookup).

Use to modify the request, add auth checks, or return an immediate response without hitting the origin.

## Property: `onResponse`

- Required: no
- Type: `string`

Name of an `edge-lambda-function` to run before returning the response to the client.

Use to modify response headers, add security headers, or set cookies.
Does not run if the origin returned a 400+ error or if `onRequest` already generated a response.
