# WebhookIntegrationProps API Reference

## TypeScript definition

```typescript
type WebhookIntegrationProps = {
  /** The URL to send webhook POST requests to. */
  url: string;
  /** Optional custom headers to include in each request. */
  headers?: unknown;
  /** Optional signing secret for HMAC-SHA256 payload verification. */
  secret?: string;
};
```

## Property: `url`

- Required: yes
- Type: `string`

The URL to send webhook POST requests to.

## Property: `headers`

- Required: no
- Type: `unknown`

Optional custom headers to include in each request.

## Property: `secret`

- Required: no
- Type: `string`

Optional signing secret for HMAC-SHA256 payload verification.

If provided, each request includes an `X-Stacktape-Signature` header.
