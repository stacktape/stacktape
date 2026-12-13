# error resolve

Marks a tracked runtime issue as `RESOLVED` in the Stacktape Console. If the same error occurs again in your deployed functions or containers, Stacktape reopens the issue automatically. To silence new occurrences until you manually reopen the issue, use [`error ignore`](/cli/errors-ignore) instead.

## Usage

```bash
stacktape error resolve clx9r4w1m000008l8d3g7k2p5
```

Requires the issue ID (find it with [`error list`](/cli/errors-list)) and a Stacktape Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

## Flags reference


## CLI Options: `stacktape error resolve`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--issue-id (positional 1)` | yes | `string` | Issue ID — The ID of the issue to act on. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Resolve an issue in agent mode for use in scripts or AI coding assistants:

```bash
stacktape error resolve clx9r4w1m000008l8d3g7k2p5 --agent
```

## Related commands

- [`error list`](/cli/errors-list): list detected runtime issues with their status and occurrence count.
- [`error ignore`](/cli/errors-ignore): mark an issue as ignored so new occurrences do not reopen it or send alerts.
- [`error reopen`](/cli/errors-reopen): set a resolved or ignored issue back to `OPEN`.
