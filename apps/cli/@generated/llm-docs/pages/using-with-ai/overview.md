# Using Stacktape with AI


> **Warning:** The Stacktape MCP server is in preview. Tool schemas, safety gates, and integration details may change between releases.


Stacktape gives coding agents two ways to work with your AWS infrastructure: a local MCP server (with dev agent mode for local build-test loops) and hosted AI incident runs in the Console.

## Start here

Connect the coding agents installed on your machine with one command:

```bash
stacktape mcp add
```

[`stacktape mcp add`](/cli/mcp-add) detects installed agents (Claude Code, Codex, Cursor, VS Code, Copilot CLI, Windsurf, and OpenCode), registers the local Stacktape MCP server for the ones you select, and verifies that the server starts. Open a new session in your agent and ask it to "use Stacktape to show what this project deploys."

For per-agent details, manual config, or other MCP clients (pointing at `stacktape mcp`), see [MCP server setup](/using-with-ai/mcp-server-setup).

## The AI-assisted development workflow

Once connected, your assistant can write `stacktape.ts`, run local dev mode, implement application code, inspect logs and local databases to fix errors, and deploy when tests pass.


## Flow
1. **Generate config**: AI writes stacktape.ts from your requirements or existing codebase
2. **Start dev mode**: Agent mode launches local workloads with an HTTP API
3. **Write application code**: AI implements handlers, services, and business logic
4. **Test and iterate**: AI reads logs, queries databases, triggers rebuilds, and fixes errors
5. **Deploy**: AI deploys the working stack to AWS via the MCP server


The assistant looks up syntax offline with `stacktape_docs`, iterates against local workloads and databases through `stacktape_dev`, and runs deploys through `stacktape_cli` after you approve the plan.

## MCP server


