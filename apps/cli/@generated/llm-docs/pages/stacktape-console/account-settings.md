# Account Settings

Open **Account** from the profile menu at the top right (`/account-settings`) to manage your personal profile, sign-in methods, and active browser sessions. These settings belong to you and apply across every organization you belong to.

Organization-wide sign-in rules (requiring two-step verification or single sign-on) live under **Organization settings** (see [Requiring two-factor sign-in](/stacktape-console/team-and-access-control#requiring-two-factor-sign-in) and [Single sign-on](/stacktape-console/single-sign-on)).

## Profile

- **Name**: shown to teammates; edit it and click **Save**.
- **Email**: your sign-in address; cannot be changed on this page.

## Ways to sign in

You can enable multiple sign-in methods at once. Every method except a password alone counts as two-step verification when an organization requires it.

| Way to sign in | Setup | Counts as two-factor |
|---|---|---|
| Password | At sign-up, or via **Forgot password?** | No |
| Password + authenticator app | [Authenticator app](#authenticator-app-and-backup-codes) | Yes |
| Passkey | [Passkeys](#passkeys) | Yes |
| Google or GitHub | [Google and GitHub](#google-and-github) | Yes |
| Single sign-on | Your organization's [identity provider](/stacktape-console/single-sign-on) | Yes |

## Password

### Change your password

1. In the **Password** row, click **Change password**.
2. Enter your **Current password** and your **New password** twice (12–128 characters; checked against Have I Been Pwned using a partial hash, never the password itself).
3. Click **Change password**.

This browser stays signed in and every other browser is signed out. CLI logins (`stacktape login`) and API keys keep working; end them on [API keys](/stacktape-console/api-keys).

### Add a password or reset a forgotten one

If you signed up with Google or GitHub, **Password** shows **None**. To add or reset a password:

1. Sign out and click **Forgot password?** on the sign-in page.
2. Enter your email and click **Send reset code**.
3. Enter the **Reset code** from the email and your **New password**, then click **Change password**.

A reset signs out every browser and device.

## Authenticator app and backup codes

The **Authenticator app** row appears when your account has a password and prompts for a 6-digit TOTP code (1Password, Google Authenticator, Microsoft Authenticator, and similar) on password sign-in.

### Turn it on

1. Click **Turn on** in the **Authenticator app** row, enter your password, and click **Continue**.
2. Scan the QR code (or click **Copy setup key** to enter it manually).
3. Enter the 6-digit **Code from the app** and click **Turn on**.
4. In **Save your backup codes**, click **Copy backup codes**, store all 10 codes safely, and click **I saved them**.


> **Warning:** Backup codes are shown only once. Without them, a lost phone can lock you out unless you also have a passkey, Google, or GitHub connected.


The change takes effect on your next sign-in—sign out and sign back in with your code if an organization requires two-step verification.

### Turn it off

Click **Turn off** and confirm with your password. To move to a new phone, turn it off and turn it on again; the old app entry stops working.

## Passkeys

A passkey signs you in with your device's fingerprint, face recognition, or PIN and counts as two-step verification on its own.

- **Add**: click **Add passkey** and follow your browser or password manager prompt. Passkeys are named `Passkey 1`, `Passkey 2`, and so on. Use **Sign in with a passkey** on the sign-in page.
- **Remove**: click **Remove** next to the passkey, and also delete it from your device's password manager.

## Google and GitHub

Click **Connect** in the **Google** or **GitHub** row and approve access at the provider. The provider account must have verified the same email address as your Stacktape account. Click **Disconnect** to unlink it (you cannot disconnect your only sign-in method).

## Sessions

The **Sessions** section (**Active sign-ins**) lists every signed-in browser (plus any unfinished `stacktape login` approval) with device, IP address, and last activity. **This browser** marks your current session.

- **Sign out** ends that browser session on its next request.
- **Sign out everywhere else** ends every other browser session.

Unused browser sessions expire after 30 days. Completed CLI logins don't appear here: run [`stacktape logout`](/cli/logout) on the machine, or revoke the **CLI session** key on [API keys](/stacktape-console/api-keys) (Owners, Admins, and Developers).

## If you used the Console before v4

Stacktape v4 moved Console sign-in to a new auth system without changing your organizations, roles, or API keys:

- **Password**: checked against the old system on your first sign-in and kept (use **Forgot password?** if rejected).
- **Authenticator app**: your old code works once more at sign-in, then you must set up an authenticator app or passkey again here (SMS codes are no longer offered).
- **Google & CLI**: Google matches by verified email; [`stacktape login`](/cli/login) now approves sign-in in the browser.

## Delete your account

Account deletion is not self-service. Email [support@stacktape.com](mailto:support@stacktape.com) from your sign-in address.

## What organizations see

Every security change on this page (password, authenticator app, passkeys, Google/GitHub links, ended sessions) is written to the [audit log](/stacktape-console/audit-log) of every organization you belong to; sign-ins themselves are not. Owners and Admins also see your two-step status on [Members](/stacktape-console/team-and-access-control).

## Troubleshooting

- **Authenticator code rejected**: codes rotate every 30 seconds—check your phone's automatic clock setting, or sign in with a backup code and re-enable the app.
- **Lost phone**: choose **Use a backup code** on **Two-step verification**, or sign in with a passkey, Google, or GitHub, then re-enable the authenticator app. If you have no backup method, email [support@stacktape.com](mailto:support@stacktape.com).
- **"Could not connect Google/GitHub"**: the provider hasn't verified the email matching your Stacktape account.
- **"Use two-step verification" screen**: add an authenticator app or passkey here, then sign out and sign back in with it.
- **"Sign in with SSO" screen**: click **Continue with SSO**.

## Related features

- [Team and access control](/stacktape-console/team-and-access-control)
- [Single sign-on](/stacktape-console/single-sign-on)
- [API keys](/stacktape-console/api-keys)
- [`stacktape login`](/cli/login)
