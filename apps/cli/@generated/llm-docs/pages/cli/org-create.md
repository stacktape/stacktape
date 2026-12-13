# org create

Creates a new organization in your Stacktape Console account and returns an API key scoped to it. Organizations separate projects, connected AWS accounts, and team access. Requires a Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

## Usage

```bash
stacktape org create
```

In a terminal, Stacktape prompts for the organization name if you omit it. Pass the name as a positional argument (`org create <organization-name>`) or via `--organization-name` to skip the prompt.

```bash
stacktape org create my-team
```

Pass the organization name with `--agent` because the CLI cannot prompt for it. Use `--json` for NDJSON output.

```bash
stacktape org create my-team --agent
```

### What the command returns

- **Organization name:** the name you provided.
- **Organization ID:** the unique identifier assigned by Stacktape.
- **Organization API key:** a new API key scoped to the created organization. Treat it as sensitive credential material (keep it out of chat transcripts and logs), and use it with [`stacktape login`](/cli/login) to switch to the new organization.

## Flags reference


## CLI Options: `stacktape org create`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--organization-name (positional 1)` | no | `string` | Organization Name — The name of the Stacktape organization. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Increase log verbosity for troubleshooting:

```bash
stacktape org create production-team --debug
```

## Related commands

- [`org list`](/cli/org-list): list all organizations accessible with your current user.
- [`org delete`](/cli/org-delete): delete the organization of your current API key.
- [`login`](/cli/login): sign in or switch to another organization's API key.
