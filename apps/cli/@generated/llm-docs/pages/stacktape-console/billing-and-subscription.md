# Billing and Subscription

AWS bills you directly for your infrastructure. Stacktape bills separately based on the monthly AWS spend of the stacks it manages—with no per-seat, per-deployment, or per-request fees. (Using the open-source CLI without a Stacktape account is free with no spend limit; see [Without a Stacktape account](/without-an-account/overview).)

Open **Billing** (`/billing`) under **Costs** in the Console sidebar to see your plan, current-month fee estimate, payment details, and invoices. Click **Compare plans** or **Upgrade** there to open **Subscription plans** (`/subscription-plans`).

## Subscription plans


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
| Single-tenant Console in your AWS account | no | no | By agreement |
| Support | — | Shared Slack channel | Agreed in your contract |


### Free plan

$0, no credit card, unlimited team members, and every Console feature except SSO and SCIM. Covers up to **$200/month (UTC)** of managed AWS spend across your organization's connected AWS accounts.

### Flexible plan

No spend limit, no minimum fee, plus [single sign-on](/stacktape-console/single-sign-on) (SAML/OIDC) with SCIM, a shared Slack channel with the founders, and priority for your feature requests (worked on first; no SLA or delivery dates).

One rate applies to the whole month's managed AWS spend, billed on the **7th of the following month (UTC)** via Paddle. Resources in your AWS accounts outside Stacktape-managed stacks are never charged.

| Monthly managed AWS spend | Rate | Example fee |
|---|---|---|
| Up to $1,000 | 29% | $500 → $145 · $1,000 → $290 |
| Over $1,000 – $2,000 | 28% | $2,000 → $560 |
| Over $2,000 – $3,000 | 27% | $3,000 → $810 |
| Over $3,000 – $4,000 | 26% | $4,000 → $1,040 |
| Over $4,000 – $5,000 | 25% | $5,000 → $1,250 |
| Over $5,000 – $7,500 | 24% | $7,500 → $1,800 |
| Over $7,500 – $10,000 | 23% | $8,000 → $1,840 |
| Over $10,000 – $15,000 | 22% | $15,000 → $3,300 |
| Over $15,000 – $20,000 | 21% | $20,000 → $4,200 |
| Over $20,000 – $25,000 | 20% | $25,000 → $5,000 |
| Over $25,000 | 19% | $40,000 → $7,600 |

**Subscription plans** estimates what Flexible would cost your organization in dollars from your actual AWS spend.

### Enterprise plan

Custom pricing, SSO, SCIM, and support agreed in your contract. By agreement, the Console can run in your own AWS account and region; see [Single-tenant Console](/for-ctos/single-tenant-console). Click **Schedule a meeting** on **Subscription plans** to contact the team.

## Free plan cost limit

A Free organization deploys freely while its current-month (UTC) managed AWS spend is $200 or less.

- **What counts**: only AWS costs of resources inside Stacktape-managed stacks across your organization's connected AWS accounts (the same numbers shown on **AWS spend**). AWS credits are not subtracted: the limit and the Flexible fee are calculated from your AWS usage before credits. Until AWS delivers cost reports for the month, deploys aren't limited.
- **One-time grace period**: the first time you pass $200, Stacktape emails Owners and Admins and deploys keep working for 7 days or until the end of the month (UTC), whichever comes first. In any later month, deploys pause immediately upon passing $200.
- **What pauses**: new deploys (`stacktape deploy`, code-only deploys, Git/Console/runner deploys) and starting `stacktape dev`. In-progress deploys finish normally.
- **What keeps working**: all running infrastructure, deleting stages, rollbacks, scripts, and the rest of the Console.
- **How it lifts**: upgrading to Flexible lifts the pause immediately; otherwise deploys resume on the 1st of the next month (UTC).

Free organizations see their monthly spend meter in the Console sidebar, plus a Flexible dollar estimate once spend reaches $150. The CLI prints a warning line after deploys near or over the limit, and stops refused deploys before touching AWS.

## Managing your plan

- **Upgrade to Flexible**: open **Billing** → click **Upgrade** (or **Compare plans**), click **Upgrade to Flexible**, and complete Paddle checkout. Your plan updates automatically and lifts any Free deploy pause immediately.
- **Downgrade to Free**: on **Subscription plans**, click **Downgrade to Free**. You stay on Flexible until the end of the UTC month (with an **Undo downgrade** button until then); that final month's fee is billed on the 7th of the next month.
- **Update payment details & invoices**: on **Billing**, click **Update payment details** to edit your card/billing info in Paddle, and download past receipts from **Invoices**.

## Permissions

- **Owners and Admins** (`org:view-billing`, `org:manage-billing`): can open **Billing**, update Paddle payment details, and upgrade or downgrade plans.
- **Developers**: can open **Subscription plans** to compare plans, but cannot open **Billing** or change the plan.
- **Viewers**: cannot open **Billing** or **Subscription plans**.

## Troubleshooting

- **Plan hasn't updated after checkout**: Stacktape waits for Paddle's webhook (usually a few seconds). Click **Check again** if prompted, or reload the page.
- **Checkout or payment window won't open**: allow `cdn.paddle.com` in any ad/content blocker and try again.

## FAQ

### What counts as "managed AWS spend"?

Only AWS charges for resources inside Stacktape-managed stacks across your organization's connected AWS accounts, before AWS credits. Resources outside Stacktape stacks are never counted.

### What happens if we exceed the Free plan's $200/month limit?

The first time, deploys continue for 7 days or until the end of the month (UTC), whichever comes first, and Owners and Admins are notified. After that (and immediately in later months), new deploys and `stacktape dev` pause until you upgrade to Flexible or the next UTC month starts—running apps, rollbacks, and deletes keep working.

### Can we downgrade from Flexible to Free?

Yes. Click **Downgrade to Free** on **Subscription plans** (Owners and Admins). The switch takes effect on the 1st of the next UTC month, and your last Flexible month is charged on the 7th.

### Where do I find invoices?

Open **Billing** (`/billing`) under **Costs** in the Console sidebar (Owners and Admins).

## Related features

- [Team and access control](/stacktape-console/team-and-access-control)
- [Organizations, projects, and stages](/stacktape-console/organizations-projects-and-stages)
- [Managing costs overview](/managing-costs/overview)
- [Budgets](/managing-costs/budgets)
