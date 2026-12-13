# auth.md

You are an agent. This file tells you how to authenticate with Stacktape on behalf of a user.

Stacktape deploys applications to the user's own AWS account. You work with it through the `stacktape` command-line tool
(CLI), not by calling an HTTP API directly.

## Deploying needs no Stacktape account

The CLI is open source and deploys with the AWS credentials already on the machine (`AWS_PROFILE`, `~/.aws`, an AWS IAM
Identity Center session, or the standard `AWS_*` environment variables). Without a Stacktape sign-in it does not call
the Stacktape API. Do not ask the user to create an account before a deploy.

```sh
npx stacktape@latest deploy --project my-app --stage dev --region eu-west-1
```

A Stacktape account is needed only for the Stacktape Console: deploy history, costs, alerts, error tracking, team access
and Git deployments. The Console is free while the AWS spend it manages is up to $200 a month. When a command or a
configuration needs the Console, the CLI says so and names the command to run.

## Sign in for the user

Run this in the user's terminal session. It works without an interactive terminal:

```sh
stacktape login --no-browser
```

1. The command prints a sign-in address and a code, then waits.
2. Show the address and the code to the user in one message. Ask them to open the address, sign in or create an account,
   check that the page shows the same code, and approve.
3. The command finishes by itself when the user approves. The code expires after 10 minutes; if it does, run the command
   again and show the new code.

If the account belongs to several organizations, the command stops and lists them with their IDs. Ask the user which
organization to use, then run `stacktape login --no-browser --organization-id <id>`. The user approves a new code.

To sign in and also connect the AWS account of the current AWS credentials to the Console, run
`stacktape connect --no-browser` instead. It uses the same sign-in and never redeploys anything.

Check the result with `stacktape whoami`. End the session with `stacktape logout`.

The CLI keeps its session in the operating system's credential store, or in `~/.stacktape/persisted-state.json` where
there is none. The session ends 90 days after sign-in, or after 30 days without use. The user can also revoke it on the
Console's API keys page.

## CI and other unattended runs

A person creates an API key in the Console (https://console.stacktape.com/api-keys) and stores it as a masked secret
named `STACKTAPE_API_KEY`. The CLI reads that environment variable; no login step is needed. You cannot create this key
for the user.

## Rules

- Never ask the user to paste an API key, a password or a sign-in code into the chat.
- Never read `~/.stacktape/`, `~/.aws/` or other credential files, and never print, log or commit a key.
- Never approve a sign-in code yourself, and never ask the user to approve a code you did not just receive from
  `stacktape login` or `stacktape connect` in their session.
- Do not create an account for the user by filling in the sign-up form. The user creates it from the sign-in address.

## auth.md registration methods

Stacktape does not offer the auth.md registration endpoints. Do not send `identity_assertion` (ID-JAG), `service_auth`
or `anonymous` registration requests, and do not look for agent-auth metadata under `/.well-known/`. The sign-in above
is the supported path: the user confirms a code in their own browser session, as in the user-claimed flow.

## Links

- Documentation: https://docs.stacktape.com (index for agents: https://docs.stacktape.com/llms.txt)
- Signing in with the CLI: https://docs.stacktape.com/cli/login
- Using the CLI without an account: https://docs.stacktape.com/getting-started/open-source-cli
- Stacktape tools for coding agents (MCP): https://docs.stacktape.com/using-with-ai/mcp-server-setup
- Sign up or sign in: https://console.stacktape.com/sign-up?utm_source=website&utm_content=auth_md
- Terms: https://stacktape.com/terms-of-use
- Privacy: https://stacktape.com/privacy-policy
- Support: support@stacktape.com
