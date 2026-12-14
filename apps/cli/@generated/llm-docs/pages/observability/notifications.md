# Notification Rules

Notification rules decide which Stacktape events an [alert channel](/observability/alert-channels) receives: deployments, incidents, secret changes, security findings, and weekly cost reports. Each rule belongs to one channel and can be scoped to specific stage types, projects, and stages.

For metric-based alerts on running resources (CPU, error rate, latency), use [alarms](/observability/alarms) instead. Firing alarms can open or join an [incident](/observability/incidents), which then notifies any channel watching incident events. Alarm notifications are suppressed while a [stage sleeps](/managing-costs/sleeping-stages#alarms-and-uptime-checks).

## Managing notification rules

Open **Alerting -> Channels** in the Stacktape Console and click a channel. Its **What it receives** table lists one rule per row:

| Column | Description |
|---|---|
| **Events** | Events sent by the rule, grouped by subject (for example, `Incidents: opened, resolved`) |
| **From** | Projects and stages covered (for example, `All projects · production stages` or `Whole organization`) |

The **Channels** list summarizes every channel's rules in its **Receives** column.


- **Add a rule:** Click **New rule**, pick **Events**, optionally narrow **Stage type**, **Projects**, and **Stages**, then click **Add rule**. On a channel with no rules yet, the dialog preselects failure events, incident events, and new security findings.
- **Delete a rule:** Choose **Delete** in the row's action menu and confirm **Delete rule**. The channel itself stays intact.
- **Permissions:** Any member can view rules; adding or deleting rules requires Owner or Admin (`org:manage-notifications`).

A new channel starts with default rules covering incidents and failed deployments from all stages, successful deployments from production stages, and new security findings.

## Event types

The **New rule** dialog groups events as follows:

| Group | Events |
|---|---|
| **Incidents** | Incident opened, Incident escalated, Incident resolved |
| **Security** | New critical or high security findings |
| **Costs** | Weekly report of new ways to save |
| **Deployment** | Deploy started, Deploy succeeded, Deploy failed, Deploy rolled back |
| **Git deployments** | Preview deploy succeeded, Preview deploy failed, Git push deploy succeeded, Git push deploy failed |
| **Rollback** | Rollback succeeded, Rollback failed |
| **Deletion** | Delete started, Delete succeeded, Delete failed |
| **Scripts** | Script run succeeded, Script run failed |
| **Secrets** | Secret created, Secret updated, Secret deleted |
| **SSM parameters** | Parameter created, Parameter updated, Parameter deleted |

[Error tracking](/observability/error-tracking) notifies only through [incidents](/observability/incidents) on production stages.

## Scoping notifications

When adding a rule, narrow what it covers with three optional filters (left blank, they match everything):

- **Stage type:** `All stages`, `Production`, or `Non-production`.
- **Projects:** Specific project names (default: `All projects`).
- **Stages:** Specific stage names such as `production` (default: `All stages`).

Organization-wide events (secrets and SSM parameters) apply to the whole organization and have no project or stage scope. If a single submission mixes stage-scoped and organization-wide events, Stacktape saves them as two rules automatically.

Create separate rules on different channels when urgency differs. For example, route production deploy failures and incidents to an on-call Slack channel, and send all deploy events to a low-noise channel or webhook.

## Checking delivery

Open **Alerting -> Sent alerts** (see [Alert history](/observability/alert-history)) to inspect every sent alert and its delivery status per channel. Each channel's page also lists its **Recent alerts** and provides **Send test** to verify fixes after editing a channel.

## Notifications vs. alarms vs. budgets

| Feature | Watches for | Configured in |
|---|---|---|
| **Notification rules** | Stacktape events (deploys, incidents, secrets, security, cost reports) | Console, on each channel's page (**Alerting -> Channels**) |
| **[Alarms](/observability/alarms)** | CloudWatch metric thresholds (errors, CPU, latency, queue depth) | `alarms` in Stacktape config; created on deploy |
| **[Budgets](/managing-costs/budgets)** | AWS spending thresholds | Console, **Budgets** page |

## FAQ

### Can I route different events to different channels?

Yes. Each channel owns its own rules, so you can route production deploy failures and incidents to an on-call Slack channel while sending all deploys to a separate channel or webhook.

### Why didn't my notification get delivered?

Open **Alerting -> Sent alerts** ([Alert history](/observability/alert-history)) to see the exact delivery error per channel. Failures are usually caused by an expired webhook URL or disconnected Slack integration; fix the channel settings and click **Send test** to confirm.

### Can one alert channel receive notifications, alarms, and budgets?

Yes. Attach the channel to budgets in the Console, add notification rules on its page, and reference it in alarm `notificationChannels` (or let firing alarms alert through an incident rule; avoid using both on the same channel or you will get duplicate alerts).
