# ai connect

`stacktape ai connect` stores your personal AI subscription in Stacktape so you can fund hosted AI incident runs ([Investigate with AI and Fix with AI](/observability/incident-ai)). You can view your connected subscriptions and disconnect them anytime under **Configuration → AI settings** (**My agent connections**) in the Console.

To connect a shared Anthropic, OpenAI, or xAI API key for the whole organization instead, an Owner or Admin adds it under **Configuration → AI settings → Organization API keys**.

## Usage

```bash
stacktape ai connect
stacktape ai connect codex
```

Requires a signed-in user API key ([`stacktape login`](/cli/login)) and the provider's CLI installed on your `PATH`. When `<ai-provider>` is omitted in a terminal, the command prompts you to pick one and confirm before storing credentials. Credentials are stored under your user for the active organization and never printed.

## Providers

| `<ai-provider>` | Connects | Agent | How it works |
|---|---|---|---|
| `claude` | Claude subscription (Anthropic) | Claude Code | Runs `claude setup-token` in a browser sign-in and stores the long-lived token. |
| `codex` | ChatGPT plan (OpenAI) | Codex | Uses `~/.codex/auth.json` (runs `codex login` first if needed). Refuses OpenAI API keys. |
| `grok` | Grok sign-in (xAI) | Grok | Uses `~/.grok/auth.json` (runs `grok login` first if needed, using a device code without a browser), stripping name, email, and picture. |
| `opencode` | OpenCode CLI sign-ins | OpenCode | Uses `~/.local/share/opencode/auth.json` (runs `opencode auth login` first if needed), covering plans like ChatGPT, GitHub Copilot, OpenCode Go, and provider keys configured in OpenCode. |

- **Claude** always needs an interactive terminal: Linux and macOS capture the token automatically in a pseudo-terminal; on Windows you paste the printed token when prompted.
- **Codex, Grok, and OpenCode** can connect non-interactively if the provider CLI is already signed in locally (signing in from scratch needs a terminal). If Codex stores credentials in the system keyring instead of `~/.codex/auth.json`, the command prints how to switch it to file storage.

## What it connects

- **Personal scope:** only runs you explicitly request use your sign-in. One member's subscription never funds another member's run, and Stacktape never falls back to organization API keys.
- **Per organization:** stored for the organization tied to your active login. Run the command again after switching organizations to connect it there too.
- **Replaceable:** re-running `ai connect` replaces the stored sign-in; remove it with [`stacktape ai disconnect`](/cli/ai-disconnect) or in **Configuration → AI settings**.
- **Provider limits:** Stacktape doesn't check plan quotas; expired, rejected, or quota-limited runs fail and report the provider's error.

## Sign-ins that refresh

Codex, Grok, and OpenCode store refresh tokens, and Stacktape keeps a copy without writing refreshed tokens back to your machine. If either a hosted run or your local CLI rotates the refresh token, the other copy stops working and asks you to re-authenticate (re-run `stacktape ai connect` to replace it).

To isolate Stacktape's copy from your local CLI, sign in with a separate home directory:

```bash
CODEX_HOME=~/.codex-stacktape stacktape ai connect codex
GROK_HOME=~/.grok-stacktape stacktape ai connect grok
XDG_DATA_HOME=~/.local/share/opencode-stacktape stacktape ai connect opencode
```

Claude tokens from `claude setup-token` do not refresh, so this doesn't apply to Claude.

## Flags reference

| Flag | Description |
|---|---|
| `<ai-provider>` | Positional argument: `claude`, `codex`, `grok`, or `opencode`. Prompted interactively when omitted; required in non-interactive runs. |
| `--output-format` | `jsonl`, `plain`, or `tty`. Auto-detected when omitted. |
| `--log-level` | Log verbosity. |
