# whoami

Displays the signed-in user, active organization, connected AWS accounts, and accessible projects for your current CLI session or `STACKTAPE_API_KEY`.

## Usage

```bash
stacktape whoami
```

The output includes:

- **User:** your name, email, and user ID.
- **Organization:** active organization and your role (`Owner`, `Admin`, `Developer`, or `Viewer`).
- **Connected AWS accounts:** account name, AWS account ID, and connection state.
- **Accessible projects:** projects you can access in the active organization.
- **Permissions:** project-scoped API key metadata (`isProjectScoped` and `permissions`) when present.

## Examples

Get machine-readable JSONL output for scripts or CI:

```bash
stacktape whoami --json
```

Enable debug logging to troubleshoot API key issues:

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
