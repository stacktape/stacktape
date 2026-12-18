# aws-profile create

`stacktape aws-profile create` adds an IAM access-key profile to `~/.aws/credentials` on your machine. Profiles saved here work with Stacktape, the AWS CLI, and AWS SDKs.

With a Stacktape account, you normally connect AWS accounts in **Configuration → AWS accounts** instead of managing local IAM keys (see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)). Use local profiles when running commands that require local AWS credentials (such as [`stacktape cost`](/cli/cost)) or when using [Stacktape without an account](/without-an-account/overview).

## Usage

```bash
stacktape aws-profile create
```

The command runs interactively and prompts for:

1. **Profile name:** leave blank for `default` (used when `--profile`, `AWS_PROFILE`, and [`defaults set`](/cli/defaults-configure) aren't set).
2. **AWS_ACCESS_KEY_ID:** your IAM user's access key ID.
3. **AWS_SECRET_ACCESS_KEY:** your IAM user's secret access key (masked).

Stacktape rejects a name that already has a `[<name>]` section in `~/.aws/credentials` or `~/.aws/config` (a `[profile <name>]` section in `~/.aws/config` alone does not block creation). To replace keys for an existing profile, run [`aws-profile update`](/cli/aws-profile-update).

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

Create a profile with errors-only logging:

```bash
stacktape aws-profile create --log-level error
```

## Related commands

- [`aws-profile update`](/cli/aws-profile-update): replace credentials for an existing profile.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a profile from your machine.
- [`aws-profile list`](/cli/aws-profile-list): list profiles stored in `~/.aws/credentials`.
- [`login`](/cli/login): sign in to Stacktape Console.
