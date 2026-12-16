# Alert Channels

Alert channels are named destinations in the Stacktape Console (**Slack**, **Email**, **Microsoft Teams**, **Discord**, or **Webhook**) that you reuse across [notification rules](/observability/notifications), [budget alerts](/managing-costs/budgets), and [config alarms](/observability/alarms#notification-targets) without duplicating webhook URLs or tokens.

If you need alarm credentials to stay strictly inside your AWS account instead of Stacktape, configure inline `notificationChannels` directly on your [alarms](/observability/alarms#notification-targets).


## Creating a channel

1. Open **Alerting → Channels** in the Console. Channels whose last delivery failed appear at the top.
2. Click **New channel** (requires `org:manage-alert-channels`) and pick a tab: **Slack**, **Email**, **Teams**, **Discord**, or **Webhook**.
3. Under **Alerts to send**, adjust the defaults (incidents, failed deploys on all stages, successful deploys on production, and new critical/high security findings; you can also enable **Pull request previews** or **Weekly savings report**), or select **Choose specific events and scope** to define a custom rule.
4. Click **Add channel and send a test**. Stacktape sends a test message and opens the channel's page with the result.


After saving, the Console hides webhook URLs, bot tokens, and signing secrets. Leave those fields blank when editing to keep the current values.

## Channel types

| Channel | Best for |
|---|---|
| **Slack (Stacktape app)** | Live-updating cards, in-Slack action buttons (acknowledge, mute, resolve, rollback, snooze), no bot token to manage |
| **Slack (bot token)** | Teams required to operate their own Slack app (plain messages without live cards or buttons) |
| **Microsoft Teams** | Microsoft 365 teams via an incoming `webhookUrl` |
| **Discord** | Teams on Discord via a channel `webhookUrl` |
| **Email** | Comma-separated inbox recipients outside chat |
| **Webhook** | Custom HTTP endpoints (`url`, optional signing `secret`) and external incident tools |

### Slack (Stacktape app)

Under the **Slack** tab in **New channel**, click **Connect Slack** to link your workspace, then select a channel. (To use your own bot token and `conversationId` instead, click **Use a bot token instead**.) Slack issues the app token, which Stacktape stores in AWS Secrets Manager in Stacktape's AWS account.

The app requests only permissions to post/edit messages, upload alarm graph images, list channels, and read member names/emails to match Slack users to Console accounts. It never reads message history. Public channels join automatically; for private channels, run `/invite @Stacktape` first.

Each alert type arrives as a single live-updating card:


- **Incidents:** updates as status changes, with later events in its thread and a 3-hour CloudWatch metric graph when triggered by an alarm. Shows the live release and commit with a diff link.
  - **Acknowledge** works for anyone in the workspace.
  - **Mute 1 hour**, **Mute 24 hours**, and **Resolve** (asks confirmation) run as your Console user (`incidents:manage` + project access; first click matches your Slack email or sends a 15-minute link to connect accounts).
  - **Roll back to** in the overflow menu rolls back to the previous release (`deployments:rollback`, confirms inside the card).
- **Deployments & PR previews:** one card per deploy showing trigger, commit/branch, duration, changes link, endpoints or failure text, plus **Redeploy** (`deployments:deploy`) and **Roll back to** (`deployments:rollback`). Enable **Pull request previews** under **Alerts to send** for one live-updated preview-URL card per PR.
- **Security findings:** one digest card per report listing new critical and high findings with an **Ignore** button (`security:manage`, optional reason; reopen anytime in the Console).
- **Budgets:** one card per budget per month showing spend, forecast pace, and days left, with **Show drivers** (private reply listing cost-driving stacks) and **Snooze until month end** (`org:manage-budgets`; undo with **Resume alerts** on the budget's Console page).

#### Reference in stack config

Target any channel in your connected Slack workspace with `SlackAppIntegration` in TypeScript or `type: slack-app` in YAML. Stacktape resolves the channel name to its ID at deploy time, so renaming the channel later won't break delivery:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  LambdaErrorRateTrigger,
  SlackAppIntegration
} from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' }),
    alarms: [
      {
        trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
        notificationChannels: [
          new SlackAppIntegration({ channel: '#alerts' })
        ]
      }
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


#### What Stacktape sends to Slack

Slack receives only the summary fields shown on cards (incident title/state/evidence lines/AI summary/alarm graph; deploy metadata/endpoints/failure text; critical/high security finding titles/resources; budget amounts/pace/drivers). Application logs are never posted, and error snippets are redacted before leaving your AWS account (see [What leaves your AWS account](/observability/error-tracking#what-leaves-your-aws-account)).

## Managing a channel

Click any channel on **Alerting → Channels** to open its page:

- **Header actions:** **Send test**, **Edit**, and **More actions → Delete channel** (requires `org:manage-alert-channels`), with the latest delivery status directly below.
- **What it receives:** lists the channel's [notification rules](/observability/notifications). Click **New rule** (`org:manage-notifications`) to add one.
- **Recent alerts:** shows up to five recent non-test deliveries; click a row for full delivery logs.
- **About:** shows the destination plus links to any [budgets](/managing-costs/budgets) or legacy alarm rules using the channel.

### Deleting a channel

Choose **More actions → Delete channel**. This stops future alerts and automatically deletes the channel's notification rules while keeping history in [Sent alerts](/observability/alert-history).

If a [budget](/managing-costs/budgets) or legacy Console alarm rule still references the channel, the Console blocks deletion and links to those references under **About**. Remove them first, then delete the channel.

## Where channels are used

- **[Notification rules](/observability/notifications):** incidents, deployments, rollbacks, deletes, Git deploys, script runs, secret/SSM changes, and new critical/high security findings.
- **[Config alarms](/observability/alarms#notification-targets):** reference by name (`type: console-channel`) or Slack channel (`type: slack-app`) in `notificationChannels` with Console history enabled.
- **[Budget alerts](/managing-costs/budgets):** actual and forecast monthly spend thresholds for an AWS account or stage.

## FAQ

### Can I use the same channel for alarms, notifications, and budgets?

Yes. Channels are organization-wide, so one channel can receive [notification rules](/observability/notifications), [budget alerts](/managing-costs/budgets), and `console-channel` references from [config alarms](/observability/alarms#notification-targets).

### When should I use a Console channel instead of inline alarm targets?

Use a Console channel (`console-channel` or `slack-app`) to reuse destinations across rules, get live Slack cards, and track deliveries in [Sent alerts](/observability/alert-history). Use inline targets (`slack`, `ms-teams`, `discord`, `email`, `webhook`) in stack config when you want alerts sent straight from your AWS account without storing credentials in Stacktape.

### How do I check whether an alert was delivered?

Check the status banner and **Recent alerts** on the channel's page, or filter [Sent alerts](/observability/alert-history) by channel. If the provider accepted the message but it didn't appear, check channel permissions or your receiving system's logs.

### Why can't I delete a channel?

Deletion is blocked while any [budget](/managing-costs/budgets) or legacy Console alarm rule still targets it. Follow the links in the channel's **About** panel to remove those references first, then delete the channel.
