# MCP Server Setup

The local Stacktape MCP server gives coding assistants six typed JSON tools for Stacktape docs, project inspection, CLI commands, incidents, dev mode, and Console sign-in.


> **Warning:** The Stacktape MCP server is in preview. Tool schemas and behavior may change between releases.


## Quick start

```bash
stacktape mcp add
```

[`stacktape mcp add`](/cli/mcp-add) detects installed agents, registers the server for the ones you select, and runs a startup check. Open a new session (or reload the window) in your agent and ask: "Use Stacktape to show what this project deploys."

Run [`stacktape mcp remove`](/cli/mcp-remove) to undo the setup.

## When to use

- **Deploys and changes:** the assistant plans mutating commands, validates arguments against CLI metadata, and runs them behind safety gates.
- **Debugging:** query [logs](/cli/logs), [metrics](/cli/metrics), [alarms](/cli/alarms), [SQL databases](/cli/query-sql), or [DynamoDB](/cli/query-dynamodb) as structured JSON instead of scraping terminal output.
- **Offline docs:** search bundled Stacktape docs and config syntax for your installed CLI version with zero network calls.
- **Dev mode:** start, monitor, rebuild, query, reset, and stop local [dev mode](/local-development/dev-mode-overview) sessions inside your conversation.

Skip MCP for long deploys when you want live streaming output: use the [Stacktape Console](/stacktape-console/console-overview) or run [`stacktape deploy`](/cli/deploy) in your terminal instead. `stacktape_cli` returns a consolidated response (capped at 30,000 characters) and terminates subprocesses after `timeoutMs` (10 minutes by default) with `TIMEOUT`.

## Supported agents

Every agent starts `stacktape mcp` as a local stdio process on your machine.


> **Info:** The server speaks MCP revision `2026-07-28` and the 2025 revisions (`2025-11-25`, `2025-06-18`, `2025-03-26`), including destructive-command confirmation forms in both.


| Agent | How `mcp add` adds the server |
|-------|-------------------------------|
| Claude Code | `claude mcp add --scope user` |
| Codex (CLI, IDE extension and app) | `codex mcp add`; edits `~/.codex/config.toml` when the `codex` command is missing |
| Cursor | Edits `~/.cursor/mcp.json` |
| VS Code (GitHub Copilot) | Edits the user `mcp.json` of your default profile |
| GitHub Copilot CLI | Edits `~/.copilot/mcp-config.json` |
| Windsurf (Devin Desktop) | Edits the existing `mcp_config.json`, or creates `~/.codeium/windsurf/mcp_config.json` |
| OpenCode | Edits `~/.config/opencode/opencode.jsonc` or `opencode.json` |

