# aws login

`stacktape aws login` signs in to AWS with a local profile that authenticates through your browser, without the AWS CLI (`aws`) installed.

It supports two profile types:

- **IAM Identity Center (SSO) profiles** (`sso_session` or `sso_start_url` in `~/.aws/config`): opens your organization's access portal, shows a verification code, and caches the token in `~/.aws/sso/cache`.
- **Browser sign-in profiles** (`login_session` in `~/.aws/config`, for a root user or an IAM user): opens AWS's own sign-in page and caches temporary credentials and a refresh token in `~/.aws/login/cache` (or `AWS_LOGIN_CACHE_DIRECTORY`).

If a profile assumes a role through `source_profile`, `aws login` follows the chain and signs in with that source profile. Credentials are saved in the same format that the AWS SDK and the AWS CLI read, so other AWS tools on your machine can use the session too. Nothing is sent to Stacktape.

When the cached session is still valid or can be renewed with its refresh token without a browser, nothing opens and Stacktape confirms you are signed in.

You rarely need to run `aws login` manually in an interactive terminal: when another Stacktape command needs AWS and the session has expired, Stacktape renews it or opens the browser automatically. Run `aws login` ahead of time before non-interactive runs where no one can approve the browser prompt, such as `--agent` mode or scripts without a TTY (those fail with `AWS_SSO_SIGN_IN_REQUIRED` when a session is missing or expired).

## Usage

```bash
stacktape aws login
```

Without `--profile`, Stacktape selects the profile from `AWS_PROFILE`, the default saved with [`stacktape defaults set`](/cli/defaults-configure), or `default`.

- **Missing profile:** in an interactive terminal, Stacktape asks whether to set the profile up now and lets you choose browser sign-in, IAM Identity Center (SSO), or an access key. Non-interactively, the command fails with `AWS_PROFILE_NOT_FOUND`.
- **Access-key or standalone role profiles:** Stacktape reports that the profile needs no browser sign-in and exits without changing it.
- **Wrong AWS principal:** for a browser sign-in profile (`login_session`), signing in as a different user than the profile is configured for fails with `AWS_LOGIN_OTHER_PRINCIPAL`.

## Flags


## CLI Options: `stacktape aws login`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-browser` | no | `boolean` | No Browser — Print the URL instead of opening a browser. `init` still starts the wizard, and `login`, `aws login` and `aws-profile create` still wait for sign-in. Useful for a forwarded port, another device, or a different browser. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Sign in with your default profile:

```bash
stacktape aws login
```

Sign in with a named profile:

```bash
stacktape aws login --profile my-dev-account
```

Print the sign-in URL instead of opening a local browser (for example, over SSH or to sign in with a different browser profile):

```bash
stacktape aws login --profile my-dev-account --no-browser
```

For a browser sign-in profile (`login_session`), `--no-browser` (or running over SSH outside VS Code) prints a URL to open on any computer and asks you to paste the code AWS shows into your terminal.

## Related commands

- [`aws-profile create`](/cli/aws-profile-create): create a local profile using browser sign-in, IAM Identity Center (SSO), or an access key.
- [`aws-profile list`](/cli/aws-profile-list): list access-key profiles stored in `~/.aws/credentials`.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a local AWS profile.
- [`defaults set`](/cli/defaults-configure): save a default `--profile` for Stacktape commands.
- [`login`](/cli/login): sign in to Stacktape Console.