The Stacktape MCP server runs locally over stdio using the [Model Context Protocol](https://modelcontextprotocol.io) and reuses your Stacktape CLI login. Every tool returns structured JSON capped at 30,000 characters with argument validation and secret masking.

| Tool | Purpose | Typical use |
|---|---|---|
| `stacktape_incident` | Fetch an incident's context or list incidents | Start an incident investigation with signals, evidence, release changes, history, and AI assessments |
| `stacktape_docs` | Search and fetch bundled docs offline | Config syntax, resource types, deployment patterns, troubleshooting |
| `stacktape_project` | Inspect a local Stacktape project | Discover config files, `package.json` scripts, and CLI defaults |
| `stacktape_cli` | List, describe, plan, and run CLI commands | Deploy, preview diffs, read logs, query databases, manage secrets |
| `stacktape_dev` | Control dev mode without a terminal | Start, stop, check status, read logs, rebuild workloads, query or reset local DBs |
| `stacktape_sign_in` | Sign this machine in to the Console | Browser link and code flow when your local session is missing or expired |

### Safety model

Every CLI command is classified by safety level:

| Safety level | Behavior | Examples |
|---|---|---|
| `readOnly` | Runs without confirmation | `status`, `stack list`, `logs`, `metrics`, `workflow show` |
| `diagnostic` | Runs without confirmation (reads only) | `query sql`, `query dynamodb`, `query redis`, `query opensearch`, `aws call` |
| `local` | Runs without confirmation | `synth`, `validate`, `package` |
| `mutating` | Assistant plans first; requires `confirm: true` after your approval | `deploy`, `secret set`, `domain add`, `workflow start` |
| `destructive` | Requires direct confirmation through your client's confirmation form | `delete`, `secret delete` |
| `interactive` | Rejected (run in your terminal, or use `stacktape_dev`) | `dev`, `init`, `login` |

Diagnostic database queries run without confirmation because the server rejects writes. Destructive commands fail closed if your MCP client does not support confirmation forms, telling the assistant to ask you to run the command in your own terminal.

### Credential handling

- **Reuses your CLI login:** if your Console session is missing or expired, the assistant can start a browser sign-in with `stacktape_sign_in`, or you can run [`stacktape login`](/cli/login) in your terminal.
- **No keys in chat:** the server rejects raw Stacktape credential arguments and masks recognized secret fields and credential patterns before returning tool output. For CI, store a dedicated `STACKTAPE_API_KEY` secret outside the conversation.
- **Without a Stacktape account:** local docs, project scans, dev mode, and AWS-only CLI commands still work with your own AWS credentials. See [Using the CLI without an account](/without-an-account/overview).

For setup, tool schemas, and troubleshooting, see [MCP server setup](/using-with-ai/mcp-server-setup).

## AI incident investigation

When an incident fires, start in the [Stacktape Console](/stacktape-console/console-overview):

- Click **Investigate with AI** on the incident page to run Claude Code, Codex, Grok, or OpenCode on the project's runner and report findings without pushing or deploying anything.
- Click **Fix with AI** to have the runner open a pull request for review (nothing is merged or deployed automatically).

Hosted runs use either your organization's provider API key (configured in **AI settings**) or your own provider subscription. See [AI assessment, investigation and fixes](/observability/incident-ai).


To investigate locally with your own assistant instead:

- In the Console's **Your own coding agent** panel on the incident page, copy the incident URL for your MCP-connected assistant (which pulls the full context via `stacktape_incident`), or click **Copy details for agent** to paste the handoff bundle directly.
- From the CLI, run [`stacktape incident show`](/cli/incidents-show) to print the same handoff document.

## Testing durable workflows

An assistant can test a [durable workflow](/resources/compute/durable-workflow) end to end:

1. Run local tests using AWS's `LocalDurableTestRunner` with `skipTime` to skip waits.
2. Deploy to a dev stage.
3. Run `stacktape workflow start <workflow> --wait` (exits non-zero if the run fails).
4. Inspect failures with `stacktape workflow show <workflow> <run-id> --agent` for each step's status, attempts, errors, and invocation request IDs for `stacktape logs`.

`workflow runs` and `workflow show` run without confirmation; starting, stopping, rerunning, and answering runs require approval. See [how a coding agent tests a workflow](/resources/orchestration/durable-workflows-guide#how-a-coding-agent-tests-a-workflow).

## Agent mode

Agent mode runs [dev mode](/local-development/dev-mode-overview) in the background (`stacktape dev --agent`) with a Bearer-authenticated HTTP API on `127.0.0.1` (first free port from `7331`, token stored in `~/.stacktape/dev-agent-tokens/{port}.token`).

The API exposes structured JSON for:

- **Status:** workload health, ports, URLs, and readiness (`starting`, `ready`, `rebuilding`, `stopping`, `stopped`).
- **Logs:** `GET /logs` returns the local JSONL log file path; MCP `stacktape_dev` (`action: "logs"`) reads it with cursor pagination and filters.
- **Rebuilds:** rebuild a single workload or `/rebuild/all` (running frontend dev servers hot-reload themselves and stay up).
- **Databases:** query PostgreSQL, MySQL/MariaDB, Redis, DynamoDB (local plus read-only dev-stack tables), and OpenSearch; run seed scripts; reset local data while keeping schemas (except OpenSearch).
- **Testing and AWS reads:** inspect masked workload environments, invoke dev Lambda functions with test events, and run reviewed read-only AWS SDK calls.

Through MCP, `stacktape_dev` wraps these endpoints and handles the token file automatically (`query` covers PostgreSQL, MySQL/MariaDB, Redis, and DynamoDB; `tables` also lists OpenSearch indices). For deployed staging or production databases, use [`stacktape query sql`](/cli/query-sql), [`stacktape query redis`](/cli/query-redis), [`stacktape query dynamodb`](/cli/query-dynamodb), or [`stacktape query opensearch`](/cli/query-opensearch) via `stacktape_cli`.

Use agent mode when an assistant or script drives build-test-fix loops. When developing interactively yourself, standard [dev mode](/local-development/dev-mode-overview) is easier to read. See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for the full endpoint reference.

## AI config generation

Your assistant can use `stacktape_docs` and `stacktape_project` to write or edit `stacktape.ts`. To generate an initial setup interactively from an existing repository, run [`stacktape init`](/cli/init) in your own terminal: it inspects your code, proposes the infrastructure with a cost estimate, and writes the config after you review it (`init` is classified as `interactive` and rejected by `stacktape_cli`).

## Choosing the right approach


## Feature Comparison

| Feature | MCP server | Agent mode | Config generation | mcp add |
| --- | --- | --- | --- | --- |
| What it does | Structured Stacktape operations from your editor | HTTP API for iterative local development | Generate stacktape.ts from your codebase | Register MCP server in your editor |
| When to use | Ongoing development with AI | AI-driven build-test-fix loops | Starting a new Stacktape project | One-time setup per editor |
| Can deploy to AWS | yes | Dev stack and functions | no | no |
| Reads logs | Deployed stacks and local dev | Local dev | no | no |
| Queries databases | Deployed and local databases | Local databases (plus deployed DynamoDB reads) | no | no |


Run `stacktape mcp add` once, then use the MCP server for day-to-day work. Call agent mode's HTTP API directly only from custom scripts or clients that don't speak MCP.

## FAQ

### Which AI coding assistants work with Stacktape?

Any MCP-compatible assistant works. [`stacktape mcp add`](/cli/mcp-add) configures Claude Code, Codex, Cursor, VS Code, GitHub Copilot CLI, Windsurf, and OpenCode automatically; for any other client, point it at `stacktape` with the argument `mcp` (see [Manual setup](/using-with-ai/mcp-server-setup#manual-setup)).

### Can an AI assistant deploy to production through the MCP server?

Yes. For deploys, the assistant plans the command first and passes `confirm: true` only after you approve. Destructive commands like [`stacktape delete`](/cli/delete) require direct confirmation through your client's confirmation form and fail closed if your client doesn't support forms.

### How does agent mode differ from standard dev mode?

Standard [dev mode](/local-development/dev-mode-overview) runs an interactive terminal UI, while agent mode runs in the background (`stacktape dev --agent`) with a local JSON HTTP API for status, logs, rebuilds, databases, function invocations, and read-only AWS calls. Both run containers locally, deploy dev Lambda functions to AWS, and support `--watch` for automatic rebuilds.

### MCP server vs running Stacktape CLI in a terminal — what's the difference?

The MCP server validates arguments, searches bundled docs offline, caps responses at 30,000 characters, rejects raw API keys, masks credential patterns, and requires a confirmation form for destructive commands. Running the CLI directly in a shell bypasses those MCP guardrails and uses standard CLI prompts instead.
