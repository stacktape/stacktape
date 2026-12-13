# Using Stacktape with AI


> **Warning:** The Stacktape MCP server is in preview. Available tools, safety gates, and integration details may change between releases.


Stacktape integrates with AI coding assistants through a local MCP server and a dev-mode HTTP API (agent mode). Run [`stacktape mcp add`](/cli/mcp-add) to connect your assistant so it can search Stacktape docs, inspect your project, control local dev mode, investigate incidents, and run CLI commands behind safety gates.

## Start here

For most users, the shortest path is:

```bash
stacktape mcp add
```

It connects the coding agents installed on your machine (Claude Code, Codex, Cursor, VS Code, Copilot CLI, Windsurf and OpenCode) by adding the Stacktape MCP server to each one you pick, then checks that the server starts. Open a new session in your agent and ask it to "use Stacktape to show what this project deploys." The agent gets six tools: `stacktape_incident`, `stacktape_docs`, `stacktape_project`, `stacktape_cli`, `stacktape_dev` and `stacktape_sign_in`. See [MCP server setup](/using-with-ai/mcp-server-setup) for what it changes, manual setup and troubleshooting.

## The AI-assisted development workflow

With Stacktape connected, an assistant can write `stacktape.ts`, start local dev mode, implement application code, read logs and local databases to fix errors, and deploy once everything works.


## Flow
1. **Generate config**: AI writes stacktape.ts from your requirements or existing codebase
2. **Start dev mode**: Agent mode launches local workloads with an HTTP API
3. **Write application code**: AI implements handlers, services, and business logic
4. **Test and iterate**: AI reads logs, queries databases, triggers rebuilds, and fixes errors
5. **Deploy**: AI deploys the working stack to AWS via the MCP server


The assistant looks up config syntax with `stacktape_docs` and edits the files in your project. It uses agent mode directly or through `stacktape_dev` to start the session and test changes. Once you approve the deploy, it runs `stacktape_cli`.

## MCP server

