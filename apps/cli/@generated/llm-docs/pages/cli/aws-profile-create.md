# aws-profile create

The `aws-profile create` command creates a new AWS profile on your local machine. It prompts you for a profile name, AWS Access Key ID, and AWS Secret Access Key, then stores them in the default AWS credentials location in your home directory. Other AWS tools — including the AWS CLI — can use these profiles.

## Usage

```bash
stacktape aws-profile create
```

The command is fully interactive. It walks you through three prompts:

1. **Profile name** — an arbitrary name for the profile. Leave blank to use `default`. A profile named `default` is used automatically when no `--profile` flag is passed to other Stacktape commands.
2. **AWS Access Key ID** — the access key from your IAM user's security credentials.
3. **AWS Secret Access Key** — the corresponding secret key (input is masked).

If a profile with the chosen name already exists in your credentials or config file, the command fails with an error. Use [`aws-profile update`](/cli/aws-profile-update) to change credentials for an existing profile. All prompts are handled interactively — there are no required flags.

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

Create a profile named `default` (used automatically when no profile is specified):

```bash
stacktape aws-profile create
```

When prompted for a profile name, press Enter without typing anything. The profile is saved as `default`.

Create a named profile for a specific AWS account or purpose:

```bash
stacktape aws-profile create
```

When prompted, enter a name like `staging` or `production`. You can then pass `--profile staging` to commands like [`deploy`](/cli/deploy) to use that profile's credentials.

Reduce log output to errors only:

```bash
stacktape aws-profile create --log-level error
```

## Where credentials are stored

Credentials are stored in the default AWS credentials location in your home directory. This is the same location used by the AWS CLI and AWS SDKs, so profiles created with Stacktape work with any AWS tooling on the same machine.


> **Info:** For Console-managed AWS access, see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).


## Related commands

- [`aws-profile update`](/cli/aws-profile-update) — update credentials for an existing profile.
- [`aws-profile delete`](/cli/aws-profile-delete) — remove a profile from your system.
- [`aws-profile list`](/cli/aws-profile-list) — list all configured AWS profiles.
- [`login`](/cli/login) — configure your Stacktape API key (separate from AWS credentials).
