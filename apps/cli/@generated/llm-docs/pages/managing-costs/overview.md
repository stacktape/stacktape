# Managing Costs Overview

AWS bills your infrastructure directly to your AWS account, and Stacktape bills its [subscription fee](/stacktape-console/billing-and-subscription) separately with no markup on AWS charges. Use Stacktape's CLI and Console together to estimate costs before deploying, inspect daily spend, catch runaway charges, and cut idle waste.

| Goal | Where to look | Guide |
|---|---|---|
| Estimate costs before deploying | `stacktape diff`, `stacktape deploy`, `stacktape init` | [Cost estimates](/managing-costs/cost-estimates) |
| View spend by account, project, stage, or resource | Console **Projects**, **Costs → AWS spend**, stage **Costs** tab | [Cost dashboards](/managing-costs/dashboards), [Per-resource breakdown](/managing-costs/per-resource-breakdown) |
| Catch overspend and runaway spikes | Console **Costs → Budgets**, **Costs → Savings**, `stackConfig.spendProtection` | [Budgets](/managing-costs/budgets), [Spend protection](/managing-costs/spend-protection) |
| Cut idle and baseline spend | Console **Costs → Savings → Suggestions**, `stackConfig.sleep` | [Optimization tips](/managing-costs/optimization-tips), [Sleeping stages](/managing-costs/sleeping-stages) |

## Stacktape charges vs. AWS charges

| Charge | Billed by | What it covers |
|---|---|---|
| AWS infrastructure costs | AWS (to your AWS account) | Compute, storage, networking, and databases your resources use |
| Stacktape subscription | Stacktape (to your organization) | [Console subscription and plan features](/stacktape-console/billing-and-subscription) |

The Console reads daily AWS cost reports from your connected AWS accounts. Manage your plan and check your Stacktape fee under **Costs → Billing**.

## Viewing costs in the Console

- **Projects** shows this UTC month's AWS spend above the project list and each project's spend in the **This month** column.
- **Costs → AWS spend** shows monthly totals across connected AWS accounts for the last 24 UTC months, with filters for account and project. Expand a project and click a stage to inspect its [per-resource breakdown](/managing-costs/per-resource-breakdown).
- **Attribution:** charges inside a stage that AWS can't tie to one resource appear under **Other AWS costs**; charges outside your Stacktape stages appear under **Outside projects**. Neither counts toward managed AWS spend.

New stages take about a day to appear after their first deployment because AWS generates cost reports daily. See [Cost dashboards](/managing-costs/dashboards) for details.

## Catching overspend

- **[Budgets](/managing-costs/budgets):** open **Costs → Budgets** to watch a whole AWS account or one deployed stage against a monthly USD limit, with alerts at 80% and 100% (actual and forecast) by default. Over-budget alerts also appear on **Projects** unless snoozed.
- **[Spend protection](/managing-costs/spend-protection):** enable `stackConfig.spendProtection` to detect per-resource spikes in 10 to 20 minutes (hours faster than daily cost reports) and optionally pause safe causes like a runaway queue consumer. Review and respond in **Costs → Savings** or on the stage's **Costs** tab.

## Reducing spend

A few resources that bill by the hour often make up most of a stage's bill, whether anyone uses them or not. In this example, the database and the containers are 84% of it:


Open **Costs → Savings → Suggestions** in the Console to see savings opportunities Stacktape detects in nightly checks of your deployed stages (or run `stacktape cost --region <region>` locally). Common levers in your config:

1. **Right-size compute:** match [Lambda](/resources/compute/lambda-function) memory (default 1,024 MB) and container CPU/memory to observed metrics, and use `arm64` where supported.
2. **Use Lambda for intermittent traffic:** on-demand functions incur no compute charges between requests.
3. **Sleep non-production stages:** add [`stackConfig.sleep`](/managing-costs/sleeping-stages) to stop eligible Fargate services and databases outside working hours or when idle.
4. **Match the database engine to traffic:** compare [Aurora Serverless v2](/resources/databases/relational-database) (`minCapacity: 0` pauses when idle) with fixed RDS, and consider DynamoDB on-demand or `valkey-serverless`.
5. **Cache at the edge:** add a [CDN](/resources/networking/cdn) for cacheable static assets and public responses.
6. **Delete unused stages:** remove abandoned preview and test stages from the Console or with [`stacktape delete`](/deployment-and-lifecycle/destroying-stacks).

See [Optimization tips](/managing-costs/optimization-tips) for concrete config examples and defaults.

## FAQ

### How long does it take for cost data to appear?

About a day after a stage's first deployment, because AWS generates cost reports daily. For 10–20 minute spike detection on individual resources, enable [spend protection](/managing-costs/spend-protection).

### Can a budget watch a single project or stage?

You can create a [budget](/managing-costs/budgets) for one deployed stage in one account and region, or for a whole AWS account. To watch a project with multiple stages, create one budget per stage.

### What AWS resources usually cost the most?

Always-on relational databases, container services, NAT gateways, and load balancers typically drive the bill. Open a stage's **Costs** tab ([per-resource breakdown](/managing-costs/per-resource-breakdown)) to see your top line items, then apply [Optimization tips](/managing-costs/optimization-tips).
