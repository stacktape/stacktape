# SlackIntegrationProps API Reference

## TypeScript definition

```typescript
type SlackIntegrationProps = {
  /** Bot User OAuth Token for your Slack app. Store as `$Secret()` for security. */
  accessToken: string;
  /** The Slack channel or DM ID to send notifications to. */
  conversationId: string;
};
```

## Property: `accessToken`

- Required: yes
- Type: `string`

Bot User OAuth Token for your Slack app. Store as `$Secret()` for security.

Create a Slack app, add the `chat:write` scope, install it to your workspace, then copy the Bot User OAuth Token.

## Property: `conversationId`

- Required: yes
- Type: `string`

The Slack channel or DM ID to send notifications to.

To find the ID: open the channel, click its name, and look at the bottom of the **About** tab.
