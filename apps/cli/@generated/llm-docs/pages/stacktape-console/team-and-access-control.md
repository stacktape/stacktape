# Team and Access Control

Open **Members** (`/users`) under **Organization** in the sidebar to invite teammates, assign roles, scope project and AWS account access, and remove members safely.

The summary line under the heading shows total members, pending or expired invitations, and how many members still use a password without two-step verification. Filter the table by **Search members** or **Role**, or click any member's row to open their detail page (Owners and Admins can open anyone's; Developers and Viewers can open their own).

## Roles

| Role | Can do | Reaches |
|---|---|---|
| **Owner** | Everything, including deleting the organization, billing, SSO/SCIM, and appointing Owners | Every project and connected AWS account |
| **Admin** | Everything except deleting the organization, configuring SSO, and changing Owners | Every project and connected AWS account |
| **Developer** | Deploy, delete non-production stages, manage secrets and parameters | Assigned projects and AWS accounts only |
| **Viewer** | Read projects, deployments, logs, incidents, and members | Assigned projects and AWS accounts only |

## Project and AWS account access

Developers and Viewers have two access lists, set at invite time and updated anytime via **Edit access** in the row menu:

- **Projects**: controls which projects they see in the Console and can deploy from the CLI.
- **AWS accounts**: controls where Stacktape grants them AWS access—CLI credentials, Console deploys, logs, metrics, secrets, parameters, debug sessions, rollbacks, and AI incident actions.

A Developer with the project `acme-shop` and the AWS account `dev` can reach more than that project:


> Picture: Ana is a Developer with the project acme-shop and the AWS account dev. With CLI credentials for dev, Ana reaches the staging stage of acme-shop and also the staging stage of marketing-site, which is not in Ana's projects, because AWS access covers the whole account. The production account is out of reach.


> **Warning:** AWS access covers the entire AWS account. A Developer granted the `production` AWS account can use CLI credentials to reach other projects in `production`. Only assign an AWS account if the person may act across it—separate AWS accounts per stage or agency client give a hard boundary.


Roles apply to people who work through Stacktape. [Who can change production](/for-ctos/who-can-change-production) shows which limits also hold for someone with AWS credentials of their own.

A Developer with no AWS accounts can view their projects in the Console, but CLI deploys and AWS-backed Console pages fail with `"Your access does not include the AWS account"`.

## Inviting members

1. Open **Members** (`/users`) and click **Invite members** (Owners and Admins).
2. Enter up to 20 email addresses (comma- or newline-separated).
3. Choose a **Role**. For Developers and Viewers, choose **All projects** or **Only some**, and pick their AWS accounts.
4. Click **Send invitations**.

Existing Stacktape users join immediately; everyone else gets an invite email valid for **14 days** and appears under **Invitations** (use the row menu to **Resend invitation**, **Edit access**, **Copy invite link**, or **Cancel invitation**).

Inviting someone into a personal organization converts it into a team organization (with no member limit) while keeping all projects, AWS accounts, API keys, and billing. With [single sign-on](/stacktape-console/single-sign-on), verified-domain teammates can also join automatically via your IdP or SCIM.

## Organization keys for CI

Personal [API keys](/stacktape-console/api-keys) stop working when their creator leaves the organization. For shared CI/CD pipelines, Owners and Admins should create an **organization key** via **New organization key** on **API keys** (`/api-keys`)—it belongs to the organization with its own role and keeps working when people leave. See [Creating an API key](/stacktape-console/api-keys#creating-an-api-key).

## Requiring two-factor sign-in

Owners and Admins can require two-step verification from **Organization settings** (`/organization-settings`, opened from the organization menu at the top) → **Sign-in rules** → **Two-step verification** → **Require for everyone** (confirm with **Require two-step**; you must have two-step verification on your own account first).

Members must then sign in with a passkey, Google, GitHub, SSO, or password + authenticator app. The confirmation lists anyone still using a password alone; once enabled, they see only a prompt sending them to [Account Settings](/stacktape-console/account-settings) until they sign in with two-step. Running deploys and API keys (including CLI and CI) keep working.

## Removing a member and activity

Open a member's row menu (or detail page) and choose **Remove member**. Before confirming, the dialog lists everything that will stop working:

- Their personal API keys (with **Last used**, flagging any key used in the last 7 days with a shortcut to create an organization key if CI depends on it),
- Their personal AI subscriptions for incident runs,
- Their Slack link.

Stacks they deployed keep running, deployment history stays, and organization keys keep working (including ones they created). To revoke a member's personal keys without removing them, choose **Revoke API keys** in the row menu.

**Last active** shows the most recent of **Console** (recorded at most hourly), **CLI** (last personal API key request), and **Last deploy** (hover or open the member's page for the breakdown).

## Troubleshooting

- **"Your access does not include the AWS account"**: an Owner or Admin must add the account under **Edit access** on **Members** (`/users`).
- **No "Invite members" button**: only Owners and Admins can invite members.
- **Invitation expired**: 14 days passed; click **Resend** or choose **Resend invitation** in the row menu for 14 more days.

## Related features

- [Account Settings](/stacktape-console/account-settings)
- [Single sign-on](/stacktape-console/single-sign-on)
- [Audit log](/stacktape-console/audit-log)
- [API Keys](/stacktape-console/api-keys)
- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
- [Organizations, Projects, and Stages](/stacktape-console/organizations-projects-and-stages)
