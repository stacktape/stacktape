# ForwardedIPConfig API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
type ForwardedIPConfig = {
  /** What to do when the header is missing. `MATCH` = apply rule action, `NO_MATCH` = skip. */
  fallbackBehavior: "MATCH" | "NO_MATCH";
  /** HTTP header containing the client IP (e.g., `X-Forwarded-For`). */
  headerName: string;
};
```

## Property: `fallbackBehavior`

- Required: yes
- Type: `string: "MATCH" | "NO_MATCH"`

What to do when the header is missing. `MATCH` = apply rule action, `NO_MATCH` = skip.

## Property: `headerName`

- Required: yes
- Type: `string`

HTTP header containing the client IP (e.g., `X-Forwarded-For`).
