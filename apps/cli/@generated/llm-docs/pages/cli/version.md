# version

`stacktape version` prints the installed Stacktape CLI version and exits. It runs offline with no arguments or config file.

## Usage

```bash
stacktape version
```

`stacktape --version` and `stacktape -v` print the same output.

## Flags reference


## CLI Options: `stacktape version`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`upgrade`](/cli/upgrade): upgrade Stacktape to the latest or a specific version.
- [`help`](/cli/help): display help for any Stacktape command.
- [`whoami`](/cli/info-whoami): show your signed-in Stacktape user, organization, and connected AWS accounts.

## FAQ

### How do I check if my Stacktape version is out of date?

Run [`stacktape upgrade`](/cli/upgrade). It checks for a newer release and either updates the CLI or prints the command for your installation.
