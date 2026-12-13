# Billing and Subscription

The Stacktape CLI is open source and free, and it works without a Stacktape account; see [Use the CLI without an account](/cli/open-source-cli). This page covers the plans of the Stacktape Console: Free, Flexible, and Enterprise. You compare and switch plans on **Subscription Plans** (which uses Paddle for checkout) and view current-month estimates, payment details, and invoices on **Billing**.

## What this part of the Console does

- **Subscription Plans** (`/subscription-plans`): shows the three plans, what Flexible would cost based on your organization's spend, and controls to upgrade, downgrade, or undo a scheduled downgrade. Anyone in the organization can view the page; only Owners and Admins (`org:manage-billing`) can change the plan.
- **Billing** (`/billing`): shows your active plan, current-month fee estimate, payment details, and invoice history. Requires `org:view-billing` (Owners and Admins).

## Subscription plans

AWS bills you for the infrastructure. Stacktape bills you separately based on the AWS costs of the stacks it manages. There are no per-seat, per-deployment, or per-request fees from Stacktape.


## Feature Comparison

| Feature | Free | Flexible | Enterprise |
| --- | --- | --- | --- |
| Price | $0 | 19–29% of managed AWS spend | Custom |
| Managed AWS spend | Up to $200/mo | No limit | No limit |
| Team members | Unlimited | Unlimited | Unlimited |
| Deployments and stacks | Unlimited | Unlimited | Unlimited |
| Single sign-on and SCIM | no | yes | yes |
| Shared Slack channel with the founders | no | yes | yes |
| Your feature requests come first | no | yes | yes |
| Single-tenant Console in your AWS account | no | no | yes |
| Support | — | Shared Slack channel | Up to 24x7 premium |


### Free plan

