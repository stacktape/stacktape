# incident resolve

Resolves an incident manually. Use it after deploying and verifying a fix for signals that cannot detect their own recovery, such as production error groups. A recurring signal reopens the incident automatically.

Stateful signals (uptime checks, synthetic tests, alarms) recover on their own, and the incident resolves automatically once every stateful signal recovers. Prefer automatic recovery when available.

You can also resolve an incident in the Console under **Incidents** by opening it and clicking **Resolve**.

## Usage

```bash
stacktape incident resolve <incident-id>
```

Find incident IDs with [`incident list`](/cli/incidents). Resolving an already-resolved incident changes nothing and reports so.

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
