# ForwardedIPConfig API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
type ForwardedIPConfig = {
  /** How to treat a malformed IP address. If the header is missing, AWS WAF skips the rule. */
  fallbackBehavior: "MATCH" | "NO_MATCH";
  /** HTTP header containing the client IP (e.g., `X-Forwarded-For`). */
  headerName: string;
};
```

## Property: `fallbackBehavior`

- Required: yes
- Type: `string: "MATCH" | "NO_MATCH"`

How to treat a malformed IP address. If the header is missing, AWS WAF skips the rule.

## Property: `headerName`

- Required: yes
- Type: `string`

HTTP header containing the client IP (e.g., `X-Forwarded-For`).
