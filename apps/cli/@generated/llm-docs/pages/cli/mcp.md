# mcp

Starts the local MCP (Model Context Protocol) server over stdio so coding agents (Claude Code, Codex, Cursor, Windsurf, VS Code Copilot, Copilot CLI, OpenCode) can search Stacktape docs, inspect projects, run CLI commands, control dev mode, and investigate incidents.

## Usage

```bash
stacktape mcp
```

You typically do not run this command directly. Instead, configure your AI coding agent to spawn it as an MCP server. The [`mcp add`](/cli/mcp-add) command automates this setup for supported clients.


## CLI Options: `stacktape mcp`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## What the server provides

The MCP server exposes six focused tools that AI agents use to investigate incidents, search docs, inspect projects, plan or run CLI commands, control dev mode, and sign in to the Console:

| Tool                 | Purpose                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `stacktape_incident` | Fetch an incident's context (`action: "show"`) or find incidents (`action: "list"`)                |
| `stacktape_docs`     | Search docs (`action: "search"`) or fetch exact docs (`action: "get"`)                           |
| `stacktape_project` | Inspect the local workspace for Stacktape config files, package scripts, and inferred defaults |
| `stacktape_cli`     | List, describe, plan, or run Stacktape CLI commands with validation and safety gates           |
| `stacktape_dev`     | Plan, start, inspect, rebuild, and stop dev mode sessions; query, reset and seed local databases; invoke functions with a test event |
| `stacktape_sign_in` | Sign this machine in to the Console: returns a link and a code that you approve in your browser |

## How it works

When an MCP client starts the server, Stacktape registers the six tools, listens over stdio immediately, and initializes its bundled docs index asynchronously. `stacktape_incident` runs the same [`incident show`](/cli/incidents-show) and [`incident list`](/cli/incidents) commands you can run yourself. `stacktape_cli` runs Stacktape CLI commands with validation and safety gates. `stacktape_docs` searches the local docs index. `stacktape_project` scans local config files and package scripts. `stacktape_dev` talks to the dev agent HTTP API started by [`stacktape dev`](/cli/dev) for status, logs, rebuilds, local database queries, resets, and stopping sessions.

`stacktape mcp` itself needs no credentials. Commands such as `deploy`, `delete`, `logs`, `metrics`, and `dev` can use local AWS credentials. Console features (incidents, error tracking, connected AWS accounts) need a Console sign-in: the agent can start one with `stacktape_sign_in` (which gives you a link to approve in your browser), or you can run [`stacktape login`](/cli/login). See [Use the CLI without an account](/cli/open-source-cli).

## Client configuration

Run [`stacktape mcp add`](/cli/mcp-add) to connect your coding agents. It writes the right entry for each agent and checks that the server starts.

To configure a client by hand, point it at the command `stacktape` with the argument `mcp`, for example:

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

[MCP server setup](/using-with-ai/mcp-server-setup#manual-setup) has the exact configuration for each agent.

The server speaks the current MCP revision (`2026-07-28`) and the earlier 2025 revisions, so it also works with agents that still negotiate the older protocol.

## Examples

Start the MCP server with debug-level logging for troubleshooting connection issues:

```bash
stacktape mcp --debug
```

## FAQ

### Which AI clients support MCP?

[`stacktape mcp add`](/cli/mcp-add) sets up Claude Code, Codex, Cursor, VS Code with GitHub Copilot, GitHub Copilot CLI, Windsurf and OpenCode. Any other client that can start a local stdio MCP server works too.

### Do I need an API key to use the MCP server?

No. Docs search and project inspection need no credentials, and stack commands such as `deploy` and `logs` can run on your local AWS credentials. You only need a Stacktape sign-in (via `stacktape_sign_in` or [`stacktape login`](/cli/login)) for Console features such as incidents, error tracking, and Console-connected AWS accounts. See [Use the CLI without an account](/cli/open-source-cli).

### Can the MCP server modify my infrastructure?

Yes. The `stacktape_cli` tool can run non-interactive CLI commands with `action: "run"`, such as `deploy`, `delete`, `rollback`, `secret set`, and `logs`. Mutating commands require `confirm: true` before they run. Destructive commands also require direct user confirmation through MCP elicitation when the client supports it; otherwise they fail closed.

For deployment preparation, agents should use `stacktape_cli` with `action: "plan"` and `command: "deploy"` first. Planning is read-only and returns the recommended run arguments, matched package script, inferred config path, working directory, and confirmation requirement without starting a deployment.

### Do I need to start `stacktape mcp` myself?

No. Your coding agent spawns the server over stdio when it starts and exits it on disconnect. Run [`stacktape mcp add`](/cli/mcp-add) once to register the server; only run `stacktape mcp --debug` by hand when troubleshooting a connection.

## Related commands

- [`mcp add`](/cli/mcp-add): connect your coding agents to Stacktape.
- [`mcp remove`](/cli/mcp-remove): remove the user-level MCP server entries.
- [`dev`](/cli/dev): start local development mode (also controllable through `stacktape_dev`).
- [`login`](/cli/login): sign this machine in to the Console for Console-backed MCP tools.
