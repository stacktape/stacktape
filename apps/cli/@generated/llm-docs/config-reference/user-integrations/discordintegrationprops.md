# DiscordIntegrationProps API Reference

## TypeScript definition

```typescript
type DiscordIntegrationProps = {
  /** Discord Webhook URL for the channel. Store as `$Secret()` for security. */
  webhookUrl: string;
};
```

## Property: `webhookUrl`

- Required: yes
- Type: `string`

Discord Webhook URL for the channel. Store as `$Secret()` for security.

Create a webhook in your Discord channel settings (Edit Channel → Integrations → Webhooks).
