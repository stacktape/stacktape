# aws-profile delete

`stacktape aws-profile delete` removes a local AWS profile from `~/.aws/credentials` and `~/.aws/config`. This removes the profile for Stacktape and any other AWS tool on your machine; it does not affect AWS accounts connected in the Console under **Configuration → AWS accounts**.

## Usage

```bash
stacktape aws-profile delete
```

The command runs interactively, merging profile names from `~/.aws/credentials` and `~/.aws/config` so you can pick one to remove. If no profiles exist, it exits with an error.

## Arguments reference


## CLI Options: `stacktape aws-profile delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Delete a profile with debug logging:

```bash
stacktape aws-profile delete --debug
```

## Related commands

- [`aws-profile create`](/cli/aws-profile-create): create a new local AWS profile.
- [`aws-profile update`](/cli/aws-profile-update): replace credentials for an existing profile.
- [`aws-profile list`](/cli/aws-profile-list): list profiles stored in `~/.aws/credentials`.
