# API Keys

Stacktape API keys authenticate the CLI in non-interactive environments such as CI/CD pipelines, build servers, and scripts. On your own machine, use [`stacktape login`](/cli/login) instead of creating a static key.

Open **API keys** (`/api-keys`) under **Organization** in the Stacktape Console sidebar.


## Organization keys vs. personal keys

| Use case | Key type | Behavior |
|---|---|---|
| Shared CI/CD pipeline or team automation | **Organization key** | Belongs to the organization with its own role; keeps working when people leave. Created by Owners and Admins. |
| Your own scripts or personal server | **Personal key** | Acts as you with your role, projects, and AWS accounts; stops working if you leave the organization. |

Personal organizations have only **Your keys** (personal keys). Move shared team CI into a team organization and use an organization key.

## Creating an API key

### Organization key (for CI)

1. Open **API keys** (`/api-keys`) and click **New organization key** (Owners and Admins).
2. Choose **What it's for** (**Deploy from CI**, **My machine or scripts**, or **Custom**) and enter a **Name** (for example `github-actions-production`).
3. Pick a **Role**: **Developer** (scoped to chosen projects and AWS accounts) or **Admin** (all projects and AWS accounts).
4. Review **Scopes** (defaults to **CI deploys**) and **Expires in** (defaults to 1 year), then click **Create key**.
5. Copy the key immediately and store it in your CI provider's `STACKTAPE_API_KEY` secret.

### Personal key

Click **New personal key** (or **New API key** in a personal organization), enter a **Name**, choose **Scopes** (defaults to **Full access**) and **Expires in**, and click **Create key**.

| Field | Options |
|---|---|
| **Name** | Required label identifying where the key runs. |
| **Role** | Organization keys only: **Developer** (chosen projects and AWS accounts) or **Admin**. |
| **Scopes** | Preset (**Full access**, **CI deploys**, **On-call**, **Read-only**) or per-area (**No access**, **Read**, **Write** for **Deploys and stages**, **Incidents and errors**, **Organization and AWS accounts**). Never exceeds the key's role. |
| **Expires in** | 30, 90, 180 days, or 1 year. Stacktape emails the creator 7 days before expiry (if still a member). |
| **Description** | Optional note (up to 300 characters). |


> **Warning:** Stacktape shows the full key secret only once at creation. If you lose it, create a replacement key, update your integration, and revoke the old key.


## Using an API key

Pass the key in the `STACKTAPE_API_KEY` environment variable (stored in your CI secrets manager, never committed to Git). See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) and [GitOps with Console](/ci-cd-and-gitops/gitops-with-console).

## Key status and lifecycle

Tables sort keys needing attention to the top. Personal keys also list your `stacktape login` sessions (which expire 90 days after login or after 30 days unused), a masked key (`keyPrefix_…lastFour`, or **Legacy key**), and creation date.

| Status | Meaning |
|---|---|
| **Expires soon** | Active with fewer than 14 days left. |
| **Expired** | Past its expiration date and rejected. |
| **Active** | Valid and usable. |
| **Revoked** | Permanently revoked; cannot be reactivated. |

Expand inactive keys below the table to inspect expired keys and revoked personal keys. Revoked organization keys are removed from the list.

## Revoking an API key

Open the row action menu on a key, click **Revoke key**, and confirm. Requests using that key fail immediately.


> **Warning:** For CI keys, create the replacement key, update `STACKTAPE_API_KEY`, and confirm a pipeline run succeeds before revoking the old key.


## Permissions

- **Personal keys** (`api-keys:manage-own`): Owners, Admins, and Developers. Viewers cannot open **API keys**.
- **Organization keys** (`api-keys:manage-organization`): Owners and Admins only. Developers see a note explaining who can create them.

A Developer personal or organization key reaches only its assigned projects and AWS accounts; requesting credentials for another account fails with `"Your access does not include the AWS account"`. See [Team and access control](/stacktape-console/team-and-access-control).

## Best practices

- **Keep scopes narrow**: leave CI keys on **CI deploys** so a leaked token cannot change organization settings or resolve incidents.
- **One key per pipeline**: separate production and staging keys so revoking one never breaks the other.
- **Short expiry & cleanup**: use 90–180 days for CI keys, 30 days for short-lived automation, and revoke keys whose **Last used** is "Never" or stale.

## FAQ

### How do I rotate an API key without downtime?

Create the replacement key first, update `STACKTAPE_API_KEY` in your CI secrets, verify a run succeeds, and then revoke the old key. Multiple keys can be active at once.

### Can I reactivate an expired or revoked key?

No. Create a new key, update your integration, and remove references to the old one.

### When should I use API keys vs `stacktape login`?

Use [`stacktape login`](/cli/login) on your laptop so you don't manage static secrets. Use an organization API key in CI/CD pipelines and headless servers.

### Are API keys scoped to one organization?

Yes. Every key belongs to the organization selected when you created it.

## Related features

- [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd)
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console)
- [Team and access control](/stacktape-console/team-and-access-control)
- [`stacktape login`](/cli/login)
