# Budgets

A budget alerts you when actual or forecast spending reaches a percentage of your monthly limit. It can cover a whole AWS account or one deployed stage. Resources keep running when you go over budget.

AWS bills your account directly. The Stacktape subscription fee is separate.

## Before you start

- Creating or deleting a budget requires `org:manage-budgets`. Owners and admins have it by default.
- For a whole AWS account, [connect the account](/stacktape-console/connecting-your-aws-account) with deployment access.
- For one stage, choose a deployed stage in an active account you can access. Stage budgets require cost reports in USD.
- Choose an [alert channel](/observability/alert-channels) or use **Email me** if available. This option adds your email as a shared channel in the organization.

## Creating a budget

1. Open **Costs → Budgets** in the Console and click **New budget**.
2. Choose **Whole AWS account** or **One stage** and fill in the form.

| Field | What it does |
|-------|--------------|
| **Name** | A label for the budget, for example "Production budget". |
| **AWS account** or **Stage** | Select the account or the exact deployment, including its account and region. |
| **Monthly budget** | The limit in USD. The minimum is $1. |
| **Alert at** | The defaults are `80%` and `100%`. Use **Add** for more thresholds. You can enter up to five distinct whole numbers from 1 to 100 in any order. |
| **Forecast alerts** | Also alert when projected month-end spend reaches a threshold. On by default. |
| **Alert channels** | Choose where to send the alerts. |

3. Click **Create budget**.

For **Whole AWS account**, Stacktape creates a monthly AWS budget in that account. It includes spending outside Stacktape projects and doesn't subtract credits or refunds.

For **One stage**, Stacktape checks the stage's share of the account's cost report and projects month-end spending at the current pace. It doesn't create an AWS budget.

To change the limit, percentages, scope, or channels, delete the budget and create a new one.

## When alerts arrive

AWS updates budget data a few times a day. Stage budgets depend on the daily cost report. In either case, alerts can arrive hours after spend crosses a threshold.

Each percentage alerts at most once a month for actual spend and, with forecast alerts on, once for the forecast. For
example, with `80, 100` you can get up to four alerts in a month: spend reached 80%, spend reached 100%, forecast
reaches 80%, forecast reaches 100%. A new month starts again with no alerts.

AWS needs usage history to forecast account spending. Forecast alerts may take longer to start on a new account.

## Checking budgets

The **Budgets** page shows each budget's scope, limit, and alert percentages. **State** reflects the most serious alert this month. For example, a budget with the default thresholds can show **Reached 80%**, **Forecast 80%**, **Over limit**, **Forecast over**, or **No alerts this month**. The spend or forecast is the amount at the alert, so it can differ from the latest cost report.

Budgets over their limit or forecast to go over appear at the top and on **Projects**, unless snoozed. Open a budget to see its thresholds, channels, and alert history. **View costs** opens the corresponding account or stage.

The **Sent alerts** section previews recent budget alerts. For the full history, open [Sent alerts](/observability/alert-history) and filter by **Budgets**. Deleting a budget stops its alerts and removes the corresponding AWS budget if it has one. Past alerts stay in Sent alerts.

## Budgets in Slack

When a budget sends to a [Slack app channel](/observability/alert-channels), each budget gets one card per month. The
card is updated as higher percentages are crossed and shows the spending pace and the days left in the month.

- **Show drivers** replies privately with the stacks behind the month's spend and how each changed since the previous
  month.
- **Snooze until month end** stops all alerts from that budget until the month is over. It needs the
  `org:manage-budgets` permission. The budget's page in the Console shows the snooze and has a **Resume alerts** button.

## Budgets created before v4

An older stage budget without a specific AWS account and region appears as **Legacy stage budget** and is inactive. Create a new **One stage** budget for the deployment you want to monitor.

## Recommended setup

- Create one budget for each AWS account that runs production stages. Set the limit to your expected monthly bill and
  keep the default 80% and 100% alerts.
- Keep forecast alerts on. They give you warning before the spend actually crosses the limit.
- To track production and staging separately in the same AWS account, create a **One stage** budget for each.

Budgets work with the other cost tools in the Console:

| Tool | Use it to |
|------|-----------|
| [Dashboards](/managing-costs/dashboards) | See spending trends over time. |
| **Budgets** (this page) | Get alerted when account or stage spend reaches a threshold. |
| [Per-resource breakdown](/managing-costs/per-resource-breakdown) | Find the projects, stages and resources that drive costs. |
| [Optimization tips](/managing-costs/optimization-tips) | Lower your baseline spend. |

## FAQ

### Do budget alerts stop AWS from charging me?

No. A budget sends alerts; AWS does not shut down or throttle anything when a limit is crossed. To prevent expensive
deployments, use [guardrails](/guardrails/overview) to restrict resource sizes, instance types and regions.

### Can I set a budget for one stage, project or database?

You can watch one deployed stage in one account and region. For a project with several stages, create a budget per stage. Use the [per-resource breakdown](/managing-costs/per-resource-breakdown) to check one database's spend.

### How much do AWS Budgets cost?

AWS may charge for AWS Budgets depending on your account and usage. Check the
[AWS Budgets pricing page](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/) for current rates.

### Why isn't my forecast alert arriving?

Open the budget and check for **and on a forecast** under **Alerts at**. AWS needs usage history to forecast a whole account. For a stage, check that the account has a cost report for this month.

### Should I use budgets, guardrails, or both?

Both. Budgets tell you when spend crosses a limit so you can investigate. [Guardrails](/guardrails/overview) block
deployments that break your rules, such as oversized instances or unapproved regions.
