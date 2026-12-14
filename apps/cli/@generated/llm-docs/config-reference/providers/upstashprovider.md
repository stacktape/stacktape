# UpstashProvider API Reference

## TypeScript definition

```typescript
type UpstashProvider = {
  /** Email address of your Upstash account. */
  accountEmail: string;
  /** API key for your Upstash account. Store as `$Secret()` for security. */
  apiKey: string;
};
```

## Property: `accountEmail`

- Required: yes
- Type: `string`

Email address of your Upstash account.

## Property: `apiKey`

- Required: yes
- Type: `string`

API key for your Upstash account. Store as `$Secret()` for security.

Create an API key in the Upstash console under Account > API Keys.
