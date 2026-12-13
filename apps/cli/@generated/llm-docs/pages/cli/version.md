# version

`stacktape version` prints the installed Stacktape CLI version and exits. It runs locally with no arguments, config file, AWS credentials, or login.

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

### Does `stacktape version` require an API key or login?

No. It runs offline against the installed CLI binary and does not contact Stacktape or AWS.

### How do I check if my Stacktape version is out of date?

Run [`stacktape upgrade`](/cli/upgrade). It checks for a newer release and either updates the CLI or prints the command to run for your installation. Run `stacktape version` again to verify the update.