The Stacktape MCP server runs locally over stdio using the [Model Context Protocol](https://modelcontextprotocol.io) and reuses your Stacktape CLI login. Instead of running raw shell commands, your assistant calls structured tools with argument validation, safety gates, and secret masking.

The server exposes six tools:

| Tool | Purpose | Typical use |
|---|---|---|
| `stacktape_incident` | Fetch an incident's context or find incidents | Start an incident investigation with signals, evidence, release changes, history and the AI assessment |
| `stacktape_docs` | Search and fetch Stacktape documentation | Config syntax, resource types, deployment patterns, troubleshooting |
| `stacktape_project` | Inspect a local Stacktape project | Discover config files, parse package.json scripts, infer CLI defaults |
| `stacktape_cli` | List, describe, plan, and run CLI commands | Deploy, preview changes, read logs, query databases, manage secrets |
| `stacktape_dev` | Control dev mode lifecycle | Start, stop, check status, read logs, rebuild workloads |
| `stacktape_sign_in` | Sign this machine in to the Console | Returns a link and a code that you approve in your browser when a command needs the Console |

### How assistants use the MCP server

An assistant investigating an incident starts with `stacktape_incident`, which returns the incident's context in one call. It then reads what it needs through `stacktape_cli`: read-only, diagnostic and local commands such as `logs`, `metrics`, `status` and `aws call` run directly with `action=run` and validated arguments, without a plan or your confirmation. `action=list` and `action=describe` help it find commands and their arguments.

This is the local path: your assistant on your machine. For a hosted run instead, the Console can start a coding agent (Claude Code, Codex, Grok or OpenCode) on the project's runner to investigate an incident or propose a fix as a draft pull request, funded by your organization's API key with the agent's provider or your own subscription. See [AI assessment, investigation and fixes](/observability/incident-ai).

The server instructs the assistant to call `stacktape_cli` with `action=plan` before a mutating command. The plan scans your project, resolves config files, validates arguments and previews the command. Review the target stage and arguments. The assistant should pass `confirm: true` to `action=run` only after you approve in the same conversation. Destructive commands also require you to confirm the exact operation through your client’s confirmation form.

The `stacktape_docs` tool searches the docs and code examples bundled with your installed CLI. It works offline.

The `stacktape_dev` tool controls dev mode over structured JSON without an interactive terminal. The assistant can start and stop agent mode, check status, read logs, rebuild workloads, inspect environments, query or reset local databases, run seed scripts, invoke dev functions, and make reviewed read-only AWS calls.

### Safety model

The MCP server classifies every CLI command by safety level and enforces these gates:

| Safety level | Behavior | Examples |
|---|---|---|
| `readOnly` | Runs without confirmation | `status`, `stack list`, `logs`, `metrics`, `workflow show` |
| `diagnostic` | Runs without confirmation | `query sql`, `query dynamodb`, `query redis`, `query opensearch` |
| `local` | Runs without confirmation | `synth`, `validate`, `package` |
| `mutating` | Requires explicit user approval (`confirm: true`) | `deploy`, `secret set`, `domain add`, `workflow start` |
| `destructive` | Requires direct user confirmation for the exact command and target | `delete`, `secret delete` |
| `interactive` | Rejected (run in your terminal, or use `stacktape_dev` for dev mode) | `dev`, `init` |

Diagnostic database commands run without confirmation because the server accepts only read operations for them and refuses writes. For destructive commands, if your MCP client does not support confirmation forms, the server refuses execution and tells the assistant to ask you to run the command in your own terminal.

`stacktape_cli` classifies [`stacktape dev`](/cli/dev) and [`stacktape init`](/cli/init) as interactive and rejects them. Use `stacktape_dev` for dev mode and run `stacktape init` in your terminal.

### Credential handling

The MCP server rejects raw Stacktape credential arguments passed through the assistant, masks recognized secret fields and credential patterns before returning results, and instructs assistants not to read credential files or ask for API keys in chat. It reuses your local Stacktape CLI authentication state. If a command fails because your Console sign-in is missing or no longer valid, the assistant can start a browser sign-in with `stacktape_sign_in`, or you can run [`stacktape login`](/cli/login) in your own terminal. For CI, configure a dedicated `STACKTAPE_API_KEY` secret outside the conversation.

For full setup instructions, see [MCP server setup](/using-with-ai/mcp-server-setup).

### Testing durable workflows

An assistant can test a [durable workflow](/resources/compute/durable-workflow) without a person watching the run:

1. Run the local tests, which use AWS's `LocalDurableTestRunner` with `skipTime` to skip waits.
2. Deploy to a dev stage.
3. Start a run with `stacktape workflow start <workflow> --wait`. The command fails when the run fails.
4. Read the failing step with `stacktape workflow show <workflow> <run-id> --agent`: each step's status, attempts and errors, and the request ID of each invocation for `stacktape logs`.

`workflow runs` and `workflow show` run without confirmation. Starting, stopping, rerunning and answering runs need your go-ahead. See [how a coding agent tests a workflow](/resources/orchestration/durable-workflows-guide#how-a-coding-agent-tests-a-workflow).

## Agent mode

Agent mode runs [dev mode](/local-development/dev-mode-overview) as a background process (`stacktape dev --agent`) with a local HTTP API on `127.0.0.1` (the first free port starting from `7331`, or the port you pass with `--agent-port`). Every request must send the session token stored by default in `~/.stacktape/dev-agent-tokens/{port}.token`. When the MCP `stacktape_dev` tool plans agent mode, it defaults `stage` to `dev` and infers `configPath` from the project scan when possible. A complete plan resolves `stage`, `region`, and `configPath`.

The HTTP API returns structured JSON for:

- **Status checks:** workload health, ports, URLs, and readiness phase (`starting`, `ready`, `rebuilding`, `stopping`, `stopped`)
- **Log reading:** `GET /logs` returns the local JSONL log file path for direct reading; MCP `stacktape_dev` with `action: "logs"` reads that file with cursor pagination and filters
- **Workload rebuilds:** rebuild one workload or use `/rebuild/all` to rebuild the group. Running frontend dev servers reload changes themselves and stay up during `/rebuild/all`.
- **Databases:** inspect local PostgreSQL, MySQL/MariaDB, Redis, DynamoDB, and OpenSearch instances and run seed scripts. You can reset local data while keeping schemas, except for OpenSearch. DynamoDB tables deployed by the dev stack also support read-only queries.
- **Testing and AWS reads:** inspect masked workload environments, invoke dev Lambda functions with test events, and run reviewed read-only AWS SDK operations

Through MCP, `stacktape_dev` wraps these endpoints so the assistant never handles the token file directly. Its `query` action supports PostgreSQL, MySQL/MariaDB, Redis, and DynamoDB; `tables` also lists OpenSearch indices. For querying deployed (remote) databases in staging or production stacks, use [`stacktape query sql`](/cli/query-sql), [`stacktape query redis`](/cli/query-redis), [`stacktape query dynamodb`](/cli/query-dynamodb), or [`stacktape query opensearch`](/cli/query-opensearch) through `stacktape_cli`.

## When to use agent mode

Use agent mode when an AI assistant or script needs to iterate on your application: writing code, triggering rebuilds, reading logs, and querying local databases in a loop.

## When NOT to use agent mode

If you are developing interactively yourself, standard [dev mode](/local-development/dev-mode-overview) with its terminal UI is simpler to read and control.

For the full HTTP API reference, see [Agent mode in dev](/using-with-ai/agent-mode-in-dev).

## AI config generation

An AI coding assistant can use `stacktape_docs` and `stacktape_project` to draft or edit `stacktape.ts` for your codebase. To generate an initial configuration interactively from an existing repository, run [`stacktape init`](/cli/init) in your own terminal: it reads your code, proposes the infrastructure, and writes the config after you review it. `init` is classified as `interactive` and rejected by `stacktape_cli`.

## Coding assistant setup

Run [`stacktape mcp add`](/cli/mcp-add) to register the MCP server with your coding agents. See [MCP server setup](/using-with-ai/mcp-server-setup) for per-agent details and manual setup.

```bash
stacktape mcp add
```

The [`stacktape mcp`](/cli/mcp) command starts the local stdio MCP server directly for any client that supports local stdio servers.

## Choosing the right approach


## Feature Comparison

| Feature | MCP server | Agent mode | Config generation | mcp add |
| --- | --- | --- | --- | --- |
| What it does | Structured Stacktape operations from your editor | HTTP API for iterative local development | Generate stacktape.ts from your codebase | Register MCP server in your editor |
| When to use | Ongoing development with AI | AI-driven build-test-fix loops | Starting a new Stacktape project | One-time setup per editor |
| Can deploy to AWS | yes | Dev stack and functions | no | no |
| Reads logs | Deployed stacks and local dev | Local dev | no | no |
| Queries databases | Deployed and local databases | Local databases (plus deployed DynamoDB reads) | no | no |


For most teams, run `stacktape mcp add` once to connect your editor, then use the MCP server for day-to-day work. It covers docs lookup, CLI commands, incidents, and dev mode control in one integration. Reach for agent mode's HTTP API directly when you are wiring up custom scripts or a client that does not speak MCP.

## FAQ

### Which AI coding assistants work with Stacktape?

Stacktape works with any MCP-compatible coding assistant. [`stacktape mcp add`](/cli/mcp-add) sets up Claude Code, Codex, Cursor, VS Code with GitHub Copilot, GitHub Copilot CLI, Windsurf and OpenCode. For any other assistant, point it at the command `stacktape` with the argument `mcp`. See [MCP server setup](/using-with-ai/mcp-server-setup#manual-setup) for each agent's configuration.

### Can an AI assistant deploy to production through the MCP server?

Yes. The MCP server is still in preview. For a deploy, the assistant should show you the plan and ask for approval. `stacktape_cli` checks for `confirm: true` on the run call. For destructive commands such as [`stacktape delete`](/cli/delete), the server also requires your direct confirmation of the exact command and target. It refuses to run them if your client does not support confirmation forms. MCP masks secret command values and known credential patterns, but log lines and query results can still contain sensitive data.

### How does agent mode differ from standard dev mode?

Standard [dev mode](/local-development/dev-mode-overview) runs an interactive terminal UI. Agent mode starts a background process (`stacktape dev --agent`) with a local HTTP API for programmatic control. Both run containers locally and Lambda functions in AWS. Use `--watch` for automatic rebuilds when source files change. Agent mode adds JSON endpoints for status, logs, rebuilds, environments, database queries, resets, function invocations, and read-only AWS calls. See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for the full reference.

### Does the MCP server require separate authentication?

No. The MCP server reuses the Stacktape CLI authentication state. If a command needs the Stacktape Console and this machine is not signed in, the assistant can start a browser sign-in with `stacktape_sign_in`: it shows you a link and a code, you approve in your browser, and the key is stored on your machine without passing through the conversation. You can also run [`stacktape login`](/cli/login) in your own terminal. For CI, configure a dedicated `STACKTAPE_API_KEY` secret outside the conversation rather than passing credentials through chat. The MCP server rejects raw credential arguments passed through the AI assistant and instructs assistants not to ask for API keys in chat.

### What databases can AI assistants query through agent mode?

Agent mode's HTTP API supports locally emulated PostgreSQL, MySQL/MariaDB, Redis, DynamoDB, and OpenSearch instances, plus read-only queries against DynamoDB tables deployed by the dev stack. Through MCP, `stacktape_dev`'s `query` action supports PostgreSQL, MySQL/MariaDB, Redis, and DynamoDB, and `tables` also lists OpenSearch indices. See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for the endpoint reference. For deployed (remote) databases, use [`stacktape query sql`](/cli/query-sql), [`stacktape query redis`](/cli/query-redis), [`stacktape query dynamodb`](/cli/query-dynamodb), or [`stacktape query opensearch`](/cli/query-opensearch) through `stacktape_cli`.

### MCP server vs running Stacktape CLI in a terminal — what's the difference?

Through MCP, an assistant can discover project settings and command arguments, search bundled docs, and preview commands before running them. `stacktape_cli` rejects interactive commands and raw Stacktape credential arguments. It also masks known credential patterns and requires a confirmation form for destructive commands. A shell command bypasses those MCP checks and follows the CLI's own prompts and validation.
