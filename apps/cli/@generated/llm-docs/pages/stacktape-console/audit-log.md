# Audit Log

Open **Audit log** (`/audit-log`) under **Organization** in the sidebar to see who changed what across your organization and connected AWS accounts, newest first. Available on every plan to **Owners and Admins** (Developers and Viewers do not see it).

It merges three streams into one table:

- **Stacktape events**: changes to members, API keys, AWS connections, settings, secrets, guardrails, and SSO/SCIM.
- **Stack operations**: deploys, deletes, rollbacks, and other CLI/Console operations with who ran them.
- **AWS events**: CloudTrail management events read live from your connected AWS accounts.


## What Stacktape records

Stacktape logs every change affecting access, credentials, integrations, or settings:

- Members invited, removed, or updated (roles, projects, AWS accounts)
- API keys created/revoked, deployment tokens created, and CLI logins/logouts
- AWS accounts, Git providers, Slack, and AI providers connected or disconnected
- Projects, stages, secrets, and SSM parameters created, changed, or deleted (names only—never values)
- Build runner settings and terminal sessions
- Guardrails, budgets, alert channels, notification rules, organization settings, two-step requirement, and SSO/SCIM changes
- Audit log exports

Personal sign-in security changes (password, authenticator app, passkeys, Google/GitHub links, ended sessions) appear in every organization the user belongs to; sign-ins themselves are not logged. Refused attempts to change members, API keys, AWS connections, two-step verification, or SSO appear with outcome **Denied**.

## Reading the table and filters

The table shows 25 rows per page and five columns: **Time**, **Actor**, **Action** (including the AWS service and call name on AWS rows, or folded AWS call counts on deploys), **Target** (with the AWS account and region underneath), and **Outcome** (**Succeeded**, **Denied**, **Failed**, **Partly done**, **In progress**, or **Unknown**).

Click any row to open its full record, jump to deploy logs, inspect folded **AWS calls**, open the event directly in AWS CloudTrail (**Open this event in CloudTrail**), or expand **Technical details** for the raw CloudTrail JSON.

Filters are stored in the URL so you can share any view:

| Filter | Options |
|---|---|
| **Search** | Free-text match on action, target, or details |
| **Source** | **All changes** (default), **Stacktape**, **AWS changes**, **AWS changes and reads** (adds `Get*`/`List*`/`Describe*`), or **Made directly in AWS** (AWS changes outside Stacktape) |
| **Person or key** | **Everyone**, a member, or an organization key (labeled `(organization key)`) |
| **AWS account** | **All accounts** or one connected account |
| **Outcome** | **All outcomes** or a specific outcome |
| **Time range** | **Last 24 hours** to **Last 400 days** (default **Last 7 days**) |

## Live CloudTrail reads and retention

Stacktape does not copy CloudTrail events into its own storage. When you open or filter the page, Stacktape reads management events live through each account's connection role across:

- Every connected AWS account (or the one selected),
- Every region where your organization has run Stacktape operations, plus `us-east-1` (IAM, CloudFront, Route 53). Data events (such as S3 object reads or Lambda invocations) aren't included; check CloudTrail in AWS for other regions or data events.

| Rows | Kept for | Stored in |
|---|---|---|
| Stacktape events | 400 days (even after organization deletion) | Stacktape |
| Stack operations | Until you ask us to delete them; removing a stage that failed to deploy also deletes its failed operations. This page shows the last 400 days | Stacktape |
| AWS events | 90 days (CloudTrail event history) | Your AWS account |

The coverage line above the table shows which accounts and regions were read, how far back reads are complete (AWS throttles CloudTrail reads on busy accounts; the next pages read further back), and any account errors (access denied, region not enabled, or throttled). For ranges beyond 90 days, older rows are Stacktape events only. Set up a CloudTrail trail to S3 in AWS if you need longer AWS retention.

## Who did it in AWS

When Stacktape can attribute an AWS event, the **Actor** column labels how it happened:

- **"through Stacktape (purpose)"**: a member triggered Stacktape to act in AWS (for example creating a budget or deleting a project).
- **Stacktape, "background work (purpose)"**: scheduled or background Stacktape work.
- **"with their own AWS credentials"**: the event used access keys matching a recorded Stacktape operation.
- **Directly in AWS**: an AWS principal (IAM role or user) that acted outside Stacktape.

AWS events name only current members (former members appear as an unknown Stacktape user); Stacktape events keep the person's name after they leave.

### Older AWS account connections

Older connection templates attribute only direct calls from the connection role, not calls carried through further roles from the Console. On **AWS accounts** (`/aws-accounts`), Owners and Admins can click **Update available** to update the CloudFormation template (or **Allow deploys** on read-only connections). See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).

## Export

Click **Export** and choose **CSV file** or **JSON file** (available when **Source** is **All changes** or **Stacktape**).

- Exports include Stacktape events and stack operations matching your current time range, **Person or key**, **AWS account**, **Outcome**, and **Search** filters. AWS CloudTrail events aren't exported (export them directly from AWS CloudTrail).
- Maximum 50,000 newest rows per export; narrow the time range if the Console warns the export was capped.
- Columns: `time`, `type` (`event` or `stack operation`), `actor`, `actorEmail`, `action`, `targetType`, `target`, `awsAccountId`, `region`, `outcome`, `details` (JSON in CSV), and `id`. CSV cells starting with `=`, `+`, `-`, or `@` are prefixed with `'` to prevent spreadsheet formula injection.
- Every export is recorded in the audit log.

## Troubleshooting

- **No AWS events**: check that **Source** isn't **Stacktape**, the time range overlaps the last 90 days, and an AWS account is connected. Regions where you never ran a Stacktape operation (other than `us-east-1`) aren't queried.
- **"Access denied" on an account**: check the account's status on **AWS accounts** (`/aws-accounts`).
- **"Throttled by AWS"**: wait a minute and click **Try again**.
- **AWS event shows a role instead of a person**: the call didn't go through Stacktape, or the account uses an older connection template (see [Older AWS account connections](#older-aws-account-connections)).

## Related features

- [Team and access control](/stacktape-console/team-and-access-control)
- [Single sign-on](/stacktape-console/single-sign-on)
- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
