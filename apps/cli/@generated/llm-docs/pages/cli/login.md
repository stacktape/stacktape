# login

Authenticates the Stacktape CLI with the Stacktape Console on this machine. Locally, approve sign-in in your browser. In CI/CD, store a dedicated API key as a masked secret and expose it as `STACKTAPE_API_KEY`.

## Usage

```bash
stacktape login
```

In interactive mode (the default), the command asks how you want to sign in:

- **Sign in with the browser** (recommended). Opens the Console in your browser with a verification code. Check that the code matches your terminal, approve, and the CLI finishes automatically. Never approve a code someone else sent you.
- **Enter API key manually**. Paste an API key created in the Console under **Organization → API keys** ([API keys](/stacktape-console/api-keys)).

Over SSH, in a container, or on a headless machine, pass `--no-browser` and open the printed URL on any device. If you belong to multiple organizations, choose one on the approval page or pass `--organization-id <id>`.

For CI/CD, store a dedicated API key as a masked secret named `STACKTAPE_API_KEY`. The CLI reads it directly, so an explicit `login` step is usually unnecessary. Never paste an API key into chat, issue trackers, or logs.

```bash
stacktape login --api-key "$STACKTAPE_API_KEY" --agent
```

## What happens during login

1. **Authenticates you:** exchanges the browser sign-in for a CLI session scoped to your chosen organization, or takes the API key you supply. The short-lived browser sign-in is never stored.
2. **Stores local auth state:** keeps the CLI session or API key in the OS credential store on Windows (Credential Manager) and Linux (Secret Service). Where that store is unavailable (common in WSL, SSH sessions, and containers), it uses `~/.stacktape/persisted-state.json`, readable only by your user. Set `STACKTAPE_CREDENTIAL_STORE=file` to always use the file, for example when a credential store prompts for a password on every command.
3. **Verifies access:** calls the Stacktape API to confirm your user, organization, and permissions.
4. **Displays your identity:** prints your user name and active organization.

On macOS, the CLI always uses `~/.stacktape/persisted-state.json`, not the Keychain. The Keychain ties each item to the signature of the program that created it, and released Stacktape binaries are not yet signed with a stable identity. Every CLI update would then ask you to allow access again, and unattended runs, such as the MCP server or `stacktape dev`, would wait until someone answers. As on other systems, the file is readable only by your user.

If the API key is invalid, Stacktape clears the key it attempted to save and reports an authentication error.

Browser sign-in creates a CLI session for the organization you choose. It ends 90 days after login, or after 30 days without use, whichever comes first; the CLI then asks you to run `stacktape login` again. [`stacktape logout`](/cli/logout) removes it locally and requests revocation. Console-made API keys for CI keep the expiration chosen when they were created.

## Non-interactive login

In CI/CD, expose `STACKTAPE_API_KEY` as a masked secret rather than hardcoding it in workflow files. If your pipeline needs an explicit `login` step, reference the secret and add `--agent`:

```bash
stacktape login --api-key "$STACKTAPE_API_KEY" --agent
```

## Flags reference


## CLI Options: `stacktape login`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--api-key` | no | `string` | API Key — Your Stacktape API key. Use this only in your own terminal or CI secret store. Do not paste API keys into chat transcripts, shell history, or logs. For local interactive use, prefer `stacktape login`. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-browser` | no | `boolean` | No Browser — Print the URL instead of opening a browser. `init` still starts the wizard, and `login`, `aws login` and `aws-profile create` still wait for sign-in. Useful for a forwarded port, another device, or a different browser. | - |
| `--organization-id` | no | `string` | Organization ID — The ID of the Stacktape organization. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

### Login with an API key in CI

```bash
stacktape login --api-key "$STACKTAPE_API_KEY"
```

### Verify your identity after login

Check the active user, organization, connected AWS accounts, and projects with [`whoami`](/cli/info-whoami):

```bash
stacktape whoami
```

### Switch to a different user or organization

Locally, run `stacktape login` again and choose the target organization. In CI, update `STACKTAPE_API_KEY` to a key from that organization.

```bash
stacktape login
```

## Related commands

- [`logout`](/cli/logout): revoke the CLI session and remove local auth state.
- [`whoami`](/cli/info-whoami): show the active user, organization, and connected AWS accounts.
- [`org create`](/cli/org-create): create a new organization.
- [`org list`](/cli/org-list): list all organizations your user can access.

## FAQ

### Where do I find my Stacktape API key?

Create API keys in the Console under **Organization → API keys** (`https://console.stacktape.com/api-keys`). Keys are scoped to one organization, expire by default, and are shown only once; see [API keys](/stacktape-console/api-keys).

### Do I need an explicit `login` step in CI/CD?

Usually no. When `STACKTAPE_API_KEY` is set in the runner environment, commands like `deploy` authenticate with it directly. See [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).

### Does login expire?

Yes. Browser sign-in sessions expire after 90 days or after 30 days of inactivity, whichever comes first. Manual API keys follow the expiration set when they were created.

### Do I need to log in to deploy?

No. You can deploy with local AWS credentials without a Stacktape account, though you lose Console features; see [Using Stacktape without an account](/without-an-account/overview).

### Does `login` connect my AWS account?

No. `login` only authenticates the CLI with your Stacktape organization. Connect AWS accounts in the Console under **Configuration → AWS accounts** ([Connecting your AWS account](/stacktape-console/connecting-your-aws-account)) or run [`stacktape connect`](/cli/connect).
