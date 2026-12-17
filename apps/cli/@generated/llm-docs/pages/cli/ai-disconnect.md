# ai disconnect

`stacktape ai disconnect` removes your stored personal AI subscription for one provider from the active Stacktape organization. You can also manage connected subscriptions under **Configuration → AI settings** (**My agent connections**) in the Console.

Hosted AI incident runs already in progress finish normally, while queued runs funded by that sign-in fail without starting. Your local provider CLI sign-in is left untouched.

## Usage

```bash
stacktape ai disconnect
stacktape ai disconnect grok
```

Requires a signed-in user API key ([`stacktape login`](/cli/login)). Disconnecting a provider that isn't connected succeeds without making changes. To reconnect later, run [`stacktape ai connect`](/cli/ai-connect).

## Flags reference

| Flag | Description |
|---|---|
| `<ai-provider>` | Positional argument: `claude`, `codex`, `grok`, or `opencode`. Prompted interactively when omitted; required in non-interactive runs. |
| `--output-format` | `jsonl`, `plain`, or `tty`. Auto-detected when omitted. |
| `--log-level` | Log verbosity. |
