Before the first deploy:

1. [Create a Slack app](https://api.slack.com/apps) **From a manifest** and paste `slack-app-manifest.yml`.
2. Install it to your workspace. Copy the **Bot User OAuth Token** (OAuth & Permissions) and the **Signing Secret**
   (Basic Information).
3. Store both: `stacktape secret set slack-bot-token` and `stacktape secret set slack-signing-secret`.

After the deploy:

1. In the Slack app, open **Event Subscriptions**, turn them on and enter the **function URL** printed to the terminal.
2. Under **Subscribe to bot events**, add `app_mention` and save.
3. Invite the bot to a channel and mention it: `@AI Assistant summarize this thread`.

- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
