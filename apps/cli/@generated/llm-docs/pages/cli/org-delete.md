# org delete

Deletes the organization that your current CLI session or API key belongs to. Deletion cannot be undone and immediately revokes all API keys in that organization, including the one you used. Any unpaid Flexible plan month is still billed on the 7th of the following month.

You can also delete an organization in the Console from the organization menu → **Organization settings** → **Delete organization**.

Because a CLI session acts in one organization, `org delete` deletes only that organization. To delete a different organization you own, run [`login`](/cli/login) for that organization first.

## Usage

Run `org delete` without flags for the interactive flow, or pass the organization ID, `--agent` and `--yes` for non-interactive use in CI and agent workflows.

```bash
stacktape org delete
```

In interactive mode, the command names the organization and asks you to confirm. In agent mode, pass the ID of your API key's organization (`org delete <organization-id>`) and `--yes`. Any other ID is refused, and without `--yes` the command fails with `CONFIRMATION_REQUIRED` and deletes nothing.

```bash
stacktape org delete "org_abc123" --agent --yes
```

## Prerequisites

Before you can delete an organization:

1. Remove all other non-service users.
2. Disconnect all active AWS accounts from the organization.
3. You must be the organization OWNER.
4. You must be a member of at least one other organization.

If any of these conditions are not met, the command fails without deleting anything.

## Flags reference


## CLI Options: `stacktape org delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--organization-id (positional 1)` | no | `string` | Organization ID — The ID of the Stacktape organization. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Check which organization your API key belongs to, then delete it. In a terminal, the command asks for confirmation.

```bash
stacktape org list
```

```bash
stacktape org delete
```

Non-interactive deletion in CI or agent workflows:

```bash
stacktape org delete "org_abc123" --agent --yes
```

## Related commands

- [`org create`](/cli/org-create): create a new organization.
- [`org list`](/cli/org-list): list all organizations accessible to your user.
- [`login`](/cli/login): switch to an API key of another organization.
- [`whoami`](/cli/info-whoami): check your active user, organization, and access.
