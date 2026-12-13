# aws-profile create

`stacktape aws-profile create` adds an AWS profile to `~/.aws/credentials` on your local machine. Profiles created here work with Stacktape, the AWS CLI, and AWS SDKs.

## Usage

```bash
stacktape aws-profile create
```

The command is interactive and takes no required flags. It prompts for:

1. **Profile name:** leave blank for `default` (the fallback when you haven't selected another profile with `--profile`, `AWS_PROFILE` or [`defaults set`](/cli/defaults-configure)).
2. **AWS_ACCESS_KEY_ID:** the access key ID from your IAM user's security credentials.
3. **AWS_SECRET_ACCESS_KEY:** the secret access key (input is masked).

Stacktape rejects a name that already has a section like `[staging]` in `~/.aws/credentials` or `~/.aws/config`. A `[profile staging]` section in `~/.aws/config` alone doesn't block creation. To replace existing keys, use [`aws-profile update`](/cli/aws-profile-update).

## Flags


## CLI Options: `stacktape aws-profile create`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Create the `default` profile (press Enter at the profile name prompt):

```bash
stacktape aws-profile create
```

Create a named profile (such as `staging` or `production`) to pass with `--profile staging` on commands like [`deploy`](/cli/deploy):

```bash
stacktape aws-profile create
```

Reduce log output to errors only:

```bash
stacktape aws-profile create --log-level error
```

## Where credentials are stored

Keys are written to `~/.aws/credentials` (the standard AWS shared credentials file). For Console-managed AWS access instead of local IAM keys, see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).

## Related commands

- [`aws-profile update`](/cli/aws-profile-update): replace credentials for an existing profile.
- [`aws-profile delete`](/cli/aws-profile-delete): remove a profile from your machine.
- [`aws-profile list`](/cli/aws-profile-list): list profiles stored in `~/.aws/credentials`.
- [`login`](/cli/login): sign in to Stacktape Console (separate from AWS credentials).
