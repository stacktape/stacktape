# help

Displays help for Stacktape CLI commands, command groups, and options. Run `stacktape help deploy` for usage and flags or `stacktape help incident` to list the commands in that group. Requires no API key or AWS credentials.

## Usage

List all available commands with their descriptions:

```bash
stacktape help
```

Show detailed options for a specific command:

```bash
stacktape help deploy
```

The short alias `stp` works in place of `stacktape`:

```bash
stp help dev
```

## Help for one command

Passing a command name prints its usage, positional arguments, options (including required flags, short forms, and descriptions), and global options. Passing a command group (such as `query` or `incident`) lists the commands in that group. `stacktape <command> --help` prints the same output.

```bash
stacktape help delete
```

Without arguments, `stacktape help` lists commands by category (Daily, Debug, Data, Costs, Secrets, Account, Coding agents) along with global options (`--help`, `--version`, `--json`, `--debug`, `--quiet`, `--log-level`). It ends with a link to the CLI documentation.

## Options reference


## CLI Options: `stacktape help`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--command (positional 1)` | no | `string` | Command — This argument has different meanings depending on the command: • With `stacktape help`, it specifies a command to show detailed help for. • With `stacktape container shell`, it specifies a command to run inside the container to start the interactive session. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Get help for the [dev](/cli/dev) command to see all development mode flags:

```bash
stacktape help dev
```

Check required and optional flags for [logs](/cli/logs):

```bash
stacktape help logs
```

View all commands at a glance:

```bash
stacktape help
```

## Related commands

- [`version`](/cli/version): print the installed Stacktape version.
- [`init`](/cli/init): analyze your project or start from a template with an interactive wizard.
- [`defaults set`](/cli/defaults-configure): save default values for flags like `region` and `stage`.
