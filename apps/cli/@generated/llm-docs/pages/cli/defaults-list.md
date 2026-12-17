# defaults list

`stacktape defaults list` prints the CLI defaults saved for your local user across projects.

## Usage

```bash
stacktape defaults list
```

Takes no arguments. A fresh install may show built-in defaults; if no settings are saved, the CLI suggests running [`defaults set`](/cli/defaults-configure).

## Command reference


## CLI Options: `stacktape defaults list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## What gets displayed

Prints each saved setting as `key: value`:

- `region`: default AWS region
- `stage`: default stage name
- `projectName`: default project name
- `awsAccount`: default Console-connected AWS account
- `profile`: default local AWS credentials profile
- `executablePython`, `executableJavascript`: default Python and Node.js executables
- `apiKey`: printed as `[REDACTED]` when set

## Related commands

- [`defaults set`](/cli/defaults-configure): set or update defaults across projects.
- [`whoami`](/cli/info-whoami): show the current user, organization, and connected AWS accounts.
- [`login`](/cli/login): sign in to Stacktape Console.
