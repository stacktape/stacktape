# Cost Dashboards

Open **Projects** in the Stacktape Console to see this month's AWS spend. For a breakdown by account, project, and stage, open **Costs → AWS spend**. The Console uses daily AWS cost reports and groups charges by UTC calendar month.

AWS bills your account directly. Stacktape bills its [subscription fee](/stacktape-console/billing-and-subscription) separately.

For spend alerts, see [Budgets](/managing-costs/budgets) and [Spend protection](/managing-costs/spend-protection). For resource-level charges inside a stage, see [Per-resource breakdown](/managing-costs/per-resource-breakdown). For lowering your bill, see [Optimization tips](/managing-costs/optimization-tips).

## Organization overview

The amount above the project list links to **AWS spend**. Hover over the amount to see last month's total and any spend outside projects, when available. A new organization may see no amount until AWS reports spend.

The project list shows this month's cost per project. If you have access to only some projects, the total covers those projects. Otherwise, charges outside projects can make the total higher than the sum of the rows.

### Budgets

When a budget goes over its limit or is forecast to do so, a warning on **Projects** links to the budget. If several need attention, the link opens **Budgets**. Snoozed budgets don't trigger this warning.

## Costs per stack

Open **Costs → AWS spend** in the sidebar. This entry requires `org:view-billing`. To find a charge, expand the project and click a stage to open its [per-resource breakdown](/managing-costs/per-resource-breakdown). A project with only one stage shows that stage directly.

### Filters

- **Month** covers the current UTC month and the 23 months before it.
- **AWS account** defaults to **All AWS accounts** when you can access several active [connected accounts](/stacktape-console/connecting-your-aws-account). Select one to isolate its charges.
- **Project** narrows the totals, chart, and table to one project.

### Summary panel

The summary shows the selected month's spend and, when available, the previous month's total. For the month in progress, the Console estimates the month-end total from spending so far. The percentage comparison uses that estimate. For a finished month, it uses actual spend.

With more than one month of data, the chart shows up to 12 recent months, or six on narrow screens. Click a bar to open that month. If an account hasn't reported yet, the summary names it and leaves it out of the total.

When the summary shows **managed AWS spend**, that's the amount used to calculate the Flexible plan fee or check the Free plan limit. It excludes charges outside projects and costs AWS can't tie to a resource. AWS credits reduce the bill but don't reduce managed spend. See [Billing and subscription](/stacktape-console/billing-and-subscription).

### Cost table

The table starts with the most expensive projects or stages. When stages span multiple accounts or regions, the account or region appears under the stage name.

| Column | Description |
|---|---|
| **Largest AWS charge** | The largest individual AWS resource charge in the row. Hover for the CloudFormation logical ID. |
| **Share** | The row's percentage of spend before AWS credits. |
| **Previous month** | The prior month's total when available. **All of** means you're comparing a full month with a partial one. |
| **Selected month** | Spend for the selected month. **So far** means the month is still in progress. |

A stage that had costs last month but none reported this month, such as a deleted preview stage, appears as **Not reported**.

In the full account view, expand **Outside projects** to see charges AWS didn't attribute to a Stacktape stage. **AWS credits** appear as a separate deduction when present.

## FAQ

### How often is cost data updated?

AWS generates cost reports daily, so a newly deployed stage takes about a day to appear. **AWS spend** shows when the report was last updated and warns if the current month's report is more than three days old.

### Does Stacktape add any markup to AWS costs?

No. AWS bills your AWS account directly. You can check the separate Stacktape fee on the [Billing page](/stacktape-console/billing-and-subscription).

### How is this different from the AWS Billing console?

Stacktape groups AWS charges by the project, stage, and resource names you use in your config. The **Outside projects** row accounts for charges that don't belong to a stage.

### Can I set up alerts when costs exceed a threshold?

Yes. Create a [budget](/managing-costs/budgets) for an AWS account or one deployed stage. To detect spikes on individual resources, use [spend protection](/managing-costs/spend-protection).

### How far back can I view cost history?

The **Month** selector covers the last 24 UTC months: the current month and the 23 months before it.

### Can I compare costs across multiple AWS accounts?

Yes. On **AWS spend**, switch between individual accounts or choose **All AWS accounts**. If the accounts report in different currencies, the Console lists the charges separately and can't show a combined total.
