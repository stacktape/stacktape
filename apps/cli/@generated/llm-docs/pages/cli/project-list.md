# project list

Lists all projects in your active organization with their deployed and undeployed stages, deployment status, and current and previous month costs.

You can also browse projects, stages, and spend in the Console under **Projects**.

## Usage

```bash
stacktape project list
```

No arguments are required. Run [`whoami`](/cli/info-whoami) to see which organization your CLI session targets.

## Output

The `project list` command prints a summary table followed by per-project detail. The summary table includes these columns:

| Column | Description |
|---|---|
| **Project** | The project name. |
| **Stages** | Total stage count with deployed count in parentheses, e.g. `3 (2 deployed)`. |
| **In Progress** | Number of stages with a deployment currently running. |
| **Errored** | Number of stages in an error state. |
| **This Month** | Aggregated cost across all stages for the current month. |
| **Prev Month** | Aggregated cost across all stages for the previous month. |

Projects are sorted by most recent stage activity first, then alphabetically by name. Costs use the currency code returned with stage cost data; when no current-month currency code is present, the command falls back to USD.

## CI and agent usage

In CI pipelines or when consumed by AI coding agents, pass `--agent` to get machine-readable JSONL output instead of the interactive table. The `--output-format` flag provides finer control over formatting.

List projects as JSONL for scripting:

```bash
stacktape project list --agent
```

Use plain text output (no colors or animations):

```bash
stacktape project list --output-format plain
```

## Flags reference


## CLI Options: `stacktape project list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Pipe JSONL output into `jq` for scripting:

```bash
stacktape project list --agent | jq .
```

Show only CLI framework errors:

```bash
stacktape project list --log-level error
```

## Related commands

- [`project create`](/cli/project-create): create a new project in the active organization.
- [`org list`](/cli/org-list): list organizations accessible with your current user.
- [`whoami`](/cli/info-whoami): check which user and organization your CLI session is scoped to.
