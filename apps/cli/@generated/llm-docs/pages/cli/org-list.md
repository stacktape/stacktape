# org list

Lists every organization accessible to your user, along with your role, connected AWS account count, and which organization is active for your current CLI session.

You can also view and switch organizations from the organization menu in the Console header.

## Usage

```bash
stacktape org list
```

No flags are required. In a terminal, prints a table (or `"No organizations found for this user."` if empty):

| Column | Description |
|--------|-------------|
| Organization | Organization name |
| Role | Your role (`Owner`, `Admin`, `Developer`, `Viewer`, or the raw role string if unrecognized) |
| Connected AWS | Number of AWS accounts connected to the organization |
| Current | Whether this organization is active for your CLI session |
| ID | Organization unique identifier |

## Output formats

In non-TTY contexts output format is auto-detected. Pass `--json` or `--agent` for NDJSON output:

```bash
stacktape org list --json
stacktape org list --agent
```

## Flags reference


## CLI Options: `stacktape org list`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

List organizations with debug logging:

```bash
stacktape org list --debug
```

## Related commands

- [`org create`](/cli/org-create): create a new organization.
- [`org delete`](/cli/org-delete): delete the organization of your API key (requires the Owner role, no other non-service users, and no active connected AWS accounts).
- [`whoami`](/cli/info-whoami): check your current user, organization, and connected AWS accounts.
- [`login`](/cli/login): sign in to the Console or switch organizations.
