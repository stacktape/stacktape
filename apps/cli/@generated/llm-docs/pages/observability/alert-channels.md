# Alert Channels

Alert channels are named destinations in the Stacktape Console (Slack, Microsoft Teams, Discord, email, or a webhook) that you reuse across [notification rules](/observability/notifications), [budget alerts](/managing-costs/budgets), and [config alarms](/observability/alarms#notification-targets).

Stacktape supports six channel types: **Slack (Stacktape app)**, **Slack** (your own bot token), **Microsoft Teams**, **Discord**, **Email**, and **Webhook**.

## When to use alert channels

Create an alert channel when you want a Console-managed destination that multiple [notification rules](/observability/notifications), [budget alerts](/managing-costs/budgets), or [config alarms](/observability/alarms#notification-targets) can share across your organization without duplicating webhook URLs or tokens.

## When NOT to use alert channels

Alert channels are a Console-only feature. If you deploy without the Console, or want alarm credentials to stay strictly in your own AWS account, configure inline `notificationChannels` directly on your [alarms](/observability/alarms#notification-targets) instead.

## Channel types

After you save a channel, the Console hides its webhook URL, bot token, and signing secret. Leave these fields empty when editing to keep the current values.

### Slack (Stacktape app)

Connect your Slack workspace in **Channels → New channel**, then pick a channel from the list. Slack issues the app's bot token for your workspace. Stacktape stores it in AWS Secrets Manager in Stacktape's AWS account.

An incident gets one Slack message that updates as the incident is acknowledged or resolved, with later events in its thread. To receive pull-request preview deployments, select **Pull request previews** under **Alerts to send**.

The app asks only for what it uses: posting and editing messages, uploading evidence images, listing channels, and reading member names and emails to match Slack users to Console users. It never reads message history. Public channels are joined automatically; invite the app to a private channel first (`/invite @Stacktape`).

Deployments are one card per deployment as well: it appears when the deployment starts (if your rules include "deployment started") or when it finishes, and shows who triggered it and how, the commit and branch, the duration, a link to what changed since the previous successful deployment, the stack's endpoints on success, and the failure text on failure. The outcome is added to the card's thread and shown in the channel. A finished deployment card has **Redeploy** (the same commit again) and **Roll back to** the previous successful version; both confirm inside the card and then start the same operation the Console's Redeploy and Rollback start, as your Console user with the `deployments:deploy` or `deployments:rollback` permission. Pull-request previews get one card per pull request with the preview URLs, edited on every redeploy of that pull request.

New security findings arrive as one digest card per security report, listing the critical and high findings with links to their Console pages; each open finding has an **Ignore** button, which needs the `security:manage` permission, asks for an optional reason in a small form, and marks the finding ignored with that reason (reopen it in the Console at any time).

Budget alerts that target a Slack-app channel arrive as one card per budget and month, updated as higher thresholds are crossed, with the amounts, the forecast and links to Budgets and Costs. The card shows the spending pace and the days left in the month. **Show drivers** answers privately with the stacks behind the month's spend and how each moved against the previous month, from the AWS cost report Stacktape downloads (your project access applies). The card's **Snooze until month end** button needs the `org:manage-budgets` permission and stops every alert for that budget until the month is over; the card says who snoozed it, and the budget's details in the Console have a **Resume alerts** button.

When an incident is caused by a CloudWatch alarm, the card's thread also gets a graph of the alarm's metric over the last three hours with the threshold drawn, so you can judge the situation without opening AWS.

Incident cards have buttons. **Acknowledge** works for anyone in the workspace and shows the Slack name of the person who clicked. **Mute 1 hour**, **Mute 24 hours** and **Resolve** run as your Console user, so they need the same `incidents:manage` permission and project access as in the Console. The first time you click one, Stacktape matches your Slack email to your Console account; if they differ, you get a private link that connects the two in one click (valid for 15 minutes), and after that every click is attributed to you. Resolve asks for confirmation inside the card before it does anything. The card also names the release that was live when the incident opened and how long before it was deployed, with a link to what changed. While the incident is open, the overflow menu offers **Roll back to** the version deployed before that release; it confirms inside the card and needs the `deployments:rollback` permission, like on deployment cards. Acknowledged and resolved cards state how long each took.

#### What Stacktape sends to Slack

Slack receives only what the cards show:

- **Incidents:** the incident title and state, the project and stage, one short evidence line per signal (for example the failing uptime regions and their failure reason, or an alarm's metric, value and threshold), the AI assessment summary when there is one, the release that was live and its commit, and a graph image of a firing alarm's metric.
- **Deployments:** who started the deployment and how, the commit and branch, the duration, a link to the changes, the stack's endpoints on success and the failure text on failure.
- **Security findings:** the severity, title and resource name of each new critical or high finding.
- **Budgets:** the budget amounts, the threshold crossed, the forecast and the spending pace. **Show drivers** replies privately with stack names and their cost changes.

Application logs are never posted. Error text in incident evidence comes from what error tracking already recorded, and that text was masked before it left your AWS account (see [what leaves your AWS account](/observability/error-tracking#what-leaves-your-aws-account)).

In your configuration, reference a channel of the connected workspace with the `slack-app` type and a channel name or ID. The name is resolved to the channel ID when you deploy, so renaming the channel later does not break delivery:

```yaml
notificationChannels:
  - type: slack-app
    properties:
      channel: '#alerts'
```

### Slack

Uses a bot token (`accessToken`) and `conversationId` from a Slack app you create and manage yourself. Once saved, the token is never shown again. Messages are plain alerts without the live-updated cards and action buttons of **Slack (Stacktape app)**, so prefer the Stacktape app unless you need your own bot.

### Microsoft Teams

Sends alerts to a Teams channel via its incoming `webhookUrl`.

### Discord

Sends alerts to a Discord channel via its `webhookUrl`.

### Email

Sends alerts to one or more comma-separated email recipients. Useful for stakeholders outside your chat tool or when you want alerts delivered to an inbox.

### Webhook

Sends HTTP requests to your `url`, optionally signed with a `secret`, for custom pipelines or external incident tools.

## Choosing the right channel type

| Channel | Best for |
|---|---|
| **Slack (Stacktape app)** | Live-updated cards, action buttons (acknowledge, mute, resolve, rollback), no bot token to manage |
| **Slack (own bot token)** | Teams required to use their own Slack app |
| **Microsoft Teams** | Organizations on Microsoft 365 |
| **Discord** | Small teams and communities on Discord |
| **Email** | Recipients outside chat or email audit trails |
| **Webhook** | Custom HTTP integrations and external incident tools |

## Creating a channel in the Console

Open **Alerting → Channels**. The list shows what each channel receives and its last alert. Channels whose last delivery failed appear first.

Click **New channel** and choose the destination. Under **Alerts to send**, the defaults include incidents and failed deployments from all stages, successful deployments from production stages, and new critical or high security findings. Adjust the selections or select **Choose specific events and scope** to define a rule.

When you save, Stacktape sends a test message and opens the channel's page with the result.

## The channel page

- **Send test**, **Edit**, and **More actions** are in the header. Check the status below the header for the last delivery result.
- **What it receives** lists the channel's [notification rules](/observability/notifications). Click **New rule** to add one.
- **Recent alerts** shows up to five recent deliveries, excluding tests. Click a row for delivery details.
- **About** shows the destination and links to any [budgets](/managing-costs/budgets) and legacy alarm rules that use the channel.

**Send test**, **Edit**, and **Delete channel** require the `org:manage-alert-channels` permission. Adding or deleting notification rules requires `org:manage-notifications`.

## Using channels with rules

- **[Config alarms](/observability/alarms#notification-targets):** use `type: console-channel` for a named Console channel or `type: slack-app` for a Slack channel name or ID. Add the target to `notificationChannels` and deploy with Console history enabled. A reported alarm can open or join an [incident](/observability/incidents).
- **[Notification rules](/observability/notifications):** route Console events to a channel, including incidents, deployments, deletions, rollbacks, Git deploys, script runs, secret and SSM parameter changes, and new critical or high security findings.
- **[Budget alerts](/managing-costs/budgets):** send alerts when actual or forecast monthly spend for an AWS account or stage reaches a configured percentage.

## Deleting a channel

Open the channel's page and choose **Delete channel** from the actions menu in the header. Deleting a channel stops alerts to it and automatically removes its notification rules while keeping past entries in [Sent alerts](/observability/alert-history).

If a [budget](/managing-costs/budgets) or legacy Console alarm rule still targets the channel, the Console blocks deletion and tells you how many references remain. Check **About** for links to them. Remove those references first, then delete the channel.

## FAQ

### Can I use the same channel for alarms, notifications, and budgets?

Yes. Channels are scoped to the organization, so one channel can receive [notification rules](/observability/notifications), [budget alerts](/managing-costs/budgets), and `console-channel` references from [config alarms](/observability/alarms#notification-targets).

### When should I use a Console channel instead of config-level alarm options?

Use a Console channel (`console-channel` or `slack-app`) when you share destinations across rules or manage routing in the Console. Use an inline target (`slack`, `ms-teams`, `discord`, `email`, `webhook`) in your stack config when you want alerts delivered from your own AWS account without sending credentials to Stacktape (inline deliveries do not appear in Sent alerts). See [alarm notification targets](/observability/alarms#notification-targets).

### Can I send alerts to multiple Slack channels?

Yes. Create a separate alert channel for each Slack channel, then attach the rules or budgets you want to each one (for example, production incidents to one channel and preview deploys to another).

### How do I tell whether an alert was actually delivered?

Open the channel's page to check its last delivery status and recent alerts, or filter [Sent alerts](/observability/alert-history) by channel to check incident, deployment, change, and budget notifications. If the provider accepted a message that didn't appear, check the receiving system's logs or channel permissions.

### Why can't I delete a channel?

Deletion is blocked while any [budget](/managing-costs/budgets) or legacy Console alarm rule still targets the channel. Remove those references first, then retry **Delete channel** on the channel's page. Notification rules owned by the channel are removed automatically when you delete it.

### Is there a CLI command for managing alert channels?

No. Alert channels are managed on the **Channels** page in the [Stacktape Console](/stacktape-console/console-overview).
