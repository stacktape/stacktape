# Sent Alerts

Open **Alerting → Sent alerts** in the Stacktape Console to check which [channels](/observability/alert-channels) accepted an incident notification, a deploy or change covered by a [notification rule](/observability/notifications), or a [budget alert](/managing-costs/budgets).

For an [alarm](/observability/alarms#notification-targets) or runtime error, look for the notification from the incident it opened or joined. The alarm or error itself doesn't get a row here.

## Columns

| Column | Description |
|---|---|
| **Time** | When the alert was sent. Hover it for the exact time. |
| **Alert** | What happened, for example an opened incident or a failed deploy. |
| **Project / stage** | Where it happened, or "Organization" for events such as account-wide budget alerts and secret changes. |
| **Sent to** | The channels that received it. A channel that did not accept it is shown in red. |
| **Delivery** | **Sent** when every channel accepted it, **Failed** when none did, **1 of 3 failed** when some did not, and **Sending** while a delivery is in progress. |

Events with no delivery attempts don't appear here. Failed deliveries do.

## Delivery details

Click a row to see, for each channel, whether the provider accepted the alert ("Accepted by Slack", "Accepted by the
email service", "Accepted by the webhook endpoint"), every attempt with its time, and the error when it failed. A
failed channel links to its page, where **Send test** checks the channel after you fix it. An incident alert links to
the incident.

"Accepted" means the provider took the message. Stacktape does not see whether a person read it.

## Filters

Filter by **Alert** (Incident pages, Deploys and changes, Budgets), **Channel**, or **Delivery** (All or Failed). When you select a channel, **Delivery** shows that channel's result. Open the row to check the other channels.

A link from a channel's page selects that channel. A link from an alarm's page can set an **Incident** filter. The old `/notifications/history` address opens this page filtered to deploys and changes.

## Other history pages

An alarm's page shows its CloudWatch state changes. The **Sent alerts** section on **Budgets** previews recent budget alerts. To see the full budget history, filter this page by **Budgets**.

## FAQ

### An alert shows "1 of 3 failed". Did my team get it?

The channels that accepted it got it. Open the row to see which channel failed and why, then open that channel and send
a test once its settings are fixed.

### Why is an event I expected missing?

Open the channel under **Channels** and check which events, projects, and stages its rules cover. Messages sent directly from your AWS account to an inline alarm target don't appear here.

### Can I see sent alerts from the CLI?

No. Sent alerts is a Console page. For CloudWatch alarm states, use [`stacktape alarm list`](/cli/alarms).
