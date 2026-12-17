# aws-profile update

`stacktape aws-profile update` replaces the IAM access keys for an existing local AWS profile in `~/.aws/credentials`. It updates local profiles only and does not affect AWS accounts connected in **Configuration → AWS accounts**.

## Usage

```bash
stacktape aws-profile update
```

The command runs interactively, listing profiles from `~/.aws/credentials` and `~/.aws/config`, and prompts for:

1. **Choose a profile:** the profile to update.
2. **AWS_ACCESS_KEY_ID:** the new IAM access key ID.
3. **AWS_SECRET_ACCESS_KEY:** the new secret access key (masked).

Stacktape saves the keys to `~/.aws/credentials` and prints `Updated credentials for AWS profile <profile>.` If no profiles exist on your machine, the command exits with an error; run [`aws-profile create`](/cli/aws-profile-create) first.

## Examples

Update a profile with debug logging:

```bash
stacktape aws-profile update --debug
```

## Flags reference


## CLI Options: `stacktape aws-profile update`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`aws-profile create`](/cli/aws-profile-create): create a new local AWS profile.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a local profile.
- [`aws-profile list`](/cli/aws-profile-list): list profiles stored in `~/.aws/credentials`.
