# aws-profile list

`stacktape aws-profile list` prints a table of local AWS profiles in `~/.aws/credentials` that define both `aws_access_key_id` and `aws_secret_access_key`. Profiles defined only in `~/.aws/config` (such as SSO or role-only profiles) and Console-connected AWS accounts (**Configuration → AWS accounts**) are not listed.

## Usage

```bash
stacktape aws-profile list
```

Prints **Profile**, **AWS_ACCESS_KEY_ID**, and **AWS_SECRET_ACCESS_KEY**. By default, the first 36 characters of each secret key are masked (leaving only the last 4 characters visible in both terminal and `--agent` output). Pass `--show-secrets` to print full secret keys.

If no access-key profiles exist in `~/.aws/credentials`, the command prints a warning and suggests [`aws-profile create`](/cli/aws-profile-create).

## Options reference


## CLI Options: `stacktape aws-profile list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--show-secrets` | no | `boolean` | Show Secrets — If `true`, the command includes secret values in its output: database passwords, connection strings with credentials and other stack parameters Stacktape stores as sensitive, and the value a `secret get` reads. Without it, each of them is `<<OMITTED>>` in the terminal, in JSON output and in the stack-info file. Use it only where the output stays private, never in shared CI logs. | - |


## Examples

List profiles with errors-only logging:

```bash
stacktape aws-profile list --log-level error
```

## Related commands

- [`aws-profile create`](/cli/aws-profile-create): create a new local AWS profile.
- [`aws-profile update`](/cli/aws-profile-update): replace credentials for an existing profile.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a local profile.
