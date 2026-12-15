# BucketCorsRule API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
type BucketCorsRule = {
  /** Allowed request headers. */
  allowedHeaders?: Array<string>;
  /** S3 accepts `GET`, `POST`, `PUT`, `DELETE` and `HEAD`. It rejects `PATCH` and `*`. */
  allowedMethods?: Array<"*" | "DELETE" | "GET" | "HEAD" | "PATCH" | "POST" | "PUT">;
  /** Allowed origins (e.g., `https://example.com`). Use `*` for any. */
  allowedOrigins?: Array<string>;
  /** Response headers accessible to browser JavaScript. */
  exposedResponseHeaders?: Array<string>;
  /** How long (seconds) browsers can cache preflight responses. */
  maxAge?: number;
};
```

## Property: `allowedHeaders`

- Required: no
- Type: `Array<string>`

Allowed request headers.

## Property: `allowedMethods`

- Required: no
- Type: `Array<string: "*" | "DELETE" | "GET" | "HEAD" | "PATCH" | "POST" | "PUT">`

S3 accepts `GET`, `POST`, `PUT`, `DELETE` and `HEAD`. It rejects `PATCH` and `*`.

## Property: `allowedOrigins`

- Required: no
- Type: `Array<string>`

Allowed origins (e.g., `https://example.com`). Use `*` for any.

## Property: `exposedResponseHeaders`

- Required: no
- Type: `Array<string>`

Response headers accessible to browser JavaScript.

## Property: `maxAge`

- Required: no
- Type: `number`

How long (seconds) browsers can cache preflight responses.
