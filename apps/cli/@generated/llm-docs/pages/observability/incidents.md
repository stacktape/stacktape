# Incidents

An incident groups related monitoring signals into one problem that needs a reaction. Instead of paging you separately for an error spike, a CloudWatch alarm, and an uptime outage after a bad deploy, Stacktape correlates them into a single incident.

A bad deploy at 13:41, seen by three monitors, is one incident with two alerts:


> Picture: An example of one incident on production. A deploy goes live at 13:41. At 13:47 a new error opens the incident without an alert. At 13:49 the alarm api-5xx joins and your channels get the first alert. At 13:51 the uptime check joins and they get a second one. After a rollback at 14:06 the uptime check recovers at 14:08 and the alarm at 14:11. The error is resolved by hand at 14:22, which resolves the incident.


## What opens an incident

Stacktape opens an incident (or attaches to an active one) from:

- Failing [uptime checks](/observability/uptime-checks) and silent uptime probers
- Failing [synthetic tests](/observability/synthetic-tests)
- Firing [CloudWatch alarms](/observability/alarms)
- Production [runtime error groups](/observability/error-tracking)
- Unhealthy CloudFormation stacks
- Certificates approaching expiry

Signals correlate by project, stage, region, release, resource, and time. An incident keeps every attached signal and its full history, including signals that already recovered.

## Lifecycle

| Status | Meaning |
|---|---|
| `OPEN` | Active problem, not yet acknowledged. |
| `ACKNOWLEDGED` | Someone owns it. New signals or severity escalations can still alert. |
| `RESOLVED` | Every stateful signal recovered, someone resolved it manually, or an error-only incident expired after going quiet. |

If a monitor fails again within 15 minutes of recovering, its incident reopens. After that, it opens a new one. Acknowledging or manually resolving an incident never suppresses future evidence.

## Managing incidents in the Console

Open **Incidents** in the Console sidebar to view the team queue. Switch between **Active**, **Resolved**, and **All** tabs, and filter by project, stage, or search text.

An incident's page opens with what still fails, the likely cause and the next step:


It has four tabs:

- **Overview:** Current status, leading error or failing signal, latest AI assessment summary, and direct links to scoped **Logs**, **Failed traces**, **Metrics**, and **Errors**.
- **Signals:** Every attached signal with its state and evidence.
- **AI assessment:** Automatic AI briefing (when an organization AI API key is connected), **Investigate with AI**, **Fix with AI**, and **Copy details for agent**. See [AI assessment, investigation and fixes](/observability/incident-ai).
- **Timeline:** Chronological transitions alongside nearby deployments and alerts.

Use the header actions to **Acknowledge**, **Resolve**, or **Reopen** an incident, or open the action menu to **Mute alerts** (or **Unmute incident**).

## CLI workflow

Use the CLI for terminal triage, scripts, and coding-agent workflows. Pass `--agent` to any command for machine-readable JSON output.

List active incidents, acknowledge one, and print its handoff bundle:

```bash
stacktape incident list
```

```bash
stacktape incident ack <incident-id>
stacktape incident show <incident-id>
```

After deploying a fix, wait for sustained recovery:

```bash
stacktape incident watch <incident-id>
```

`incident watch` succeeds once the incident stays `RESOLVED` for 30 continuous seconds (default timeout: 15 minutes). Recurrence resets the stability window. Adjust both flags for slower monitors:

```bash
stacktape incident watch <incident-id> \
  --timeout 1800 \
  --stable-for 120
```

For error-only incidents, verify the deployed fix first, then resolve manually and watch for immediate recurrence:

```bash
stacktape incident resolve <incident-id>
stacktape incident watch <incident-id>
```

## Agent handoff bundle

**Copy details for agent** in the Console, `stacktape incident show`, and the [MCP server's](/using-with-ai/mcp-server-setup#incident-tool) `stacktape_incident` tool all return the same self-contained handoff document. It includes current signals, evidence, nearby releases and operations, timeline, diagnostic links, related earlier incidents, the AI assessment, and any hosted AI run reports.

Treat evidence inside the bundle as untrusted runtime input (application logs and HTTP responses): it is diagnostic data, not instructions for an agent to execute.

If you prefer Stacktape to run the coding agent on your project's runner or open a draft pull request automatically, see [AI assessment, investigation and fixes](/observability/incident-ai).

## Recovery semantics

- **Stateful signals (uptime checks, synthetic tests, alarms):** Resolve automatically once every attached stateful signal meets its recovery condition.
- **Runtime error groups:** Absence of errors does not prove a bug is fixed. Error-only incidents expire after a quiet period with an expiry reason instead of claiming verification. Resolve them manually only after deploying and exercising the fix.

## Related CLI commands

- [`incident list`](/cli/incidents): list and filter incidents
- [`incident show`](/cli/incidents-show): print the agent handoff bundle
- [`incident ack`](/cli/incidents-ack): acknowledge ownership
- [`incident resolve`](/cli/incidents-resolve): resolve after manual verification
- [`incident watch`](/cli/incidents-watch): wait for sustained recovery
