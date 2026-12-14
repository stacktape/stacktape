# Sent Alerts

Open **Alerting → Sent alerts** in the Stacktape Console to verify which [channels](/observability/alert-channels) accepted an incident notification, a deploy or change from a [notification rule](/observability/notifications), or a [budget alert](/managing-costs/budgets), and to diagnose failed deliveries.

Alarms and runtime errors appear here through the incident notifications they open or join, not as individual rows.


## Columns

| Column | What it shows |
|---|---|
| **Time** | When the alert was sent (hover for the exact timestamp). |
| **Alert** | What happened, such as an opened incident or a failed deploy. |
| **Project / stage** | Affected project and stage, or **Organization** for account-wide budgets and secret changes. |
| **Sent to** | Target channels. Channels that failed to accept the message appear in red. |
| **Delivery** | **Sent** (all accepted), **Failed** (none accepted), **1 of 3 failed** (partial failure), or **Sending**. |

Only events with delivery attempts appear here (including failed ones).

## Delivery details

Click any row to see each channel's provider response (`Accepted by Slack`, `Accepted by the email service`, `Accepted by the webhook endpoint`), every attempt timestamp, and the error text on failure.

- Click a failed channel to jump to its page, fix its configuration, and click **Send test**.
- Click an incident alert to jump directly to the incident.
- "Accepted" means the provider accepted the request; Stacktape can't see whether a person read it.

## Filters and related history

Filter by **Alert** (`Incident pages`, `Deploys and changes`, `Budgets`), **Channel**, or **Delivery** (`All` or `Failed`). Selecting a channel scopes **Delivery** to that channel's outcome; open a row to inspect other channels.

- Links from a channel's page pre-filter to that channel; links from an alarm's page can set an **Incident** filter; `/notifications/history` opens pre-filtered to deploys and changes.
- For CloudWatch state changes, open an alarm under **Alerting → Alarms** (or run [`stacktape alarm list`](/cli/alarms)). Recent budget alerts also preview on **Costs → Budgets**.

## FAQ

### An alert shows "1 of 3 failed". Did my team get it?

The channels that accepted it delivered the alert. Click the row to see which channel failed and why, then open that channel, fix its settings, and click **Send test**.

### Why is an expected event missing?

Open the destination under **Alerting → Channels** and confirm its rules cover that event, project, and stage. Alerts sent directly from your AWS account to inline alarm targets don't appear in Sent alerts.
