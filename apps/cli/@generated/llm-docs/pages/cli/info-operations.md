# stack history

Lists recent Stacktape operations with command, project, stage, region, status (`IN_PROGRESS`, `SUCCESS`, `FAILED`, `UNKNOWN`), timestamp, and up to 5 lines of error details for failed runs.

You can also view deployment history in the Console under **Activity** (organization-wide) or on a stage's **Activity** tab.

## Usage

```bash
stacktape stack history
```

Returns the 25 most recent operations across your organization by default.

## Filtering results

Filter by project, stage, or current user:

```bash
stacktape stack history --project my-api
stacktape stack history --stage production
stacktape stack history --project my-api --stage production
stacktape stack history --current-user-only
```

## Controlling output size

Change the default 25-operation limit with `--limit`:

```bash
stacktape stack history --limit 50
```

## Machine-readable output

Pass `--agent` or `--json` for NDJSON output in scripts or coding agents:

```bash
stacktape stack history --agent
```

## Flags reference


## CLI Options: `stacktape stack history`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--current-user-only` | no | `boolean` | Current User Only — If `true`, only returns records created by the user that owns the active API key. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--limit` | no | `number` | Limit — Maximum number of items to return. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Related commands

- [`stack list`](/cli/info-stacks): list all deployed stacks in an AWS region with their status and available spend data.
- [`status`](/cli/info-stack): show outputs and resources for one deployed stack.
- [`whoami`](/cli/info-whoami): check your signed-in user, organization, connected AWS accounts, and projects.
