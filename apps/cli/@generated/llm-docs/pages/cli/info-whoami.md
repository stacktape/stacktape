# whoami

Displays the signed-in Stacktape Console user, organization, connected AWS accounts, and accessible projects for your current CLI session or API key.

## Usage

```bash
stacktape whoami
```

Requires a Stacktape Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

The output includes:

- **User:** your name, email, and user ID.
- **Organization:** the active organization and your role (`Owner`, `Admin`, `Developer`, or `Viewer`).
- **Connected AWS accounts:** each account's name, AWS account ID, and connection state.
- **Accessible projects:** the projects you can access in the active organization.
- **Permissions:** project-scoped API key metadata (`isProjectScoped` and `permissions`) when present.

## Examples

Verify your identity and check which organization you're operating in.

```bash
stacktape whoami
```

Get machine-readable JSON output (one JSON object per line) for scripting or CI pipelines.

```bash
stacktape whoami --json
```

Enable debug-level logging to troubleshoot API key issues.

```bash
stacktape whoami --debug
```

## Flags


## CLI Options: `stacktape whoami`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`login`](/cli/login): sign in to the Stacktape Console or store an API key.
- [`org list`](/cli/org-list): list all organizations your user can access.
- [`project list`](/cli/project-list): list projects and deployed stages in the active organization.
