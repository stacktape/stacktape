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
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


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
