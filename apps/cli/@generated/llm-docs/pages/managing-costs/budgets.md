# Budgets

A budget alerts your team when actual or forecast monthly AWS spend reaches a percentage of a USD limit for a whole AWS account or a single deployed stage. Budgets only alert; AWS keeps all resources running if you go over.

AWS bills your account directly; Stacktape's [subscription fee](/stacktape-console/billing-and-subscription) is separate.


## Before you start

- Creating or deleting budgets requires `org:manage-budgets` (included for owners and admins).
- **Whole AWS account** budgets require a [connected AWS account](/stacktape-console/connecting-your-aws-account) with deploy access.
- **One stage** budgets require a deployed stage in an active account whose cost reports are in USD.
- You need an [alert channel](/observability/alert-channels), or use **Email me at `<your-email>`** in the dialog (this adds a shared email channel to your organization).

## Creating a budget

1. Open **Costs → Budgets** in the Console and click **New budget**.
2. Select **Whole AWS account** or **One stage** and fill in the fields:

| Field | What it sets |
|---|---|
| **Name** | Label for the budget, such as "Production budget". |
| **AWS account** or **Stage** | Target account, or exact deployed stage (account and region). |
| **Monthly budget** | Monthly limit in USD (minimum `$1`). |
| **Alert at** | Defaults to `80%` and `100%`. Click **Add** for up to 5 distinct whole numbers from `1` to `100`. |
| **Forecast checkbox** | Also alert when projected month-end spend reaches a threshold (on by default). |
| **Alert channels** | One or more channels to notify. |

3. Click **Create budget**.

How the two scopes work:

- **Whole AWS account** creates a monthly AWS Budget in that account. It covers all AWS spend (including charges outside Stacktape projects) and doesn't subtract credits or refunds.
- **One stage** checks that stage's share of the account's daily cost report and projects month-end spend from its current pace. It doesn't create an AWS Budget resource.

Budgets can't be edited in place: to change a limit, threshold, scope, or channel, delete the budget and create a new one.

## When alerts arrive

- **Delay:** AWS updates account budget data a few times a day, and stage budgets follow the daily cost report. Alerts can arrive hours after spend crosses a threshold. For 10–20 minute spike detection on individual resources, pair budgets with [spend protection](/managing-costs/spend-protection).
- **Frequency:** each percentage fires at most once per UTC month for actual spend and, with forecast alerts enabled, once for the forecast. With `80%` and `100%`, a budget can send up to four alerts in a month, then resets on the 1st of the next month.
- **New accounts:** AWS needs usage history before it can forecast account spend, so forecast alerts may take longer to start on a new account.

## Checking and managing budgets

On **Costs → Budgets**, budgets over their limit or forecast to go over appear in **Budgets that need attention** at the top (and on **Projects**), unless snoozed. The table's **State** column shows the most serious alert this month (such as **Over limit**, **Forecast over**, **Reached 80%**, **Forecast 80%**, or **No alerts this month**) using the amount recorded at alert time, which may differ slightly from the latest cost report.

Click any budget to view its thresholds, alert channels, alert history, and **View costs** (jumps directly to the matching account or stage costs). Recent alerts also preview on **Budgets**; for the full delivery log, open **Alerting → Sent alerts** and filter by **Budgets**.

Deleting a budget (**More actions → Delete budget**) stops future alerts and deletes the underlying AWS Budget if it had one. Past alerts remain in [Sent alerts](/observability/alert-history).

> Older stage budgets created before v4 without a specific account and region show as **Legacy stage budget** and are inactive. Create a new **One stage** budget to monitor that deployment.

## Budgets in Slack

When a budget targets a [Slack app channel](/observability/alert-channels#slack-stacktape-app), Stacktape posts one card per budget per month and updates it as higher thresholds are crossed, showing spending pace and days left in the month:

- **Show drivers:** replies privately with the stacks driving the month's spend and how each changed from last month.
- **Snooze until month end:** silences alerts for that budget until the end of the UTC month (requires `org:manage-budgets`). Re-enable anytime with **Resume alerts** on the budget's Console page.


## Recommended setup

- Create one **Whole AWS account** budget per production AWS account set to your expected monthly bill, keeping the default `80%` and `100%` thresholds and forecast alerts on.
- Add **One stage** budgets when production and staging share an AWS account and need separate limits.
- Pair budgets with [guardrails](/guardrails/overview) to block oversized instances or unapproved regions before deployment, and [spend protection](/managing-costs/spend-protection) to catch sudden per-resource spikes.

## FAQ

### Can I set a budget for one stage, project, or database?

You can target a whole AWS account or one deployed stage (in one account and region). For a multi-stage project, create a budget per stage; to check a single database's spend, open the stage's [per-resource breakdown](/managing-costs/per-resource-breakdown).

### How much do AWS Budgets cost?

AWS may charge for AWS Budgets depending on your account and usage. Check the [AWS Budgets pricing page](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/) for current rates.

### Why isn't my forecast alert arriving?

Open the budget and check that **and on a forecast** appears under **Alerts at**. AWS needs usage history before forecasting a whole account, and a stage budget requires a cost report for the current month.