The Free plan is the whole Console except single sign-on and SCIM provisioning. It costs $0, needs no credit card and has no member limit. It covers managed AWS spend up to $200 a calendar month (UTC). When an organization passes $200, deploys keep working for 7 days the first time, and then pause until it upgrades or the next month starts (see [Free plan cost limit](#free-plan-cost-limit)).

### Flexible plan

The Flexible plan has no spend limit. Its fee is one rate applied to the whole month's managed AWS spend. The rate depends on how large that spend is:

| Monthly managed AWS spend | Rate |
|---|---|
| Up to $1,000 | 29% |
| Over $1,000, up to $2,000 | 28% |
| Over $2,000, up to $3,000 | 27% |
| Over $3,000, up to $4,000 | 26% |
| Over $4,000, up to $5,000 | 25% |
| Over $5,000, up to $7,500 | 24% |
| Over $7,500, up to $10,000 | 23% |
| Over $10,000, up to $15,000 | 22% |
| Over $15,000, up to $20,000 | 21% |
| Over $20,000, up to $25,000 | 20% |
| Over $25,000 | 19% |

For example:

| Managed AWS spend in a month | Stacktape fee |
|---|---|
| $500 | $145 (29%) |
| $1,000 | $290 (29%) |
| $3,000 | $810 (27%) |
| $8,000 | $1,840 (23%) |
| $15,000 | $3,300 (22%) |
| $40,000 | $7,600 (19%) |

The Subscription Plans page shows what Flexible would cost your organization, in dollars, from its own costs. Stacktape does not charge for resources in your AWS account that exist outside Stacktape-managed stacks.

On top of the Free plan, Flexible adds [single sign-on](/stacktape-console/single-sign-on) (SAML or OIDC) with SCIM provisioning, a shared Slack channel with the founders, and priority for your feature requests. Priority means your requests are worked on first; it comes with no SLA or delivery dates.

### Enterprise plan

The Enterprise plan runs a single-tenant Console in your own AWS account and region, for data residency. It includes single sign-on and SCIM and up to 24x7 premium support, and its price is agreed with you. Click **Schedule a meeting** under the Enterprise plan on the Subscription Plans page to talk to the Stacktape team.

## Free plan cost limit

A Free organization can deploy while its managed AWS spend for the current calendar month (UTC) is $200 or less.

- **What counts.** The same managed AWS spend the Flexible fee is based on: the costs of the resources in Stacktape-managed
  stacks, summed over all AWS accounts connected to the organization, from the AWS billing data Stacktape reads. Other
  resources in your AWS accounts do not count. The Costs page shows the same numbers.
- **Grace, once per organization.** The first time the organization is over the limit, Stacktape emails its Owners and
  Admins and shows a banner in the Console. A 7-day grace period starts at that moment, and deploys keep working during
  it. In any later month, deploys pause as soon as the organization passes the limit, with no new grace period.
- **What pauses.** After the grace period, every new deploy: `stacktape deploy`, including code-only (fast) deploys,
  remote and runner deploys, deploys after a Git push and deploys started from the Console. `stacktape dev` does not
  start either, because it deploys and updates a dev stack. A deploy that already started finishes normally.
- **What keeps working.** Your running infrastructure is never touched. Deleting stages, rolling back, running scripts
  and the rest of the Console keep working.
- **How it lifts.** Upgrading to the Flexible plan lifts it immediately. Without an upgrade, deploys resume when the next
  calendar month starts and its costs begin again from zero.
- **Missing cost data.** AWS delivers billing data a few times a day, and a new connection has none at first. Until
  Stacktape has this month's costs, deploys are not limited.

Every Free organization sees this month's managed AWS spend against the limit in the sidebar of the Console. Once the
month's spend reaches $150, the Console also shows what Flexible would cost this month in dollars, for example "Day 3 of
7 over the Free limit. Flexible would cost about $62 this month." While deploys are paused, every Console page opens
with an upgrade notice, which you can close to keep reading. Members who cannot change the plan see which Owners and
Admins can.

The CLI tells you too. After a successful deploy, it prints one line when the organization is close to or over the
limit, such as how far into the grace period it is and what Flexible would cost. It stops a refused deploy or dev session
before it touches AWS and prints the costs, the limit and the link to the Subscription Plans page.

The limit applies to the Console only. The open-source CLI without an account has no limit; see
[Use the CLI without an account](/cli/open-source-cli).

## Walkthrough: upgrading to the Flexible plan

1. Open **Subscription Plans** in the Stacktape Console.
2. Click **Upgrade to Flexible** under the Flexible plan.
3. Complete the Paddle checkout with your payment details.
4. Once payment succeeds, the Console updates your organization's plan automatically and lifts any Free plan deploy pause immediately.

For Developers and Viewers, **Upgrade to Flexible** is disabled and **Downgrade to Free** is hidden.

## Common tasks

### Viewing invoices

Open **Billing** in the Stacktape Console to view past invoices, current-month estimated fees, and payment details.

### Reviewing billing details

Owners and Admins (`org:manage-billing`) can update payment details through Paddle from the **Billing** page.

### Downgrading to the Free plan

Open **Subscription Plans** and click **Downgrade to Free** under the Free plan. Your organization stays on Flexible until the end of the month (UTC), then moves to Free. Until then, the page shows the date and an **Undo downgrade** button.

After a downgrade, your last month on Flexible is still charged on the 7th of the next month. If you downgrade on 15 December, your organization moves to Free on 1 January, and Stacktape charges December's fee on 7 January. From 1 January, the [Free plan cost limit](#free-plan-cost-limit) applies.

### Viewing current plan status

Your active plan is marked **Current plan** on **Subscription Plans**.

## Permissions

- **`org:view-billing`** (Owners and Admins): required to open the **Billing** page and see organization fee estimates and invoices.
- **`org:manage-billing`** (Owners and Admins): required to upgrade to Flexible, downgrade to Free, undo a downgrade, or update Paddle payment details.

Developers and Viewers can view **Subscription Plans** to see the current plan and limits, but cannot open **Billing** or change the plan. See [Team and access control](/stacktape-console/team-and-access-control).

## Troubleshooting

### Cannot see the Upgrade or Downgrade button

Changing plans requires `org:manage-billing` (Owner or Admin). Ask an Owner or Admin to make the change or update your role.

### Plan not updating after payment

After Paddle checkout finishes, the Console refreshes your organization status automatically. If the old plan still appears after a few seconds, reload the page.

### Free plan shows as current but no subscription exists

Expected. The Free plan requires no Paddle subscription or credit card.

## Related features

- [Team and access control](/stacktape-console/team-and-access-control): roles and permissions for your organization
- [Organizations, projects, and stages](/stacktape-console/organizations-projects-and-stages): how billing scopes to an organization
- [Managing costs overview](/managing-costs/overview): monitor and control your AWS infrastructure spend
- [Cost dashboards](/managing-costs/dashboards): per-resource cost breakdown
- [Budgets](/managing-costs/budgets): spend alerts before costs escalate

## FAQ

### How does Stacktape pricing work?

The CLI is open source and free. The Console charges based on the AWS costs of the stacks it manages, not per seat, per deployment, or per request. Free covers up to $200/month of managed AWS spend. Flexible charges one rate on the whole month's managed AWS spend: 29% up to $1,000, stepping down to 19% above $25,000 (for example, $1,000 of managed AWS spend costs $290). Enterprise pricing is custom.

### What counts as "managed AWS spend"?

Only AWS charges for resources inside Stacktape-managed stacks across your connected AWS accounts. Other resources in your AWS accounts do not count.

### Who can manage billing in my organization?

Owners and Admins (`org:view-billing` and `org:manage-billing`). Developers and Viewers cannot access the Billing page or change plans.

### What happens if I exceed the Free plan's $200/month limit?

The first time, deploys keep working for 7 days, and Owners and Admins are told by email and in the Console. After that, Stacktape refuses new deploys and `stacktape dev` sessions until the organization upgrades to Flexible or the next calendar month starts. In later months, deploys pause as soon as the limit is passed. Running infrastructure is untouched, and deleting or rolling back stages still works. See [Free plan cost limit](#free-plan-cost-limit).

### Can I downgrade from Flexible to Free?

Yes. Click **Downgrade to Free** on **Subscription Plans** (requires `org:manage-billing`). The switch takes effect at the end of the current UTC month, and that final month's fee is billed on the 7th of the following month.

### How do I get Enterprise pricing?

Click **Schedule a meeting** under the Enterprise plan on **Subscription Plans** to discuss a single-tenant Console, custom pricing, and premium support.

### Where can I find my invoices?

On the **Billing** page in the Stacktape Console (available to Owners and Admins).
