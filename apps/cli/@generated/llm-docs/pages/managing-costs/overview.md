# Managing Costs Overview

AWS bills infrastructure directly to your AWS account; Stacktape's subscription fee is separate. The CLI estimates monthly costs locally before you deploy, and the Stacktape Console tracks daily AWS spend per account, project, stage, and resource, with budgets and spend protection for runaway charges.

| Activity | Question it answers | Details |
|----------|---------------------|---------|
| **Estimating costs** | What will this cost, and what does this deploy change? | [Cost estimates](/managing-costs/cost-estimates) |
| **Viewing costs** | What am I spending and where? | [Dashboards](/managing-costs/dashboards), [Per-resource breakdown](/managing-costs/per-resource-breakdown) |
| **Controlling costs** | How do I catch overspend? | [Budgets](/managing-costs/budgets), [Spend protection](/managing-costs/spend-protection) |
| **Reducing costs** | How do I spend less? | [Optimization tips](/managing-costs/optimization-tips), [Sleeping stages](/managing-costs/sleeping-stages) |

## Stacktape charges vs. AWS charges

AWS charges and Stacktape subscription charges arrive on separate invoices:

| Charge | Billed by | What it covers |
|--------|-----------|----------------|
| AWS infrastructure costs | AWS (to your AWS account) | Compute, storage, networking, and databases your resources use |
| Stacktape subscription | Stacktape (to your organization) | [Stacktape Console subscription and plan features](/stacktape-console/billing-and-subscription) |

The Console reads AWS cost reports for connected accounts. Stacktape doesn't mark up AWS charges. Manage your subscription and check your fee on the [Billing page](/stacktape-console/billing-and-subscription).

## Viewing costs

- **Projects** shows AWS spend for the current UTC month above the project list and each project's cost in the list.
- **Costs → AWS spend** shows monthly totals across your connected accounts. Choose one of the last 24 UTC months and filter by account or project. Expand a project and click a stage to see its [per-resource breakdown](/managing-costs/per-resource-breakdown).

New stacks take about a day to appear after their first deployment. See [Dashboards](/managing-costs/dashboards) for the full walkthrough.

### Cost attribution

Stacktape uses daily AWS cost reports to group charges by project, stage, and resource. **Other AWS costs** on a stage covers charges that belong to the stage but can't be tied to a single resource. **Outside projects** on **AWS spend** covers charges outside your stages. Neither counts toward managed AWS spend.

## Controlling costs with budgets

Set a [budget](/managing-costs/budgets) for an AWS account or one deployed stage. By default, your channels get alerts when actual or forecast spend reaches 80% and 100% of the monthly limit. Stacktape uses AWS Budgets for the whole account and the account's cost report for a stage.

Budget alerts can take hours. [Spend protection](/managing-costs/spend-protection) usually detects a spike on a monitored resource in 10 to 20 minutes. It can also stop some causes, such as a runaway queue consumer.

Start with one budget per production AWS account set to your expected monthly bill. Check **Budgets** for the month's alerts. **Projects** flags budgets over their limit or forecast to go over unless you've snoozed them.

## Reducing costs

1. **Right-size compute:** match [Lambda function](/resources/compute/lambda-function) memory (default 1,024 MB) and container CPU and memory to observed metrics. Consider `arm64` for compatible workloads.
2. **Use Lambda for intermittent traffic:** on-demand invocations incur no compute charges between requests.
3. **Sleep non-production stages:** [`stackConfig.sleep`](/managing-costs/sleeping-stages) can stop eligible Fargate services and databases outside working hours or when idle.
4. **Pick the right database tier:** compare [Aurora Serverless v2](/resources/databases/relational-database) (default `minCapacity: 0`) with fixed instances for your traffic pattern. For variable demand, consider DynamoDB on-demand for key-value data or `valkey-serverless` for caching.
5. **Cache repeat responses at the edge:** add a [CDN](/resources/networking/cdn) for cacheable assets and public responses.
6. **Delete unused stages:** remove abandoned feature and test stacks with [`stacktape delete`](/deployment-and-lifecycle/destroying-stacks).

See [Optimization tips](/managing-costs/optimization-tips) for concrete config examples and defaults.

## FAQ

### How long does it take for cost data to appear, and how often does it refresh?

AWS generates cost reports daily, so new stacks take about a day to appear after their first deployment. For sub-hour runaway detection on individual resources, use [spend protection](/managing-costs/spend-protection).

### Are AWS costs billed through Stacktape?

No. AWS bills your AWS account directly; Stacktape's subscription is billed separately to your organization. See [Billing and subscription](/stacktape-console/billing-and-subscription).

### Can a budget watch a single project or stage?

You can set a [budget](/managing-costs/budgets) for one deployed stage in one account and region. To watch a project across multiple stages, set a budget for each stage.

### What AWS services typically cost the most in Stacktape deployments?

Usually databases, always-on containers, and NAT gateways or load balancers, depending on your architecture. Open a stage's [per-resource breakdown](/managing-costs/per-resource-breakdown) to see which resources dominate your bill, and [Optimization tips](/managing-costs/optimization-tips) to bring them down.

### What's the difference between the overview dashboard and the costs per stack page?

Use **Projects** to check this month's total and compare projects. Open **AWS spend** to switch months, select accounts, or check a stage's costs. See [Dashboards](/managing-costs/dashboards).
