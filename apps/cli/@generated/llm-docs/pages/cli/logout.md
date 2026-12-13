# logout

Removes the credentials stored by [`stacktape login`](/cli/login) on this machine. For a browser sign-in, `logout` also tries to revoke the CLI session on the server. It takes no required flags.

Logging out leaves deployed stacks unchanged. Unless you supply another key (for example, through `STACKTAPE_API_KEY`), stack commands such as `deploy`, `delete`, and `logs` use local AWS credentials and Console commands require a new sign-in. See [Use the CLI without an account](/cli/open-source-cli).

## Usage

```bash
stacktape logout
```

Once Stacktape revokes a CLI session, it stops working everywhere.

- If Stacktape cannot be reached (10-second timeout), the CLI still removes the local session and warns you; the session stays valid until it expires or you revoke it on the Console's [API keys page](/stacktape-console/api-keys).
- If the stored key is a Console-made API key passed via `login --api-key`, the CLI only removes it locally. The key stays valid for any pipeline using it until it expires or you revoke it in the Console.

## When to use

Run `logout` to stop using the Console from this machine, switch accounts or organizations, clear credentials on a shared machine, or replace a stored API key. Check the active account first with [`stacktape whoami`](/cli/info-whoami).

## Command reference


## CLI Options: `stacktape logout`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--api-key` | no | `string` | API Key — Your Stacktape API key. Use this only in your own terminal or CI secret store. Do not paste API keys into chat transcripts, shell history, or logs. For local interactive use, prefer `stacktape login`. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`login`](/cli/login): sign in to the Stacktape Console or store an API key.
- [`whoami`](/cli/info-whoami): check which user and organization the current session belongs to.
