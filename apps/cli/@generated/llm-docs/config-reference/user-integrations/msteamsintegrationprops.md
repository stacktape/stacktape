# MsTeamsIntegrationProps API Reference

## TypeScript definition

```typescript
type MsTeamsIntegrationProps = {
  /** Incoming Webhook URL for the MS Teams channel. Store as `$Secret()` for security. */
  webhookUrl: string;
};
```

## Property: `webhookUrl`

- Required: yes
- Type: `string`

Incoming Webhook URL for the MS Teams channel. Store as `$Secret()` for security.

Create an Incoming Webhook connector in your Teams channel settings to get this URL.
