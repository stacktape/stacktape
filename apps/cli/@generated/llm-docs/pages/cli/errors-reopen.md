# error reopen

Sets a `RESOLVED` or `IGNORED` runtime issue back to `OPEN` in the Stacktape Console. Use it to restore an ignored issue (ignored issues never reopen automatically) or to reopen a resolved issue early without waiting for the error to recur.

## Usage

Requires the issue ID (positional argument or `--issue-id`) and a Stacktape Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

```bash
stacktape error reopen clx9r4w1m000008l8d3g7k2p5
```

On success, prints `Issue <issueId> reopened.`

## Examples

Reopen an issue by its ID:

```bash
stacktape error reopen clx9r4w1m000008l8d3g7k2p5
```

Reopen in agent mode for programmatic consumption:

```bash
stacktape error reopen clx9r4w1m000008l8d3g7k2p5 --agent
```

## Arguments reference


## CLI Options: `stacktape error reopen`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--issue-id (positional 1)` | yes | `string` | Issue ID — The ID of the issue to act on. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`error list`](/cli/errors-list): list detected runtime issues with their message, type, function name, project, stage, count, and status.
- [`error resolve`](/cli/errors-resolve): mark an issue as resolved (reopens automatically if the error recurs).
- [`error ignore`](/cli/errors-ignore): mark an issue as ignored so new occurrences do not reopen it.
