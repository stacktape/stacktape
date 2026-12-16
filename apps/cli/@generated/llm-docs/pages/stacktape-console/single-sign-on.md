# Single Sign-On

Single sign-on lets your team sign in to Stacktape through Okta, Microsoft Entra ID, Google Workspace, or any SAML 2.0 or OIDC provider. With optional SCIM provisioning, your directory also adds and removes members automatically.

**Requirements:** **Flexible** or **Enterprise** plan (see [Billing and subscription](/stacktape-console/billing-and-subscription)), **Owner** role (Admins don't see the section), plus DNS access for your company email domain and admin access in your identity provider.

Open **Single sign-on** under **Organization settings** (`/organization-settings#single-sign-on`, from the organization menu at the top, or linked from **Members**).

## How members sign in

Members click **Sign in with SSO** on the Stacktape sign-in page and enter their work email (or launch Stacktape from their IdP tile, such as Okta). First SSO sign-in links to an existing account with that email or creates one and adds them to the organization with the [Role for new members](#4-access).


> Picture: The first SSO sign-in of a new member. 1: Maria enters maria@acme.com on the Stacktape sign-in page. 2: acme.com is a verified domain, so Stacktape sends Maria to your identity provider. 3: Maria signs in there. 4: the provider confirms who signed in. 5: Stacktape adds Maria to the organization as a Viewer, the default role for new members.


SSO sign-in counts as two-step verification and works with [`stacktape login`](/cli/login) in the CLI.


> **Warning:** Anyone in a verified domain whom your IdP allows into the Stacktape app automatically joins your organization—removing them only on **Members** lets them rejoin on next SSO sign-in. Remove them in your identity provider too (or use SCIM).


## 1. Verify your email domains

Only addresses in verified domains route through your identity provider.

1. Open **1. Email domains**, enter your work email domain (for example `acme.com`), and click **Add domain**.
2. Create the shown TXT record (`_stacktape-verification.<domain>`) at your DNS provider.
3. Click **Verify** (DNS propagation can take up to an hour).

**Rules to keep in mind:**

- Keep the TXT record published: Stacktape checks it daily and marks the domain **Record missing** if deleted, unverifying it after 7 days.
- Public email domains (such as `gmail.com`, `outlook.com`) are rejected.
- Subdomains (such as `eu.acme.com`) must be added separately. Each domain belongs to one Stacktape organization (max 20 domains per organization).
- Removing a verified domain stops SSO sign-ins and SCIM additions for it without deleting existing accounts or memberships.

## 2. Connect your identity provider

An organization holds one connection under **2. Identity provider**.

### SAML 2.0 (Okta, Entra ID, Google Workspace)

1. Create a SAML app in your IdP using the **ACS URL** and **Entity ID** shown (or click **Download metadata**).
2. Send the user's email as Name ID (`emailAddress` format); `email`, `givenName`, `surname`, and `groups` are optional (Entra ID defaults work). Sign assertions with SHA-256+ and disable signed authentication requests.
3. In Stacktape, enter **Provider metadata URL** (or click **Paste XML instead** for **Or the metadata XML**) and click **Save connection**.

Stacktape fetches a metadata URL once on save—re-save if your IdP rotates its signing certificate.

### OIDC

1. Create an OIDC web app in your IdP with the shown **Redirect URI**, scopes `openid email profile` (including the `email` claim in the ID token), and client-secret auth (`client_secret_basic` or `client_secret_post`).
2. Enter **Issuer URL**, **Client ID**, and **Client secret** in Stacktape and click **Save connection**. (Leave **Client secret** blank on later edits to keep the saved one.)

Saving changes to a connection requires a fresh test sign-in before you can turn enforcement on again (already-active enforcement stays on). **Delete connection** stops SSO and turns enforcement off while keeping existing memberships.

## 3. Test sign-in

Requires a saved connection and at least one verified domain.

1. Open **3. Test sign-in** and click **Test sign-in**.
2. Sign in at your IdP with a verified-domain account within 10 minutes. You return still signed in as yourself.
3. Check **Last test** (**Succeeded** or **Failed**) to inspect the email, name, groups, and attributes returned—or the exact error.

## 4. Access

- **Role for new members**: **Viewer** (default), **Developer**, or **Admin**. New Developers and Viewers start with no projects or AWS accounts—assign them via **Edit access** on [Members](/stacktape-console/team-and-access-control#project-and-aws-account-access). Admins reach everything immediately.
- **Require single sign-on** (requires a passed test sign-in; confirm with **Require SSO**): forces verified-domain members to sign in via SSO for this organization (Console and `stacktape login`). Existing API keys, CLI logins, other organizations, and non-verified-domain members (such as contractors) keep working. **Owners are exempt** so a broken IdP never locks you out.

## 5. SCIM provisioning (optional)

Let your directory add and remove members automatically:

1. Open **5. SCIM provisioning (optional)** and copy **SCIM base URL** into your directory.
2. Click **Create SCIM token**, copy the bearer token into your directory (shown once), and click **I've saved the token**.
3. Assign users to the Stacktape app in your directory.

- **Assigning** adds verified-domain users with the **Role for new members** (existing Stacktape accounts keep their name/email).
- **Unassigning, deactivating, or deleting** removes their membership, revokes their personal API keys and CLI logins for this org, and signs them out when no directory keeps them active. Deployed stacks keep running. The last Owner cannot be removed via SCIM.
- **Groups** are recorded and shown in test output, but do not map to roles yet.
- **Rotate token** replaces the bearer token immediately (update your directory right away); **Revoke** stops directory syncing while keeping existing members.

## Downgrading to Free & Audit log

If the organization moves to Free, the existing SSO connection and SCIM token keep working so nobody is locked out. You can still remove domains, delete the connection, revoke the SCIM token, or disable enforcement, but other changes require upgrading again.

Every SSO/SCIM setting change, refused attempt, and `member.provisioned` / `member.deprovisioned` event is recorded in the [Audit log](/stacktape-console/audit-log).

## Troubleshooting

- **TXT verification fails**: wait up to an hour for DNS propagation. If your DNS host appends your domain automatically, set the record name to `_stacktape-verification` only.
- **"Verified by another Stacktape organization"**: a domain belongs to one org; use that org or ask its Owner to remove the domain.
- **Test sign-in says "not a verified domain"**: check the address returned under **Last test** (on Entra ID, send the email address rather than a UPN from another domain) or verify that domain.
- **Test sign-in fails at IdP**: check **Last test** for unsigned assertions, SHA-1 signatures, required request signing, or mismatched ACS URL / Entity ID.
- **Removed member reappears**: remove them from the Stacktape app in your IdP, not just on **Members**.

## Related features

- [Team and access control](/stacktape-console/team-and-access-control)
- [Audit log](/stacktape-console/audit-log)
- [Account settings](/stacktape-console/account-settings)
- [Billing and subscription](/stacktape-console/billing-and-subscription)