Agents are detected by PATH executable or app/settings folder (GitHub Copilot CLI checks only for `copilot` on PATH). For named VS Code profiles, run **MCP: Open User Configuration** (see [Manual setup](#manual-setup)). Any other local stdio MCP client also works (see [Other MCP clients](#other-mcp-clients)).

## What `mcp add` changes

- **User level only:** entries go into your user config, never the repo. Claude Code and Codex use their own `mcp add` commands (`~/.claude.json` is never edited directly).
- **Safe in-place edits:** in JSON/JSONC files, only the `stacktape` entry changes. Comments, formatting, and other servers stay intact, with a backup saved as `<file>.bak.<timestamp>`. Unparseable files are left untouched and reported.
- **Resolved binary path:** if `stacktape` on PATH is the install-script binary (`~/.stacktape/bin/stacktape` or `stacktape.exe`), `mcp add` writes its full path so GUI agents find it without your shell PATH. Another installation, such as `npm install -g stacktape`, is written as `stacktape mcp`.
- **No installation needed:** run through `npx`, `bunx`, or `uvx`, `mcp add` writes that runner (for example, `npx -y stacktape mcp`), so the agent can still start the server later.
- **Startup check:** starts the configured command, completes an MCP handshake, and lists the tools.

Re-running `mcp add` is idempotent. If a repo has a committed project-level entry (such as an older `.mcp.json`), that entry takes precedence inside the project and `mcp add` warns you where it is.

### Non-interactive setup

```bash
# Name the agents and skip the question
stacktape mcp add --coding-agents claude-code,cursor

# Set up every installed agent (CI images, dotfiles, scripts)
stacktape mcp add --yes
```

With `--yes` or `--agent`, `mcp add` configures every installed agent and exits with an error if none are found.

## Manual setup

Point your client at the `stacktape` command with argument `mcp`. Optionally set `STACKTAPE_MCP_CLIENT_NAME` to label operations from that agent. If `stacktape` is an npm dependency in your project and you want the server pinned to that version, use `node_modules/.bin/stacktape` in a project-level config.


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


### Other MCP clients

Any local stdio client works with command `stacktape` and args `["mcp"]`. For scripts or command-line calls, [mcporter](https://github.com/openclaw/mcporter) registers it with `mcporter config add stacktape --command stacktape --arg mcp`.

### Moving from the hosted MCP server

Stacktape 3 offered a hosted MCP server added as a URL. Stacktape 4 replaces it with local `stacktape mcp`. Remove the old URL entry from your agent and run `stacktape mcp add`.

## Available tools

Six tools cover the workflow, each grouping related operations under an `action` parameter:

| Tool | Actions | Purpose |
|------|---------|---------|
| `stacktape_incident` | `show`, `list` | Fetch an incident's full context or find incidents by project, stage, and status |
| `stacktape_docs` | `search`, `get` | Search or fetch bundled Stacktape docs offline |
| `stacktape_project` | `scan`, `orient` | Discover config files, `package.json` scripts, lockfiles, and CLI defaults |
| `stacktape_cli` | `list`, `describe`, `plan`, `run` | Discover CLI commands, validate arguments, plan changes, and run commands behind safety gates |
| `stacktape_dev` | `plan`, `start`, `status`, `logs`, `rebuild`, `rebuild_all`, `query`, `tables`, `reset_db`, `seed`, `invoke`, `env`, `aws`, `stop` | Control [dev mode](/local-development/dev-mode-overview), inspect logs/env, invoke functions, and query or reset local DBs |
| `stacktape_sign_in` | `start`, `status`, `organization`, `cancel` | Browser sign-in flow for the Stacktape Console |

Every call returns a `stacktape.mcp.tool-result.v1` JSON envelope (`ok`, `code`, `message`, `data`) as both structured content and text. Use exact schema field names (`incidentId`, `resourceType`, `propertyName`) on outer tool parameters; CLI and `stacktape_dev` args also accept common snake_case and kebab-case aliases.

### Incident tool

`stacktape_incident` is read-only and uses your local Stacktape login so Console organization and project permissions apply:

- **`action: "show"`** (`incidentId`): returns the same markdown handoff document as **Copy details for agent** on the Console incident page and [`stacktape incident show`](/cli/incidents-show): signals, evidence, release/config changes, timeline, related incidents, AI assessment, hosted AI run reports, and diagnostic next steps.
- **`action: "list"`**: filters incidents by `projectName`, `stage`, and `status` (`ACTIVE` by default, or `ALL` for resolved history), returning up to `limit` entries (default 25).

### Docs tool

`stacktape_docs` queries the documentation index bundled inside your CLI binary with zero network calls. `search` supports `answer` (default, synthesized answer with references), `reference` (references only), and `snippet` (code excerpts).

| Parameter | Actions | Type | Description |
|-----------|---------|------|-------------|
| `query` | `search` | string | Search query (required for `search`) |
| `mode` | `search` | `answer` \| `reference` \| `snippet` | Response mode (default `answer`) |
| `maxItems` | `search` | number | Max search results (default `3`) |
| `docKind` | both | `docs-page` \| `config-reference` | Filter to docs pages or config reference |
| `resourceType` | both | string | Filter by resource type, e.g. `function` |
| `route` | `get` | string | Exact docs route, e.g. `/config-reference/function` |
| `definitionName` | `get` | string | Exact TypeScript definition name |
| `propertyName` | `get` | string | Exact config property name |
| `sourcePath` | `get` | string | Exact source path from a prior reference |
| `headingPath` | `get` | string[] | Exact heading path from a prior reference |
| `maxChars` | `get` | number | Max characters returned (default `16,000`) |
| `includeFullPage` | `get` | boolean | Set `true` to fetch a long route up to `maxChars` |

A route-only `get` matching more than 20 docs-page sections returns `MULTIPLE_SECTIONS` with up to 40 heading paths unless `includeFullPage` is `true`.

### Project tool

`stacktape_project` scans a workspace for Stacktape config files (`.ts`, `.js`, `.yml`, `.json`), Stacktape scripts in `package.json`, lockfiles, and suggested `configPath`/`currentWorkingDirectory` defaults. `orient` returns the same scan with stronger next-action guidance.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `cwd` | string | Server process cwd | Absolute path to the project root |
| `maxFiles` | number | `8` (`orient`: `12`) | Max ranked files per category |
| `includeDetails` | boolean | `false` | Include full script commands and unabridged candidate metadata |

### CLI tool

`stacktape_cli` covers non-interactive CLI commands: deployments ([`deploy`](/cli/deploy), [`delete`](/cli/delete), [`diff`](/cli/diff), [`rollback`](/cli/rollback)), diagnostics ([`logs`](/cli/logs), [`metrics`](/cli/metrics), [`alarm list`](/cli/alarms), [`query sql`](/cli/query-sql), [`query dynamodb`](/cli/query-dynamodb), [`query redis`](/cli/query-redis), [`query opensearch`](/cli/query-opensearch), [`aws call`](/cli/aws-call)), incidents (`incident list`, `incident show`, `incident watch`), [secrets](/configuration/secrets) (`secret set`, `secret get`, `secret delete`), parameters (`param get`), stack info (`status`, `stack list`), and scripts (`script run`).

1. **`list`**: discover commands (optional `category` and `safety` filters).
2. **`describe`**: inspect allowed arguments, safety class, and confirmation policy (for `aws call`, also lists allowed AWS SDK operations per service).
3. **`plan`**: validate arguments, infer defaults from `cwd`, and preview the shell command without credentials. Omits sensitive inputs like `secretValue` from the preview and lists them in `withheldArgs`.
4. **`run`**: execute the CLI subprocess. `readOnly`, `diagnostic`, and `local` run directly; `mutating` requires `confirm: true`; `destructive` requires direct user confirmation (see [Safety model](#safety-model)).

| Parameter | Type | Description |
|-----------|------|-------------|
| `command` | string | CLI command name, e.g. `deploy`, `logs`, `secret get` |
| `cwd` | string | Absolute path to the project root for scanning |
| `args` | object | CLI arguments as a camelCase object |
| `stage` / `region` / `projectName` | string | Target stage, AWS region, and Stacktape project name |
| `awsAccount` | string | Connected Stacktape AWS account name |
| `configPath` / `currentWorkingDirectory` | string | Config path and working directory |
| `resourceName` / `scriptName` | string | Target resource or deployment script name |
| `secretName` / `secretValue` / `secretFile` | string | Secret name, value (masked in output), or file path |
| `fullDeploy` | boolean | Deploy every change through CloudFormation instead of fast code updates |
| `confirm` | boolean | Required for `mutating` commands (not enough alone for `destructive` commands) |
| `timeoutMs` | number | Subprocess timeout in milliseconds for `run` (default 10 minutes) |


> **Warning:** Plan mutating commands with `action: "plan"` before `action: "run"`. Values from `secret get` and private `param get` are always masked in MCP output; run them in your own terminal with `--show-secrets` when you need the plaintext value.


### Dev tool

`stacktape_dev` wraps the local [dev mode agent API](/using-with-ai/agent-mode-in-dev) on `127.0.0.1` (default port from `7331`) and manages the session token file automatically. All `args` are typed in the tool schema.

| Action | What it does | Key arguments / behavior |
|--------|--------------|--------------------------|
| `plan` | Infers start args without launching | Defaults `stage` to `dev`; requires resolved `stage`, `region`, and `configPath` (otherwise returns `MISSING_ARGS`) |
| `start` | Launches dev mode in the background | Waits up to `waitSeconds` (default 50, total budget 30 min) and returns `DEV_STARTING` while continuing; returns `data.session.devSessionId`. Supports `resources`, `skipResources`, `remoteResources`, `watch`, `freshDb`, `takeOver` |
| `status` | Checks session phase, URLs, and errors | Waits up to `waitSeconds` (default 50) while starting; preserves failed-start errors and hints |
| `logs` | Reads structured JSONL dev logs | `limit` (default 100), `cursor` (`nextCursor`), `level` (`info`/`warn`/`error`), `since`, `workload`. Masks secrets and credentials; `source: "dev"` shows lifecycle events |
| `rebuild` / `rebuild_all` | Rebuilds one workload, or all except running frontends | Pass `workload` for `rebuild`. `rebuild_all` leaves hot-reloading frontends in `leftRunning` and flags stale Batch job images in `staleRemoteImages` |
| `tables` | Lists local DB tables, Redis keys, DynamoDB schemas, or OpenSearch indices | Omit `resource` to inspect all local databases; also reads deployed dev-stack DynamoDB tables (`deployed: true`) |
| `query` | Queries local PostgreSQL, MySQL/MariaDB, Redis, or DynamoDB (plus deployed dev-stack DynamoDB reads) | `sql`, Redis `command`, or DynamoDB `pk`/`sk`/`index`/`filter`. Bulk/destructive or ambiguous writes return `DESTRUCTIVE_OPERATION` until repeated with `confirm: true`. Not supported for OpenSearch |
| `reset_db` | Clears local data in milliseconds while keeping schemas and migration history | Requires `confirm: true`; optional `resource` and `keepTables`. Resets PostgreSQL identity and MySQL `AUTO_INCREMENT` counters; OpenSearch requires `freshDb` |
| `seed` | Runs a `local-script` from `scripts` against local DBs | Default `script`: `seed`; `timeoutSeconds` default 50 (max 280). Live-reloaded from config without restart; masks output and stops child processes |
| `invoke` | Invokes a running dev Lambda function in AWS with a test event | Pass `workload`, `event` (default `{}`), and `confirm: true`. Masks returned payload using the function's env (`MASKING_UNAVAILABLE` if unreadable) |
| `env` | Returns a workload's environment with secrets masked | Pass `workload`; returns `WORKLOAD_NOT_STARTED` if the workload failed before env prep |
| `aws` | Runs a reviewed read-only AWS SDK call using the dev agent role | Pass `service`, `command`, `input`, optional `region` (must match session). Never falls back to developer credentials |
| `stop` | Stops a running dev session | Always requires `devSessionId` |

Important guardrails for `stacktape_dev`:

- **Session takeover:** if another session owns the stage, `start` returns `DEV_STAGE_RUNNING_ELSEWHERE`. Passing `takeOver: true` moves the stage to the new session and stops the previous one (`DEV_STAGE_TAKEN_OVER`), so ask before taking over a teammate's or another agent's session.
- **Worktree isolation:** `stop` always requires `devSessionId`. Other actions omit it only when exactly one session belongs to the MCP server's own project directory or client roots. Cross-worktree mutating calls without `devSessionId` (`rebuild`, `rebuild_all`, `reset_db`, `seed`, `invoke`, write `query`) return `DEV_SESSION_ID_REQUIRED`, and cross-worktree read queries run in read-only mode. Sessions survive MCP server restarts.
- **Local vs deployed boundaries:** `query`, `tables`, and `reset_db` target local databases (except read-only `query`/`tables` on dev-stack deployed DynamoDB tables; `reset_db` returns `NOT_LOCAL_RESOURCE`). `seed` blocks scripts referencing deployed resources, bastions, or workload roles, but still runs with your AWS credentials and is not a sandbox. See [Reset and seed local databases](/using-with-ai/agent-mode-in-dev#reset-and-seed-local-databases) and [Invoke a function with a test event](/using-with-ai/agent-mode-in-dev#invoke-a-function-with-a-test-event).
- **Failed-start AWS diagnostics:** for 15 minutes after a failed start, `aws` with that `devSessionId` reads the stack via [`stacktape aws call`](/cli/aws-call) and the stack's read-only debug role (see [`/aws/sdk`](/using-with-ai/agent-mode-in-dev#aws-sdk-access)).

## Safety model

Every CLI command is classified into a safety level:

| Safety level | Behavior | Examples |
|-------------|----------|---------|
| `readOnly` | Runs without confirmation | `status`, `stack list`, `logs`, `metrics`, `alarm list`, `incident show` |
| `diagnostic` | Runs without confirmation (reads only) | `query sql`, `query dynamodb`, `query redis`, `query opensearch`, `aws call` |
| `local` | Runs without confirmation | `synth`, `validate`, `package` |
| `mutating` | Requires `confirm: true` in `run` | [`deploy`](/cli/deploy), [`diff`](/cli/diff), [`secret set`](/cli/secret-set), [`rollback`](/cli/rollback) |
| `destructive` | Requires direct user confirmation through the client's confirmation form | [`delete`](/cli/delete), [`secret delete`](/cli/secret-delete) |
| `interactive` | Rejected; run in your terminal | [`login`](/cli/login), [`dev`](/cli/dev) (use `stacktape_dev`), `bastion shell` |

The agent can't confirm a destructive command for you. The server asks you directly, in a form your client shows:


> Picture: A coding agent asks the Stacktape MCP server to delete acme-shop staging. The server does not run it: it asks you, in a form that names the exact command, the target and the project folder. You confirm within 2 minutes, the server deletes the stage once, and the agent gets the result. If you decline, do not answer, or your client has no forms, nothing runs.


- **Human confirmation for deletes:** destructive commands trigger a short-lived, single-use confirmation form bound to the exact command, arguments, and project directory. If declined, expired, or unsupported by your client, the server refuses execution and tells the assistant to ask you to run the command in your terminal.
- **Read-only diagnostics:** diagnostic query commands reject write statements (`query sql` allows only `SELECT`, `WITH`, `VALUES`, `SHOW`, `DESCRIBE`, `EXPLAIN`; `aws call` uses the [reviewed read-only allowlist](/cli/aws-call#safety-model)). Returned application data can still be sensitive, so be mindful when querying production.
- **Secret masking:** `secret get`, private `param get`, and `deploy` secret outputs are replaced with `<<OMITTED>>`, and `--show-secrets` (`showSensitiveValues`) is refused. All tool responses also redact recognized API keys, tokens, and connection-string passwords.

## Authentication

The MCP server reuses your signed-in Stacktape CLI session and connected AWS accounts, so no separate credentials are needed.

- **Offline / no sign-in required:** `stacktape_docs`, `stacktape_project`, and `stacktape_cli` `list`/`describe`/`plan` work without signing in.
- **Expired or missing login:** if a Console-backed command fails auth, the assistant can start a browser sign-in with `stacktape_sign_in` (returns a link and code to approve in your browser), or you can run [`stacktape login`](/cli/login) in your terminal.
- **No keys in chat:** the server rejects raw credential arguments (`apiKey`, `STACKTAPE_API_KEY`). For CI, set `STACKTAPE_API_KEY` as a CI secret outside the conversation.
- **Without a Stacktape account:** local docs, project scans, dev mode, and AWS-only commands still work with local AWS credentials. See [Using the CLI without an account](/without-an-account/overview).

## How it works

1. Your AI client spawns `stacktape mcp` over stdio.
2. Client and server negotiate the MCP revision (`2026-07-28` or 2025 revisions) and register the six tools.
3. The bundled offline docs index initializes asynchronously (operational tools stay available even if indexing fails).
4. Tool calls run over stdin/stdout as structured JSON.

CLI commands run as isolated subprocesses that forward progress notifications, stop cleanly on `CANCELLED` or `TIMEOUT` (10 minutes default), and fail closed on malformed or missing final results. Responses are capped at 30,000 characters: large `rawTail` output is trimmed and bulky fields are compacted before returning `RESPONSE_TOO_LARGE`.

## Verifying the setup

`stacktape mcp add` verifies the server automatically. To confirm your agent sees it:

- **Claude Code:** `claude mcp get stacktape` shows `Status: ✔ Connected`.
- **Codex:** `codex mcp list` lists `stacktape` as enabled.
- **OpenCode:** `opencode mcp list` shows `✓ stacktape connected`.
- **Cursor, VS Code, Windsurf:** the MCP settings panel lists `stacktape` with its six tools.

Ask "How do I deploy a Lambda function with Stacktape?" and confirm the assistant calls `stacktape_docs`.

## Upgrading

The MCP server ships inside the Stacktape CLI. After [`stacktape upgrade`](/cli/upgrade) or an npm update, your agent's next session picks up the new version automatically. Re-run `stacktape mcp add` only to add another agent or after moving a binary whose full path was written.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| **Agent shows no Stacktape tools** | Run `stacktape mcp add` to run the startup check and inspect any error, then restart the agent. GUI agents launched from the Dock or Start menu may miss your shell PATH, so use the install script or put the full `stacktape` path in the config. |
| **Config file cannot be parsed** | `mcp add` leaves invalid files untouched and prints the path. Fix the JSON/JSONC syntax or restore the latest `.bak.<timestamp>` backup, then re-run `mcp add`. |
| **Operations fail authentication** | Let the assistant run `stacktape_sign_in` or run [`stacktape login`](/cli/login) in your terminal. |
| **Agent isn't listed as installed** | Select it manually in the `mcp add` prompt or pass `--coding-agents <name>`. GitHub Copilot CLI requires `copilot` on PATH for auto-detection. |
| **Dev session `NOT_FOUND`** | No dev agent is running for your project or its port stopped responding. Call `stacktape_dev` with `action: "start"`. |
| **Concurrent deployment conflicts** | MCP runs separate CLI subprocesses, so don't deploy the same project and stage from both MCP and a terminal at the same time or CloudFormation will conflict. |

## FAQ

### Which AI assistants work with the Stacktape MCP server?

[`stacktape mcp add`](/cli/mcp-add) configures Claude Code, Codex, Cursor, VS Code (GitHub Copilot), GitHub Copilot CLI, Windsurf, and OpenCode. Any other MCP client that runs a local stdio server works by pointing it at `stacktape mcp`.

### Does the MCP server store or transmit my credentials?

It runs locally, reuses your Stacktape CLI login, rejects raw API key arguments, masks `secret get` and private `param get` output, and redacts known credential patterns from every tool response. Retrieve sensitive secret values directly in your own terminal instead of through chat.

### Is the MCP server safe for production workflows?

The server is in preview, so review plans before approving production changes. `readOnly`, `diagnostic` (reads only), and `local` commands run directly; `mutating` commands require `confirm: true`; `destructive` commands require direct confirmation in your client's confirmation form and fail closed if unsupported.

### What happens if a deployment times out through MCP?

`stacktape_cli` terminates the subprocess after `timeoutMs` (default 10 minutes) and returns `TIMEOUT`. For `stacktape_dev`, `start` and `status` wait up to 50 seconds per call before returning `DEV_STARTING`, while startup continues in the background for up to 30 minutes (or stops after 10 minutes of silence). Use the [Console](/stacktape-console/console-overview) or [`stacktape deploy`](/cli/deploy) in a terminal for long deploys where you want live output.
