export interface SlackIntegrationProps {
  /**
   * #### The Slack channel or DM ID to send notifications to.
   *
   * ---
   *
   * To find the ID: open the channel, click its name, and look at the bottom of the **About** tab.
   */
  conversationId: string;
  /**
   * #### Bot User OAuth Token for your Slack app. Store as `$Secret()` for security.
   *
   * ---
   *
   * Create a Slack app, add the `chat:write` scope, install it to your workspace, then copy the Bot User OAuth Token.
   */
  accessToken: string;
}


/** #### Notify a Slack channel with the bot token of your own Slack app. */
export interface SlackIntegration {
  type: 'slack';
  properties: SlackIntegrationProps;
}


export interface SlackAppIntegrationProps {
  /**
   * #### The Slack channel to notify, in the workspace connected to your organization through the Stacktape Slack app.
   *
   * ---
   *
   * Write the channel name (`#alerts` or `alerts`) or its ID. The name is resolved to the channel ID when you deploy,
   * so renaming the channel in Slack later does not break delivery. Public channels are joined by the app
   * automatically; invite the app to a private channel first (`/invite @Stacktape`).
   *
   * Connect the workspace once on the **Channels** page of the Stacktape Console. Unlike `slack`, no bot token is
   * stored in your configuration.
   */
  channel: string;
}


/** #### Notify a Slack channel through the Stacktape Slack app. No bot token in your config. */
export interface SlackAppIntegration {
  type: 'slack-app';
  properties: SlackAppIntegrationProps;
}


export interface MsTeamsIntegrationProps {
  /**
   * #### Incoming Webhook URL for the MS Teams channel. Store as `$Secret()` for security.
   *
   * ---
   *
   * Create an Incoming Webhook connector in your Teams channel settings to get this URL.
   */
  webhookUrl: string;
}


/** #### Notify a Microsoft Teams channel through an incoming webhook. */
export interface MsTeamsIntegration {
  type: 'ms-teams';
  properties: MsTeamsIntegrationProps;
}


/** #### Send the notification by email. */
export interface EmailIntegration {
  type: 'email';
  properties: EmailIntegrationProps;
}


export interface EmailIntegrationProps {
  /**
   * #### The email address of the sender.
   */
  sender: string;
  /**
   * #### The email address of the recipient.
   */
  recipient: string;
}


export interface DiscordIntegrationProps {
  /**
   * #### Discord Webhook URL for the channel. Store as `$Secret()` for security.
   *
   * ---
   *
   * Create a webhook in your Discord channel settings (Edit Channel → Integrations → Webhooks).
   */
  webhookUrl: string;
}


/** #### Notify a Discord channel through a webhook. */
export interface DiscordIntegration {
  type: 'discord';
  properties: DiscordIntegrationProps;
}


export interface WebhookIntegrationProps {
  /**
   * #### The URL to send webhook POST requests to.
   */
  url: string;
  /**
   * #### Optional signing secret for HMAC-SHA256 payload verification.
   *
   * ---
   *
   * If provided, each request includes an `X-Stacktape-Signature` header.
   */
  secret?: string;
  /**
   * #### Optional custom headers to include in each request.
   */
  headers?: { [header: string]: string };
}


/** #### Send the notification to your own URL as an HTTP POST request. */
export interface WebhookIntegration {
  type: 'webhook';
  properties: WebhookIntegrationProps;
}
