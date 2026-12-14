# Per-Resource Cost Breakdown

The Stacktape Console attributes daily AWS spend to each project, stage, and individual Stacktape resource, so you can see which database, container service, or function drives a stage's bill. All figures come from your AWS account's daily cost reports. Stacktape's [subscription fee](/stacktape-console/billing-and-subscription) is billed separately.

Because AWS generates cost reports daily, a newly deployed stage takes about a day to appear.


## Opening a stage's breakdown

1. Open **Costs → AWS spend** in the Console (or go straight to a stage under **Projects** and open its **Costs** tab).
2. Pick a **Month** from the last 24 UTC months, and filter by **AWS account** or **Project** if needed.
3. Expand a project and click a stage with reported costs to open its **Costs** tab for that month. Projects with only one stage show that stage directly.

Amounts use the currency reported by AWS (defaulting to USD if missing). If the current month has no report yet, select an earlier month.

## What the Costs tab shows

The header displays the stage's monthly total, comparison with the previous month, last AWS report refresh time, a **Month** picker (24 UTC months), and a link to any open **savings suggestions** on **Costs → Savings**. If the stage has active [spend protection](/managing-costs/spend-protection) alerts or [sleep](/managing-costs/sleeping-stages) controls, a **Spend alerts and sleep** panel appears above the table.

Each row in the table (25 rows per page) shows:

| Column | What it shows |
|---|---|
| **Resource** | Stacktape resource name. Click a deployed resource to open its page; click a **Removed** resource to expand its AWS type, CloudFormation logical ID, and physical ID in place. |
| **Type** | Stacktape resource type for deployed resources, or the AWS type for removed ones. **Other AWS costs** covers stage charges AWS didn't tie to a single resource. |
| **Share** | Shown for the current month as a bar and percentage of the stage total. |
| **Previous month** & selected month | Normally two decimal places; positive charges below a cent show up to four. |
| **Change · by size** | Shown for finished months with comparable previous-month data in the same currency, sorting the largest increases and decreases first. |

For the current month, rows sort by cost descending.

## Using the breakdown

- **Spot top drivers fast:** in most stacks, one or two always-on resources (a relational database, container service, or NAT gateway) make up most of the bill. Start with the top rows, then check [Optimization tips](/managing-costs/optimization-tips) and [Sleeping stages](/managing-costs/sleeping-stages).
- **Compare environments:** compare `production` and `staging` on **AWS spend**. If staging costs nearly as much as production, inspect both **Costs** tabs to spot oversized databases or containers.
- **Audit month-over-month jumps:** select a finished month to sort by **Change · by size** and match increases against recent deployments, scaling changes, or traffic growth.
- **Set realistic limits:** once you know a stage's baseline, create a [stage budget](/managing-costs/budgets) just above expected spend and pair it with [spend protection](/managing-costs/spend-protection) for rapid spike alerts.

## FAQ

### Why is no cost data showing for my stack?

AWS generates cost reports daily, so a newly deployed stage takes about a day to appear. Also check that you selected the right AWS account and UTC month.

### Why is my database the most expensive resource?

Provisioned relational databases (standard RDS and provisioned Aurora) bill hourly for the instance plus storage and I/O even at zero traffic, unlike pay-per-invocation Lambda functions. See [Choose the right database engine](/managing-costs/optimization-tips#choose-the-right-database-engine) for Aurora Serverless v2 and sizing options.

### How does this differ from AWS Cost Explorer?

AWS Cost Explorer groups charges by AWS service and tags. Stacktape maps them to the project, stage, and resource names in your config, and lists charges outside your stages separately on **AWS spend**.
