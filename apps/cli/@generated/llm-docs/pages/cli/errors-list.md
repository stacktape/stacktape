# error list

Lists runtime errors detected across your deployed functions and containers in the Stacktape Console. Requires a Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

## Usage

List up to 25 recent issues (the default limit):

```bash
stacktape error list
```

List open issues for a specific project and stage:

```bash
stacktape error list --project my-app --stage production --status OPEN
```

## Flags reference


## CLI Options: `stacktape error list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--status` | no | `string` | Issue Status Filter — Filter tracked errors by status (OPEN, RESOLVED, IGNORED). | `OPEN`, `RESOLVED`, `IGNORED` |
| `--limit` | no | `number` | Limit — Maximum number of items to return. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Examples

Return up to 100 issues:

```bash
stacktape error list --limit 100
```

List only ignored issues:

```bash
stacktape error list --status IGNORED
```

For scripts, pass `--agent` and read the issues array from `data.result` in the final NDJSON `result` record.

```bash
stacktape error list --agent --project my-app --stage production
```

## Output

In interactive mode, prints a table with these columns:

| Column    | Description                                                        |
| --------- | ------------------------------------------------------------------ |
| ID        | Unique issue identifier (used with other error commands)           |
| Status    | `OPEN`, `RESOLVED`, or `IGNORED`                                   |
| Error     | Error message, truncated after 60 characters                       |
| Type      | Error type or class name                                           |
| Function  | Function or container name that produced the error                 |
| Project   | Project name                                                       |
| Stage     | Stage name                                                         |
| Count     | Total occurrence count                                             |
| Last seen | Timestamp of the most recent occurrence                            |

## Related commands

- [`error resolve`](/cli/errors-resolve): mark an issue as resolved (reopens automatically if the same error recurs).
- [`error ignore`](/cli/errors-ignore): mark an issue as ignored so new occurrences do not reopen it or send alerts.
- [`error reopen`](/cli/errors-reopen): set a resolved or ignored issue back to `OPEN`.
- [`logs`](/cli/logs): fetch CloudWatch logs from a deployed resource.
