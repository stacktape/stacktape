# LambdaUrlCorsConfig API Reference

Resource type: `function`

## TypeScript definition

```typescript
type LambdaUrlCorsConfig = {
  /** Enable CORS. When `true` with no other settings, uses permissive defaults (`*` for origins and methods). */
  enabled: boolean;
  /** Allow cookies and credentials in cross-origin requests. */
  allowCredentials?: boolean;
  /** Allowed request headers (e.g., `Content-Type`, `Authorization`). */
  allowedHeaders?: Array<string>;
  /** Allowed HTTP methods (e.g., `GET`, `POST`).

Function URLs answer CORS preflight (`OPTIONS`) requests themselves, so you don't need to list `OPTIONS`.
AWS doesn't accept it here, and Stacktape leaves it out if you list it. */
  allowedMethods?: Array<"*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT">;
  /** Allowed origins (e.g., `https://example.com`). Use `*` for any origin. */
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

Enable CORS. When `true` with no other settings, uses permissive defaults (`*` for origins and methods).

## Property: `allowCredentials`

- Required: no
- Type: `boolean`

Allow cookies and credentials in cross-origin requests.

## Property: `allowedHeaders`

- Required: no
- Type: `Array<string>`

Allowed request headers (e.g., `Content-Type`, `Authorization`).

## Property: `allowedMethods`

- Required: no
- Type: `Array<string: "*" | "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT">`

Allowed HTTP methods (e.g., `GET`, `POST`).

Function URLs answer CORS preflight (`OPTIONS`) requests themselves, so you don't need to list `OPTIONS`.
AWS doesn't accept it here, and Stacktape leaves it out if you list it.

## Property: `allowedOrigins`

- Required: no
- Type: `Array<string>`
- Default: `["*"]`

Allowed origins (e.g., `https://example.com`). Use `*` for any origin.

## Property: `exposedResponseHeaders`

- Required: no
- Type: `Array<string>`

Response headers accessible to browser JavaScript.

## Property: `maxAge`

- Required: no
- Type: `number`

How long (seconds) browsers can cache preflight responses.
