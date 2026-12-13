# incident resolve

Resolves an incident manually in the Stacktape Console. Use it after deploying and verifying a fix for signals that cannot observe their own recovery, such as production error groups: seeing no new error does not prove the defect is gone, so Stacktape leaves that judgment to you. A recurring signal reopens the incident automatically.

Stateful signals (uptime checks, synthetic tests, alarms) resolve on their own once their recovery criteria are met, and the incident resolves automatically when all of its stateful signals recover. Prefer automatic recovery; use manual resolution only when a signal cannot recover by itself.

## Usage

```bash
stacktape incident resolve <incident-id>
```

Requires the incident ID (find it with [`incident list`](/cli/incidents)) and a Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`). Resolving an incident that is already resolved changes nothing and reports so.

## Flags reference

The only required argument is the incident ID.


## CLI Options: `stacktape incident resolve`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--incident-id (positional 1)` | yes | `string` | Incident ID — The ID of the incident to act on. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Resolve an incident after a verified fix, then watch for an immediate recurrence:

```bash
stacktape incident resolve inc_abc123def456
stacktape incident watch inc_abc123def456
```

## Related commands

- [`incident list`](/cli/incidents): list incidents and find their IDs.
- [`incident show`](/cli/incidents-show): print the incident's handoff bundle.
- [`incident watch`](/cli/incidents-watch): wait until the incident stays resolved.
- [`incident ack`](/cli/incidents-ack): record that someone is working on the incident.
