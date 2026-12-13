# aws-profile delete

`stacktape aws-profile delete` removes a local AWS profile from `~/.aws/credentials` and `~/.aws/config`. The deleted profile is removed for Stacktape and any other AWS tool on your machine. If no profiles exist, the command exits with an error.

## Usage

```bash
stacktape aws-profile delete
```

The command is interactive and takes no required flags. It merges profile names from `~/.aws/credentials` and `~/.aws/config` and lets you select one to delete.

## Arguments reference


## CLI Options: `stacktape aws-profile delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Delete a profile with debug logging enabled:

```bash
stacktape aws-profile delete --debug
```

## Related commands

- [`aws-profile create`](/cli/aws-profile-create): create a new AWS profile.
- [`aws-profile update`](/cli/aws-profile-update): replace credentials for an existing AWS profile.
- [`aws-profile list`](/cli/aws-profile-list): list profiles stored in `~/.aws/credentials`.
