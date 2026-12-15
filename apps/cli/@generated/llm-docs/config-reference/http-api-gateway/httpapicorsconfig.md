# HttpApiCorsConfig API Reference

Resource type: `http-api-gateway`

## TypeScript definition

```typescript
type HttpApiCorsConfig = {
  /** Enable CORS. With no other options, uses permissive defaults (`*` origins, common headers). */
  enabled: boolean;
  /** Allow cookies/auth headers in cross-origin requests. */
  allowCredentials?: boolean;
  /** Allowed request headers in CORS preflight. */
  allowedHeaders?: Array<string>;
  /** Allowed HTTP methods. Auto-detected from integrations if not set. */
  allowedMethods?: Array<"*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT">;
  /** Allowed origins (e.g., `https://myapp.com`). Use `*` for any origin. */
  allowedOrigins?: Array<string>;
  /** Response headers accessible to browser JavaScript. */
  exposedResponseHeaders?: Array<string>;
  /** How long (seconds) browsers can cache preflight responses. */
  maxAge?: number;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`
- Default: `false`

Enable CORS. With no other options, uses permissive defaults (`*` origins, common headers).

## Property: `allowCredentials`

- Required: no
- Type: `boolean`

Allow cookies/auth headers in cross-origin requests.

## Property: `allowedHeaders`

- Required: no
- Type: `Array<string>`

Allowed request headers in CORS preflight.

## Property: `allowedMethods`

- Required: no
- Type: `Array<string: "*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT">`

Allowed HTTP methods. Auto-detected from integrations if not set.

## Property: `allowedOrigins`

- Required: no
- Type: `Array<string>`
- Default: `["*"]`

Allowed origins (e.g., `https://myapp.com`). Use `*` for any origin.

## Property: `exposedResponseHeaders`

- Required: no
- Type: `Array<string>`

Response headers accessible to browser JavaScript.

## Property: `maxAge`

- Required: no
- Type: `number`

How long (seconds) browsers can cache preflight responses.
