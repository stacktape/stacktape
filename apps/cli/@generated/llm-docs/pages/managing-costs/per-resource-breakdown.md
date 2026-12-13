# Per-Resource Cost Breakdown

The Stacktape Console attributes daily AWS spend down to each project, stage, and resource so you can see which database, container service, or Lambda function drives a stage's bill. All charges shown come directly from your AWS account; Stacktape's subscription fee is separate.

AWS generates cost reports daily, so a newly deployed stage takes about a day to appear.

## Costs per stack

Open **Costs → AWS spend** in the Console. Choose a **Month** from the last 24 UTC months. If you have several active [connected AWS accounts](/stacktape-console/connecting-your-aws-account), you can view them together or select one.

Expand a project to see its stages, or use **Project** to narrow both the summary and the table. Projects with one stage show the stage directly. Stage amounts use the currency from the AWS report, or USD if it's missing.

Click a stage with reported costs to open its **Costs** tab for that month. If the month has no report yet, try an earlier month.

## Per-resource breakdown

A stage's **Costs** tab breaks the stage total down by Stacktape resource. The header shows the stage's total for the selected month, how it compares with the previous month, when AWS last updated the report, and a **Month** picker covering the last 24 UTC months.

Each row shows:

- **Resource:** the Stacktape resource name (clicking a deployed resource opens its page; a removed resource expands its AWS details in place).
- **Type:** the Stacktape resource type for a deployed resource or the AWS type for a removed one. `Other AWS costs` covers charges attributed to the stage but not to a single resource.
- **Share:** shown for the current month as a bar and percentage of the stage total.
- **Previous month** (when available) and **selected month:** amounts normally display two decimal places. Positive charges below a cent display up to four.
- **Change:** shown for a finished month when the previous month is comparable in the same currency.

For the current month, rows sort by cost descending. For a finished month with comparable data, **Change · by size** puts the largest increases and decreases first. The table shows 25 rows per page.

## Viewing costs vs. controlling costs

The per-resource breakdown shows where money went. Pair it with the rest of Stacktape's cost tools:

- **Get alerts:** set [budgets](/managing-costs/budgets) for an account or stage, and enable [spend protection](/managing-costs/spend-protection) to detect spikes on individual resources.
- **Lower the bill:** apply [optimization tips](/managing-costs/optimization-tips) and [sleeping stages](/managing-costs/sleeping-stages) to the top line items.
- **Track trends:** use the [cost dashboards](/managing-costs/dashboards) to watch account and project totals over time.

## Using cost data effectively

### Identify expensive resources

In most stacks, one or two resources drive the majority of the bill (typically an always-on relational database, a container service, or a NAT gateway). Start with the top rows in the current month's breakdown.

### Compare stages

Compare your `production` and `staging` totals on **AWS spend**. If staging costs almost as much as production, open each stage's **Costs** tab side by side to spot oversized databases or containers.

### Track cost trends month over month

Choose a finished month with a report for the preceding month in the same currency. Check the largest changes against recent deployments, scaling events, and traffic growth.

### Set budget alerts based on real data

Once you know a stage's baseline, set its [budget](/managing-costs/budgets) a little above the monthly spend you expect.

## FAQ

### Why is no cost data showing for my stack?

AWS generates cost reports daily, so a newly deployed stage takes about a day to appear. Also check that you selected the right AWS account and UTC month.

### How far back can I view cost data?

The **Month** selector covers the last 24 UTC months: the current month and the 23 months before it.

### Does this include Stacktape's subscription fee?

No. The per-resource breakdown shows only AWS charges billed to your AWS account. See [Billing and subscription](/stacktape-console/billing-and-subscription) for Stacktape's subscription fee.

### Why is my database the most expensive resource?

Relational databases (RDS and provisioned Aurora) bill hourly for the instance plus storage and I/O even at zero traffic, unlike pay-per-invocation Lambda functions. See [Relational databases](/resources/databases/relational-database) and [Optimization tips](/managing-costs/optimization-tips#choose-the-right-database-engine) for serverless and sizing options.

### How does this differ from AWS Cost Explorer?

AWS Cost Explorer groups charges by AWS service and tags. Stacktape groups them by project, stage, and resource name so they match your config. The **AWS spend** page lists charges outside your stages separately.
