# mcp add

`stacktape mcp add` connects your coding agents to Stacktape. For each agent you pick, it adds the Stacktape MCP server ([`stacktape mcp`](/cli/mcp)) for your user, then starts the server once to check that it works. Neither `mcp add` nor `mcp` needs a Stacktape API key.

## Usage

```bash
stacktape mcp add
```

In a terminal, `mcp add` lists every supported agent with the ones installed on this machine preselected. Confirm the selection and it sets them up, prints what it changed and tells you how to reload each agent. Then ask your agent: “Use Stacktape to show what this project deploys.”

## Supported agents

| Agent | How the server is added |
|-------|-------------------------|
| Claude Code (`claude-code`) | `claude mcp add --scope user` |
| Codex (`codex`) | `codex mcp add`, or `~/.codex/config.toml` when the `codex` command is missing |
| Cursor (`cursor`) | `~/.cursor/mcp.json` |
| VS Code with GitHub Copilot (`vscode`) | The user `mcp.json` of your default profile |
| GitHub Copilot CLI (`copilot`) | `~/.copilot/mcp-config.json` |
| Windsurf, now Devin Desktop (`windsurf`) | The existing `mcp_config.json`, or `~/.codeium/windsurf/mcp_config.json` |
| OpenCode (`opencode`) | `~/.config/opencode/opencode.jsonc` or `opencode.json` |

An agent counts as installed when its command is on your PATH, or its app or settings folder exists. The name in brackets is the value for `--coding-agents`.

## Behavior details

**User level only.** `mcp add` never writes into your project, so nothing reaches your repository or your teammates. Claude Code's `~/.claude.json` is changed only through `claude mcp add`.

**Edits in place, with a backup.** In JSON and JSONC files only the `stacktape` entry changes; comments, other servers and formatting stay. The previous file is kept as `<file>.bak.<timestamp>`. A file that cannot be parsed is left untouched and reported as failed.

**Safe to repeat.** Entries that already match are reported as already set up and not touched. Run `mcp add` again to add another agent or after moving the CLI.

**The command it writes.** When `stacktape` is on your PATH, agents run `stacktape mcp`. When you installed Stacktape with the install script, they run `~/.stacktape/bin/stacktape mcp` by its full path, which keeps working for agents started from the Dock or Start menu. In any other case `mcp add` writes the running binary's full path and tells you to run it again if that file moves.

**Connection check.** After writing, `mcp add` starts the configured command, completes an MCP handshake and lists the tools. If the server does not start, it prints the server's error output and exits with an error.

**Project entries.** If the current project has its own Stacktape entry for a configured agent (for example a committed `.mcp.json`), that agent uses it inside this project. `mcp add` names the file so you can decide whether to keep it.

## Examples

Set up two agents without the question:

```bash
stacktape mcp add --coding-agents claude-code,cursor
```

Set up every installed agent, for example from a dotfiles script:

```bash
stacktape mcp add --yes
```

With `--yes` or `--agent`, `mcp add` sets up every installed agent. When it finds none, it changes nothing and exits with an error.

## Flags reference


## CLI Options: `stacktape mcp add`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--coding-agents` | no | `array` | Coding Agents — The coding agents to set up (or remove), for example `--coding-agents claude-code,cursor`. Without it, an interactive terminal asks with the agents found on this machine preselected; a non-interactive run uses every agent it finds. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`mcp remove`](/cli/mcp-remove): remove the user-level entries that `mcp add` created.
- [`mcp`](/cli/mcp): the stdio MCP server process that coding agents start.
- [`login`](/cli/login): sign in to the Console for Console-backed MCP tools (incidents, error tracking, connected AWS accounts).
