# LbRedirectProperties API Reference

Resource type: `application-load-balancer`

## TypeScript definition

```typescript
type LbRedirectProperties = {
  /** `HTTP_301` (permanent) or `HTTP_302` (temporary) redirect. */
  statusCode: "HTTP_301" | "HTTP_302";
  /** Redirect hostname. Use `#{host}` to keep the original. */
  host?: string;
  /** Redirect path (must start with `/`). Use `#{path}` to reuse the original path. */
  path?: string;
  /** Redirect port (1-65535). Use `#{port}` to keep the original. */
  port?: number;
  /** Redirect protocol. Cannot redirect HTTPS to HTTP. */
  protocol?: "HTTP" | "HTTPS";
  /** Query string for the redirect (without leading `?`). Use `#{query}` to preserve the original. */
  query?: string;
};
```

## Property: `statusCode`

- Required: yes
- Type: `string: "HTTP_301" | "HTTP_302"`

`HTTP_301` (permanent) or `HTTP_302` (temporary) redirect.

## Property: `host`

- Required: no
- Type: `string`

Redirect hostname. Use `#{host}` to keep the original.

## Property: `path`

- Required: no
- Type: `string`

Redirect path (must start with `/`). Use `#{path}` to reuse the original path.

## Property: `port`

- Required: no
- Type: `number`

Redirect port (1-65535). Use `#{port}` to keep the original.

## Property: `protocol`

- Required: no
- Type: `string: "HTTP" | "HTTPS"`

Redirect protocol. Cannot redirect HTTPS to HTTP.

## Property: `query`

- Required: no
- Type: `string`

Query string for the redirect (without leading `?`). Use `#{query}` to preserve the original.
