# API Keys

Stacktape API keys authenticate the CLI in non-interactive environments such as CI/CD pipelines, build servers, and scripts. New keys belong to the organization selected when you create them, expire automatically after a chosen period, and can be revoked immediately in the Stacktape Console.

## What API keys are for

Use an API key when no browser is available to sign in interactively. On your own laptop, [`stacktape login`](/cli/login) opens the browser and manages a CLI session for you without creating a manual key.

The **API keys** page has two kinds of keys:

| You need | Use |
|---|---|
| A pipeline or tool your team shares | An **organization key**. It belongs to the organization and keeps working when people leave. Owners and Admins create it. |
| Your own script or server | A **personal key**. It acts as you, with your role, projects and AWS accounts, and stops working if you leave the organization. |

A personal organization has only personal keys. CI that a team shares belongs in a team organization, with an organization key.

## Creating an API key

Open **API keys** in the Organization group of the Stacktape Console navigation.

For CI, Owners and Admins create an organization key:

1. Click **New organization key**.
2. Name it after where it runs, for example `github-actions`.
3. Pick its role: **Developer** with the projects and AWS accounts the pipeline deploys, or **Admin** for access across all projects and AWS accounts.
4. Choose the scopes and expiration date. Organization keys default to **CI deploys** and expire after 1 year unless you choose a shorter period.
5. Click **Create key** and copy the key from the next dialog. Store it in the `STACKTAPE_API_KEY` secret of your CI.

For your own scripts, click **New personal key** (in a personal organization, **New API key**), give it a name, and choose the scopes and expiration date. Personal keys default to **Full access**. The key uses your role and access in the open organization.

| Field | Description |
|-------|-------------|
| **Name** | Label to identify this key (e.g. `github-actions-production`, `laptop`). Required. |
| **Role** | Organization keys only. **Developer** (scoped to chosen projects and AWS accounts) or **Admin**. |
| **Scopes** | What the key may do inside its role: a preset (**Full access**, **CI deploys**, **On-call**, or **Read-only**), or **No access**, **Read**, or **Write** per area (**Deploys and stages**, **Incidents and errors**, **Organization and AWS accounts**). A key never does more than its role allows. |
| **Expires in** | 30 days, 90 days, 180 days, or 1 year. Stacktape emails the creator a week before expiry. For organization keys, the creator must still be a member. |
| **Description** | Optional note on what the key is for. |

Copy the key immediately and store it in your secrets manager. Stacktape shows the full key only once. Keep it out of chats, issue trackers, and logs.

## Key status and lifecycle

Personal keys (including `stacktape login` sessions, listed as **CLI session**) and organization keys each appear in a table sorted by status so keys that need attention appear first:

| Status | Meaning |
|--------|---------|
| **Expires soon** | Active, with fewer than 14 days remaining until expiration. |
| **Expired** | Past its `expiresAt` date and no longer accepted. |
| **Active** | Valid and usable. |
| **Revoked** | Manually revoked. Cannot be reactivated. |

Both tables show the name, scopes, status, last use, and expiry. Personal keys also show a masked identifier (`keyPrefix_…lastFour`, or **Legacy key** for older keys) and creation date. Organization keys show the role, access, and creator. `stacktape login` sessions expire 90 days after login or after 30 days without use, whichever comes first.

Expand the inactive keys below the table to see expired keys and revoked personal keys. Revoked organization keys disappear from the list. You can't reactivate an expired or revoked key.

## Revoking an API key

Open the row action menu on an active or expired key and click **Revoke key**, then confirm. Stacktape rejects new requests using that key immediately.


> **Warning:** Revocation takes effect immediately. Before revoking a key used in CI, create a replacement key and update your pipeline secret first.


## Copying a key value

Stacktape shows a key's secret only once, right after creation. If you lose it, create a replacement key, update the integration using it, confirm the new key works, and revoke the old one.

## Using an API key

Pass the key to the CLI in the `STACKTAPE_API_KEY` environment variable (stored in your CI provider's secrets manager, not committed to source control). See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) and [GitOps with Console](/ci-cd-and-gitops/gitops-with-console).

## Permissions

- **Personal keys** require `api-keys:manage-own` (Owners, Admins, and Developers). Viewers cannot access the API keys page.
- **Organization keys** require `api-keys:manage-organization` (Owners and Admins). Developers see a note explaining that Owners and Admins create organization keys.

A key can never do more than its role and scopes allow. A Developer's personal key (or a Developer organization key) reaches only the projects and AWS accounts assigned to it; requesting credentials for another AWS account fails with `"Your access does not include the AWS account"`. See [Team and access control](/stacktape-console/team-and-access-control).

## Best practices

- **Match expiry to how the key is used.** Use 90 or 180 days for CI keys, and 30 days for short-lived automation. On developer machines, use [`stacktape login`](/cli/login) instead of a manual key.
- **Narrow scopes to the job.** Keep the **CI deploys** preset for deployment pipelines so a leaked CI token cannot manage organization settings or resolve incidents.
- **One key per pipeline.** Separate keys for production and staging let you revoke one pipeline without interrupting the other.
- **Rotate without downtime.** You can have multiple active keys at once: create the replacement, update your CI secret, verify a run, then revoke the old key.
- **Clean up unused keys.** Revoke keys whose **Last used** column shows "Never" or an old date.

## FAQ

### What expiration period should I choose?

Manual keys expire in 30, 90, 180, or 365 days. Choose the shortest period that fits your rotation schedule. On your own machine, use [`stacktape login`](/cli/login) instead.

### Can I reactivate an expired or revoked key?

No. Create a new key, update your integrations, and remove references to the old one.

### How do I rotate an API key without downtime?

Create the new key first, update `STACKTAPE_API_KEY` in your CI secrets, verify a run succeeds, and then revoke the old key.

### What happens when I revoke a key?

The next request using that key fails. A revoked personal key appears under inactive keys with its actions disabled. A revoked organization key disappears from the table.

### When should I use API keys vs interactive login?

Use [`stacktape login`](/cli/login) on your own machine so you don't have to store or rotate a static key. Use an organization API key in CI/CD pipelines and headless servers.

### Are API keys scoped to a specific organization?

Yes. Every key belongs to the organization that was selected when you created it.

## Related features

- [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd): authenticate Stacktape in GitHub Actions, GitLab CI, and other pipelines
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console): automatic deployments managed from the Console
- [Team and access control](/stacktape-console/team-and-access-control): roles, project and AWS account access, and organization keys
- [`stacktape login`](/cli/login): interactive login for local development
