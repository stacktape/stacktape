# error ignore

Marks a tracked runtime issue as `IGNORED`. Ignored issues do not reopen on new occurrences and do not trigger alerts; reopen one later with [`error reopen`](/cli/errors-reopen).

You can also ignore an issue in the Console under **Observability → Error tracking** by opening it and clicking **Ignore**.

## Usage

```bash
stacktape error ignore <issue-id>
```

Run [`error list`](/cli/errors-list) to find issue IDs.

## Flags Reference


## CLI Options: `stacktape error ignore`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--issue-id (positional 1)` | yes | `string` | Issue ID — The ID of the issue to act on. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Ignore a specific issue by its ID:

```bash
stacktape error ignore clx9r4w1m000008l8d3g7k2p5
```

Use agent mode for scripted or CI workflows where you need structured JSON output:

```bash
stacktape error ignore clx9r4w1m000008l8d3g7k2p5 --agent
```

## When to Ignore vs Resolve

Use `error ignore` for recurring errors you have reviewed and decided not to fix. Ignored issues stay silent until you reopen them with [`error reopen`](/cli/errors-reopen).

Use [`error resolve`](/cli/errors-resolve) after shipping a fix. Resolved issues reopen automatically if the same error happens again.

## Related Commands

- [`error list`](/cli/errors-list): list detected runtime issues, filtered by status, project, or stage.
- [`error resolve`](/cli/errors-resolve): mark an issue as resolved (reopens automatically on recurrence).
- [`error reopen`](/cli/errors-reopen): set a resolved or ignored issue back to `OPEN`.
