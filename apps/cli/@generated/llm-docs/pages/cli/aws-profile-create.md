# aws-profile create

`stacktape aws-profile create` creates a local AWS profile on your machine without needing the AWS CLI (`aws`) installed. It writes standard AWS config and credentials files (`~/.aws/config` and `~/.aws/credentials`, or `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE`), so saved profiles work with Stacktape, the AWS CLI, and AWS SDKs. Nothing is sent to Stacktape.

With a Stacktape account, you normally connect AWS accounts in **Configuration → AWS accounts** instead of managing local credentials (see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)). Use local profiles when using [Stacktape without an account](/without-an-account/overview) or running commands that need local AWS credentials (such as [`stacktape cost`](/cli/cost)).

## Usage

```bash
stacktape aws-profile create
```

Without flags in an interactive terminal, the command prompts for a **profile name** (leave blank for `default`, which Stacktape uses when `--profile`, `AWS_PROFILE`, and [`defaults set`](/cli/defaults-configure) aren't set) and lets you choose one of three sign-in methods:

1. **Sign in with your browser (`--browser-sign-in`):** opens AWS's sign-in page for a root user or an IAM user, writes `login_session` to `~/.aws/config`, and caches temporary credentials in `~/.aws/login/cache`. Stacktape renews them automatically for up to 12 hours, then asks you to sign in again when the session ends. An IAM user needs `signin:AuthorizeOAuth2Access` and `signin:CreateOAuth2Token` (included in `AdministratorAccess`).
2. **Through my company (IAM Identity Center):** asks for your organization's access portal URL (`--sso-start-url`) and SSO region (`--sso-region`), signs you in through your browser, and lets you pick an AWS account (`--sso-account-id`) and role (`--sso-role-name`). Writes an `sso-session` profile to `~/.aws/config` and caches the token in `~/.aws/sso/cache`. Stacktape signs in again automatically in a terminal when the session expires.
3. **With an access key:** prompts for `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (masked) and saves them to `~/.aws/credentials`.

Pass `--region` to save a default AWS region on the profile (for browser sign-in and SSO profiles). Pass `--no-browser` to print the sign-in URL instead of opening a browser; for browser sign-in, Stacktape asks you to paste the code shown on AWS's page.

Stacktape rejects a profile name that already exists in `~/.aws/credentials` or in `~/.aws/config` (as `[<name>]` or `[profile <name>]`). To replace access keys for an existing access-key profile, run [`aws-profile update`](/cli/aws-profile-update).

## Flags


## CLI Options: `stacktape aws-profile create`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--browser-sign-in` | no | `boolean` | Browser Sign-In — Creates a profile that signs in with your browser on AWS's own sign-in page, as a root user or an IAM user, instead of with an access key. Stacktape gets temporary credentials and renews them by itself for up to 12 hours. An IAM user needs the `signin:AuthorizeOAuth2Access` and `signin:CreateOAuth2Token` permissions, which AdministratorAccess includes. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-browser` | no | `boolean` | No Browser — Print the URL instead of opening a browser. `init` still starts the wizard, and `login`, `aws login` and `aws-profile create` still wait for sign-in. Useful for a forwarded port, another device, or a different browser. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-r, --region` | no | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--sso-account-id` | no | `string` | AWS Account ID — The 12-digit ID of the AWS account the profile signs in to. Without it, you choose from the accounts your sign-in can use; when there is only one, it is used. | - |
| `--sso-region` | no | `string` | SSO Region — The AWS region your organization's IAM Identity Center is in, for example `eu-west-1`. Ask whoever manages your AWS access if you're not sure. | - |
| `--sso-role-name` | no | `string` | Role Name — The IAM Identity Center role (permission set) the profile uses in that account, for example `AdministratorAccess`. Without it, you choose from your roles there; when there is only one, it is used. | - |
| `--sso-start-url` | no | `string` | SSO Start URL — The start URL of your organization's AWS access portal (IAM Identity Center), for example `https://acme.awsapps.com/start`. Giving it creates a profile that signs in through your browser instead of with an access key. | - |


## Examples

Create a profile interactively:

```bash
stacktape aws-profile create
```

Create a browser sign-in profile for a root or IAM user:

```bash
stacktape aws-profile create --browser-sign-in --profile my-dev-account --region eu-west-1
```

Create an IAM Identity Center (SSO) profile without interactive prompts (only browser approval is needed):

```bash
stacktape aws-profile create \
  --profile my-dev-account \
  --sso-start-url https://acme.awsapps.com/start \
  --sso-region eu-west-1 \
  --sso-account-id 123456789012 \
  --sso-role-name AdministratorAccess \
  --region eu-west-1
```

## Related commands

- [`aws login`](/cli/aws-login): sign in or refresh a browser sign-in or IAM Identity Center (SSO) profile.
- [`aws-profile update`](/cli/aws-profile-update): replace access keys for an existing profile.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a profile from your machine.
- [`aws-profile list`](/cli/aws-profile-list): list access-key profiles stored in `~/.aws/credentials`.
- [`login`](/cli/login): sign in to Stacktape Console.
