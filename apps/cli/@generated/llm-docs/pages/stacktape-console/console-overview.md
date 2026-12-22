# Console Overview

The Stacktape Console is a web application for the organizations, projects and stages you deploy with Stacktape. It shows deployment activity, incidents, logs, metrics, traces, error tracking, security findings and AWS costs, and it manages members, alert channels, budgets, secrets, SSM parameters, AWS account connections and domains.

It opens on **Projects**, with this month's AWS costs, the latest deploys and the state of every project:


## What the Console does

Projects represent your applications, typically one per Git repository. Each project can have multiple stages (isolated deployments such as `production`, `staging` or `dev`), each with its own resources. A stage is deployed from a Stacktape configuration that describes which resources to create.

From the Console you can:

- Review deployment activity and AWS costs across projects and stages
- Respond to [incidents](/observability/incidents), which group signals such as a failing uptime check, a firing alarm or a new error in a production stage
- Read [logs](/observability/logs), [metrics](/observability/metrics) and [traces](/observability/tracing), and see the state of [uptime checks](/observability/uptime-checks) and [synthetic tests](/observability/synthetic-tests)
- Triage runtime errors on the [Error tracking](/observability/error-tracking) page
- Review [security findings and vulnerable packages](/stacktape-console/security-scanning) from each deployment and set [guardrails](/guardrails/overview) that are enforced on every deployment
- Create [alert channels](/observability/alert-channels), [notification rules](/observability/notifications) and [budgets](/managing-costs/budgets), and check delivery in [Sent alerts](/observability/alert-history)
- Manage sensitive values in AWS Secrets Manager and configuration values in AWS Systems Manager Parameter Store
- Connect [AWS accounts](/stacktape-console/connecting-your-aws-account), and add or [buy custom domains](/resources/networking/custom-domains#buy-a-domain)
- Manage [members](/stacktape-console/team-and-access-control) with role-based access control, connect your identity provider for [single sign-on](/stacktape-console/single-sign-on), and review the [audit log](/stacktape-console/audit-log)

The Console complements the [Stacktape CLI](/cli/deploy), which is open source and also works without the Console; see [Use the CLI without an account](/without-an-account/overview) for what needs the Console and why. If you already deployed without an account, `stacktape connect` adds your existing stacks to the Console without a redeploy. The Console is free while your organization's managed AWS spend is up to $200 a month; see [Billing and subscription](/stacktape-console/billing-and-subscription). You deploy with [`stacktape deploy`](/cli/deploy), and [Git provider connections](/ci-cd-and-gitops/gitops-with-console) can deploy automatically from your repositories. Alarms, uptime checks and synthetic tests are defined in the Stacktape configuration and go live when the stack is deployed. The Activity page lists recorded CLI operations: deploys, deletes, scripts, bucket syncs and other commands.

## Console navigation

The sidebar starts with Projects, Incidents and Activity, followed by six groups. Some items appear only when your role has the required permission; see [Permission-gated navigation](#permission-gated-navigation). Incidents, Error tracking, Security and Alarms show a count badge when there is something to look at.

| Group | Pages | What it covers |
|---|---|---|
| **Top** | Projects, Incidents, Activity | Projects and stages, the [incident](/observability/incidents) queue and CLI operation history |
| **Observability** | Logs, Metrics, Traces, Workflows, Error tracking, Uptime, Synthetics | [Logs](/observability/logs), [metrics](/observability/metrics), [traces](/observability/tracing), workflow runs, [runtime errors](/observability/error-tracking), [uptime checks](/observability/uptime-checks) and [synthetic tests](/observability/synthetic-tests) |
| **Costs** | AWS spend, Savings, Budgets, Billing | [Cost tracking](/managing-costs/dashboards), savings, [budgets](/managing-costs/budgets) and Stacktape billing |
| **Alerting** | Alarms, Channels, Sent alerts | [Alarm state](/observability/alarms), [alert channels](/observability/alert-channels) and their [notification rules](/observability/notifications), and [sent alerts](/observability/alert-history) |
| **Security** | Overview, Exposure, Guardrails, Settings | Security score per stack, configuration findings, vulnerable packages, what the internet can reach and [guardrails](/guardrails/overview) |
| **Configuration** | AWS accounts, Git connections, Runners, Domains, Secrets, Parameters, Third-party providers | [AWS account connections](/stacktape-console/connecting-your-aws-account), Git deploys, the EC2 runners that build them, [custom domains](/resources/networking/custom-domains) (add existing domains or [buy new ones](/resources/networking/custom-domains#buy-a-domain) through Route 53), [secrets](/configuration/secrets) and SSM parameters |
| **Organization** | Members, API keys, Audit log | [Members and roles](/stacktape-console/team-and-access-control), API keys and the [audit log](/stacktape-console/audit-log) |

The organization menu opens **Organization settings**. Owners can also open its [Single sign-on](/stacktape-console/single-sign-on) section from Members or Find. It does not have a separate sidebar item.

The account menu in the header opens your account settings and lets you sign out. Subscription plans are reached from Billing.

## The Projects page

Projects is the organization's home page. Links to `/overview` still open the same page. Use the sidebar to open other pages, such as Incidents, Costs or Error tracking.

## Getting started

This walkthrough covers the path from first login to viewing a deployed stage.

1. **Sign in.** The Console opens on Projects.
2. **Connect an AWS account.** Open **AWS accounts** in the Configuration group and click **Connect an AWS account**. Stacktape uses a cross-account IAM role, so you do not manage AWS credentials yourself. See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).
3. **Deploy a stage.** Run [`stacktape deploy`](/cli/deploy), or connect a Git provider from **Git connections** in the Configuration group and set up [GitOps](/ci-cd-and-gitops/gitops-with-console) for push-to-deploy.
4. **View your stage.** Open **Projects** at the top of the sidebar and select your project to see its stages and deployment activity.

## Common tasks

### Viewing deployment activity

Open **Activity** at the top of the sidebar. The page lists Stacktape CLI operations across your organization, so you can see who ran deploys, deletes, scripts, bucket syncs and other recorded commands.

For each recorded operation, the CLI sends the command, the project, stage, region and AWS account, the Git branch, commit and repository URL, the Stacktape version, timing and the result. It also sends the flags that name the target and change how the command runs, such as `--stage`, `--region`, `--config`, `--full`, `--auto-rollback`, `--no-cache`, `--target-version`, `--script-name`, `--resource-name` and `--bucket-id`. Flags whose value is free-form input are never sent: `--docker-args`, script `--env` values, commands, SDK inputs, secret values and API keys stay on your machine or CI runner.

### Managing secrets

Open **Secrets** in the Configuration group to manage sensitive values stored in AWS Secrets Manager. Secrets created here can be referenced in your Stacktape configuration. The page requires the `secrets:view` permission. See [Secrets](/configuration/secrets).

Choose an AWS account and AWS region before listing, creating, updating, or deleting secrets. Use `$Secret('stripe-key-production')` in your config to reference a secret by name. From the CLI, use [`stacktape secret set`](/cli/secret-set), [`stacktape secret get`](/cli/secret-get), and [`stacktape secret delete`](/cli/secret-delete).

### Managing SSM parameters

Open **Parameters** in the Configuration group to manage values stored in AWS Systems Manager Parameter Store. Use parameters for non-sensitive configuration your workloads need at runtime, such as feature flags or endpoint URLs. Click **New parameter** to add one. The page requires the `ssm-params:view` permission.

### Setting up alarms

Alarms are defined in the Stacktape configuration, in the `alarms` list of a resource, and are created when the stack is deployed. The **Alarms** page in the Alerting group shows the current state of the CloudWatch alarms in your connected AWS accounts. See [Alarms](/observability/alarms).

Alarm rules created in the Console earlier are legacy. They are listed under **Legacy alarm rules** on the Alarms page and keep applying to matching deployments until the stack's configuration defines its alarms. Run `stacktape alarm export` to move them into your configuration.

An alarm sends to its configured `notificationChannels` (such as Slack, email, or a webhook) and, with history enabled, opens an [incident](/observability/incidents) that [notification rules](/observability/notifications) can route to Console [alert channels](/observability/alert-channels). To check alarm state from the terminal, run [`stacktape alarm list`](/cli/alarms).

### Tracking runtime errors

The **Error tracking** page in the Observability group is an error inbox for your deployed workloads. Stacktape reads runtime errors from your logs and groups repeated occurrences into one entry per distinct error and resource. Error tracking is on by default for signed-in deploys. A stack turns it off or limits it to some stages with `deploymentConfig.errorTracking`. The page requires the `issues:view` permission. See [Error tracking](/observability/error-tracking).

Filter issues by status (All, Open, Resolved, Ignored), project, stage, or search text, or triage them from the CLI with [`stacktape error list`](/cli/errors-list) and [`stacktape error resolve`](/cli/errors-resolve). Without the Console, error tracking defaults to off and enabling it in config stops the deploy with `CONFIG_NEEDS_CONSOLE`. Detection uses log patterns. For client-side errors, instrument the client separately.

### Inviting members

Open **Members** in the Organization group and click **Invite member**. Each member has a role that determines what they can view and change. The page requires the `members:view` permission. See [Team and access control](/stacktape-console/team-and-access-control).

### Reviewing AWS costs

Open **AWS spend** in the Costs group to view month-to-date costs per stack, with project, stage, and AWS region on each row. Select an AWS account and a month, then open a stack row for a breakdown. Reports are generated daily from AWS Cost and Usage Reports and can take up to 24 hours to appear. See [Cost dashboards](/managing-costs/dashboards) and [Budgets](/managing-costs/budgets).

### Setting budgets

Open **Budgets** in the Costs group and click **New budget**. Each budget monitors one connected AWS account for the calendar month. Stacktape creates the AWS budget when you save it and removes it when you delete the budget. The **Alerts sent** section on the same page lists the budget alerts that were sent. See [Budgets](/managing-costs/budgets).

### Configuring alert channels and notification rules

Channels are the destinations where alerts are delivered, such as a Slack channel, an email address or a webhook. Open **Channels** in the Alerting group and click **New alert channel**. The new channel's page opens; click **New rule** there to choose which events (for example a failed deployment, an opened incident or a changed secret) it receives. Adding rules requires the `org:manage-notifications` permission. **Sent alerts** lists every alert that was sent and its delivery status per channel.

## Console and CLI quick reference

| Feature | Where in Console | CLI equivalent | Setup required |
|---|---|---|---|
| Deployments | Activity (or Projects → project) | [`stacktape stack history`](/cli/info-operations) | None — recorded on signed-in deploys |
| Logs | Observability → Logs | [`stacktape logs`](/cli/logs) | None |
| Metrics | Observability → Metrics | [`stacktape metrics`](/cli/metrics) | None |
| Alarms | Alerting → Alarms | [`stacktape alarm list`](/cli/alarms) | `alarms` on resources in config |
| Error tracking | Observability → Error tracking | [`stacktape error list`](/cli/errors-list) | None — on by default for signed-in deploys |
| Costs | Costs → AWS spend | [`stacktape cost`](/cli/cost) (AWS-backed estimate) | Connected AWS account; CUR reports arrive daily. The CLI command needs only a sign-in and local AWS credentials |
| Secrets | Configuration → Secrets | [`stacktape secret set`](/cli/secret-set) | Connected AWS account + AWS region |

## Permission-gated navigation

The Console uses role-based access control. Sidebar items are hidden when your role lacks the required permission:

| Navigation item | Required permission |
|---|---|
| Incidents | `incidents:view` |
| Members | `members:view` |
| Audit log | `audit-log:view` (Owners and Admins) |
| Single sign-on section (Organization settings) | `sso:manage` (Owners only) |
| Costs | `org:view-billing` |
| Error tracking | `issues:view` |
| Security group (Overview, Exposure, Guardrails, Settings) | `security:view` |
| Alarms | `org:manage-alarms` |
| Budgets | `org:manage-budgets` |
| Secrets | `secrets:view` |
| Parameters | `ssm-params:view` |
| Domains | `domains:manage` (Owners and Admins with deploy access can also [buy domains](/resources/networking/custom-domains#buy-a-domain)) |

Projects, Runners, Activity, Logs, Metrics, Traces, Uptime, Synthetics, Channels, Sent alerts and AWS accounts are not filtered by permission in the sidebar. Every role that sees the Security group can read Guardrails; only owners and admins (`org:manage-guardrails`) can change them.


> **Warning:** If a sidebar item is missing, your role may not include the required permission. Ask your organization's owner or admin to adjust your access. See [Team and access control](/stacktape-console/team-and-access-control) for role details.


## Troubleshooting

### Cost data is not appearing

Cost reports are generated daily from AWS Cost and Usage Reports and may take up to a day to appear. If the Costs page shows no data, check that you have a connected [AWS account](/stacktape-console/connecting-your-aws-account) and allow up to 24 hours for data to arrive.

### An alarm does not exist in AWS

Alarms are created when the stack is deployed. After you add an alarm to a resource's `alarms` list, run [`stacktape deploy`](/cli/deploy) for the target stage. Legacy Console alarm rules also take effect only on the next deployment of each matching stage.

### The Error tracking page is empty despite errors in logs

A stack reports errors only after it has been deployed with Stacktape v4, because the log subscriptions are added during deployment. Click **Settings** on the Error tracking page to open **Error tracking settings**: it shows whether error tracking is on for the organization and lists each deployed stack with whether its last deployment wired error tracking. Also check that the stack's `deploymentConfig.errorTracking` does not turn it off for that stage, and that the resource does not use `logging.logClass: infrequent-access`. See [Error tracking](/observability/error-tracking).

### Sidebar items are missing

Some sidebar items are permission-gated. If you don't see an item (for example, Costs or Alarms), your role may not include the required permission. See the [permission-gated navigation](#permission-gated-navigation) table or ask your organization admin.

## Related features

- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account): required before any deployment
- [Organizations, projects, and stages](/stacktape-console/organizations-projects-and-stages): how the Console organizes your work
- [API keys](/stacktape-console/api-keys): authenticate from the CLI and CI/CD
- [Team and access control](/stacktape-console/team-and-access-control): invite members and manage roles
- [Single sign-on](/stacktape-console/single-sign-on): sign in through your identity provider and provision members with SCIM
- [Audit log](/stacktape-console/audit-log): who changed what in your organization and its AWS accounts
- [Billing and subscription](/stacktape-console/billing-and-subscription): subscription details
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console): deploy on push
- [Observability overview](/observability/overview): incidents, alarms, error tracking and notifications in depth

## FAQ

### Do I need the Console to use Stacktape?

No. The CLI deploys with your own AWS credentials and needs no Stacktape account; see [Use the CLI without an account](/without-an-account/overview). The Console adds member access, cost visibility, incidents, error tracking, security findings, budgets and guardrails on top. Most teams use both: the CLI (directly or through GitOps) for deploying, and the Console for visibility and operational control.

### Does Stacktape deploy into my own AWS account?

Yes. Stacktape uses a cross-account IAM role to manage resources in your AWS account, so you never hand over long-lived AWS credentials. Connect more accounts from **AWS accounts** in the Configuration group. See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account) for the required role.

### Where do I configure alarms?

In the Stacktape configuration, in the `alarms` list of each resource. The alarms are created when the stack is deployed. The Console's Alarms page shows their state. Alarm rules created in the Console earlier are listed under **Legacy alarm rules**; export them into your configuration with `stacktape alarm export`.

### How does Stacktape track AWS costs, and why is the Costs page empty?

The Costs page breaks down AWS costs by project and stage, generated daily from AWS Cost and Usage Reports. New data can take up to a day to appear, so an empty page usually means a recently connected [AWS account](/stacktape-console/connecting-your-aws-account) or reports that haven't arrived yet. See [Managing costs](/managing-costs/overview) for budgets and optimization tips.

### Why is a sidebar item missing for me?

The Console uses role-based access control, and several sidebar items are permission-gated. For example, Members requires `members:view`, Costs requires `org:view-billing`, and Alarms and Budgets require the matching `org:manage-*` permission. If an item is missing, ask your organization's owner or admin to adjust your role. See [Team and access control](/stacktape-console/team-and-access-control).
