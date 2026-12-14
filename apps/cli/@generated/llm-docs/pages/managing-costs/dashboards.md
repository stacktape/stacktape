# Cost Dashboards

Track AWS spend across accounts, projects, and stages in the Stacktape Console. Open **Projects** for this month's summary, or **Costs → AWS spend** for monthly history, comparisons, and stage drill-downs. All figures come from daily AWS cost reports grouped by UTC calendar month. AWS bills your account directly, and Stacktape's [subscription fee](/stacktape-console/billing-and-subscription) is billed separately.


## Organization overview

On **Projects**, the **AWS spend in `<Month>`** figure above the project list links directly to **AWS spend**. Hover over it to see last month's total and any spend outside projects.

- Each project row shows its spend in the **This month** column.
- If your role only has access to some projects, the total covers only those projects. Otherwise, charges outside projects can make the total higher than the sum of the project rows.
- When a [budget](/managing-costs/budgets) crosses its limit or is forecast to do so (and isn't snoozed), a warning appears on **Projects** linking to that budget, or to **Budgets** when multiple need attention.

## AWS spend page

Open **Costs → AWS spend** in the sidebar (requires `org:view-billing`). Expand any project to see its stages, then click a stage to open its [per-resource breakdown](/managing-costs/per-resource-breakdown). Projects with a single stage show that stage directly.

### Filters

- **Month:** current UTC month and the 23 months before it.
- **AWS account:** defaults to **All AWS accounts** when you have multiple active accounts; pick one to isolate its charges.
- **Project:** narrows the summary, bar chart, and table to a single project.

### Summary and chart

- **Monthly total and pace:** shows the selected month's spend alongside the previous month. For the current month, the Console projects a month-end total from spending so far and bases the percentage comparison on that projection; finished months compare actuals.
- **12-month bar chart:** shown whenever more than one month of data exists (six months on narrow screens). Click any bar to switch to that month. If an account hasn't reported yet, the summary names it and excludes it from the total.
- **Managed AWS spend:** shown when applicable to your plan. This is the figure used for the Free plan limit and Flexible plan fee; it excludes charges outside projects and costs AWS can't tie to a resource. AWS credits reduce your AWS bill but don't reduce managed spend. See [Billing and subscription](/stacktape-console/billing-and-subscription).

### Cost table

Rows sort by the selected month's spend descending. When stages span multiple accounts or regions, the account name or region appears under the stage name.

| Column | What it shows |
|---|---|
| **Largest AWS charge** | Largest individual AWS resource charge in the row (hover for its CloudFormation logical ID). |
| **Share** (or **Share before credits**) | Row's percentage of spend before AWS credits. |
| **Previous month** | Prior month's total when available. **All of `<Month>`** indicates a full month compared against a month in progress. |
| **Selected month** | Spend for the chosen month (**`<Month>` so far** while in progress). |

- A stage that billed last month but has no charges this month (such as a deleted preview) shows **Not reported**.
- In the full account view, expand **Outside projects** to inspect AWS charges not attributed to a Stacktape stage. **AWS credits** appear as a separate deduction row when present.

## FAQ

### How often is cost data updated?

AWS generates cost reports daily, so a newly deployed stage takes about a day to appear. **AWS spend** displays when the report was last updated and flags the current month's report if it's more than three days old.

### How is this different from the AWS Billing console?

Stacktape groups AWS charges by the project, stage, and resource names in your config, and separates unattributed charges into **Outside projects**.

### Can I get alerts when costs spike or exceed a limit?

Yes. Use [Budgets](/managing-costs/budgets) for monthly account or stage thresholds, and [Spend protection](/managing-costs/spend-protection) for 10–20 minute spike detection on individual resources.

### Can I compare costs across multiple AWS accounts?

Yes. On **AWS spend**, view **All AWS accounts** together or filter to one account. If connected accounts report in different currencies, the Console lists their rows separately without a combined total.
