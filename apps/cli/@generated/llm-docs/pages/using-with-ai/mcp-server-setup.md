# MCP Server Setup


> **Warning:** The Stacktape MCP server is in preview. Some operations may not work end-to-end in all environments, and behavior may change between releases.


The Stacktape MCP server gives AI coding assistants typed JSON tools for Stacktape documentation, project inspection, CLI commands, incidents, dev mode, and Console sign-in.

## Quick start

```bash
stacktape mcp add
```

[`mcp add`](/cli/mcp-add) finds the coding agents on your machine and asks which ones to connect, with the installed ones preselected. For each agent you pick, it adds the Stacktape MCP server for your user, then starts the server once to check that it works. Start a new session (or reload the window) in your agent and ask: “Use Stacktape to show what this project deploys.”

A working integration exposes `stacktape_incident`, `stacktape_docs`, `stacktape_project`, `stacktape_cli`, `stacktape_dev`, and `stacktape_sign_in`. For an incident, the assistant starts with `stacktape_incident` and reads logs, metrics and other diagnostics through `stacktape_cli` directly. Mutating commands are planned with `action: "plan"` and run only after you approve them.

To undo the setup, run [`stacktape mcp remove`](/cli/mcp-remove).

## When to use

Use the MCP server if your coding assistant supports the [Model Context Protocol](https://modelcontextprotocol.io). It can call Stacktape tools directly for these tasks.

- **Deploying or deleting stacks:** the assistant plans the command, validates arguments against CLI metadata, and runs it behind safety gates.
- **Debugging:** query [logs](/cli/logs), [metrics](/cli/metrics), [alarms](/cli/alarms), [SQL databases](/cli/query-sql), or [DynamoDB items](/cli/query-dynamodb) as structured JSON instead of parsing terminal output.
- **Configuration help:** the assistant searches Stacktape's bundled documentation index for resource types, config syntax, and deployment patterns offline.
- **Dev mode:** start, monitor, rebuild, query, reset, and stop [dev mode](/local-development/dev-mode-overview) sessions from within your conversation.

## When NOT to use

Skip the MCP server if your AI client does not support the Model Context Protocol. Use the [Stacktape CLI](/cli/deploy) directly or the [Stacktape Console](/stacktape-console/console-overview) instead. For long-running deployments, run the CLI in your own terminal when you want live streaming output: `stacktape_cli` sends progress notifications and returns a consolidated response that may be truncated. If the command exceeds `timeoutMs` (10 minutes by default), the server terminates the subprocess and returns `TIMEOUT`.

## Supported agents

`mcp add` sets up these agents. Every agent starts `stacktape mcp` itself, as a local process on your machine.

| Agent | How `mcp add` adds the server |
|-------|-------------------------------|
| Claude Code | `claude mcp add --scope user` |
| Codex (CLI, IDE extension and app) | `codex mcp add`; edits `~/.codex/config.toml` when the `codex` command is missing |
| Cursor | Edits `~/.cursor/mcp.json` |
| VS Code (GitHub Copilot) | Edits the user `mcp.json` of your default profile |
| GitHub Copilot CLI | Edits `~/.copilot/mcp-config.json` |
| Windsurf (Devin Desktop) | Edits the existing `mcp_config.json`, or creates `~/.codeium/windsurf/mcp_config.json` |
| OpenCode | Edits `~/.config/opencode/opencode.jsonc` or `opencode.json` |

An agent counts as installed when its command is on your PATH, or its app or settings folder exists (GitHub Copilot CLI checks only for the `copilot` command on PATH, since VS Code also creates `~/.copilot`). In a named VS Code profile, add the server from that profile with **MCP: Open User Configuration** (see [Manual setup](#manual-setup)). Any other MCP client that can start a local stdio server works too; see [Other MCP clients](#other-mcp-clients).


> **Info:** The server speaks the current MCP revision (`2026-07-28`) and the earlier 2025 revisions (`2025-11-25`, `2025-06-18`, `2025-03-26`), so it works with agents that have not moved to the new protocol yet. The confirmation form for destructive commands works in both: on older revisions it arrives as a standard elicitation request.


## What `mcp add` changes

- **User level only.** Entries go into your own agent configuration, never into the project, so nothing reaches your repository or your teammates. Claude Code and Codex are changed through their own `mcp add` commands; Claude Code's `~/.claude.json` is never edited directly.
- **Edits in place.** In JSON and JSONC files, `mcp add` changes only the `stacktape` entry. Your comments, other servers and formatting stay as they are, and the previous file is kept next to it as `<file>.bak.<timestamp>`. A file it cannot parse is left untouched and reported.
- **The command it writes.** If `stacktape` on your PATH points to the install script's binary (`~/.stacktape/bin/stacktape`, or `stacktape.exe` on Windows), the entry uses its full path. GUI agents often start without your shell's PATH. For any other `stacktape` on PATH, the entry runs `stacktape mcp` so upgrades keep working. If `stacktape` is missing from PATH, the entry uses the running binary's full path. Run `mcp add` again if that binary moves. When running from source without a binary on PATH, `mcp add` writes `stacktape mcp` and warns that agents cannot find it yet.
- **A check at the end.** `mcp add` starts the configured command, completes an MCP handshake and lists the tools. It reports a failure with the server's own error output.

Running `mcp add` again is safe: entries that already match are reported as already set up and left untouched. If a project contains its own Stacktape entry (for example a committed `.mcp.json` from an older Stacktape), that agent uses the project entry inside that project, and `mcp add` tells you where it is.

### Non-interactive setup

```bash
# Name the agents and skip the question
stacktape mcp add --coding-agents claude-code,cursor

# Set up every installed agent (CI images, dotfiles, scripts)
stacktape mcp add --yes
```

With `--yes` or `--agent`, `mcp add` sets up every installed agent. When it finds none, it changes nothing and exits with an error that shows how to name the agents.

## Manual setup

To configure an agent by hand, point it at the `stacktape` command with the single argument `mcp`. Optionally set `STACKTAPE_MCP_CLIENT_NAME` to the agent's name, as `mcp add` does; Stacktape uses it to label operations started from that agent.


### Tab: Claude Code


```bash
claude mcp add --scope user stacktape -- stacktape mcp
```

Use `--scope project` instead to write a `.mcp.json` that your team commits and shares.


### Tab: Codex


```bash
codex mcp add stacktape -- stacktape mcp
```

This writes the entry to `~/.codex/config.toml`, which the Codex CLI, IDE extension and app share:

```toml
[mcp_servers.stacktape]
command = "stacktape"
args = ["mcp"]
```


### Tab: Cursor


[Add to Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=stacktape&config=eyJjb21tYW5kIjoic3RhY2t0YXBlIiwiYXJncyI6WyJtY3AiXX0=), or add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "stacktape": {
      "type": "stdio",
      "command": "stacktape",
      "args": ["mcp"]
    }
  }
}
```


### Tab: VS Code


[Add to VS Code](vscode:mcp/install?%7B%22name%22%3A%22stacktape%22%2C%22type%22%3A%22stdio%22%2C%22command%22%3A%22stacktape%22%2C%22args%22%3A%5B%22mcp%22%5D%7D), or run **MCP: Open User Configuration** and add the server. VS Code uses the `servers` key:

```json
{
  "servers": {
    "stacktape": {
      "type": "stdio",
      "command": "stacktape",
      "args": ["mcp"]
    }
  }
}
```


### Tab: Copilot CLI


```bash
copilot mcp add stacktape -- stacktape mcp
```


### Tab: Windsurf


Add to `mcp_config.json` (open it from the MCP settings in Cascade):

```json
{
  "mcpServers": {
    "stacktape": {
      "command": "stacktape",
      "args": ["mcp"]
    }
  }
}
```


### Tab: OpenCode


Add to `~/.config/opencode/opencode.json` (all projects) or `opencode.json` in the project:

```json
{
  "mcp": {
    "stacktape": {
      "type": "local",
      "command": ["stacktape", "mcp"],
      "enabled": true
    }
  }
}
```


> **Tip:** If your project has `stacktape` as an npm dependency and you want the server pinned to that version, use `node_modules/.bin/stacktape` as the command in a project-level config.


### Other MCP clients

Any client that starts a local stdio server works: the command is `stacktape` and the arguments are `["mcp"]`. To call the tools from scripts or the command line, [mcporter](https://github.com/openclaw/mcporter) can register it with `mcporter config add stacktape --command stacktape --arg mcp`.

### Moving from the hosted MCP server

Stacktape 3 also offered a hosted MCP server, added to agents as a URL. Stacktape 4 replaces it with `stacktape mcp`, which runs locally with your own CLI login. Remove the old URL entry from your agent and run `stacktape mcp add`.

## Available tools

The MCP server exposes six tools. Each tool uses an `action` parameter to group related operations, keeping the tool surface small while giving assistants access to incidents, docs, project inspection, CLI commands, dev mode control, and Console sign-in.

| Tool | Actions | Purpose |
|------|---------|---------|
| `stacktape_incident` | `show`, `list` | Fetch an incident's full context in one call, or find incidents by project, stage and status |
| `stacktape_docs` | `search`, `get` | Search or fetch Stacktape documentation by query, route, resource type, definition name, property name, or heading path |
| `stacktape_project` | `scan`, `orient` | Inspect the local workspace for Stacktape config files, package scripts, dependencies, and suggested CLI defaults |
| `stacktape_cli` | `list`, `describe`, `plan`, `run` | Discover CLI commands, validate arguments, build execution plans, and execute non-interactive commands through safety-classified gates |
| `stacktape_dev` | `plan`, `start`, `status`, `logs`, `rebuild`, `rebuild_all`, `query`, `tables`, `reset_db`, `seed`, `invoke`, `env`, `aws`, `stop` | Plan and control [dev mode](/local-development/dev-mode-overview) sessions, and inspect and reset their local databases |
| `stacktape_sign_in` | `start`, `status`, `organization`, `cancel` | Sign this machine in to the Stacktape Console with the browser sign-in that `stacktape login` uses; you approve it in your browser |

Every completed tool call returns a `stacktape.mcp.tool-result.v1` JSON envelope as structured content and as an identical text block. The envelope includes `ok`, `code`, and `message`, with operation-specific fields under `data`. This lets clients consume typed results while keeping the response readable in clients that primarily render text content.

Use the canonical names in each tool schema. CLI invocation arguments and `stacktape_dev` args accept supported CLI aliases, including common snake_case and kebab-case forms. This does not apply to every outer field of every tool: use `incidentId`, `resourceType`, `propertyName` and other schema names exactly.

### Incident tool

`stacktape_incident` is where an assistant starts an [incident](/observability/incidents) investigation. `action: "show"`
with an `incidentId` returns the incident handoff as markdown, the same document
[`incident show`](/cli/incidents-show) prints. It contains the incident's signals with their evidence, release and
configuration changes, the timeline, earlier related incidents, the AI assessment (when your organization has connected an AI API key), the reports of any hosted AI runs
and read-only next steps.
`action: "list"` finds incidents by `projectName`, `stage` and `status` (`ACTIVE` by default, `ALL` for resolved history
as well) and returns at most `limit` of them (default 25).

The tool runs those CLI commands with your local Stacktape login, so the Console applies your organization and project
access. It is read-only. The assistant then reads logs, metrics, alarms and stack state with `stacktape_cli`.

### Docs tool

`stacktape_docs` searches a documentation index bundled with the Stacktape CLI, so it works offline. Use `action: "search"` with a `query` to find configuration syntax, resource types, deployment patterns, or troubleshooting guidance. Use `action: "get"` with a `route`, `resourceType`, `definitionName`, `propertyName`, `sourcePath`, or `headingPath` to fetch an exact section.

Search supports three modes: `answer` (default) returns a synthesized answer with references, `reference` returns matched references without content, and `snippet` returns code-focused excerpts.

Key selectors and limits:

| Parameter | Actions | Type | Description |
|-----------|---------|------|-------------|
| `query` | `search` | string | Search query (required for `search`). |
| `mode` | `search` | `answer` \| `reference` \| `snippet` | Response mode. Default: `answer`. |
| `maxItems` | `search` | number | Max search results. Default: 3. |
| `docKind` | both | `docs-page` \| `config-reference` | Filter to a specific docs artifact kind. |
| `resourceType` | both | string | Filter or select by resource type, e.g. `function`. |
| `route` | `get` | string | Exact docs route, e.g. `/config-reference/function`. |
| `definitionName` | `get` | string | Exact TypeScript definition name from config reference. |
| `propertyName` | `get` | string | Exact config property name to extract. |
| `sourcePath` | `get` | string | Exact source path from a previous docs reference. |
| `headingPath` | `get` | string[] | Exact heading path array from a previous docs reference. |
| `maxChars` | `get` | number | Max content characters. Default: 16,000. |
| `includeFullPage` | `get` | boolean | Set `true` to request the content of a long route up to `maxChars`. |

For a route-only `get` that matches more than 20 sections, all from docs pages, the server returns `MULTIPLE_SECTIONS` with up to 40 heading paths unless `includeFullPage` is true. Pass a `headingPath` back to fetch that section.

### Project tool

`stacktape_project` with `action: "scan"` discovers Stacktape config candidates (`.ts`, `.js`, `.yml`, `.json`), parses `package.json` scripts that invoke Stacktape commands, detects lockfiles, and returns suggested defaults for `configPath` and `currentWorkingDirectory`. This is the first tool an assistant should call when entering an unfamiliar Stacktape project.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `cwd` | string | Server process cwd | Absolute path to the Stacktape project root. Pass this whenever the assistant knows it. |
| `maxFiles` | number | 8 (`orient`: 12) | Maximum ranked files to return per category. |
| `includeDetails` | boolean | `false` | When `true`, includes full package script commands and unabridged candidate metadata. |

The `orient` action returns the same scan data with stronger next-action guidance for the assistant.

### CLI tool

`stacktape_cli` covers the non-interactive CLI surface: [deployments](/cli/deploy), [deletions](/cli/delete), [previewing changes](/cli/diff), [rollbacks](/cli/rollback), diagnostics ([`logs`](/cli/logs), [`metrics`](/cli/metrics), [`alarm list`](/cli/alarms), [`query sql`](/cli/query-sql), [`query dynamodb`](/cli/query-dynamodb), [`query redis`](/cli/query-redis), [`query opensearch`](/cli/query-opensearch), [`aws call`](/cli/aws-call)), incidents (`incidents`, `incident show`, `incident watch`), [secrets](/configuration/secrets) (`secret set`, `secret get`, `secret delete`), parameters (`param get`), stack info (`status`, `stack list`), and deployment scripts (`script run`).

The actions:

1. **`action: "list"`:** discover available commands, optionally filtered by `category` or `safety` level.
2. **`action: "describe"`:** get full metadata for a specific command (allowed arguments, safety class, confirmation policy). For `aws call`, it also lists the accepted AWS SDK operations per service.
3. **`action: "plan"`:** build a read-only execution plan for a mutating command. Pass `cwd` with the absolute path to the Stacktape project root when the assistant has it; `plan` uses it to scan config files and `package.json` scripts. It infers defaults, validates arguments against CLI metadata and previews the shell command. A successful plan includes a suggested `action: "run"` payload unless the plan withholds a sensitive argument such as `secretValue`. In that case it lists the omitted names in `withheldArgs`. No credentials are required for planning.
4. **`action: "run"`:** execute a command as a CLI subprocess. Read-only, diagnostic and local commands run directly with validated arguments. Mutating commands require `confirm: true`. Destructive commands require direct user confirmation through the client's confirmation form (see [Safety model](#safety-model)).

Common parameters accepted by `plan` and `run`:

| Parameter | Type | Description |
|-----------|------|-------------|
| `command` | string | CLI command name, e.g. `deploy`, `logs`, `secret get` |
| `cwd` | string | Absolute path to the Stacktape project root for project scanning |
| `args` | object | CLI arguments as a camelCase key-value object |
| `stage` | string | Target Stacktape stage |
| `region` | string | Target AWS region |
| `projectName` | string | Stacktape project name |
| `awsAccount` | string | Connected Stacktape AWS account name |
| `configPath` | string | Stacktape config path relative to `currentWorkingDirectory` |
| `currentWorkingDirectory` | string | Working directory for resolving config and app files |
| `resourceName` | string | Resource name for diagnostics commands |
| `scriptName` | string | Deployment script name for `script run` |
| `secretName` | string | Secret name for secret commands |
| `secretValue` | string | Secret value for `secret set` (masked in tool output) |
| `secretFile` | string | Path to a file containing the secret value |
| `fullDeploy` | boolean | Deploy every change through CloudFormation instead of updating changed code directly |
| `confirm` | boolean | Required for mutating commands. Destructive commands also require direct user confirmation through the client's confirmation form; this flag alone cannot authorize them. |
| `timeoutMs` | number | Command timeout in milliseconds for `run` |

The `list` action also accepts `category` (e.g. `deployment`, `diagnostics`, `secrets`) and `safety` (e.g. `readOnly`, `mutating`, `destructive`) to filter results.


> **Warning:** Plan mutating commands with `action: "plan"` before `action: "run"`. Secret values from `secret get` and private `param get` are always masked in MCP output; run those commands in your own terminal with `--show-secrets` when you need the value.


### Dev tool

`stacktape_dev` manages [dev mode](/local-development/dev-mode-overview) lifecycle without requiring a terminal. The dev mode agent listens on a loopback HTTP port (by default, the first free port starting from `7331`) for control commands. The tool reads the agent's session token from the token file the agent reports at start and sends it with each request; the token never appears in tool output.

- **`plan`** scans the project and returns suggested start arguments without starting anything. Its `data.stacktapeDevStart.arguments` is a complete `start` call, with the project directory in `args.cwd`. `plan` defaults `stage` to `dev` and infers `projectName`, `region`, `awsAccount`, `currentWorkingDirectory`, and `configPath` from deploy scripts and project scan when available. With `configPath` or `currentWorkingDirectory` set, only deploy scripts of that project count; when the best scripts would deploy different targets, the plan uses none of them. A dev-mode plan is only complete when `stage`, `region`, and `configPath` are resolved; otherwise the tool returns `MISSING_ARGS` with next steps. Since `stage` defaults to `dev`, the most common missing arguments are `region` and `configPath`.
- **`start`** launches dev mode as a subprocess. Use the plan's `stage`, `region` and `configPath`. Supply `projectName` if the config omits it. Optional arguments include `awsAccount`, `agentPort`, `currentWorkingDirectory`, `resources`, `skipResources`, `watch`, `remoteResources`, `freshDb` or `takeOver`. It sends progress notifications for the dev network, the dev box, the dev stack deployment with resource counts, and each workload and database. It waits up to `waitSeconds` (default 50) for startup to finish. Use `data.session.devSessionId` from the response for subsequent calls. A first start that creates the dev network and the dev stack takes several minutes; `start` then returns `DEV_STARTING` with the latest progress while the start continues, so an MCP client's per-call timeout does not end it. A successful start returns no `rawTail`: the CLI's output there is the banner for people. When another session already runs dev mode for the stage, `start` returns `DEV_STAGE_RUNNING_ELSEWHERE` with the other session's user, machine and directory. `takeOver: true` moves the stage to the new session: deployed functions then reach the databases on this machine, and the other session stops itself.
- **`status`** returns the current state of the running session. While the session starts, it waits up to `waitSeconds` (default 50) for the start to finish, then returns the ready status, the start's error, or `DEV_STARTING` with the latest progress. A start that fails in the background keeps its error, code and hints for the next call about that session.
- **`logs`** returns the newest structured log entries (`limit`, default 100). Pass the returned `nextCursor` as `cursor` to read only lines written since, `level` (`info`, `warn`, `error`) for a minimum level (without `since` or `cursor`, only the current session's lines), `since` (an ISO time or a duration such as `10m`) and `workload` to filter. Entries with `source: "dev"` are dev mode's own lifecycle: rebuilds, file changes, dev stack updates and dev box state. Secret values of the workloads' environments, passwords in connection strings, and recognizable credentials (`password=...`, `Authorization: Bearer ...`, known token formats) are masked. An entry longer than one result is cut and marked with `truncatedFromChars`; the whole line stays in `logFile`.
- **`rebuild`** triggers a rebuild of a single workload (pass `workload` name). **`rebuild_all`** triggers a rebuild of every workload except running frontends, whose dev servers load changed code themselves; it lists them in `leftRunning`. When a batch job's image, which dev mode built at the start, uses the changed files, the result names it in `staleRemoteImages` and says to restart dev mode: no rebuild builds that image again.
- **`tables`** lists what the local databases hold: tables for PostgreSQL, MySQL and MariaDB, keys for Redis, the key schema for DynamoDB and indices for OpenSearch. Without `resource` it covers every local database.
- **`query`** runs `sql` on PostgreSQL, MySQL, or MariaDB, a Redis `command` such as `GET session:1`, or a DynamoDB query (`pk`, optional `sk` and `index`) or scan (`filter`). OpenSearch is not supported by `query` (use `tables` to list indices, or call the agent HTTP API directly). `resource` names the database and can be omitted when only one runs. Only statements the server fully understands run directly: reads that call no function the application defined, `INSERT ... VALUES`, `CREATE TABLE` with column definitions, `CREATE INDEX`, and `UPDATE` or `DELETE` whose own `WHERE` clause Stacktape recognizes as restrictive (`WHERE true`, `WHERE 1 = 1`, and `WHERE id = id` do not count). Any other SQL, such as `DROP`, `TRUNCATE`, `ALTER`, `INSERT ... SELECT`, `CREATE TABLE ... AS`, a data-modifying `WITH`, `EXPLAIN ANALYZE` or `DO`, and the Redis `FLUSHALL`, returns `DESTRUCTIVE_OPERATION` until it is repeated with `confirm: true`. A `WHERE` inside a comment or quoted string does not count. SQL the server cannot read with certainty (an unterminated quote, a backslash inside a quoted string, a MySQL executable comment) also needs confirmation.
- **`reset_db`** gives the assistant a known database state without restarting dev mode; a reset of a small database takes milliseconds, a `freshDb` restart about 13 seconds. With `confirm: true` it deletes every row of the PostgreSQL and MySQL tables, every Redis key and every DynamoDB item of `resource`, or of every local database when `resource` is omitted. Tables, indexes and migration history tables such as `_prisma_migrations` stay, so the application needs no new migration. PostgreSQL identity columns and MySQL `AUTO_INCREMENT` counters start again at 1. `keepTables` names more tables to keep. OpenSearch is not supported; start dev mode with `freshDb` to delete its data.
- **`seed`** runs a `local-script` from the config's `scripts` section (`script`, default `seed`) with the local database connections and returns its output. It stops the script after `timeoutSeconds` (default 50, at most 280), with every process the script started, including ones that left its process group; if one survives, the result lists it in `survivingPids`. Output and errors are masked like `env` masks the script's environment. When the output is larger than one result, the result keeps the last lines and names a log file with all of them, and still reports whether the script succeeded. The script is read from the config file as it is now, so a script added or edited after dev mode started runs without a restart. See [Reset and seed local databases](/using-with-ai/agent-mode-in-dev#reset-and-seed-local-databases) for the script.
- **`invoke`** runs a function of the session in AWS with `event` (default `{}`) as its test event and returns its response, for handlers that no URL reaches, such as schedules, queues, topics and streams. Pass the function's name in `workload`. It runs the deployed code with the function's own permissions, so it returns `CONFIRMATION_REQUIRED` until it is repeated with `confirm: true`. It refuses a name that is not a running function of the session, and returns `FUNCTION_ERROR` with the payload when the handler fails. The payload is masked with the function's environment; when that cannot be read, nothing is invoked. Masking prevents accidental exposure of secret values in the assistant's transcript; it is not a boundary against code the assistant writes, which can print a secret in a transformed form such as base64. The check of the session and the invocation use one session token and name the checked session and function ARN, so a session that took the agent's port over meanwhile refuses the call. See [Invoke a function with a test event](/using-with-ai/agent-mode-in-dev#invoke-a-function-with-a-test-event).
- **`env`** returns the environment of a `workload` with secret values masked, or `WORKLOAD_NOT_STARTED` when the workload failed before dev mode prepared its environment. **`aws`** calls a reviewed read-only AWS SDK operation (`service`, `command`, `input`, optional `region` equal to the session region) with the dev agent's role. Most reads are limited to the dev stack. See [`/aws/sdk`](/using-with-ai/agent-mode-in-dev#aws-sdk-access) for region-wide permissions and how the endpoint limits Batch reads. If the role is missing or cannot be assumed, the call fails without falling back to developer credentials. For 15 minutes after a start failed, `aws` with that start's `devSessionId` still reads its stack. No dev agent runs, so the call goes through [`stacktape aws call`](/cli/aws-call) with the project, stage and region the start resolved and its AWS profile. This separate CLI diagnostic path reads through the stack's read-only debug role, which is limited to the stack and region the same way, and fails instead of falling back to the selected user credentials; a stack whose first deploy failed before it had outputs allows only CloudFormation reads of that stack. Without a `devSessionId`, it reads a failed start of this project only when one matches `stage`, and otherwise asks for the ID. A start that failed before it resolved its stage returns `DEV_TARGET_UNKNOWN`.
- **`stop`** terminates the active session.

`query`, `tables` and `reset_db` reach databases that dev mode runs on your machine. The one exception is a DynamoDB table that the dev stack deploys, because it is in `remoteResources` or a deployed function's stream trigger needs it. `query` and `tables` with that table's name in `resource` scan, query or describe the deployed table, read-only, and the result has `deployed: true`, the table name and the region. `reset_db` refuses it with `NOT_LOCAL_RESOURCE`. Any other deployed resource returns `NOT_LOCAL_RESOURCE` or `NOT_FOUND`; read it with the `aws` action. `seed` refuses scripts with a known reference to a deployed resource: a `connectTo` or resource directive anywhere in the script, or a deployed database's host in its resolved environment or commands. It also refuses bastion scripts and scripts that assume a workload's role. A seed script still runs with your AWS credentials and is not a sandbox: it can reach deployed data through `$Secret`, a literal URL, an `.env` file or the AWS SDK.

`args` is typed in the tool's input schema, with a description of every argument, so an assistant does not have to guess names such as `freshDb` or `awsAccount`.

Multiple dev sessions can be active for different projects, worktrees or ports. Pass the `devSessionId` returned by `start` as `args.devSessionId` to `stop`; it never guesses which session you intended. The other actions may omit the handle only when exactly one session of the MCP server's own projects runs. A session counts as the server's own when the server started it, or when its project directory is the server's working directory, is inside it, or is inside one of the client's [roots](https://modelcontextprotocol.io/specification/2025-06-18/client/roots). Some clients start the server in your home directory. A working directory or root that is your home directory, a directory that contains it (such as `/home`, `/Users` or `C:\Users`) or a filesystem root counts only for a project in exactly that directory. Paths are compared after following symbolic links, and without regard to case on Windows and macOS.

Another worktree's session is never picked by accident. Without `devSessionId`, `rebuild`, `rebuild_all`, `reset_db`, `seed`, `invoke` and a `query` that writes return `DEV_SESSION_ID_REQUIRED` for a session outside the server's projects, even when `cwd` names its directory. Read-only actions accept `cwd` to read another project's session. A `query` sent that way runs read-only in the database: PostgreSQL and MySQL run it in a read-only transaction, and Redis accepts only commands that read. A statement that writes through a function is refused too. Every refusal lists the running sessions in `data.activeDevSessions`, each with its `devSessionId` and `projectDirectory`. With several eligible sessions, omission returns `AMBIGUOUS_DEV_SESSION`; an unknown or unreachable handle returns `NOT_FOUND`.

Before the tool picks a session, it drops sessions whose agent no longer answers, for example after `stacktape dev stop` in a terminal. An agent that does not answer within 3 seconds stays known: a call that would pick it returns `DEV_AGENT_NOT_RESPONDING` instead of waiting.

A session that another one took over keeps answering `DEV_STAGE_TAKEN_OVER`. The answer names the new holder (user, machine and directory) and says the stage was moved on purpose. It tells the assistant to ask the user before moving the stage back, because taking it back stops the other session, which may be a person's or another agent's work. Calls without `devSessionId` return that until a `start` succeeds, so they never reach the session that replaced it.

Sessions survive a restart of the MCP server. Every agent reports its `devSessionId` and project directory, and the tool finds running agents through their token files, so a new MCP server process answers `status`, `logs` and `stop` for sessions an earlier one started.

## Safety model

The MCP server classifies every CLI command into a safety level and enforces per-level gates:

| Safety level | Behavior | Examples |
|-------------|----------|---------|
| `readOnly` | Executes without confirmation | `status`, `stack list`, `logs`, `metrics`, `alarm list`, `incident show` |
| `diagnostic` | Executes without confirmation | `query sql`, `query dynamodb`, `query redis`, `query opensearch`, `aws call` |
| `local` | Executes without confirmation | `synth`, `validate`, `package` |
| `mutating` | Requires `confirm: true` in the `run` call | [`deploy`](/cli/deploy), [`diff`](/cli/diff), [`secret set`](/cli/secret-set), [`rollback`](/cli/rollback) |
| `destructive` | Requires direct user confirmation for the exact command and target; agent-supplied `confirm: true` alone is not sufficient | [`delete`](/cli/delete), [`secret delete`](/cli/secret-delete) |
| `interactive` | Rejected; must run in the user's own terminal | [`login`](/cli/login), [`dev`](/cli/dev) (use `stacktape_dev` instead), `bastion shell` |

For destructive commands, the MCP server asks the user directly through their AI client's confirmation form: an input-required round trip on the `2026-07-28` revision, a standard elicitation request on the 2025 revisions. The confirmation is short-lived, bound to the exact command, arguments, and project directory, and can be used only once. A declined, expired, replayed, or target-mismatched confirmation does not execute the command. If the client does not support confirmation forms, the command fails closed and the assistant is told to ask the user to run the command in their own terminal.


> **Warning:** Diagnostic commands run without a confirmation prompt because the MCP server accepts only read operations for them: read-only SQL statements (`SELECT`, `WITH`, `VALUES`, `SHOW`, `DESCRIBE`, `EXPLAIN`), the read operations of the Redis, DynamoDB and OpenSearch query commands, and [reviewed read-only AWS SDK operations](/cli/aws-call#safety-model) for `aws call`. Anything else is refused. The data they return can still be sensitive, so think about what you let an assistant read from production.


Commands marked as `sensitiveOutput` in CLI metadata (`secret set`, `secret get`, `secret delete`, `param get`) have their output masked before it is returned. The CLI replaces a private `param get` parameter, a `secret get` value and secret parameters in a `deploy` result with `<<OMITTED>>`. The server refuses `showSensitiveValues` for every command, so run the command with `--show-secrets` in your own terminal when you need the value. A `secret set` plan does not repeat `secretValue`: its `shellCommand` asks for the value in your terminal. The MCP server also redacts known credential patterns (Stacktape API keys, GitHub tokens, Slack tokens, Anthropic and Stripe-style keys, and connection strings with passwords) from all tool responses.

## Authentication

The MCP server reuses the local Stacktape CLI authentication state. It is not a separate identity provider, and planning does not require Stacktape credentials. Commands that run the underlying CLI may also require whatever AWS access that CLI command normally requires. The `stacktape_cli` planning action rejects raw Stacktape credential CLI arguments (such as `apiKey` or `STACKTAPE_API_KEY`), and the MCP instructions tell assistants not to collect API keys in chat.

- **Docs search, project scanning, CLI listing, description, and planning** work without any authentication.
- **`stacktape_cli` with `action: "run"` and `stacktape_dev`** execute the underlying Stacktape CLI flow and may require the same project, stage, region, AWS account, and profile setup as the CLI command. If execution fails because the Console sign-in is missing or no longer valid, the MCP guidance tells the assistant to ask whether you want to sign in. If you do, it calls `stacktape_sign_in`, which returns a link and a code that you approve in your browser. You can also run [`stacktape login`](/cli/login) in your own terminal.

For CI environments, the MCP server's safety guidance tells assistants to ask users to configure a dedicated `STACKTAPE_API_KEY` secret outside the conversation instead of pasting credentials into chat.

## How it works

The MCP server starts when your AI client launches the `stacktape mcp` command as a child process using stdio transport. The startup sequence is:

1. The client spawns `stacktape mcp` as a child process.
2. The client and server agree on a protocol revision (`2026-07-28` or one of the 2025 revisions), and the client lists the six tools.
3. The bundled documentation search index initializes asynchronously. If indexing fails, operational tools remain available and `stacktape_docs` reports the indexing error.
4. The assistant sends MCP tool calls over stdin; the server executes them and returns structured JSON over stdout.

For CLI execution, the MCP server validates the command against CLI metadata, applies safety policy, spawns a Stacktape CLI subprocess, and forwards progress notifications while retaining a bounded event history for the final consolidated response. Cancelling the MCP call terminates the subprocess tree and returns `CANCELLED`; timeouts return `TIMEOUT`. A missing, malformed, or duplicate final CLI agent result fails closed instead of guessing whether the command succeeded. Tool responses are capped at 30,000 characters. Large `rawTail` output is shortened by keeping the beginning and end. Other large payloads are compacted by dropping or shrinking bulky fields (such as truncating answer text, limiting reference and snippet counts, and shortening data content). If compaction is still insufficient, the server returns `RESPONSE_TOO_LARGE`.

For docs queries, search runs against a local index. No network calls are made.

## Verifying the setup

`mcp add` already starts the server and lists its tools. To check that the agent itself connects:

- **Claude Code:** `claude mcp get stacktape` shows `Status: ✔ Connected`.
- **Codex:** `codex mcp list` lists `stacktape` as enabled.
- **OpenCode:** `opencode mcp list` shows `✓ stacktape connected`.
- **Cursor, VS Code and Windsurf:** the MCP section of the settings shows `stacktape` with its six tools.

Then ask a question that needs the docs, for example “How do I deploy a Lambda function with Stacktape?”. The assistant should call `stacktape_docs`.

## Upgrading

The MCP server ships inside the Stacktape CLI. After [`stacktape upgrade`](/cli/upgrade) or an npm update, the next session your agent starts uses the new server. No separate MCP update is needed.

Run [`stacktape mcp add`](/cli/mcp-add) again to add another agent, or after moving the CLI when `mcp add` wrote its full path.

## Troubleshooting

### The agent shows no Stacktape tools

Run `stacktape mcp add` again: its final check starts the server with the exact configured command and prints the error if that fails. If the check passes but the agent still shows nothing, restart the agent. Agents started from the Dock or Start menu may not see your shell's PATH; install Stacktape with the install script, or put the full path to `stacktape` in the agent's config.

### A config file cannot be parsed

`mcp add` leaves a file it cannot parse untouched and names it. Fix the syntax error, or restore the most recent `.bak.<timestamp>` copy, and run `mcp add` again.

### Operations require authentication

Docs search, project scanning, and CLI metadata actions (`list`, `describe`, `plan`) work without authentication. `stacktape_cli` with `action: "run"` and `stacktape_dev` execute the underlying Stacktape CLI flow. If a command fails because your Console sign-in is missing or no longer valid, let the assistant start a browser sign-in with `stacktape_sign_in` or run [`stacktape login`](/cli/login) in your own terminal. Some commands also require a configured [AWS profile](/cli/aws-profile-create).

### An agent is not listed as installed

`mcp add` checks your PATH and, for most agents, app or settings folders. GitHub Copilot CLI needs `copilot` on PATH for automatic detection. Pick the agent in the list anyway, or name it with `--coding-agents`, and `mcp add` writes its configuration.

### Dev session not found

If `stacktape_dev` returns `NOT_FOUND` for `status`, `logs`, `rebuild`, `rebuild_all`, a database action or `stop`, and its message does not name a database or script, no dev agent of yours is running, or the session's local agent port is no longer responding. Call `start` to create a new session.

### Concurrent deployment conflicts

The MCP server spawns separate CLI subprocesses for each operation, so it does not interfere with other Stacktape commands you run in a terminal. However, running concurrent deployments to the same stack from both MCP and a terminal causes AWS CloudFormation conflicts. Avoid overlapping deploys to the same project and stage.

## FAQ

### Which AI assistants work with the Stacktape MCP server?

[`stacktape mcp add`](/cli/mcp-add) sets up Claude Code, Codex, Cursor, VS Code with GitHub Copilot, GitHub Copilot CLI, Windsurf and OpenCode. Any other MCP client that can start a local stdio server also works: point it at `stacktape mcp`.

### Does the MCP server store or transmit my credentials?

The MCP server runs locally and reuses the local Stacktape CLI authentication state. Commands executed through `stacktape_cli` and `stacktape_dev` follow the underlying CLI's normal authentication and AWS access behavior. The `stacktape_cli` planning action rejects raw Stacktape credential CLI arguments, and the MCP instructions tell assistants not to collect API keys in chat. Commands flagged `sensitiveOutput` (such as `secret get` and private `param get`) have their output masked, and the server also redacts known credential patterns (API keys, tokens, database connection strings with passwords) from all responses before returning them to the AI client. Even so, sensitive values are best retrieved by running the command in your own terminal rather than through an AI conversation.

### What works without an AWS account or login?

Docs search, project scanning, and CLI metadata operations (`list`, `describe`, `plan`) work with no AWS account or Stacktape login. Planning never requires credentials, so an assistant can explore commands and build execution plans offline. Incident lookups with `stacktape_incident` require a Console sign-in and access to the project. If a command needs the Console and this machine is not signed in, the assistant can start a browser sign-in with `stacktape_sign_in` or ask you to run [`stacktape login`](/cli/login) in your own terminal. Some commands also require a configured [AWS profile](/cli/aws-profile-create).

### Is the MCP server safe for production workflows?

The MCP server is in preview. Docs, project scanning, CLI listing, description, and planning are read-only. The server classifies every CLI command into a safety level: `readOnly`, `diagnostic`, `local`, `mutating`, `destructive`, or `interactive`. Mutating commands require `confirm: true`, destructive commands require direct user confirmation for the exact command and target when the client supports confirmation forms, and interactive commands are rejected. Diagnostic commands like [`query sql`](/cli/query-sql) run without confirmation because the server accepts only read operations for them. Treat MCP-initiated deployments with the same care as manual CLI deployments.

### What happens if a deployment times out through MCP?

CLI commands run as subprocesses. The caller can specify a `timeoutMs` value; if exceeded, the MCP server terminates the subprocess and returns an error. MCP dev startup can continue for up to 30 minutes. Each `start` or `status` call normally waits up to 50 seconds before returning progress while startup continues. The daemon is also reaped after 10 minutes without output; that silence limit is separate from the total startup budget. For long-running deployments, run them directly via the [CLI](/cli/deploy) where you get real-time streaming output.

### What is the difference between plan and run in stacktape_cli?

`action: "plan"` scans the project, reads `package.json` scripts for defaults and validates arguments without running the command or requiring credentials. Review the shell command preview and the target stage before approving changes. `action: "run"` executes the command. Read-only, diagnostic and local commands can run directly. For mutating commands, the assistant should plan first and pass `confirm: true` only after you approve.

### Why was my tool response truncated or rejected as too large?

Tool responses are capped at 30,000 characters. The server first shortens large `rawTail` output by keeping the beginning and end, then compacts other large payloads (truncating answer text, limiting reference and snippet counts, shortening data content). If compaction is still not enough, it returns `RESPONSE_TOO_LARGE`. For long-running deployments with heavy output, run them directly via the [CLI](/cli/deploy) where you get full streaming output instead.
